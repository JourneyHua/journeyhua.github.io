import { DraftSubmissionSchema, type AgentSources, type AgentTask, type DraftSubmission, type DraftVersion, type Repository } from '@portfolio/shared';

export class CliError extends Error {}
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function validateApiUrl(value: string | undefined): URL {
  if (!value) throw new CliError('请设置 PORTFOLIO_API_URL。');
  let url: URL;
  try { url = new URL(value); } catch { throw new CliError('PORTFOLIO_API_URL 必须是有效的 HTTPS origin。'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new CliError('API 地址仅允许 HTTPS origin；HTTP 仅限 localhost、127.0.0.1 或 [::1] 开发环境。');
  }
  return url;
}

async function readJson(response: Response): Promise<unknown> {
  const length = response.headers.get('content-length');
  if (length && Number(length) > MAX_RESPONSE_BYTES) throw new CliError('API 响应超过安全大小限制。');
  if (!response.body) throw new CliError('API 返回了无效数据。');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new CliError('API 响应超过安全大小限制。'); }
      chunks.push(part.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('API 返回了无效 JSON。');
  } finally { reader.releaseLock(); }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliError('API 数据结构不符合契约。');
  return value as Record<string, unknown>;
}

export class AgentClient {
  private readonly base: URL;
  constructor(url: string | undefined, private readonly token: string | undefined, private readonly fetcher: typeof fetch = fetch) {
    this.base = validateApiUrl(url);
    if (!token?.trim() || /[\r\n]/.test(token)) throw new CliError('请设置有效的 PORTFOLIO_AGENT_TOKEN。');
  }

  private async request(path: string, method = 'GET', payload?: DraftSubmission): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/json', Authorization: 'Bearer ' + this.token };
    if (payload) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await this.fetcher(new URL(path, this.base), {
        method, headers, redirect: 'error', signal: AbortSignal.timeout(30_000),
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
    } catch { throw new CliError('API 请求失败；请检查网络、地址与服务状态。重定向不会携带凭据继续请求。'); }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401 || response.status === 403) throw new CliError('Agent 凭据无效或无权执行此操作。');
      if (response.status === 409) throw new CliError('任务或草稿版本已变化；请重新读取任务与资料。');
      throw new CliError('API 请求未成功（HTTP ' + response.status + '）。');
    }
    return readJson(response);
  }

  async tasks(): Promise<{ tasks: AgentTask[]; repositories: Repository[] }> {
    const result = object(await this.request('/api/agent/tasks'));
    if (!Array.isArray(result.tasks) || !Array.isArray(result.repositories)) throw new CliError('API 任务数据不符合契约。');
    return result as unknown as { tasks: AgentTask[]; repositories: Repository[] };
  }
  async claim(id: string): Promise<unknown> { return this.request('/api/agent/tasks/' + encodeURIComponent(id) + '/claim', 'POST'); }
  async sources(id: string): Promise<AgentSources> {
    const result = object(await this.request('/api/agent/tasks/' + encodeURIComponent(id) + '/sources'));
    if (!result.repository || typeof result.sourceHash !== 'string' || !Array.isArray(result.documents)) throw new CliError('API 资料数据不符合契约。');
    return result as unknown as AgentSources;
  }
  async submit(draft: DraftSubmission): Promise<{ version: DraftVersion }> {
    const parsed = DraftSubmissionSchema.safeParse(draft);
    if (!parsed.success) throw new CliError('草稿未通过共享 schema 校验；未发送请求。');
    const result = object(await this.request('/api/agent/drafts', 'POST', parsed.data));
    if (!result.version || typeof result.version !== 'object') throw new CliError('API 草稿数据不符合契约。');
    return result as unknown as { version: DraftVersion };
  }
}
