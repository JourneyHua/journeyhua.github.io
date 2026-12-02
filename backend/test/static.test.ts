import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { MemoryStore } from '../src/store.js';

test('frontend build directory resolves to root/frontend/dist and serves admin plus Astro assets on the API origin', async t => {
  const config = readConfig({ NODE_ENV: 'test', MEMORY_STORE: 'true' });
  assert.equal(config.frontendDist, fileURLToPath(new URL('../../frontend/dist', import.meta.url)));
  const directory = await mkdtemp(fileURLToPath(new URL('./.static-', import.meta.url)));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'admin')); await mkdir(join(directory, '_astro'));
  await writeFile(join(directory, 'admin/index.html'), '<!doctype html><title>管理</title><p>管理员入口</p>');
  await writeFile(join(directory, '_astro/admin.js'), 'window.portfolioAdminReady=true;');
  const app = await createApp({ config: { ...config, frontendDist: directory }, store: new MemoryStore() }); t.after(() => app.close());
  const page = await app.inject('/admin/'); assert.equal(page.statusCode, 200); assert.match(page.body, /管理员入口/); assert.equal(page.headers['x-frame-options'], 'DENY');
  const asset = await app.inject('/_astro/admin.js'); assert.equal(asset.statusCode, 200); assert.match(asset.body, /portfolioAdminReady/);
  assert.equal((await app.inject('/api/admin/session')).statusCode, 401);
  assert.equal((await app.inject('/api/public/snapshot')).statusCode, 200);
});
