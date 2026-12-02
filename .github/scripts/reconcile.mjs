import { backendRequest, releaseId, requireSecret } from './backend-request.mjs';

try {
  const id = releaseId(process.env.RELEASE_ID);
  const token = requireSecret('DEPLOY_TOKEN', process.env.DEPLOY_TOKEN);
  const response = await backendRequest('/api/deploy/releases/' + encodeURIComponent(id) + '/reconcile', token, 'POST');
  await response.body?.cancel();
  console.log('已请求后端核对 GitHub run；是否激活仅以后端查询到该 run 最终 success 为准。');
} catch (error) {
  console.error(error instanceof Error ? error.message : '发布状态核对失败。');
  process.exitCode = 1;
}
