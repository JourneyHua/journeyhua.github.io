import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { MemoryStore } from '../src/store.js';
import type { GitHubReader } from '../src/github.js';
const config = () => readConfig({ NODE_ENV: 'test', MEMORY_STORE: 'true', PUBLIC_API_URL: 'http://localhost:3000', SESSION_SECRET: 'test-session-secret-with-at-least-32-characters',
  GITHUB_OAUTH_CLIENT_ID: 'synthetic-client', GITHUB_OAUTH_CLIENT_SECRET: 'synthetic-client-secret',
  AGENT_TOKEN: 'agent-capability-token-32-characters-long', SCHEDULER_TOKEN: 'scheduler-capability-token-32-characters-long', DEPLOY_TOKEN: 'deploy-capability-token-32-characters-long' });
const github: GitHubReader = { async listRepositories() { return []; }, async getRepository(repository) { return repository; }, async listReferences() { return []; }, async readBlob() { throw new Error('No sources'); } };
const cookie = (header: string | string[] | undefined, name: string) => (Array.isArray(header) ? header : [header || '']).find(value => value.startsWith(name + '='))?.split(';')[0] || '';

test('OAuth binds one-time state to a short-lived HttpOnly nonce and PKCE, and accepts only the actual administrator login', async t => {
  let login = 'Journey_Hua'; let verifier = '';
  const app = await createApp({ config: config(), store: new MemoryStore(), github, oauth: { async exchange(_code, v) { verifier = v; return { login }; } } }); t.after(() => app.close());
  const begin = async () => { const result = await app.inject('/auth/github/login'); assert.equal(result.statusCode, 302); return { result, url: new URL(result.headers.location!), nonce: cookie(result.headers['set-cookie'], 'portfolio_oauth') }; };
  const first = await begin();
  assert.equal(first.url.searchParams.get('code_challenge_method'), 'S256'); assert.equal(first.url.searchParams.get('redirect_uri'), 'http://localhost:3000/auth/github/callback');
  assert.match(String(first.result.headers['set-cookie']), /HttpOnly/); assert.match(String(first.result.headers['set-cookie']), /SameSite=Lax/);
  const invalid = await app.inject({ url: '/auth/github/callback?code=synthetic&state=wrong', headers: { cookie: first.nonce } }); assert.equal(invalid.statusCode, 400);
  const replay = await app.inject({ url: '/auth/github/callback?code=synthetic&state=' + first.url.searchParams.get('state'), headers: { cookie: first.nonce } }); assert.equal(replay.statusCode, 400);
  const second = await begin();
  const displayName = await app.inject({ url: '/auth/github/callback?code=synthetic&state=' + second.url.searchParams.get('state'), headers: { cookie: second.nonce } }); assert.equal(displayName.statusCode, 403);
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), second.url.searchParams.get('code_challenge'));
  login = 'JourneyHua'; const third = await begin();
  const accepted = await app.inject({ url: '/auth/github/callback?code=synthetic&state=' + third.url.searchParams.get('state'), headers: { cookie: third.nonce } });
  assert.equal(accepted.statusCode, 302); assert.equal(accepted.headers.location, '/admin/');
  const sessionCookie = cookie(accepted.headers['set-cookie'], 'portfolio_session'); assert.ok(sessionCookie);
  const session = await app.inject({ url: '/api/admin/session', headers: { cookie: sessionCookie } });
  assert.equal(session.statusCode, 200); assert.equal(session.json().login, 'JourneyHua');
  const missingCsrf = await app.inject({ method: 'POST', url: '/api/admin/sync', headers: { cookie: sessionCookie, origin: config().origin } }); assert.equal(missingCsrf.statusCode, 403);
  const missingOrigin = await app.inject({ method: 'POST', url: '/api/admin/sync', headers: { cookie: sessionCookie, 'x-csrf-token': session.json().csrfToken } }); assert.equal(missingOrigin.statusCode, 403);
  const evilOrigin = await app.inject({ method: 'POST', url: '/api/admin/sync', headers: { cookie: sessionCookie, origin: 'https://untrusted.example', 'x-csrf-token': session.json().csrfToken } }); assert.equal(evilOrigin.statusCode, 403);
  const headers = { cookie: sessionCookie, origin: config().origin, 'x-csrf-token': session.json().csrfToken };
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/sync', headers })).statusCode, 200);
  assert.equal((await app.inject({ method: 'POST', url: '/auth/logout', headers })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/admin/session', headers: { cookie: sessionCookie } })).statusCode, 401);
});

test('agent, scheduler and deploy capabilities cannot be interchanged or used on any administrator mutation', async t => {
  const cfg = config(); const app = await createApp({ config: cfg, store: new MemoryStore(), github,
    testAuth: () => ({ login: 'JourneyHua', csrfToken: 'csrf', expiresAt: Date.now() + 60_000 }) }); t.after(() => app.close());
  const roles = [{ token: cfg.agentToken!, url: '/api/agent/tasks', method: 'GET' }, { token: cfg.schedulerToken!, url: '/api/internal/sync', method: 'POST' }, { token: cfg.deployToken!, url: '/api/deploy/releases/missing', method: 'GET' }] as const;
  for (let route = 0; route < roles.length; route++) for (let auth = 0; auth < roles.length; auth++) {
    const response = await app.inject({ method: roles[route]!.method, url: roles[route]!.url, headers: { authorization: 'Bearer ' + roles[auth]!.token } });
    assert.equal(response.statusCode, route === auth ? (route === 2 ? 404 : 200) : 401, response.body);
  }
  const mutations = [ ['/api/admin/sync', 'POST'], ['/api/admin/projects/101/settings', 'PATCH'], ['/api/admin/projects/101/drafts', 'POST'], ['/api/admin/projects/101/approve', 'POST'], ['/api/admin/projects/101/state', 'POST'], ['/api/admin/releases', 'POST'], ['/api/admin/releases/any/rollback', 'POST'], ['/auth/logout', 'POST'] ] as const;
  for (const role of roles) for (const [url, method] of mutations) {
    const response = await app.inject({ method, url, headers: { authorization: 'Bearer ' + role.token, origin: cfg.origin, 'x-csrf-token': 'csrf' }, payload: {} });
    assert.equal(response.statusCode, 403, url + ': ' + response.body);
  }
});

test('missing production credentials never enable a development login and production requires PostgreSQL', async t => {
  assert.throws(() => readConfig({ NODE_ENV: 'production', MEMORY_STORE: 'true' }), /DATABASE_URL/);
  assert.throws(() => readConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://unused/db', MEMORY_STORE: 'true' }), /MEMORY_STORE/);
  assert.throws(() => readConfig({ MEMORY_STORE: 'true', AGENT_TOKEN: 'x'.repeat(32), DEPLOY_TOKEN: 'x'.repeat(32) }), /distinct/);
  const cfg = readConfig({ NODE_ENV: 'production', DATABASE_URL: 'postgresql://unused/db', PUBLIC_API_URL: 'https://backend.example' });
  const app = await createApp({ config: cfg, store: new MemoryStore(), github }); t.after(() => app.close());
  const login = await app.inject('/auth/github/login'); assert.equal(login.statusCode, 503); assert.equal(login.json().error, 'configuration_not_ready');
  assert.equal((await app.inject('/auth/dev')).statusCode, 404);
});
