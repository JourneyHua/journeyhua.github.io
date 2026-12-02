import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { PostgresStore } from '../src/store.js';

// A dedicated test database is optional; each run owns only a fresh random schema.
test('PostgreSQL migration is idempotent and administrator versions survive app restart', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const databaseUrl = process.env.TEST_DATABASE_URL!; const schema = 'portfolio_test_' + randomUUID().replaceAll('-', '');
  const bootstrap = new pg.Pool({ connectionString: databaseUrl }); await bootstrap.query('CREATE SCHEMA ' + schema);
  t.after(async () => { await bootstrap.query('DROP SCHEMA ' + schema + ' CASCADE'); await bootstrap.end(); });
  const scoped = new URL(databaseUrl); scoped.searchParams.set('options', '-c search_path=' + schema);
  const migration = fileURLToPath(new URL('../src/migrate.ts', import.meta.url));
  const env = { ...process.env, NODE_ENV: 'test', DATABASE_URL: scoped.toString() };
  await promisify(execFile)(process.execPath, ['--import', 'tsx', migration], { env });
  await promisify(execFile)(process.execPath, ['--import', 'tsx', migration], { env });
  const config = readConfig(env); const testAuth = () => ({ login: 'JourneyHua', csrfToken: 'test-csrf', expiresAt: Date.now() + 60_000 });
  const repository = { id: '101', owner: 'JourneyHua', name: 'tool', fullName: 'JourneyHua/tool', private: false, fork: false, description: '', url: 'https://github.com/JourneyHua/tool', defaultBranch: 'master', updatedAt: new Date().toISOString(), sourceHash: '', analysisEnabled: true, extraAllowedPaths: [] };
  const github = { async listRepositories() { return [repository]; }, async getRepository() { return repository; }, async listReferences() { return []; }, async readBlob() { return ''; } };
  const first = await createApp({ config, store: new PostgresStore(scoped.toString()), github, testAuth });
  const headers = { origin: config.origin, 'x-csrf-token': 'test-csrf' };
  assert.equal((await first.inject({ method: 'POST', url: '/api/admin/sync', headers })).statusCode, 200);
  const repo = (await first.inject('/api/admin/projects')).json().projects[0].repository;
  const created = await first.inject({ method: 'POST', url: '/api/admin/projects/101/drafts', headers, payload: { repositoryId: '101', sourceHash: repo.sourceHash, content: { title: '持久化验证', slug: 'persistent-project', summary: '测试重启', problem: '保留审核记录', capabilities: [], techStack: [], category: '工具', status: 'active', links: [], featured: false, order: 0 }, evidence: [], risks: [] } });
  assert.equal(created.statusCode, 200, created.body); await first.close();
  const reopened = await createApp({ config, store: new PostgresStore(scoped.toString()), github, testAuth }); t.after(() => reopened.close());
  const projects = (await reopened.inject('/api/admin/projects')).json().projects; assert.equal(projects[0].project.versions[0].id, created.json().version.id);
  assert.ok((await reopened.inject('/api/admin/audit')).json().entries.some((entry: {action:string}) => entry.action === 'draft.created'));
});
