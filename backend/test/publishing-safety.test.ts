import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { MemoryStore } from '../src/store.js';
import { HttpError } from '../src/errors.js';
import type { Repository } from '@portfolio/shared';
import type { WorkflowRun, Publisher } from '../src/github.js';
import type { StoredRelease } from '../src/state.js';

const config = () => readConfig({ NODE_ENV: 'test', MEMORY_STORE: 'true', PUBLIC_API_URL: 'http://localhost:3000',
  SESSION_SECRET: 'test-session-secret-with-at-least-32-characters',
  AGENT_TOKEN: 'agent-capability-token-32-characters-long',
  SCHEDULER_TOKEN: 'scheduler-capability-token-32-characters-long',
  DEPLOY_TOKEN: 'deploy-capability-token-32-characters-long' });
const adminHeaders = { origin: 'http://localhost:3000', 'x-csrf-token': 'test-csrf' };
const deployHeaders = () => ({ authorization: 'Bearer ' + config().deployToken });
const testAuth = () => ({ login: 'JourneyHua', csrfToken: 'test-csrf', expiresAt: Date.now() + 60_000 });
const repositoryFixture = (overrides: Partial<Repository> = {}): Repository => ({
  id: '101', owner: 'JourneyHua', name: 'tool', fullName: 'JourneyHua/tool', private: false, fork: false,
  description: 'A useful tool', url: 'https://github.com/JourneyHua/tool', defaultBranch: 'master',
  updatedAt: '2026-12-02T00:00:00.000Z', sourceHash: '', analysisEnabled: true, extraAllowedPaths: [], ...overrides,
});
const readerFixture = (repositories: Repository[]) => {
  const reads: string[] = [];
  return { reads,
    async listRepositories() { return repositories; },
    async getRepository(repository: Repository) { return repositories.find(row => row.id === repository.id) || repository; },
    async listReferences(repository: Repository) { reads.push('tree:' + repository.id); return [{ path: 'README.md', sha: 'a'.repeat(40), size: 5 }]; },
    async readBlob(repository: Repository, reference: { path: string }) { reads.push(repository.id + ':' + reference.path); return 'hello'; },
  };
};
const publisherFixture = (dispatchError?: Error) => {
  const dispatched: string[] = []; const runs = new Map<string, WorkflowRun>();
  const publisher: Publisher = { async dispatch(id) { dispatched.push(id); if (dispatchError) throw dispatchError; }, async findRun(release: StoredRelease) { return runs.get(release.id) || null; } };
  return { publisher, dispatched, runs };
};
const successfulRun = (id: string): WorkflowRun => ({ id: 700, displayTitle: 'publish:' + id, status: 'completed', conclusion: 'success',
  url: 'https://github.com/JourneyHua/journeyhua.github.io/actions/runs/700', event: 'workflow_dispatch', branch: 'master',
  workflowPath: '.github/workflows/publish.yml', createdAt: new Date().toISOString() });
const contentFixture = () => ({ title: 'Useful tool', slug: 'useful-tool', summary: 'Makes work easier', problem: 'Repeated manual work',
  capabilities: ['Tracks progress'], techStack: ['TypeScript'], category: '工具', status: 'active' as const, links: [], featured: false, order: 0 });
const saveAndApprove = async (app: Awaited<ReturnType<typeof createApp>>) => {
  const row = (await app.inject('/api/admin/projects')).json().projects[0];
  const saved = await app.inject({ method: 'POST', url: '/api/admin/projects/101/drafts', headers: adminHeaders,
    payload: { repositoryId: '101', sourceHash: row.repository.sourceHash, content: contentFixture(), evidence: [], risks: [] } });
  assert.equal(saved.statusCode, 200, saved.body);
  const approved = await app.inject({ method: 'POST', url: '/api/admin/projects/101/approve', headers: adminHeaders,
    payload: { versionId: saved.json().version.id, privateConsent: false } });
  assert.equal(approved.statusCode, 200, approved.body); return saved.json().version;
};
const createRelease = (app: Awaited<ReturnType<typeof createApp>>, selections: { repositoryId: string; versionId: string }[] = []) => app.inject({
  method: 'POST', url: '/api/admin/releases', headers: adminHeaders, payload: { selections },
});
const releaseHistory = async (app: Awaited<ReturnType<typeof createApp>>, id: string) =>
  (await app.inject({ method: 'GET', url: '/api/admin/releases', headers: adminHeaders })).json().releases.find((release: { id: string }) => release.id === id);

