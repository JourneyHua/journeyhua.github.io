import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { MemoryStore } from '../src/store.js';

const config = () => readConfig({ NODE_ENV: 'test', MEMORY_STORE: 'true', PUBLIC_API_URL: 'http://localhost:3000',
  SESSION_SECRET: 'test-session-secret-with-at-least-32-characters',
  AGENT_TOKEN: 'agent-capability-token-32-characters-long',
  SCHEDULER_TOKEN: 'scheduler-capability-token-32-characters-long',
  DEPLOY_TOKEN: 'deploy-capability-token-32-characters-long' });

test('HTTP boundary keeps public health readable and rejects agent credentials on administrator routes', async t => {
  const app = await createApp({ config: config(), store: new MemoryStore() });
  t.after(() => app.close());
  assert.equal((await app.inject('/health')).statusCode, 200);
  assert.equal((await app.inject('/api/admin/session')).statusCode, 401);
  const attempt = await app.inject({ method: 'POST', url: '/api/admin/releases',
    headers: { authorization: 'Bearer ' + config().agentToken }, payload: { selections: [] } });
  assert.equal(attempt.statusCode, 403);
  assert.deepEqual((await app.inject('/api/public/snapshot')).json().projects, []);
});

const repositoryFixture = (overrides: Partial<import('@portfolio/shared').Repository> = {}): import('@portfolio/shared').Repository => ({
  id: '101', owner: 'JourneyHua', name: 'tool', fullName: 'JourneyHua/tool', private: false, fork: false,
  description: 'A useful tool', url: 'https://github.com/JourneyHua/tool', defaultBranch: 'master',
  updatedAt: '2026-12-02T00:00:00.000Z', sourceHash: '', analysisEnabled: true, extraAllowedPaths: [], ...overrides,
});
const readerFixture = (repositories = [repositoryFixture()]) => {
  const reads: string[] = [];
  const references = new Map<string, { path: string; sha: string; size: number }[]>();
  return { reads, references,
    async listRepositories() { return repositories; },
    async getRepository(repository: import('@portfolio/shared').Repository) { return repositories.find(r => r.id === repository.id) || repository; },
    async listReferences(repository: import('@portfolio/shared').Repository) { reads.push('tree:' + repository.id); return references.get(repository.id) || [{ path: 'README.md', sha: 'a'.repeat(40), size: 5 }]; },
    async readBlob(repository: import('@portfolio/shared').Repository, reference: {path:string}) { reads.push(repository.id + ':' + reference.path); return 'hello'; },
  };
};
const adminHeaders = { origin: 'http://localhost:3000', 'x-csrf-token': 'test-csrf' };
const testAuth = () => ({ login: 'JourneyHua', csrfToken: 'test-csrf', expiresAt: Date.now() + 60_000 });

test('sync excludes forks before tree access and agent sources never return unapproved private docs or code', async t => {
  const github = readerFixture([repositoryFixture(), repositoryFixture({ id: '102', name: 'private', fullName: 'JourneyHua/private', private: true }), repositoryFixture({ id: '103', fork: true })]);
  github.references.set('102', [{ path: 'README.md', sha: 'a'.repeat(40), size: 5 }, { path: 'docs/secret.md', sha: 'b'.repeat(40), size: 5 }, { path: 'src/main.ts', sha: 'c'.repeat(40), size: 5 }]);
  const app = await createApp({ config: config(), store: new MemoryStore(), github, testAuth });
  t.after(() => app.close());
  const synced = await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  assert.equal(synced.statusCode, 200, synced.body);
  assert.deepEqual(synced.json(), { discovered: 2, tasks: 2 });
  assert.ok(!github.reads.includes('tree:103'));
  const agentHeaders = { authorization: 'Bearer ' + config().agentToken };
  const tasks = (await app.inject({ url: '/api/agent/tasks', headers: agentHeaders })).json();
  assert.equal(tasks.repositories.length, 2);
  const task = tasks.tasks.find((task: {repositoryId:string}) => task.repositoryId === '102');
  assert.equal((await app.inject({ method: 'POST', url: '/api/agent/tasks/' + task.id + '/claim', headers: agentHeaders })).statusCode, 200);
  const sources = await app.inject({ url: '/api/agent/tasks/' + task.id + '/sources', headers: agentHeaders });
  assert.equal(sources.statusCode, 200, sources.body);
  assert.deepEqual(sources.json().documents.map((d:{path:string}) => d.path), ['README.md']);
  assert.ok(!github.reads.includes('102:docs/secret.md'));
  const grant = await app.inject({ method: 'PATCH', url: '/api/admin/projects/102/settings', headers: adminHeaders, payload: { extraAllowedPaths: ['src/main.ts'] } });
  assert.equal(grant.statusCode, 400);
});

