export class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message: string) { super(message); }
}
export function requireThat(condition: unknown, status: number, code: string, message: string): asserts condition {
  if (!condition) throw new HttpError(status, code, message);
}
export const notReady = (name: string): never => { throw new HttpError(503, 'configuration_not_ready', name + ' is not configured'); };