const setupPublishedProject = async () => {
  const repository = repositoryFixture(); const publisher = publisherFixture(); const github = readerFixture([repository]); const store = new MemoryStore();
  const app = await createApp({ config: config(), store, github, publisher: publisher.publisher, testAuth });
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  const version = await saveAndApprove(app);
  const first = (await createRelease(app, [{ repositoryId: '101', versionId: version.id }])).json().release;
  publisher.runs.set(first.id, successfulRun(first.id));
  await app.inject({ method: 'GET', url: '/api/admin/releases', headers: adminHeaders });
  const baseline = (await app.inject('/api/public/snapshot')).json();
  return { app, repository, publisher, github, store, baseline };
};

test('predeploy validation rejects private or fork changes after download and keeps the last successful snapshot', async t => {
  for (const boundary of ['private', 'fork'] as const) {
    const context = await setupPublishedProject(); t.after(() => context.app.close());
    const candidate = (await createRelease(context.app)).json().release;
    const downloaded = await context.app.inject({ url: '/api/deploy/releases/' + candidate.id, headers: deployHeaders() });
    assert.equal(downloaded.statusCode, 200, downloaded.body);
    const snapshotHash = downloaded.headers['x-release-snapshot-hash'];
    assert.ok(typeof snapshotHash === 'string');
    assert.match(snapshotHash, /^[a-f0-9]{64}$/);
    const sourceReads = context.github.reads.length;
    context.repository[boundary] = true;
    const validation = await context.app.inject({ method: 'POST', url: '/api/deploy/releases/' + candidate.id + '/validate',
      headers: deployHeaders(), payload: { snapshotHash } });
    assert.equal(validation.statusCode, 409, validation.body);
    assert.equal((await context.app.inject('/api/public/snapshot')).json().releaseId, context.baseline.releaseId);
    assert.deepEqual((await context.app.inject('/api/public/snapshot')).json(), context.baseline);
    assert.equal(context.github.reads.length, sourceReads);
    assert.equal((await releaseHistory(context.app, candidate.id)).status, 'failed');
  }
});

test('successful workflow reconciliation rechecks eligibility before activating its snapshot', async t => {
  const context = await setupPublishedProject(); t.after(() => context.app.close());
  const candidate = (await createRelease(context.app)).json().release;
  const downloaded = await context.app.inject({ url: '/api/deploy/releases/' + candidate.id, headers: deployHeaders() });
  assert.equal(downloaded.statusCode, 200, downloaded.body);
  const snapshotHash = downloaded.headers['x-release-snapshot-hash'];
  const valid = await context.app.inject({ method: 'POST', url: '/api/deploy/releases/' + candidate.id + '/validate',
    headers: deployHeaders(), payload: { snapshotHash } });
  assert.equal(valid.statusCode, 200, valid.body);
  context.repository.private = true;
  context.publisher.runs.set(candidate.id, successfulRun(candidate.id));
  await context.app.inject({ method: 'GET', url: '/api/admin/releases', headers: adminHeaders });
  assert.deepEqual((await context.app.inject('/api/public/snapshot')).json(), context.baseline);
  assert.equal((await releaseHistory(context.app, candidate.id)).status, 'failed');
});

test('a newly added project that becomes private or a fork after validation triggers durable Pages recovery', async t => {
  for (const boundary of ['private', 'fork'] as const) {
  const repository = repositoryFixture(); const publisher = publisherFixture(); const store = new MemoryStore();
  const github = readerFixture([repository]);
  const app = await createApp({ config: config(), store, github, publisher: publisher.publisher, testAuth });
  t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  const baseline = (await app.inject('/api/public/snapshot')).json();
  const version = await saveAndApprove(app);
  const candidate = (await createRelease(app, [{ repositoryId: '101', versionId: version.id }])).json().release;
  const downloaded = await app.inject({ url: '/api/deploy/releases/' + candidate.id, headers: deployHeaders() });
  const valid = await app.inject({ method: 'POST', url: '/api/deploy/releases/' + candidate.id + '/validate',
    headers: deployHeaders(), payload: { snapshotHash: downloaded.headers['x-release-snapshot-hash'] } });
  assert.equal(valid.statusCode, 200, valid.body);
  repository[boundary] = true; publisher.runs.set(candidate.id, successfulRun(candidate.id));
  const reconciled = await app.inject({ method: 'POST', url: '/api/deploy/releases/' + candidate.id + '/reconcile', headers: deployHeaders() });
  assert.equal(reconciled.statusCode, 200, reconciled.body);
  assert.equal(reconciled.json().release.status, 'failed');
  assert.deepEqual((await app.inject('/api/public/snapshot')).json(), baseline);
  assert.equal(publisher.dispatched.length, 2, 'Pages needs a replacement even though the last successful snapshot never contained the project');
  const repairId = publisher.dispatched[1]!;
  const repair = await app.inject({ url: '/api/deploy/releases/' + repairId, headers: deployHeaders() });
  assert.equal(repair.statusCode, 200, repair.body); assert.deepEqual(repair.json().projects, []);
  publisher.runs.set(repairId, { ...successfulRun(repairId), conclusion: 'failure' });
  await app.inject({ method: 'POST', url: '/api/deploy/releases/' + repairId + '/reconcile', headers: deployHeaders() });
  assert.equal(publisher.dispatched.length, 3, 'failed repair must retain recovery intent');
  const retryId = publisher.dispatched[2]!;
  await app.inject({ method: 'POST', url: '/api/deploy/releases/' + repairId + '/reconcile', headers: deployHeaders() });
  assert.equal(publisher.dispatched.length, 3, 'repeated callback must not dispatch the active repair twice');
  publisher.runs.set(retryId, successfulRun(retryId));
  const synced = await app.inject({ method: 'POST', url: '/api/admin/sync', headers: adminHeaders });
  assert.equal(synced.statusCode, 200, synced.body);
  assert.equal((await app.inject('/api/public/snapshot')).json().releaseId, retryId);
  const restarted = await createApp({ config: config(), store: new MemoryStore(await store.read(state => state)), github, publisher: publisher.publisher, testAuth });
  t.after(() => restarted.close());
  await restarted.inject({ method: 'GET', url: '/api/admin/releases', headers: adminHeaders });
  assert.equal(publisher.dispatched.length, 3, 'successful safe deployment must clear persisted recovery intent');
  }
});