const contentFixture = (slug = 'useful-tool') => ({ title: 'Useful tool', slug, summary: 'Makes work easier', problem: 'Repeated manual work', capabilities: ['Tracks progress'], techStack: ['TypeScript'], category: '工具', status: 'active' as const, links: [], featured: false, order: 0 });
test('administrator drafts create immutable versions and reject stale edits or source hashes', async t => {
  const github = readerFixture();
  const app = await createApp({ config: config(), store: new MemoryStore(), github, testAuth }); t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  const repo = (await app.inject('/api/admin/projects')).json().projects[0].repository;
  const draft = { repositoryId: repo.id, sourceHash: repo.sourceHash, content: contentFixture(), evidence: [], risks: [] };
  const first = await app.inject({ method: 'POST', url: '/api/admin/projects/101/drafts', headers: adminHeaders, payload: draft });
  assert.equal(first.statusCode, 200, first.body); const id = first.json().version.id;
  const stale = await app.inject({ method: 'POST', url: '/api/admin/projects/101/drafts', headers: adminHeaders, payload: draft });
  assert.equal(stale.statusCode, 409); assert.equal(stale.json().error, 'stale_version');
  const second = await app.inject({ method: 'POST', url: '/api/admin/projects/101/drafts', headers: adminHeaders, payload: { ...draft, basedOnVersion: id, content: { ...draft.content, title: 'Edited title' } } });
  assert.equal(second.statusCode, 200, second.body); assert.notEqual(second.json().version.id, id);
  const versions = (await app.inject('/api/admin/projects')).json().projects[0].project.versions;
  assert.equal(versions.length, 2); assert.equal(versions[0].content.title, 'Useful tool');
  github.references.set('101', [{ path: 'README.md', sha: 'b'.repeat(40), size: 5 }]);
  const changed = await app.inject({ method: 'POST', url: '/api/admin/projects/101/drafts', headers: adminHeaders, payload: { ...draft, basedOnVersion: second.json().version.id } });
  assert.equal(changed.statusCode, 409); assert.equal(changed.json().error, 'stale_source');
});

const publisherFixture = () => {
  const dispatched: string[] = []; const runs = new Map<string, import('../src/github.js').WorkflowRun>();
  return { dispatched, runs, async dispatch(id: string) { dispatched.push(id); }, async findRun(release: import('../src/state.js').StoredRelease) { return runs.get(release.id) || null; } };
};
const successfulRun = (id: string, conclusion = 'success') => ({ id: 700, displayTitle: 'publish:' + id, status: 'completed', conclusion,
  url: 'https://github.com/JourneyHua/journeyhua.github.io/actions/runs/700', event: 'workflow_dispatch', branch: 'master', workflowPath: '.github/workflows/publish.yml', createdAt: new Date().toISOString() });
