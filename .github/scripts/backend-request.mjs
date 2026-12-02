import { setTimeout as delay } from 'node:timers/promises';

export function backendOrigin(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('BACKEND_URL 未配置或不是有效的 HTTPS origin。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('BACKEND_URL 必须是无凭据、路径与查询参数的 HTTPS origin。');
  return url.origin;
}

export function releaseId(value) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(value ?? '')) throw new Error('release_id 无效；只允许 1–100 个字母、数字、下划线或短横线。');
  return value;
}

export function requireSecret(name, value) {
  if (!value || value.length < 32 || /[\r\n]/.test(value)) throw new Error(name + ' 未配置或格式无效；请在仓库 Actions secrets 设置独立随机值。');
  return value;
}

// GET snapshot、validate、reconcile 和 sync 都是服务端幂等操作，才允许冷启动重试。
/** @param {string} path @param {string} token @param {string} [method] @param {unknown} [body] */
export async function backendRequest(path, token, method = 'GET', body = undefined) {
  const origin = backendOrigin(process.env.BACKEND_URL);
  const waits = [0, 5_000, 15_000, 30_000];
  for (let attempt = 0; attempt < waits.length; attempt++) {
    if (waits[attempt]) await delay(waits[attempt]);
    let response;
    try {
      response = await fetch(new URL(path, origin), { method, redirect: 'error', signal: AbortSignal.timeout(90_000), headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    } catch {
      if (attempt < waits.length - 1) continue;
      throw new Error('后端网络请求失败；已禁用重定向并完成有限冷启动重试。');
    }
    if (response.ok) return response;
    await response.body?.cancel();
    if ([408, 429, 500, 502, 503, 504].includes(response.status) && attempt < waits.length - 1) continue;
    throw new Error('后端请求未成功（HTTP ' + response.status + '）；请检查服务、secrets 与权限。');
  }
  throw new Error('后端请求重试结束。');
}

export async function boundedJson(response) {
  const max = 8 * 1024 * 1024;
  if (Number(response.headers.get('content-length') || 0) > max || !response.body) throw new Error('发布响应大小不符合限制。');
  const chunks = []; let bytes = 0; const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      bytes += value.byteLength;
      if (bytes > max) { await reader.cancel(); throw new Error('发布响应大小不符合限制。'); }
      chunks.push(value);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('后端未返回有效的发布 JSON。'); }
  } finally { reader.releaseLock(); }
}
