import Fastify, { LogController } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { z, ZodError } from 'zod';
import { PublicSnapshotSchema } from '@portfolio/shared';
import type { Config } from './config.js';
import type { Store } from './store.js';
import { Security, constantEqual, randomToken, type TestAuth } from './security.js';
import { HttpError, requireThat } from './errors.js';
import { Catalog, audit } from './catalog.js';
import { Publishing } from './publishing.js';
import { GitHubAppReader, GitHubOAuth, GitHubPublisher, type GitHubReader, type OAuthProvider, type Publisher } from './github.js';

export interface AppOptions { config: Config; store: Store; github?: GitHubReader; oauth?: OAuthProvider; publisher?: Publisher; testAuth?: TestAuth; logger?: boolean; }
export async function createApp(options: AppOptions) {
  const { config, store } = options;
  const app = Fastify({
    logger: options.logger ? {
      level: 'info', redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie', 'body', '*.secret', '*.token', '*.code'], censor: '[REDACTED]' },
      serializers: { req: request => ({ method: request.method }), res: reply => ({ statusCode: reply.statusCode }) },
    } : false,
    logController: new LogController({ disableRequestLogging: true }), bodyLimit: 128 * 1024,
  });
  await app.register(cookie);
  await app.register(rateLimit, { max: 240, timeWindow: '1 minute' });
  const security = new Security(config, store, options.testAuth);
  const catalog = new Catalog(store, options.github || new GitHubAppReader(config));
  const oauth = options.oauth || new GitHubOAuth(config);
  const publishing = new Publishing(store, options.publisher || new GitHubPublisher(config), config, !!options.publisher, (id, actor) => catalog.refresh(id, actor), (ids, actor) => catalog.refreshMetadata(ids, actor));
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
    if (error instanceof ZodError) return reply.code(400).send({ error: 'invalid_request', message: 'Request does not match the required schema', issues: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) });
    if (error && typeof error === 'object' && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode < 500) return reply.code(error.statusCode).send({ error: 'invalid_request', message: error.statusCode === 429 ? 'Too many requests; retry later' : 'Invalid request' });
    // Never log request bodies, source text, OAuth codes, tokens, cookies or upstream responses.
    app.log.error({ event: 'request_failed', errorType: error instanceof Error ? error.name : 'unknown' }, 'Request failed');
    return reply.code(500).send({ error: 'internal_error', message: 'The request could not be completed' });
  });
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff'); reply.header('Referrer-Policy', 'no-referrer');
    if (request.url.startsWith('/api/') || request.url.startsWith('/auth/')) reply.header('Cache-Control', 'no-store');
    if (request.url.startsWith('/admin')) { reply.header('X-Frame-Options', 'DENY'); reply.header('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'"); }
    return payload;
  });
  app.get('/health', async () => { await store.read(() => true); return { status: 'ok' }; });
  app.get('/api/public/snapshot', async (_request, reply) => { reply.header('Access-Control-Allow-Origin', '*'); return store.read(state => PublicSnapshotSchema.parse(state.publicSnapshot)); });
  app.get('/api/admin/session', async request => { const session = await security.admin(request); return { login: session.login, csrfToken: session.csrfToken }; });
  app.get('/auth/github/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (_request, reply) => {
    security.assertOAuthConfigured();
    const nonce = randomToken(); const stateToken = randomToken(); const verifier = randomToken();
    await store.transaction(state => {
      for (const [key, value] of Object.entries(state.oauthNonces)) if (value.expiresAt <= Date.now()) delete state.oauthNonces[key];
      requireThat(Object.keys(state.oauthNonces).length < 1000, 429, 'too_many_logins', 'Too many pending sign-ins');
      state.oauthNonces[security.hash(nonce)] = { verifier, stateHash: security.hash(stateToken), expiresAt: Date.now() + 10 * 60_000 };
    });
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', config.oauth!.clientId); url.searchParams.set('redirect_uri', config.publicApiUrl + '/auth/github/callback');
    url.searchParams.set('scope', 'read:user'); url.searchParams.set('state', stateToken);
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url')); url.searchParams.set('code_challenge_method', 'S256');
    reply.setCookie(security.nonceCookie, nonce, security.cookieOptions(600)); return reply.redirect(url.toString());
  });
  app.get('/auth/github/callback', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    security.assertOAuthConfigured();
    const query = z.object({ code: z.string().min(1).max(1024), state: z.string().min(1).max(256) }).parse(request.query);
    const raw = request.cookies[security.nonceCookie]; reply.clearCookie(security.nonceCookie, security.cookieOptions(0));
    requireThat(raw, 400, 'oauth_state_invalid', 'Sign-in nonce is missing');
    const nonce = await store.transaction(state => { const key = security.hash(raw); const value = state.oauthNonces[key]; delete state.oauthNonces[key]; return value; });
    requireThat(nonce && nonce.expiresAt > Date.now() && constantEqual(nonce.stateHash, security.hash(query.state)), 400, 'oauth_state_invalid', 'Sign-in state is invalid or expired');
    const identity = await oauth.exchange(query.code, nonce.verifier);
    requireThat(identity.login === 'JourneyHua', 403, 'administrator_required', 'This GitHub account is not the administrator');
    const previous = request.cookies[security.sessionCookie];
    if (previous) await store.transaction(state => { delete state.sessions[security.hash(previous)]; });
    const session = await security.createSession();
    await store.transaction(state => audit(state, identity.login, 'session.created', 'session'));
    reply.setCookie(security.sessionCookie, session.raw, security.cookieOptions(8 * 60 * 60)); return reply.redirect('/admin/');
  });
  app.post('/auth/logout', async (request, reply) => {
    const session = await security.admin(request, true);
    const raw = request.cookies[security.sessionCookie];
    await store.transaction(state => { if (raw) delete state.sessions[security.hash(raw)]; audit(state, session.login, 'session.deleted', 'session'); });
    reply.clearCookie(security.sessionCookie, security.cookieOptions(0)); return { ok: true };
  });
  app.get('/api/admin/projects', async request => { await security.admin(request); return catalog.projects(); });
  app.get('/api/admin/tasks', async request => { await security.admin(request); return catalog.adminTasks(); });
  app.post('/api/admin/sync', async request => { const session = await security.admin(request, true); await publishing.reconcile(undefined, { recoverPages: false }); const result = await catalog.sync(session.login); await publishing.withdrawIfNeeded(session.login); return result; });
  app.patch<{ Params: { repositoryId: string } }>('/api/admin/projects/:repositoryId/settings', async request => { const session = await security.admin(request, true); return catalog.settings(request.params.repositoryId, request.body, session.login); });
  app.post<{ Params: { repositoryId: string } }>('/api/admin/projects/:repositoryId/drafts', async request => { const session = await security.admin(request, true); return catalog.submit(request.body, session.login, request.params.repositoryId); });
  app.post<{ Params: { repositoryId: string } }>('/api/admin/projects/:repositoryId/approve', async request => { const session = await security.admin(request, true); return catalog.approve(request.params.repositoryId, request.body, session.login); });
  app.get('/api/admin/audit', async request => { await security.admin(request); return catalog.audit(); });
  app.post('/api/admin/releases', async request => { const session = await security.admin(request, true); return publishing.create(request.body, session.login); });
  app.get('/api/admin/releases', async request => { await security.admin(request); return publishing.list(); });
  app.post<{ Params: { repositoryId: string } }>('/api/admin/projects/:repositoryId/state', async request => { const session = await security.admin(request, true); return publishing.state(request.params.repositoryId, request.body, session.login); });
  app.post<{ Params: { id: string } }>('/api/admin/releases/:id/rollback', async request => { const session = await security.admin(request, true); return publishing.rollback(request.params.id, session.login); });
  app.get<{ Params: { id: string } }>('/api/deploy/releases/:id', async (request, reply) => {
    security.requireCapability(request, 'deploy');
    const { snapshot, snapshotHash } = await publishing.snapshot(request.params.id);
    reply.header('X-Release-Snapshot-Hash', snapshotHash); return snapshot;
  });
  app.post<{ Params: { id: string } }>('/api/deploy/releases/:id/validate', async request => {
    security.requireCapability(request, 'deploy'); return publishing.validate(request.params.id, request.body);
  });
  app.post<{ Params: { id: string } }>('/api/deploy/releases/:id/reconcile', async request => { security.requireCapability(request, 'deploy'); await publishing.reconcile(request.params.id); return { release: await publishing.get(request.params.id) }; });
  app.get('/api/agent/tasks', async request => { security.requireCapability(request, 'agent'); return catalog.agentTasks(); });
  app.post<{ Params: { id: string } }>('/api/agent/tasks/:id/claim', async request => { security.requireCapability(request, 'agent'); return catalog.claim(request.params.id); });
  app.get<{ Params: { id: string } }>('/api/agent/tasks/:id/sources', async request => { security.requireCapability(request, 'agent'); return catalog.sources(request.params.id); });
  app.post('/api/agent/drafts', async request => { security.requireCapability(request, 'agent'); return catalog.submit(request.body, 'agent'); });
  app.post('/api/internal/sync', async request => { security.requireCapability(request, 'scheduler'); await publishing.reconcile(undefined, { recoverPages: false }); const result = await catalog.sync('scheduler'); await publishing.withdrawIfNeeded('scheduler'); return result; });
  if (existsSync(config.frontendDist)) await app.register(fastifyStatic, { root: config.frontendDist, index: ['index.html'], redirect: true });
  app.addHook('onClose', async () => store.close());
  return app;
}
