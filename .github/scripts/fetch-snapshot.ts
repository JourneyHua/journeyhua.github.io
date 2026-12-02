import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PublicSnapshotSchema, emptySnapshot } from '../../packages/shared/src/index.js';
// These scripts intentionally have no package dependency graph beyond shared + Node.
import { backendRequest, boundedJson, releaseId, requireSecret } from './backend-request.mjs';

try {
  const id = process.env.RELEASE_ID?.trim();
  let snapshot = emptySnapshot();
  if (id) {
    releaseId(id);
    const token = requireSecret('DEPLOY_TOKEN', process.env.DEPLOY_TOKEN);
    const response = await backendRequest('/api/deploy/releases/' + encodeURIComponent(id), token);
    const parsed = PublicSnapshotSchema.safeParse(await boundedJson(response));
    if (!parsed.success || parsed.data.releaseId !== id) throw new Error('PublicSnapshot schema 或 releaseId 校验失败；停止发布。');
    snapshot = parsed.data;
  } else {
    console.log('未提供 release_id：仅发布无项目的安全初始快照，不读取后台项目数据。');
  }
  const temp = process.env.RUNNER_TEMP;
  if (!temp || !process.env.GITHUB_ENV) throw new Error('缺少 GitHub runner 临时目录。');
  const file = join(temp, 'portfolio-approved-snapshot.json');
  await writeFile(file, JSON.stringify(PublicSnapshotSchema.parse(snapshot)), { mode: 0o600 });
  await appendFile(process.env.GITHUB_ENV, 'PUBLISH_SNAPSHOT_PATH=' + file + '\n');
  console.log('待发布快照已通过共享 schema 校验并写入 runner 临时目录。');
} catch (error) {
  console.error(error instanceof Error && !error.message.includes('\n') ? error.message : '获取发布快照失败。');
  process.exitCode = 1;
}
