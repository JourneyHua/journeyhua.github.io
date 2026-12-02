import { ApiErrorResponseSchema, type ApiResponseSchema } from '@portfolio/shared';

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly code = '') { super(message); this.name = 'ApiError'; }
}
export function createAdminApi(origin: string, csrf: () => string, fetcher: typeof fetch = fetch) {
  return async function request<T>(path: string, schema: ApiResponseSchema<T>, options: RequestInit = {}): Promise<T> {
    if (!path.startsWith('/') || path.startsWith('//')) throw new Error('管理 API 必须使用同源绝对路径。');
    const headers = new Headers(options.headers);
    if (options.body) headers.set('Content-Type', 'application/json');
    const method = (options.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) headers.set('X-CSRF-Token', csrf());
    const response = await fetcher(new URL(path, origin), { ...options, headers, credentials: 'same-origin', cache: 'no-store', signal: options.signal || AbortSignal.timeout(30000) });
    const raw = await response.text();
    let body: unknown;
    try { body = raw ? JSON.parse(raw) : null; } catch {
      throw new ApiError(response.status, '此地址没有可用的管理 API。请在后端同源工作台打开。', 'invalid_api_response');
    }
    if (!response.ok) {
      const parsedError = ApiErrorResponseSchema.safeParse(body);
      if (!parsedError.success) throw new ApiError(response.status, '请求失败（HTTP ' + response.status + '）', 'invalid_api_error');
      throw new ApiError(response.status, parsedError.data.message, parsedError.data.error);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new ApiError(response.status, '管理 API 数据不符合契约，请刷新后重试。', 'invalid_api_response');
    return parsed.data;
  };
}