const saveAndApprove = async (app: Awaited<ReturnType<typeof createApp>>, repositoryId = '101', slug = 'useful-tool') => {
  const row = (await app.inject('/api/admin/projects')).json().projects.find((row: {repository: {id:string}}) => row.repository.id === repositoryId);
  const payload = { repositoryId, sourceHash: row.repository.sourceHash, content: contentFixture(slug), evidence: [{ field: 'summary', source: 'README.md', confidence: 'high' }], risks: ['Review manually'], ...(row.project.versions.at(-1) ? { basedOnVersion: row.project.versions.at(-1).id } : {}) };
  const saved = await app.inject({ method: 'POST', url: '/api/admin/projects/' + repositoryId + '/drafts', headers: adminHeaders, payload });
  assert.equal(saved.statusCode, 200, saved.body); const version = saved.json().version;
  const approved = await app.inject({ method: 'POST', url: '/api/admin/projects/' + repositoryId + '/approve', headers: adminHeaders, payload: { versionId: version.id, privateConsent: row.repository.private } });
  assert.equal(approved.statusCode, 200, approved.body); return version;
};
test('releases activate only matching successful workflow runs and failed deployments retain the successful snapshot', async t => {
  const publisher = publisherFixture();
  const app = await createApp({ config: config(), store: new MemoryStore(), github: readerFixture(), publisher, testAuth }); t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  const version = await saveAndApprove(app);
  const response = await app.inject({ method: 'POST', url: '/api/admin/releases', headers: adminHeaders, payload: { selections: [{ repositoryId: '101', versionId: version.id }] } });
  assert.equal(response.statusCode, 200, response.body); const release = response.json().release;
  assert.deepEqual(publisher.dispatched, [release.id]);
  assert.deepEqual((await app.inject('/api/public/snapshot')).json().projects, []);
  const wrong = { ...successfulRun(release.id), displayTitle: 'publish:unrelated' }; publisher.runs.set(release.id, wrong);
  await app.inject('/api/admin/releases'); assert.deepEqual((await app.inject('/api/public/snapshot')).json().projects, []);
  publisher.runs.set(release.id, successfulRun(release.id)); await app.inject('/api/admin/releases');
  const published = (await app.inject('/api/public/snapshot')).json(); assert.equal(published.projects[0].title, 'Useful tool');
  assert.ok(!JSON.stringify(published).includes('README.md')); assert.ok(!JSON.stringify(published).includes('Review manually'));
  const next = await saveAndApprove(app, '101', 'next-tool');
  const fail = (await app.inject({ method: 'POST', url: '/api/admin/releases', headers: adminHeaders, payload: { selections: [{ repositoryId: '101', versionId: next.id }] } })).json().release;
  publisher.runs.set(fail.id, successfulRun(fail.id, 'failure')); await app.inject('/api/admin/releases');
  assert.deepEqual((await app.inject('/api/public/snapshot')).json(), published);
});

