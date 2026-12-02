import { createSign } from 'node:crypto';
import { z } from 'zod';
import type { Repository } from '@portfolio/shared';
import type { AppCredentials, Config } from './config.js';
import { HttpError, notReady, requireThat } from './errors.js';
import { selectReferences, MAX_DOCUMENT_BYTES } from './sources.js';
import type { SourceReference, StoredRelease } from './state.js';

export interface GitHubReader {
  listRepositories(): Promise<Repository[]>;
  getRepository(repository: Repository): Promise<Repository>;
  listReferences(repository: Repository): Promise<SourceReference[]>;
  readBlob(repository: Repository, reference: SourceReference): Promise<string>;
}
export interface WorkflowRun {
  id: number; displayTitle: string; status: string; conclusion: string | null; url: string;
  event: string; branch: string; workflowPath: string; createdAt: string;
}
export interface Publisher {
  dispatch(releaseId: string): Promise<void>;
  findRun(release: StoredRelease): Promise<WorkflowRun | null>;
}
export interface OAuthProvider { exchange(code: string, verifier: string): Promise<{ login: string }>; }
const apiOrigin = 'https://api.github.com';
const segment = (value: string): string => encodeURIComponent(value);
async function jsonRequest(url: string, init: RequestInit, limit = 4 * 1024 * 1024): Promise<unknown> {
  let response: Response;
  try { response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20_000) }); }
  catch { throw new HttpError(502, 'github_unavailable', 'GitHub request could not be confirmed; retry reconciliation, not dispatch'); }
  if (!response.ok) throw new HttpError(502, 'github_error', 'GitHub returned HTTP ' + response.status);
  if (response.status === 204) return null;
  const bytes = await readBounded(response, limit);
  try { return JSON.parse(bytes); } catch { throw new HttpError(502, 'github_invalid_response', 'GitHub returned invalid JSON'); }
}
async function readBounded(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader(); if (!reader) return '';
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break;
      size += value.length; if (size > limit) { await reader.cancel(); throw new HttpError(502, 'github_size_limit', 'GitHub response exceeds the allowed size'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8');
}
class AppClient {
  private cached?: { token: string; expires: number };
  constructor(private credentials: AppCredentials | undefined, private purpose: string, private permissions: Record<string, string>, private repositories?: string[]) {}
  private jwt(): string {
    const credentials = this.credentials || notReady(this.purpose);
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ iat: now - 60, exp: now + 540, iss: credentials.appId })).toString('base64url');
    const unsigned = header + '.' + payload;
    const signer = createSign('RSA-SHA256'); signer.update(unsigned);
    try { return unsigned + '.' + signer.sign(credentials.privateKey).toString('base64url'); }
    catch { return notReady(this.purpose + ' private key'); }
  }
  private async token(): Promise<string> {
    if (this.cached && this.cached.expires > Date.now() + 60_000) return this.cached.token;
    const credentials = this.credentials || notReady(this.purpose);
    const result = z.object({ token: z.string(), expires_at: z.string() }).parse(await jsonRequest(
      apiOrigin + '/app/installations/' + segment(credentials.installationId) + '/access_tokens', {
        method: 'POST', headers: this.headers(this.jwt()), body: JSON.stringify({ permissions: this.permissions, ...(this.repositories ? { repositories: this.repositories } : {}) }),
      }));
    this.cached = { token: result.token, expires: new Date(result.expires_at).getTime() }; return result.token;
  }
  private headers(token: string): Record<string, string> { return { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'JourneyHua-portfolio', 'X-GitHub-Api-Version': '2022-11-28' }; }
  async request(path: string, method = 'GET', body?: unknown): Promise<unknown> {
    requireThat(path.startsWith('/') && !path.startsWith('//'), 500, 'invalid_github_path', 'Invalid GitHub API path');
    return jsonRequest(apiOrigin + path, { method, headers: this.headers(await this.token()), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
}
const repoSchema = z.object({
  id: z.number(), name: z.string(), full_name: z.string(), owner: z.object({ login: z.string() }),
  private: z.boolean(), fork: z.boolean(), description: z.string().nullable(), html_url: z.string().url(),
  default_branch: z.string(), updated_at: z.string(),
});
const repository = (value: unknown): Repository => {
  const r = repoSchema.parse(value);
  return { id: String(r.id), owner: r.owner.login, name: r.name, fullName: r.full_name, private: r.private, fork: r.fork,
    description: r.description || '', url: r.html_url, defaultBranch: r.default_branch, updatedAt: r.updated_at,
    sourceHash: '', analysisEnabled: true, extraAllowedPaths: [] };
};
const repoPath = (repo: Repository): string => '/repos/' + segment(repo.owner) + '/' + segment(repo.name);
export class GitHubAppReader implements GitHubReader {
  private client: AppClient;
  constructor(config: Config) { this.client = new AppClient(config.reader, 'GitHub reader App', { contents: 'read', metadata: 'read' }); }
  async listRepositories(): Promise<Repository[]> {
    const result: Repository[] = [];
    for (let page = 1; page <= 100; page++) {
      const data = z.object({ repositories: z.array(repoSchema) }).parse(await this.client.request('/installation/repositories?per_page=100&page=' + page));
      // Preserve fork metadata so the catalog can revoke an earlier eligibility.
      // Catalog filters forks before every tree/blob read or task creation.
      result.push(...data.repositories.map(repository));
      if (data.repositories.length < 100) return result;
    }
    throw new HttpError(502, 'github_pagination_limit', 'GitHub repository pagination exceeded the safety limit');
  }
  async getRepository(repo: Repository): Promise<Repository> {
    requireThat(!repo.fork, 403, 'fork_excluded', 'Fork repositories are excluded');
    const current = repository(await this.client.request(repoPath(repo)));
    requireThat(!current.fork && current.id === repo.id, 403, 'fork_excluded', 'Fork or replaced repository is excluded');
    return { ...current, analysisEnabled: repo.analysisEnabled, extraAllowedPaths: repo.extraAllowedPaths };
  }
  async listReferences(repo: Repository): Promise<SourceReference[]> {
    requireThat(!repo.fork, 403, 'fork_excluded', 'Fork repositories are excluded');
    const tree = z.object({ truncated: z.boolean(), tree: z.array(z.object({ path: z.string(), type: z.string(), sha: z.string(), size: z.number().optional() })) })
      .parse(await this.client.request(repoPath(repo) + '/git/trees/' + segment(repo.defaultBranch) + '?recursive=1'));
    requireThat(!tree.truncated, 422, 'source_tree_truncated', 'Repository tree is too large to safely enumerate');
    return selectReferences(tree.tree.filter(item => item.type === 'blob' && item.size !== undefined).map(item => ({ path: item.path, sha: item.sha, size: item.size! })), repo);
  }
  async readBlob(repo: Repository, reference: SourceReference): Promise<string> {
    requireThat(!repo.fork, 403, 'fork_excluded', 'Fork repositories are excluded');
    requireThat(/^[a-f0-9]{40,64}$/i.test(reference.sha), 422, 'invalid_blob', 'Invalid blob SHA');
    const data = z.object({ content: z.string(), encoding: z.literal('base64'), size: z.number(), sha: z.string() })
      .parse(await this.client.request(repoPath(repo) + '/git/blobs/' + reference.sha));
    requireThat(data.sha === reference.sha && data.size <= MAX_DOCUMENT_BYTES, 422, 'source_limit', 'Source blob exceeds the allowed size');
    const bytes = Buffer.from(data.content, 'base64');
    requireThat(bytes.length <= MAX_DOCUMENT_BYTES && bytes.length === data.size && !bytes.includes(0), 422, 'source_limit', 'Source must be bounded text');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
}
export class GitHubPublisher implements Publisher {
  private client: AppClient; private path: string;
  constructor(private config: Config) {
    this.client = new AppClient(config.publisher, 'GitHub publisher App', { actions: 'write', metadata: 'read' }, [config.publishRepository.split('/')[1]!]);
    this.path = '/repos/' + config.publishRepository.split('/').map(segment).join('/') + '/actions/workflows/publish.yml';
  }
  async dispatch(releaseId: string): Promise<void> {
    // Only a non-secret immutable release identifier is included in workflow inputs.
    await this.client.request(this.path + '/dispatches', 'POST', { ref: this.config.publishRef, inputs: { release_id: releaseId } });
  }
  async findRun(release: StoredRelease): Promise<WorkflowRun | null> {
    const runSchema = z.object({ id: z.number(), display_title: z.string(), status: z.string(), conclusion: z.string().nullable(), html_url: z.string(), event: z.string(), head_branch: z.string().nullable(), path: z.string(), created_at: z.string() });
    for (let page = 1; page <= 10; page++) {
      const response = z.object({ workflow_runs: z.array(runSchema) }).parse(await this.client.request(this.path + '/runs?event=workflow_dispatch&per_page=100&page=' + page));
      const run = response.workflow_runs.find(run => run.display_title === 'publish:' + release.id
        && (!release.runId || run.id === release.runId) && run.event === 'workflow_dispatch'
        && run.head_branch === this.config.publishRef && run.path.split('@')[0] === '.github/workflows/publish.yml'
        && Date.parse(run.created_at) >= Date.parse(release.createdAt) - 60_000);
      if (run) return { id: run.id, displayTitle: run.display_title, status: run.status, conclusion: run.conclusion,
        url: run.html_url, event: run.event, branch: run.head_branch || '', workflowPath: run.path, createdAt: run.created_at };
      if (response.workflow_runs.length < 100) break;
    }
    return null;
  }
}
export class GitHubOAuth implements OAuthProvider {
  constructor(private config: Config) {}
  async exchange(code: string, verifier: string): Promise<{ login: string }> {
    const oauth = this.config.oauth || notReady('GitHub OAuth');
    const token = z.object({ access_token: z.string() }).parse(await jsonRequest('https://github.com/login/oauth/access_token', {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: oauth.clientId, client_secret: oauth.clientSecret, code,
        redirect_uri: this.config.publicApiUrl + '/auth/github/callback', code_verifier: verifier }),
    }, 64 * 1024));
    // The access token is used once for identity, never persisted or used for repository access.
    return z.object({ login: z.string() }).parse(await jsonRequest(apiOrigin + '/user', {
      headers: { Authorization: 'Bearer ' + token.access_token, Accept: 'application/vnd.github+json', 'User-Agent': 'JourneyHua-portfolio' },
    }, 64 * 1024));
  }
}
