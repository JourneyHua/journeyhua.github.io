import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHandler, ViewCounter } from './worker.mjs';

test('counts public views atomically, reads without counting, and excludes other pages', async () => {
	const db = new DatabaseSync(':memory:');
	const counter = new ViewCounter({ storage: { sql: {
		exec(query, ...bindings) {
			if (query.startsWith('CREATE TABLE')) { db.exec(query); return; }
			const stmt = db.prepare(query);
			return { one: () => stmt.get(...bindings), toArray: () => stmt.all(...bindings) };
		},
	} } });
	const origin = 'https://io.ihua.run';
	const handler = createHandler(async (url, options) => {
		assert.equal(url.href, origin + '/post-views-manifest.json');
		assert.equal(options.redirect, 'manual');
		return Response.json(['public-post', 'different-post']);
	});
	const env = { SITE_ORIGIN: origin, VIEWS: { idFromName: (id) => id, get: () => counter } };
	const call = (slug, method, from = origin, extra = {}) => handler(new Request('https://worker.test/views/' + slug, { method, headers: { Origin: from, ...extra } }), env);
	assert.deepEqual(await (await call('public-post', 'GET')).json(), { count: 0 });
	const responses = await Promise.all(Array.from({length: 10}, () => call('public-post', 'POST')));
	assert.deepEqual(await Promise.all(responses.map(async (r) => (await r.json()).count)), [1,2,3,4,5,6,7,8,9,10]);
	const read = await call('public-post', 'GET');
	assert.deepEqual(await read.json(), { count: 10 });
	assert.equal(read.headers.get('Access-Control-Allow-Origin'), origin);
	assert.deepEqual(await (await call('different-post', 'GET')).json(), { count: 0 });
	assert.equal((await call('private-post', 'POST')).status, 404);
	assert.equal((await call('public-post', 'POST', 'https://example.com')).status, 403);
	env.VIEW_RATE = { limit: async () => ({ success: false }) };
	assert.equal((await call('public-post', 'POST', origin, { 'CF-Connecting-IP': '192.0.2.1' })).status, 429);
	db.close();
});

test('manifest failure does not increment a counter', async () => {
	const handler = createHandler(async () => new Response(null, { status: 500 }));
	const req = new Request('https://worker.test/views/public-post', { method: 'POST', headers: { Origin: 'https://io.ihua.run' } });
	assert.equal((await handler(req, { SITE_ORIGIN: 'https://io.ihua.run' })).status, 503);
});
