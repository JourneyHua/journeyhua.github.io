import { createHash } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PublicSnapshotSchema } from '../../packages/shared/src/index.js';
// These scripts intentionally have no package dependency graph beyond shared + Node.
import { backendRequest, boundedJson, releaseId, requireSecret } from './backend-request.mjs';

function snapshotHash(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('发布快照指纹缺失或格式无效；停止发布。');
  return value;
}

function frozenSnapshot(value: unknown, id: string): string {
  const parsed = PublicSnapshotSchema.safeParse(value);
  if (!parsed.success || parsed.data.releaseId !== id) throw new Error('PublicSnapshot schema 或 releaseId 校验失败；停止发布。');
  // Hash and retain the original object: schema reconstruction can change key order.
  return JSON.stringify(value);
}

try {
  const id = releaseId(process.env.RELEASE_ID?.trim());
  const mode = process.argv[2];
  if (process.argv.length > 3 || (mode !== undefined && mode !== '--validate')) throw new Error('发布脚本参数无效。');
  const token = requireSecret('DEPLOY_TOKEN', process.env.DEPLOY_TOKEN);
  if (mode === '--validate') {
    const expectedHash = snapshotHash(process.env.PUBLISH_SNAPSHOT_HASH);
    const file = process.env.PUBLISH_SNAPSHOT_PATH;
    if (!file) throw new Error('缺少原始发布快照路径；停止发布。');
    let candidate: unknown;
    try { candidate = JSON.parse(await readFile(file, 'utf8')); } catch { throw new Error('无法读取原始发布快照；停止发布。'); }
    const original = frozenSnapshot(candidate, id);
    if (createHash('sha256').update(original).digest('hex') !== expectedHash) throw new Error('发布候选快照已改变；停止发布。');
    const response = await backendRequest('/api/deploy/releases/' + encodeURIComponent(id) + '/validate', token, 'POST', { snapshotHash: expectedHash });
    const result = await boundedJson(response);
    if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).length !== 2 || result.valid !== true || result.snapshotHash !== expectedHash) throw new Error('后端未确认原始快照与当前发布资格；停止发布。');
    console.log('原始快照指纹与当前发布资格已由后端再次确认。');
  } else {
    const temp = process.env.RUNNER_TEMP;
    const envFile = process.env.GITHUB_ENV;
    if (!temp || !envFile) throw new Error('缺少 GitHub runner 临时目录。');
    const response = await backendRequest('/api/deploy/releases/' + encodeURIComponent(id), token);
    const original = frozenSnapshot(await boundedJson(response), id);
    const hash = snapshotHash(response.headers.get('X-Release-Snapshot-Hash'));
    if (createHash('sha256').update(original).digest('hex') !== hash) throw new Error('下载快照与后端冻结指纹不一致；停止发布。');
    const file = join(temp, 'portfolio-approved-snapshot.json');
    await writeFile(file, original, { mode: 0o600 });
    await appendFile(envFile, 'PUBLISH_SNAPSHOT_PATH=' + file + '\nPUBLISH_SNAPSHOT_HASH=' + hash + '\n');
    console.log('待发布快照与冻结指纹已校验并写入 runner 临时目录。');
  }
} catch (error) {
  console.error(error instanceof Error && !error.message.includes('\n') ? error.message : '发布快照校验失败。');
  process.exitCode = 1;
}