test('private consent belongs to each immutable version and rollback creates a new independently deployed release', async t => {
  const publisher = publisherFixture();
  const github = readerFixture([repositoryFixture({ private: true, name: 'internal-ledger', fullName: 'JourneyHua/internal-ledger', url: 'https://github.com/JourneyHua/internal-ledger' })]);
  const app = await createApp({ config: config(), store: new MemoryStore(), github, publisher, testAuth }); t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  const repository = (await app.inject('/api/admin/projects')).json().projects[0].repository;
  const draft = { repositoryId: repository.id, sourceHash: repository.sourceHash, content: contentFixture(), evidence: [], risks: [] };
  const first = (await app.inject({ method: 'POST', url: '/api/admin/projects/101/drafts', headers: adminHeaders, payload: draft })).json().version;
  const approve = (versionId: string, privateConsent: boolean) => app.inject({ method: 'POST', url: '/api/admin/projects/101/approve', headers: adminHeaders, payload: { versionId, privateConsent } });
  assert.equal((await approve(first.id, false)).statusCode, 422);
  assert.equal((await approve(first.id, true)).statusCode, 200);
  const release = (await app.inject({ method: 'POST', url: '/api/admin/releases', headers: adminHeaders, payload: { selections: [{ repositoryId: '101', versionId: first.id }] } })).json().release;
  const candidate = await app.inject({ url: '/api/deploy/releases/' + release.id, headers: { authorization: 'Bearer ' + config().deployToken } });
  assert.equal(candidate.statusCode, 200); assert.equal(candidate.json().projects[0].id, 'project-useful-tool');
  assert.equal(candidate.json().projects[0].sourceUrl, null); assert.equal(candidate.json().projects[0].visibility, 'private-project');
  assert.ok(!candidate.body.includes('internal-ledger')); assert.ok(!candidate.body.includes('repositoryId'));
  publisher.runs.set(release.id, successfulRun(release.id)); await app.inject('/api/admin/releases');
  const edited = await app.inject({ method: 'POST', url: '/api/admin/projects/101/drafts', headers: adminHeaders, payload: { ...draft, basedOnVersion: first.id, content: { ...draft.content, title: 'Updated public title' } } });
  assert.equal(edited.statusCode, 200); const next = edited.json().version;
  const project = (await app.inject('/api/admin/projects')).json().projects[0].project;
  assert.equal(project.approvedVersionId, null); assert.equal(project.privateConsentVersionId, null);
  assert.equal((await approve(first.id, true)).statusCode, 409); assert.equal((await approve(next.id, false)).statusCode, 422);
  const premature = await app.inject({ method: 'POST', url: '/api/admin/releases', headers: adminHeaders, payload: { selections: [{ repositoryId: '101', versionId: next.id }] } }); assert.equal(premature.statusCode, 409);
  assert.equal((await approve(next.id, true)).statusCode, 200);
  const updated = (await app.inject({ method: 'POST', url: '/api/admin/releases', headers: adminHeaders, payload: { selections: [{ repositoryId: '101', versionId: next.id }] } })).json().release;
  publisher.runs.set(updated.id, successfulRun(updated.id)); await app.inject('/api/admin/releases');
  assert.equal((await app.inject('/api/public/snapshot')).json().projects[0].title, 'Updated public title');
  const rollback = await app.inject({ method: 'POST', url: '/api/admin/releases/' + release.id + '/rollback', headers: adminHeaders });
  assert.equal(rollback.statusCode, 200, rollback.body); assert.notEqual(rollback.json().release.id, release.id);
  assert.equal((await app.inject('/api/public/snapshot')).json().projects[0].title, 'Updated public title');
  publisher.runs.set(rollback.json().release.id, successfulRun(rollback.json().release.id)); await app.inject('/api/admin/releases');
  assert.equal((await app.inject('/api/public/snapshot')).json().projects[0].title, 'Useful tool');
});

test('incremental releases retain unselected projects, reserve aliases and remove hidden projects only after deployment succeeds', async t => {
  const publisher = publisherFixture(); const github = readerFixture([repositoryFixture(), repositoryFixture({ id: '102', name: 'other', fullName: 'JourneyHua/other' })]);
  const app = await createApp({ config: config(), store: new MemoryStore(), github, publisher, testAuth }); t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  const first = await saveAndApprove(app); const second = await saveAndApprove(app, '102', 'second-project');
  const create = (selections: {repositoryId:string;versionId:string}[]) => app.inject({ method: 'POST', url: '/api/admin/releases', headers: adminHeaders, payload: { selections } });
  const initial = (await create([{ repositoryId: '101', versionId: first.id }, { repositoryId: '102', versionId: second.id }])).json().release;
  publisher.runs.set(initial.id, successfulRun(initial.id)); await app.inject('/api/admin/releases');
  const next = await saveAndApprove(app, '101', 'renamed-project'); const increment = (await create([{ repositoryId: '101', versionId: next.id }])).json().release;
  const concurrent = await create([]); assert.equal(concurrent.statusCode, 409); assert.equal(concurrent.json().error, 'release_in_progress');
  publisher.runs.set(increment.id, successfulRun(increment.id)); await app.inject('/api/admin/releases');
  const snapshot = (await app.inject('/api/public/snapshot')).json(); assert.equal(snapshot.projects.length, 2);
  assert.deepEqual(snapshot.projects.find((project: {id:string}) => project.id === 'project-renamed-project').aliases, ['useful-tool']);
  const collision = await saveAndApprove(app, '102', 'useful-tool'); assert.equal((await create([{ repositoryId: '102', versionId: collision.id }])).statusCode, 409);
  const hidden = await app.inject({ method: 'POST', url: '/api/admin/projects/101/state', headers: adminHeaders, payload: { state: 'hidden' } });
  assert.equal(hidden.statusCode, 200, hidden.body); assert.match(hidden.json().message, /成功后/);
  assert.equal((await app.inject('/api/public/snapshot')).json().projects.length, 2);
  publisher.runs.set(hidden.json().release.id, successfulRun(hidden.json().release.id)); await app.inject('/api/admin/releases');
  const withdrawn = (await app.inject('/api/public/snapshot')).json(); assert.equal(withdrawn.projects.length, 1); assert.equal(withdrawn.projects[0].id, 'project-second-project');
  const audit = (await app.inject('/api/admin/audit')).json().entries;
  assert.ok(audit.some((entry: {action:string}) => entry.action === 'project.state_changed'));
  assert.ok(audit.some((entry: {action:string}) => entry.action === 'release.succeeded'));
});

