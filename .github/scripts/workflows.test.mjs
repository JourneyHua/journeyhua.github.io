import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { backendOrigin, boundedJson, releaseId, requireSecret } from './backend-request.mjs';

const root = resolve(import.meta.dirname, '../..');

test('deploy request boundaries reject credential URLs, redirects origins, malformed IDs and short secrets', () => {
  assert.equal(backendOrigin('https://api.example.test'), 'https://api.example.test');
  for (const value of [undefined, 'http://api.example.test', 'https://u:p@api.example.test', 'https://api.example.test/path', 'https://api.example.test?x=y']) assert.throws(() => backendOrigin(value));
  assert.equal(releaseId('release_123-abc'), 'release_123-abc');
  for (const value of ['', '../admin', 'token=abc', 'x\nY']) assert.throws(() => releaseId(value));
  assert.throws(() => requireSecret('DEPLOY_TOKEN', 'short'), /DEPLOY_TOKEN/);
});

test('unconfigured workflows fail clearly without printing secret values', () => {
  const secret = 'test-fixture-not-a-real-token';
  for (const script of ['readiness.mjs', 'reconcile.mjs', 'sync.mjs']) {
    const result = spawnSync(process.execPath, [join(root, '.github/scripts', script)], { cwd: root, env: { PATH: process.env.PATH, RELEASE_ID: 'test-release', BACKEND_URL: 'https://api.example.test', DEPLOY_TOKEN: secret, SCHEDULER_TOKEN: secret }, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret));
    assert.match(result.stderr, /未配置或格式无效/);
  }
});

test('initial no-release readiness does not require credentials', () => {
  const result = spawnSync(process.execPath, [join(root, '.github/scripts/readiness.mjs')], { cwd: root, env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /空站/);
});

test('initial snapshot is validated, empty and written only under the explicit runner temp directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'portfolio-publish-'));
  try {
    const envPath = join(dir, 'env'); await writeFile(envPath, '');
    const result = spawnSync(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), join(root, '.github/scripts/fetch-snapshot.ts')], { cwd: root, env: { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_ENV: envPath }, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const snapshot = JSON.parse(await readFile(join(dir, 'portfolio-approved-snapshot.json'), 'utf8'));
    assert.equal(snapshot.releaseId, 'initial');
    assert.equal(snapshot.schemaVersion, 1);
    assert.deepEqual(snapshot.projects, []);
    assert.match(await readFile(envPath, 'utf8'), /^PUBLISH_SNAPSHOT_PATH=/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('snapshot download size is bounded before JSON parsing', async () => {
  await assert.rejects(boundedJson(new Response('{}', { headers: { 'Content-Length': '9000000' } })), /限制/);
});

test('publish workflow contains no token input and always reconciles without cancellation', async () => {
  const workflow = await readFile(join(root, '.github/workflows/publish.yml'), 'utf8');
  const inputs = workflow.split('inputs:')[1]?.split('permissions:')[0];
  assert.ok(inputs); assert.match(inputs, /release_id:/); assert.doesNotMatch(inputs, /(?:deploy_)?token\s*:/i);
  assert.match(workflow, /run-name: publish:/);
  assert.match(workflow, /group: pages-publish/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /always\(\) && inputs.release_id != ''/);
  assert.match(workflow, /secrets\.DEPLOY_TOKEN/);
});

test('only the reconcile notification is non-fatal; snapshot, build and Pages failures stay fatal', async () => {
  const workflow = await readFile(join(root, '.github/workflows/publish.yml'), 'utf8');
  const steps = workflow.split(/(?=^      - )/m).filter(part => part.startsWith('      - '));
  const callbacks = steps.filter(step => /^        run: node \.github\/scripts\/reconcile\.mjs$/m.test(step));
  assert.equal(callbacks.length, 1, 'Expected one reconcile notification step');
  const callback = callbacks[0];
  assert.match(callback, /^        if:.*always\(\).*inputs\.release_id != ''/m);
  assert.match(callback, /^        continue-on-error: true$/m, 'Notification errors must not turn a successful Pages run into failure');
  assert.deepEqual([...workflow.matchAll(/^\s*continue-on-error:.*$/gm)].map(match => match[0].trim()), ['continue-on-error: true'], 'Only the notification step may ignore failure; job-level or other step exceptions are forbidden');
  for (const command of ['pnpm exec tsx .github/scripts/fetch-snapshot.ts', 'pnpm --filter @portfolio/frontend build', 'actions/upload-pages-artifact@v3', 'actions/deploy-pages@v4']) {
    const step = steps.find(candidate => candidate.includes(command));
    assert.ok(step, `Required publishing step is missing: ${command}`);
    assert.doesNotMatch(step, /continue-on-error:|\|\|\s*true|set \+e|exit 0/, `Real publishing failures must remain fatal: ${command}`);
  }
  assert.doesNotMatch(callback, /\|\|\s*true|set \+e|exit 0/, 'Keep the failed notification visible in Actions rather than hiding its exit status');
});

test('deployment guide draft example passes the exact shared submission schema', () => {
  const code = [
    "import { readFileSync } from 'node:fs';",
    "import { DraftSubmissionSchema } from './packages/shared/src/index.ts';",
    "const guide = readFileSync('docs/deployment.md', 'utf8');",
    "const fence = String.fromCharCode(96).repeat(3);",
    "const newline = String.fromCharCode(10);",
    "const example = guide.split(fence + 'json' + newline)[1]?.split(newline + fence)[0];",
    "if (!example) throw new Error('missing documented draft');",
    "DraftSubmissionSchema.parse(JSON.parse(example));",
  ].join('\n');
  const result = spawnSync(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), '-e', code], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || 'Documented draft must validate against shared schema');
});
