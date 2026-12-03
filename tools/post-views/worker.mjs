const VALID_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class ViewCounter {
	constructor(state) {
		this.sql = state.storage.sql;
		this.sql.exec('CREATE TABLE IF NOT EXISTS counts (slug TEXT PRIMARY KEY, total INTEGER NOT NULL)');
	}
	fetch(request) {
		const slug = new URL(request.url).pathname.slice(1);
		if (request.method === 'POST') {
			const { total } = this.sql.exec(
				'INSERT INTO counts (slug,total) VALUES (?,1) ON CONFLICT(slug) DO UPDATE SET total=total+1 RETURNING total',
				slug,
			).one();
			return Response.json({ count: total });
		}
		const row = this.sql.exec('SELECT total FROM counts WHERE slug=?', slug).toArray()[0];
		return Response.json({ count: row?.total ?? 0 });
	}
}

export function createHandler(load = (input, init) => fetch(input, init)) {
	return async (request, env) => {
		const url = new URL(request.url);
		if (url.pathname === '/health' && request.method === 'GET') return Response.json({ ok: true });
		const match = /^\/views\/([a-z0-9-]{1,120})$/.exec(url.pathname);
		if (!match || !VALID_SLUG.test(match[1])) return new Response(null, { status: 404 });
		const method = request.method;
		if (method !== 'GET' && method !== 'POST') return new Response(null, { status: 405 });
		const origin = request.headers.get('Origin');
		if (origin !== env.SITE_ORIGIN) return new Response(null, { status: 403 });
		const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store' };
		let stage = 'rate_limit';
		try {
			const key = request.headers.get('CF-Connecting-IP');
			if (key && !(await env.VIEW_RATE.limit({ key })).success) {
				return new Response(null, { status: 429, headers });
			}
			stage = 'public_manifest';
			const manifestUrl = new URL('/post-views-manifest.json', env.SITE_ORIGIN);
			const manifest = await load(manifestUrl, {
				redirect: 'manual',
				signal: AbortSignal.timeout(3000),
				...(manifestUrl.protocol === 'https:' ? {
					cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 60, '400-599': 0 } },
				} : {}),
			});
			if (!manifest.ok) return new Response(null, { status: 503, headers });
			const slugs = await manifest.json();
			if (!Array.isArray(slugs)) return new Response(null, { status: 503, headers });
			const slug = match[1];
			if (!slugs.includes(slug)) return new Response(null, { status: 404, headers });
			stage = 'counter';
			const counter = env.VIEWS.get(env.VIEWS.idFromName('journeyhua-public-posts'));
			const result = await counter.fetch(new Request('https://counter.internal/' + slug, { method }));
			return Response.json(await result.json(), { status: result.status, headers });
		} catch (error) {
			console.warn('post_views_unavailable', { stage, name: error?.name ?? 'Error' });
			return new Response(null, { status: 503, headers });
		}
	};
}
export default { fetch: createHandler() };