test('unknown recovery dispatch survives restart without duplication and retries after expiry', async t => {
  const context = await setupPublishedProject(); t.after(() => context.app.close());
  const candidate = (await createRelease(context.app)).json().release;
  const dispatch = context.publisher.publisher.dispatch;
  context.publisher.publisher.dispatch = async id => { await dispatch(id); throw new HttpError(502, 'github_unavailable', 'Unknown dispatch outcome'); };
  context.repository.private = true; context.publisher.runs.set(candidate.id, successfulRun(candidate.id));
  await context.app.inject({ method: 'POST', url: '/api/deploy/releases/' + candidate.id + '/reconcile', headers: deployHeaders() });
  const recoveryId = context.publisher.dispatched.at(-1)!;
  assert.notEqual(recoveryId, candidate.id);
  assert.equal(context.publisher.dispatched.length, 3);
  const store = new MemoryStore(await context.store.read(state => state));
  const restarted = await createApp({ config: config(), store, github: context.github, publisher: context.publisher.publisher, testAuth });
  t.after(() => restarted.close());
  await restarted.inject({ method: 'GET', url: '/api/admin/releases', headers: adminHeaders });
  assert.equal(context.publisher.dispatched.length, 3);
  await store.transaction(state => { state.releases[recoveryId]!.dispatchedAt = new Date(Date.now() - 31 * 60_000).toISOString(); });
  await restarted.inject({ method: 'GET', url: '/api/admin/releases', headers: adminHeaders });
  assert.equal(context.publisher.dispatched.length, 4);
  const retryId = context.publisher.dispatched.at(-1)!;
  context.publisher.runs.set(retryId, successfulRun(retryId));
  await restarted.inject({ method: 'GET', url: '/api/admin/releases', headers: adminHeaders });
  assert.equal((await restarted.inject('/api/public/snapshot')).json().releaseId, retryId);
  assert.equal((await store.read(state => state.pagesRecoveryRequired)), undefined);
});

test('a failed build keeps the successful snapshot without dispatching a repair', async t => {
  const context = await setupPublishedProject(); t.after(() => context.app.close());
  const candidate = (await createRelease(context.app)).json().release;
  context.publisher.runs.set(candidate.id, { ...successfulRun(candidate.id), conclusion: 'failure' });
  await context.app.inject({ method: 'POST', url: '/api/deploy/releases/' + candidate.id + '/reconcile', headers: deployHeaders() });
  assert.deepEqual((await context.app.inject('/api/public/snapshot')).json(), context.baseline);
  assert.equal(context.publisher.dispatched.length, 2);
});

