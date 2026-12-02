import { backendOrigin, releaseId, requireSecret } from './backend-request.mjs';

try {
  releaseId(process.env.RELEASE_ID?.trim());
  backendOrigin(process.env.BACKEND_URL);
  requireSecret('DEPLOY_TOKEN', process.env.DEPLOY_TOKEN);
  console.log('release_id 与发布所需凭据已校验；值不会输出。');
} catch (error) {
  console.error(error instanceof Error ? error.message : '发布凭据 readiness 检查失败。');
  process.exitCode = 1;
}
