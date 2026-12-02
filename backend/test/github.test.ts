import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { GitHubAppReader, GitHubPublisher } from '../src/github.js';
import { readConfig } from '../src/config.js';
import type { StoredRelease } from '../src/state.js';
import { emptySnapshot } from '@portfolio/shared';
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const config = () => readConfig({ NODE_ENV: 'test', MEMORY_STORE: 'true', GITHUB_APP_ID: '123', GITHUB_APP_INSTALLATION_ID: '456', GITHUB_APP_PRIVATE_KEY: key,
  PUBLISHER_APP_ID: '789', PUBLISHER_APP_INSTALLATION_ID: '987', PUBLISHER_APP_PRIVATE_KEY: key });
const repo = (id: number) => ({ id, name: 'project-' + id, full_name: 'JourneyHua/project-' + id, owner: { login: 'JourneyHua' }, private: false, fork: id === 3, description: null, html_url: 'https://github.com/JourneyHua/project-' + id, default_branch: 'master', updated_at: new Date().toISOString() });

test('reader App paginates selected repositories with read-only permissions and refuses any fork file request', async t => {
  const calls: {url:string;init:RequestInit}[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = String(input); calls.push({ url, init }); assert.equal(init.redirect, 'error');
    if (url.endsWith('/access_tokens')) return Response.json({ token: 'synthetic-reader-install-token', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    if (new URL(url).searchParams.get('page') === '1') return Response.json({ repositories: Array.from({ length: 100 }, (_, i) => repo(i + 1)) });
    if (new URL(url).searchParams.get('page') === '2') return Response.json({ repositories: [repo(101)] });
    throw new Error('Unexpected GitHub request');
  });
  const reader = new GitHubAppReader(config()); const repositories = await reader.listRepositories(); assert.equal(repositories.length, 101);
  const permissions = JSON.parse(String(calls[0]!.init.body)).permissions; assert.deepEqual(permissions, { contents: 'read', metadata: 'read' });
  assert.equal(calls.filter(call => call.url.includes('/installation/repositories')).length, 2);
  const fork = repositories.find(repository => repository.fork)!; const before = calls.length;
  await assert.rejects(reader.listReferences(fork), /Fork repositories/);
  await assert.rejects(reader.readBlob(fork, { path: 'README.md', sha: 'a'.repeat(40), size: 1 }), /Fork repositories/);
  assert.equal(calls.length, before);
});

test('publisher token is restricted to homepage Actions and dispatch inputs contain only release_id', async t => {
  const calls: {url:string;init:RequestInit}[] = []; const releaseId = 'synthetic-release-id';
  const good = { id: 99, display_title: 'publish:' + releaseId, status: 'completed', conclusion: 'success', html_url: 'https://github.com/JourneyHua/journeyhua.github.io/actions/runs/99', event: 'workflow_dispatch', head_branch: 'master', path: '.github/workflows/publish.yml', created_at: new Date().toISOString() };
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const url = String(input); calls.push({ url, init });
    if (url.endsWith('/access_tokens')) return Response.json({ token: 'synthetic-publisher-install-token', expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    if (url.endsWith('/dispatches')) return new Response(null, { status: 204 });
    if (url.includes('/runs?')) return Response.json({ workflow_runs: [{ ...good, id: 100, display_title: 'publish:unrelated' }, { ...good, id: 101, head_branch: 'other' }, good] });
    throw new Error('Unexpected GitHub request');
  });
  const publisher = new GitHubPublisher(config()); await publisher.dispatch(releaseId);
  const minted = JSON.parse(String(calls[0]!.init.body)); assert.deepEqual(minted.permissions, { actions: 'write', metadata: 'read' }); assert.deepEqual(minted.repositories, ['journeyhua.github.io']);
  const dispatch = calls.find(call => call.url.endsWith('/dispatches'))!; assert.deepEqual(JSON.parse(String(dispatch.init.body)), { ref: 'master', inputs: { release_id: releaseId } });
  const release: StoredRelease = { id: releaseId, status: 'building', createdAt: new Date().toISOString(), snapshot: emptySnapshot(), selections: [], versions: {} };
  assert.equal((await publisher.findRun(release))?.id, 99);
  assert.ok(calls.every(call => call.url.startsWith('https://api.github.com/')));
});
