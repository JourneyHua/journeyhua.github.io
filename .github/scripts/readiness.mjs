import { backendOrigin, releaseId, requireSecret } from './backend-request.mjs';

try {
  const id = process.env.RELEASE_ID?.trim();
  if (!id) {
    console.log('首次空站模式：无 release_id，不读取发布 API；正式审核发布前必须配置 BACKEND_URL 和 DEPLOY_TOKEN。');
    if (process.env.BACKEND_URL) backendOrigin(process.env.BACKEND_URL);
  } else {
    releaseId(id);
    backendOrigin(process.env.BACKEND_URL);
    requireSecret('DEPLOY_TOKEN', process.env.DEPLOY_TOKEN);
    console.log('发布所需 BACKEND_URL / DEPLOY_TOKEN 已配置；值不会输出。');
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : '发布凭据 readiness 检查失败。');
  process.exitCode = 1;
}
