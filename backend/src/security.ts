import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Config } from './config.js';
import { notReady, requireThat } from './errors.js';
import type { Store } from './store.js';
import type { Session } from './state.js';

export const randomToken = (): string => randomBytes(32).toString('base64url');
export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');
export const constantEqual = (a: string, b: string): boolean => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
export type TestAuth = (request: FastifyRequest) => Session | null;
export class Security {
  readonly sessionCookie: string; readonly nonceCookie: string;
  constructor(readonly config: Config, private store: Store, private testAuth?: TestAuth) {
    requireThat(!testAuth || !config.production, 500, 'test_auth_forbidden', 'Test authentication is forbidden in production');
    this.sessionCookie = config.production ? '__Host-portfolio_session' : 'portfolio_session';
    this.nonceCookie = config.production ? '__Host-portfolio_oauth' : 'portfolio_oauth';
  }
  hash(token: string): string { return this.config.sessionSecret ? createHmac('sha256', this.config.sessionSecret).update(token).digest('hex') : tokenHash(token); }
  cookieOptions(maxAge: number) { return { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: this.config.production || this.config.origin.startsWith('https:'), maxAge }; }
  assertOAuthConfigured(): void {
    if (!this.config.oauth) notReady('GitHub OAuth credentials');
    if (this.config.production && !this.config.sessionSecret) notReady('SESSION_SECRET');
  }
  requireCapability(request: FastifyRequest, kind: 'agent' | 'scheduler' | 'deploy'): void {
    const configured = kind === 'agent' ? this.config.agentToken : kind === 'scheduler' ? this.config.schedulerToken : this.config.deployToken;
    const expected = configured || notReady(kind + ' token');
    const auth = request.headers.authorization || '';
    const match = /^Bearer ([A-Za-z0-9_~+/.=-]{1,1024})$/.exec(auth);
    requireThat(match && constantEqual(match[1]!, expected), 401, 'unauthorized', 'Invalid capability token');
  }
  origin(request: FastifyRequest): void {
    requireThat(request.headers.origin === this.config.origin, 403, 'origin_rejected', 'A same-origin request is required');
    requireThat(!request.headers['sec-fetch-site'] || request.headers['sec-fetch-site'] !== 'cross-site', 403, 'origin_rejected', 'Cross-site requests are rejected');
  }
  async admin(request: FastifyRequest, write = false): Promise<Session> {
    requireThat(!request.headers.authorization, 403, 'capability_not_allowed', 'Bearer tokens cannot access administrator routes');
    if (this.config.production && !this.config.sessionSecret) notReady('SESSION_SECRET');
    const raw = request.cookies[this.sessionCookie];
    const injected = this.testAuth?.(request);
    const session = injected || (raw ? await this.store.read(state => state.sessions[this.hash(raw)] || null) : null);
    requireThat(session && session.login === 'JourneyHua' && session.expiresAt > Date.now(), 401, 'unauthenticated', 'Sign in with the administrator GitHub account');
    if (write) {
      this.origin(request);
      const csrf = request.headers['x-csrf-token'];
      requireThat(typeof csrf === 'string' && constantEqual(csrf, session.csrfToken), 403, 'csrf_rejected', 'A valid X-CSRF-Token is required');
    }
    return session;
  }
  async createSession(): Promise<{ raw: string; session: Session }> {
    const raw = randomToken();
    const csrfToken = this.config.sessionSecret ? createHmac('sha256', this.config.sessionSecret).update('csrf:' + raw).digest('base64url') : randomToken();
    const session = { login: 'JourneyHua', csrfToken, expiresAt: Date.now() + 8 * 60 * 60 * 1000 };
    await this.store.transaction(state => {
      for (const [key, current] of Object.entries(state.sessions)) if (current.expiresAt <= Date.now()) delete state.sessions[key];
      state.sessions[this.hash(raw)] = session;
    });
    return { raw, session };
  }
}