test('unknown dispatch without a workflow run expires once after 30 minutes and rejects late runs', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const publisher = publisherFixture(new HttpError(502, 'github_unavailable', 'Dispatch outcome is unknown'));
  const app = await createApp({ config: config(), store: new MemoryStore(), github: readerFixture([repositoryFixture()]), publisher: publisher.publisher, testAuth });
  t.after(() => app.close());
  const baseline = (await app.inject('/api/public/snapshot')).json();
  const queued = (await createRelease(app)).json().release;
  assert.match(queued.error, /outcome is unknown/);
  const downloaded = await app.inject({ url: '/api/deploy/releases/' + queued.id, headers: deployHeaders() });
  const snapshotHash = downloaded.headers['x-release-snapshot-hash'];
  t.mock.timers.tick(29 * 60_000);
  assert.equal((await releaseHistory(app, queued.id)).status, 'building');
  t.mock.timers.tick(60_000);
  assert.equal((await releaseHistory(app, queued.id)).status, 'failed');
  assert.deepEqual(publisher.dispatched, [queued.id]);
  const replacement = await createRelease(app);
  assert.equal(replacement.statusCode, 200, replacement.body);
  publisher.runs.set(queued.id, successfulRun(queued.id));
  const reconcile = await app.inject({ method: 'POST', url: '/api/deploy/releases/' + queued.id + '/reconcile', headers: deployHeaders() });
  assert.equal(reconcile.json().release.status, 'failed');
  for (const method of ['GET', 'POST'] as const) {
    const stale = await app.inject({ method, url: '/api/deploy/releases/' + queued.id + (method === 'POST' ? '/validate' : ''),
      headers: deployHeaders(), ...(method === 'POST' ? { payload: { snapshotHash } } : {}) });
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(stale.json().error, 'release_not_active');
  }
  assert.deepEqual((await app.inject('/api/public/snapshot')).json(), baseline);
  assert.equal(publisher.dispatched.length, 2);
  const audit = (await app.inject({ method: 'GET', url: '/api/admin/audit', headers: adminHeaders })).json().entries;
  assert.equal(audit.filter((entry: { action: string }) => entry.action === 'release.dispatch_expired').length, 1);
  assert.ok(audit.some((entry: { action: string }) => entry.action === 'release.dispatch_unknown'));
});


test('predeploy validation requires deploy capability and the exact downloaded snapshot hash', async t => {
  const context = await setupPublishedProject(); t.after(() => context.app.close());
  const candidate = (await createRelease(context.app)).json().release;
  const path = '/api/deploy/releases/' + candidate.id + '/validate';
  const downloaded = await context.app.inject({ url: '/api/deploy/releases/' + candidate.id, headers: deployHeaders() });
  const snapshotHash = downloaded.headers['x-release-snapshot-hash'];
  const unauthorized = await context.app.inject({ method: 'POST', url: path, payload: { snapshotHash } });
  assert.equal(unauthorized.statusCode, 401, unauthorized.body);
  for (const payload of [{ snapshotHash: 'invalid' }, { snapshotHash, extra: true }]) {
    const invalid = await context.app.inject({ method: 'POST', url: path, headers: deployHeaders(), payload });
    assert.equal(invalid.statusCode, 400, invalid.body);
  }
  const mismatch = await context.app.inject({ method: 'POST', url: path, headers: deployHeaders(), payload: { snapshotHash: '0'.repeat(64) } });
  assert.equal(mismatch.statusCode, 409, mismatch.body);
  assert.equal(mismatch.json().error, 'release_snapshot_mismatch');
  const valid = await context.app.inject({ method: 'POST', url: path, headers: deployHeaders(), payload: { snapshotHash } });
  assert.equal(valid.statusCode, 200, valid.body);
  assert.deepEqual(valid.json(), { valid: true, snapshotHash });
  assert.deepEqual((await context.app.inject('/api/public/snapshot')).json(), context.baseline);
});

test('an observed workflow keeps its slot until cancellation and cannot activate after cancellation', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const context = await setupPublishedProject(); t.after(() => context.app.close());
  const candidate = (await createRelease(context.app)).json().release;
  const run = { ...successfulRun(candidate.id), status: 'in_progress', conclusion: null };
  context.publisher.runs.set(candidate.id, run);
  assert.equal((await releaseHistory(context.app, candidate.id)).status, 'building');
  context.publisher.runs.delete(candidate.id);
  t.mock.timers.tick(40 * 60_000);
  assert.equal((await releaseHistory(context.app, candidate.id)).status, 'building');
  const blocked = await createRelease(context.app);
  assert.equal(blocked.statusCode, 409, blocked.body);
  assert.equal(blocked.json().error, 'release_in_progress');
  context.publisher.runs.set(candidate.id, { ...run, status: 'completed', conclusion: 'cancelled' });
  assert.equal((await releaseHistory(context.app, candidate.id)).status, 'failed');
  context.publisher.runs.set(candidate.id, { ...run, status: 'completed', conclusion: 'success' });
  await releaseHistory(context.app, candidate.id);
  assert.deepEqual((await context.app.inject('/api/public/snapshot')).json(), context.baseline);
  const replacement = await createRelease(context.app);
  assert.equal(replacement.statusCode, 200, replacement.body);
});
