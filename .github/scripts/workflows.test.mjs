import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { backendOrigin, boundedJson, releaseId, requireSecret } from './backend-request.mjs';

const root = resolve(import.meta.dirname, '../..');

const frozenSnapshot = {
  projects: [],
  profile: { githubUrl: 'https://github.com/example', introduction: '经审核的介绍', title: '项目集', name: '示例' },
  publishedAt: '2026-12-02T00:00:00.000Z', releaseId: 'release-safety', schemaVersion: 1,
};
const frozenHash = 'ed9ac0a01430d3bffcb12c743a13200283833f69fb7e63f71a1824e51fb8cd57';

async function withPublishRunner(callback) {
  const dir = await mkdtemp(join(tmpdir(), 'portfolio-candidate-'));
  try {
    const envPath = join(dir, 'env');
    const requestsPath = join(dir, 'requests.jsonl');
    const preloadPath = join(dir, 'backend-fixture.mjs');
    const snapshotPath = join(dir, 'portfolio-approved-snapshot.json');
    await writeFile(envPath, '');
    await writeFile(requestsPath, '');
    await writeFile(preloadPath, [
      "import { appendFile } from 'node:fs/promises';",
      'globalThis.fetch = async (url, init) => {',
      '  await appendFile(process.env.FIXTURE_REQUESTS, JSON.stringify({url: String(url), method: init?.method, headers: init?.headers, body: init?.body, redirect: init?.redirect}) + String.fromCharCode(10));',
      '  return new Response(process.env.FIXTURE_BODY, {status: Number(process.env.FIXTURE_STATUS), headers: JSON.parse(process.env.FIXTURE_HEADERS)});',
      '};',
    ].join('\n'));
    const run = (body, { args = [], headers = {}, status = 200, env = {} } = {}) => spawnSync(process.execPath, [
      '--import', 'tsx', '--import', pathToFileURL(preloadPath).href, join(root, '.github/scripts/fetch-snapshot.ts'), ...args,
    ], { cwd: root, encoding: 'utf8', env: {
      PATH: process.env.PATH, RELEASE_ID: 'release-safety', BACKEND_URL: 'https://api.example.test',
      DEPLOY_TOKEN: 'fixture-only-not-a-real-deploy-token', RUNNER_TEMP: dir, GITHUB_ENV: envPath,
      FIXTURE_REQUESTS: requestsPath, FIXTURE_BODY: JSON.stringify(body), FIXTURE_HEADERS: JSON.stringify(headers), FIXTURE_STATUS: String(status),
      ...env,
    } });
    const requests = async () => (await readFile(requestsPath, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    await callback({ run, requests, envPath, snapshotPath });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

test('approved download preserves the frozen snapshot and revalidates that exact candidate before deployment', async () => {
  await withPublishRunner(async ({ run, requests, envPath, snapshotPath }) => {
    const downloaded = run(frozenSnapshot, { headers: { 'X-Release-Snapshot-Hash': frozenHash } });
    assert.equal(downloaded.status, 0, downloaded.stderr);
    const original = JSON.stringify(frozenSnapshot);
    assert.equal(await readFile(snapshotPath, 'utf8'), original, 'Schema validation must preserve frozen object serialization');
    const runnerEnv = await readFile(envPath, 'utf8');
    assert.ok(runnerEnv.includes('PUBLISH_SNAPSHOT_PATH=' + snapshotPath + '\n'));
    assert.ok(runnerEnv.includes('PUBLISH_SNAPSHOT_HASH=' + frozenHash + '\n'));
    const validated = run({ valid: true, snapshotHash: frozenHash }, { args: ['--validate'], env: { PUBLISH_SNAPSHOT_PATH: snapshotPath, PUBLISH_SNAPSHOT_HASH: frozenHash } });
    assert.equal(validated.status, 0, validated.stderr);
    const calls = await requests();
    assert.equal(calls.length, 2);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[1].url, 'https://api.example.test/api/deploy/releases/release-safety/validate');
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[1].body), { snapshotHash: frozenHash });
    assert.equal(calls[1].redirect, 'error');
    assert.equal(await readFile(snapshotPath, 'utf8'), original, 'Validation must not replace the build candidate');
    assert.equal(await readFile(envPath, 'utf8'), runnerEnv, 'Validation must not export a replacement candidate');
  });
});

test('download rejects missing or mismatched fingerprints and invalid public snapshots without overwriting existing files', async () => {
  const sensitive = 'fixture-private-response-never-log';
  for (const [body, headers] of [
    [frozenSnapshot, {}],
    [frozenSnapshot, { 'X-Release-Snapshot-Hash': '0'.repeat(64) }],
    [{ ...frozenSnapshot, releaseId: 'another-release' }, { 'X-Release-Snapshot-Hash': frozenHash }],
    [{ ...frozenSnapshot, privateSource: sensitive }, { 'X-Release-Snapshot-Hash': frozenHash }],
  ]) {
    await withPublishRunner(async ({ run, requests, envPath, snapshotPath }) => {
      await writeFile(snapshotPath, 'existing successful snapshot');
      await writeFile(envPath, 'EXISTING_ENV=preserve\n');
      const result = run(body, { headers });
      assert.equal(result.status, 1, 'An unverified snapshot must not become the build candidate');
      assert.equal((await requests()).length, 1);
      assert.equal(await readFile(snapshotPath, 'utf8'), 'existing successful snapshot');
      assert.equal(await readFile(envPath, 'utf8'), 'EXISTING_ENV=preserve\n');
      assert.ok(!(result.stdout + result.stderr).includes(sensitive));
    });
  }
});

test('lost eligibility or a mismatched backend confirmation blocks predeploy without replacing the frozen candidate', async () => {
  const sensitive = 'fixture-provider-response-never-log';
  for (const [status, body] of [
    [409, { error: sensitive }],
    [200, { valid: false, snapshotHash: frozenHash }],
    [200, { valid: true, snapshotHash: '0'.repeat(64) }],
    [200, { valid: true, snapshotHash: frozenHash, snapshot: sensitive }],
  ]) {
    await withPublishRunner(async ({ run, requests, envPath, snapshotPath }) => {
      const original = JSON.stringify(frozenSnapshot);
      await writeFile(snapshotPath, original);
      await writeFile(envPath, 'EXISTING_ENV=preserve\n');
      const result = run(body, { status, args: ['--validate'], env: { PUBLISH_SNAPSHOT_PATH: snapshotPath, PUBLISH_SNAPSHOT_HASH: frozenHash } });
      assert.equal(result.status, 1, 'Predeploy needs a positive confirmation for the original frozen snapshot');
      const calls = await requests();
      assert.equal(calls.length, 1, 'Eligibility refusal must not be retried or replaced by another download');
      assert.equal(calls[0].method, 'POST');
      assert.equal(calls[0].url, 'https://api.example.test/api/deploy/releases/release-safety/validate');
      assert.deepEqual(JSON.parse(calls[0].body), { snapshotHash: frozenHash });
      assert.equal(await readFile(snapshotPath, 'utf8'), original);
      assert.equal(await readFile(envPath, 'utf8'), 'EXISTING_ENV=preserve\n');
      assert.ok(!(result.stdout + result.stderr).includes(sensitive));
    });
  }
});

test('a locally changed candidate or missing original fingerprint is rejected before contacting the backend', async () => {
  for (const [candidate, expectedHash] of [
    [{ ...frozenSnapshot, profile: { ...frozenSnapshot.profile, name: '本地变更' } }, frozenHash],
    [frozenSnapshot, ''],
    [{ ...frozenSnapshot, releaseId: 'another-release' }, frozenHash],
    [{ ...frozenSnapshot, privateSource: 'untrusted' }, frozenHash],
  ]) {
    await withPublishRunner(async ({ run, requests, envPath, snapshotPath }) => {
      const original = JSON.stringify(candidate);
      await writeFile(snapshotPath, original);
      const result = run({ valid: true, snapshotHash: frozenHash }, { args: ['--validate'], env: { PUBLISH_SNAPSHOT_PATH: snapshotPath, PUBLISH_SNAPSHOT_HASH: expectedHash } });
      assert.equal(result.status, 1, 'The downloaded original is the only deployable candidate');
      assert.deepEqual(await requests(), [], 'Reject changed local input before backend validation');
      assert.equal(await readFile(snapshotPath, 'utf8'), original);
      assert.equal(await readFile(envPath, 'utf8'), '');
    });
  }
});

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

test('blank release IDs fail before credentials, snapshot writes or runner environment changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'portfolio-publish-'));
  try {
    const envPath = join(dir, 'env');
    const snapshotPath = join(dir, 'portfolio-approved-snapshot.json');
    await writeFile(envPath, 'EXISTING_ENV=preserve\n');
    await writeFile(snapshotPath, 'existing successful snapshot');
    for (const id of [undefined, '', ' \t ']) {
      for (const script of ['readiness.mjs', 'fetch-snapshot.ts']) {
        const args = script.endsWith('.ts') ? [join(root, 'node_modules/tsx/dist/cli.mjs')] : [];
        args.push(join(root, '.github/scripts', script));
        const env = { PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_ENV: envPath };
        if (id !== undefined) env.RELEASE_ID = id;
        const result = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' });
        assert.equal(result.status, 1, `${script} must reject a blank release ID`);
        assert.match(result.stderr, /release_id/);
        assert.doesNotMatch(result.stderr, /BACKEND_URL|DEPLOY_TOKEN/);
        assert.equal(await readFile(snapshotPath, 'utf8'), 'existing successful snapshot');
        assert.equal(await readFile(envPath, 'utf8'), 'EXISTING_ENV=preserve\n');
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('publish requires a release ID and revalidates the frozen candidate immediately before Pages', async () => {
  const workflow = await readFile(join(root, '.github/workflows/publish.yml'), 'utf8');
  const input = workflow.split('release_id:')[1]?.split('permissions:')[0];
  assert.match(input, /required: true/);
  assert.doesNotMatch(input, /default:|留空|空站/);
  const steps = workflow.split(/(?=^      - )/m).filter(part => part.startsWith('      - '));
  const readiness = steps.findIndex(step => step.includes('node .github/scripts/readiness.mjs'));
  const install = steps.findIndex(step => step.includes('pnpm install'));
  const download = steps.findIndex(step => step.includes('pnpm exec tsx .github/scripts/fetch-snapshot.ts'));
  const build = steps.findIndex(step => step.includes('pnpm --filter @portfolio/frontend build'));
  const upload = steps.findIndex(step => step.includes('actions/upload-pages-artifact@'));
  const validation = steps.findIndex(step => step.includes('pnpm exec tsx .github/scripts/fetch-snapshot.ts --validate'));
  const deploy = steps.findIndex(step => step.includes('actions/deploy-pages@'));
  assert.ok(readiness >= 0 && readiness < install && readiness < download && readiness < build, 'Blank IDs must stop before install, download and build');
  assert.ok(build < upload && upload < validation, 'Revalidate after build and artifact upload');
  assert.equal(validation, deploy - 1, 'No work may separate final eligibility check from Pages deployment');
  assert.doesNotMatch(steps[validation], /if:|continue-on-error:|\|\|\s*true|set \+e|exit 0/, 'Validation failure must prevent Pages deployment');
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
