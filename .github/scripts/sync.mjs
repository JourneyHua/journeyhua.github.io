import { backendRequest, requireSecret } from './backend-request.mjs';

try {
  const token = requireSecret('SCHEDULER_TOKEN', process.env.SCHEDULER_TOKEN);
  const response = await backendRequest('/api/internal/sync', token, 'POST');
  await response.body?.cancel();
  console.log('幂等仓库同步与发布状态核对已完成；未调用任何 AI 服务。');
} catch (error) {
  console.error(error instanceof Error ? error.message : '仓库同步失败。');
  process.exitCode = 1;
}