const deployHeaders = () => ({ authorization: 'Bearer ' + config().deployToken });
const createRelease = (app: Awaited<ReturnType<typeof createApp>>, selections: { repositoryId: string; versionId: string }[] = []) => app.inject({ method: 'POST', url: '/api/admin/releases', headers: adminHeaders, payload: { selections } });
const downloadRelease = (app: Awaited<ReturnType<typeof createApp>>, id: string) => app.inject({ url: '/api/deploy/releases/' + id, headers: deployHeaders() });

test('deploy downloads allow only the active candidate and reject successful, failed, withdrawn and orphaned releases', async t => {
  const publisher = publisherFixture(); const store = new MemoryStore();
  const app = await createApp({ config: config(), store, github: readerFixture(), publisher, testAuth }); t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders }); const version = await saveAndApprove(app);
  const first = (await createRelease(app, [{ repositoryId: '101', versionId: version.id }])).json().release;
  assert.equal((await downloadRelease(app, first.id)).statusCode, 200);
  publisher.runs.set(first.id, successfulRun(first.id)); await app.inject('/api/admin/releases');
  assert.equal((await downloadRelease(app, first.id)).statusCode, 409);
  const failed = (await createRelease(app)).json().release; publisher.runs.set(failed.id, successfulRun(failed.id, 'failure')); await app.inject('/api/admin/releases');
  assert.equal((await downloadRelease(app, failed.id)).statusCode, 409);
  const hidden = (await app.inject({ method: 'POST', url: '/api/admin/projects/101/state', headers: adminHeaders, payload: { state: 'hidden' } })).json().release;
  const withdrawal = await downloadRelease(app, hidden.id); assert.equal(withdrawal.statusCode, 200); assert.deepEqual(withdrawal.json().projects, []);
  publisher.runs.set(hidden.id, successfulRun(hidden.id)); await app.inject('/api/admin/releases');
  assert.equal((await downloadRelease(app, hidden.id)).statusCode, 409); assert.equal((await downloadRelease(app, first.id)).statusCode, 409);
  const orphan = (await createRelease(app)).json().release; await store.transaction(state => { state.activeReleaseId = null; });
  assert.equal((await downloadRelease(app, orphan.id)).statusCode, 409);
});

for (const boundary of ['private', 'fork'] as const) test('incremental publication refreshes unselected repositories that become ' + boundary, async t => {
  const firstRepository = repositoryFixture(); const publisher = publisherFixture();
  const github = readerFixture([firstRepository, repositoryFixture({ id: '102', name: 'other', fullName: 'JourneyHua/other' })]);
  const app = await createApp({ config: config(), store: new MemoryStore(), github, publisher, testAuth }); t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  const first = await saveAndApprove(app); const second = await saveAndApprove(app, '102', 'second-project');
  const initial = (await createRelease(app, [{ repositoryId: '101', versionId: first.id }, { repositoryId: '102', versionId: second.id }])).json().release;
  publisher.runs.set(initial.id, successfulRun(initial.id)); await app.inject('/api/admin/releases');
  firstRepository[boundary] = true; const before = github.reads.length;
  const response = await createRelease(app, [{ repositoryId: '102', versionId: second.id }]); assert.equal(response.statusCode, 200, response.body);
  const candidate = await downloadRelease(app, response.json().release.id); assert.equal(candidate.statusCode, 200, candidate.body);
  assert.deepEqual(candidate.json().projects.map((project: { id: string }) => project.id), ['project-second-project']);
  assert.ok(!github.reads.slice(before).includes('tree:101'));
  assert.equal((await app.inject('/api/public/snapshot')).json().releaseId, initial.id);
});

for (const boundary of ['private', 'fork'] as const) test('a ' + boundary + ' change before download invalidates the frozen release and permits a clean replacement', async t => {
  const repository = repositoryFixture(); const publisher = publisherFixture(); const github = readerFixture([repository]);
  const app = await createApp({ config: config(), store: new MemoryStore(), github, publisher, testAuth }); t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders }); const version = await saveAndApprove(app);
  const queued = (await createRelease(app, [{ repositoryId: '101', versionId: version.id }])).json().release;
  repository[boundary] = true; const before = github.reads.length;
  const rejected = await downloadRelease(app, queued.id); assert.equal(rejected.statusCode, 409, rejected.body);
  assert.deepEqual((await app.inject('/api/public/snapshot')).json().projects, []); assert.equal(github.reads.length, before);
  publisher.runs.set(queued.id, successfulRun(queued.id));
  const history = (await app.inject('/api/admin/releases')).json().releases.find((release: { id: string }) => release.id === queued.id);
  assert.equal(history.status, 'failed'); assert.deepEqual(history.snapshot, queued.snapshot);
  const replacement = await createRelease(app); assert.equal(replacement.statusCode, 200, replacement.body); assert.notEqual(replacement.json().release.id, queued.id);
  assert.equal((await downloadRelease(app, replacement.json().release.id)).statusCode, 200);
  assert.ok((await app.inject('/api/admin/audit')).json().entries.some((entry: { action: string }) => entry.action === 'release.invalidated'));
});

test('source changes and later unapproved edits do not withdraw an already approved published immutable version', async t => {
  const repository = repositoryFixture(); const publisher = publisherFixture(); const github = readerFixture([repository]);
  const app = await createApp({ config: config(), store: new MemoryStore(), github, publisher, testAuth }); t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders }); const version = await saveAndApprove(app);
  const initial = (await createRelease(app, [{ repositoryId: '101', versionId: version.id }])).json().release;
  publisher.runs.set(initial.id, successfulRun(initial.id)); await app.inject('/api/admin/releases');
  github.references.set('101', [{ path: 'README.md', sha: 'd'.repeat(40), size: 5 }]);
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  const next = (await createRelease(app)).json().release; const candidate = await downloadRelease(app, next.id);
  assert.equal(candidate.statusCode, 200, candidate.body); assert.equal(candidate.json().projects[0].slug, 'useful-tool');
  assert.deepEqual(candidate.json().projects, initial.snapshot.projects);
});

test('a repository that becomes a fork cannot return sources, submit versions or dispatch a release', async t => {
  const sourceRepository = repositoryFixture(); const github = readerFixture([sourceRepository]); const publisher = publisherFixture();
  const app = await createApp({ config: config(), store: new MemoryStore(), github, publisher, testAuth }); t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders }); const version = await saveAndApprove(app);
  github.references.set('101', [{ path: 'README.md', sha: 'c'.repeat(40), size: 5 }]); await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  const headers = { authorization: 'Bearer ' + config().agentToken }; const task = (await app.inject({ url: '/api/agent/tasks', headers })).json().tasks[0];
  assert.equal((await app.inject({ method: 'POST', url: '/api/agent/tasks/' + task.id + '/claim', headers })).statusCode, 200);
  sourceRepository.fork = true; const before = github.reads.length;
  assert.equal((await app.inject({ url: '/api/agent/tasks/' + task.id + '/sources', headers })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/api/agent/drafts', headers, payload: { repositoryId: '101', sourceHash: task.sourceHash, content: contentFixture(), evidence: [], risks: [] } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/projects/101/approve', headers: adminHeaders, payload: { versionId: version.id, privateConsent: false } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/releases', headers: adminHeaders, payload: { selections: [{ repositoryId: '101', versionId: version.id }] } })).statusCode, 403);
  assert.equal(github.reads.length, before); assert.deepEqual(publisher.dispatched, []);
});
