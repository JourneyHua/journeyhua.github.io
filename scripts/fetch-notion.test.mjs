import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const text = (value) => [{ plain_text: value }];
const select = (name) => ({ select: { name } });
const project = (name, status, featured = true) => ({
	properties: {
		名称: { title: text(name) }, 状态: select(status), slug: { rich_text: text(name) },
		精选: { checkbox: featured }, 日期: { date: { start: '2026-12-03' } },
		链接: { url: 'https://github.com/example/placeholder' },
	},
});
const article = (id, slug, { status = '已发布', type = '文章', password = '' } = {}) => ({
	id, created_time: '2026-12-03',
	properties: {
		标题: { title: text(id) }, 状态: select(status), 类型: select(type),
		slug: { rich_text: text(slug) }, 密码: { rich_text: text(password) },
	},
});
const block = (type, value) => ({ type, [type]: { rich_text: text(value) } });
const navLink = ({ title, path }) => ({
	type: 'bulleted_list_item',
	bulleted_list_item: { rich_text: [{ plain_text: title, href: new URL(path, 'https://io.ihua.run').href }] },
});
const page = (results, next_cursor = null) => ({ results, has_more: Boolean(next_cursor), next_cursor });

function fixture(t, { articles = [article('first', 'first')], second = [article('second', 'second')], childName = '文章', explicitId = false, retainMissing = false, failBody = false, media = null, cover = false, sections = null, homeLimit, releaseUrl = undefined, navigation = [
	{ title: '首页', path: '/' }, { title: '项目', path: '/projects/' },
] } = {}) {
	const root = mkdtempSync(join(tmpdir(), 'notion-sync-test-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const dir of ['scripts', 'public', 'src/data', 'content/posts']) mkdirSync(join(root, dir), { recursive: true });
	for (const file of ['fetch-notion.mjs', 'notion-blocks-to-md.mjs', 'notion-image-store.mjs']) {
		cpSync(new URL(file, import.meta.url), join(root, 'scripts', file));
	}
	writeFileSync(join(root, 'src/data/notion-content.json'), '{"before":true}');
	writeFileSync(join(root, 'content/posts/old.md'), 'old publication');
	writeFileSync(join(root, 'content/posts/.generated.json'), '["old.md"]');
	const responses = {
		'/v1/databases/projects/query': { '': page([project('published', '已发布'), project('draft-card', '草稿')], 'p2'), p2: page([project('showcase', '公开展示'), project('hidden-card', '隐藏')]) },
		'/v1/databases/articles/query': { '': page(articles, 'a2'), a2: page(second) },
		'/v1/blocks/home/children': page([
			block('heading_2', '首页介绍'), block('paragraph', '首页正文'),
			block('heading_2', '公开项目页介绍'), block('paragraph', '项目正文'),
			block('heading_2', '网站导航'), ...navigation.map(navLink),
			...(sections ? [block('heading_2', '首页栏目'), ...sections.map(navLink), block('heading_2', '项目页标题'), block('paragraph', '工具和作品')] : []),
			...(homeLimit === undefined ? [] : [block('heading_2', '首页文章篇数'), block('paragraph', homeLimit)]),
			{ id: 'articles', type: 'child_database', child_database: { title: childName } },
		]),
	};
	const [publicRow, draftRow] = responses['/v1/databases/projects/query'][''].results;
	const [showcaseRow] = responses['/v1/databases/projects/query'].p2.results;
	if (releaseUrl !== undefined) publicRow.properties['下载与版本说明'] = { url: releaseUrl };
	for (const row of [draftRow, showcaseRow]) row.properties['下载与版本说明'] = { url: 'https://example.com/private-release' };
	if (cover) {
		const [publicRow, draftRow] = responses['/v1/databases/projects/query'][''].results;
		publicRow.properties['封面'] = { files: [
			{ type: 'file', file: { url: 'https://s3.us-west-2.amazonaws.com/secure.notion-static.com/sample.png?temporary=test-signature' } },
		] };
		draftRow.properties['封面'] = { files: [{ type: 'external', external: { url: 'https://example.com/private.png' } }] };
	}
	if (media) {
		const mediaBlock = (url, type = 'file') => ({ type: 'image', image: { type, [type]: { url }, caption: text('sample image') } });
		const image = mediaBlock(media.url ?? 'https://s3.us-west-2.amazonaws.com/secure.notion-static.com/sample.png?temporary=test-signature');
		responses['/v1/blocks/first/children'] = page([
			image, mediaBlock('https://example.com/must-stay-external.png', 'external'),
			{ ...block('quote', 'nested'), id: 'quote', has_children: true },
		]);
		responses['/v1/blocks/quote/children'] = page([image]);
		mkdirSync(join(root, 'public/notion-media'));
		writeFileSync(join(root, 'public/notion-media', '0'.repeat(64) + '.png'), 'obsolete generated image');
	}
	const runner = join(root, 'runner.mjs');
	writeFileSync(runner, `
const responses = ${JSON.stringify(responses)};
let imageRequests = 0;
globalThis.fetch = async (url, options) => {
	if (new URL(url).hostname !== 'api.notion.com') {
		if (++imageRequests > 1 || Object.hasOwn(options, 'headers') || options.redirect !== 'error') {
			return new Response('unexpected image request', { status: 400 });
		}
		if (${media?.failure === true}) return new Response('expired', { status: 403 });
		if (${media?.invalid === true}) return new Response('<html>not an image</html>', { headers: { 'content-type': 'image/png' } });
		if (${media?.oversize === true}) return new Response('stub', { headers: { 'content-length': String(13 * 1024 * 1024) } });
		return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWx8AAAAASUVORK5CYII=', 'base64'), { headers: { 'content-type': 'image/png' } });
	}
	const path = new URL(url).pathname;
	if (${failBody} && path === '/v1/blocks/second/children') return new Response('unavailable', { status: 503 });
	const value = responses[path] ?? { results: [{ type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'Test body' }] } }], has_more: false };
	return Response.json(options.method === 'POST' ? value[JSON.parse(options.body).start_cursor ?? ''] : value);
};
await import('./scripts/fetch-notion.mjs');
`);
	const result = spawnSync(process.execPath, [runner], {
		cwd: root, encoding: 'utf8', env: {
			NOTION_API_KEY: 'fixture-only', NOTION_PAGE_ID: 'home', NOTION_DATABASE_ID: 'projects',
			...(explicitId ? { NOTION_ARTICLES_DATABASE_ID: 'articles' } : {}),
			...(retainMissing ? { NOTION_DATABASE_ID: '' } : {}),
		},
	});
	return { root, result, read: (p) => readFileSync(join(root, p), 'utf8') };
}

test('retains explicit Notion times and reads a validated homepage limit', (t) => {
	const row = article('first', 'first');
	row.properties['日期'] = { date: { start: '2026-12-02T23:07:00.000+08:00' } };
	const { result, read } = fixture(t, { articles: [row], homeLimit: '2' });
	assert.equal(result.status, 0, result.stderr);
	assert.equal(JSON.parse(read('src/data/site-content.json')).homePostLimit, 2);
	assert.match(read('content/posts/first.md'), /23:07:00.*\+08:00/);
	assert.match(read('content/posts/first.md'), /publishTime: true/);
	assert.doesNotMatch(read('content/posts/second.md'), /publishTime/);
});
test('invalid homepage limit falls back without blocking publishing', (t) => {
	const { result, read } = fixture(t, { homeLimit: '0' });
	assert.equal(result.status, 0, result.stderr);
	assert.equal(JSON.parse(read('src/data/site-content.json')).homePostLimit, 5);
});

test('pages through both Notion databases and publishes only allowed content', (t) => {
	const { root, result, read } = fixture(t, {
		second: [article('second', 'second'), article('draft', 'draft', { status: '草稿' }), article('page', 'page', { type: '页面' })],
		childName: '改名后', explicitId: true,
	});
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(readdirSync(join(root, 'content/projects')).sort(), ['published.md', 'showcase.md']);
	assert.deepEqual(readdirSync(join(root, 'content/posts')).sort(), ['.generated.json', 'first.md', 'second.md']);
	assert.doesNotMatch(read('content/projects/showcase.md'), /github.com/);
	assert.doesNotMatch(read('src/data/notion-content.json'), /draft-card|hidden-card/);
	assert.match(result.stdout, /发布清单/);
});

for (const [name, options, error] of [
	['duplicate slug on the second page', { second: [article('second', 'First!')] }, /重复的 slug/],
	['article database renamed without explicit ID', { childName: '改名后' }, /未找到唯一/],
	['article upload source is unavailable', { failBody: true }, /HTTP 503/],
	['partial Notion configuration', { retainMissing: true }, /Notion 配置不完整/],
]) {
	test('does not change existing output for ' + name, (t) => {
		const { root, result, read } = fixture(t, options);
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, error);
		assert.equal(read('src/data/notion-content.json'), '{"before":true}');
		assert.equal(read('content/posts/old.md'), 'old publication');
		assert.equal(existsSync(join(root, 'content/posts/first.md')), false);
	});
}

test('published images use a deduplicated site asset and old generated media is removed', (t) => {
	const { root, result, read } = fixture(t, { media: {} });
	assert.equal(result.status, 0, result.stderr);
	const names = readdirSync(join(root, 'public/notion-media'));
	assert.equal(names.length, 1);
	assert.match(names[0], /^[a-f0-9]{64}\.png$/);
	const article = read('content/posts/first.md');
	assert.equal(article.split('/notion-media/' + names[0]).length, 3);
	assert.match(article, /must-stay-external/);
	assert.doesNotMatch(article, /temporary|test-signature|amazonaws/);
});

for (const [name, media, expected] of [
	['expired URL', { failure: true }, /HTTP 403/],
	['unsupported host', { url: 'https://example.com/test.png' }, /host is not allowed/],
	['wrong content', { invalid: true }, /Unsupported Notion image/],
	['oversized image', { oversize: true }, /exceeds 12 MiB/],
]) {
	test('keeps prior output for ' + name, (t) => {
		const { root, result, read } = fixture(t, { media });
		assert.notEqual(result.status, 0);
		assert.match(result.stderr,expected);
		assert.doesNotMatch(result.stderr, /test-signature/);
		assert.equal(read('content/posts/old.md'), 'old publication');
		assert.deepEqual(readdirSync(join(root, 'public/notion-media')), ['0'.repeat(64) + '.png']);
	});
}

test('takes navigation labels and order from Notion and uses the same image asset for posts and project covers', (t) => {
	const navigation = [{ title: '作品', path: '/projects/' }, { title: '主页', path: '/' }];
	const { root, result, read } = fixture(t, { navigation, cover: true, media: {} });
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(JSON.parse(read('src/data/site-content.json')).navigation, navigation);
	const names = readdirSync(join(root, 'public/notion-media'));
	assert.equal(names.length, 1);
	assert.ok(read('content/projects/published.md').includes("cover: '/notion-media/" + names[0] + "'"));
	assert.doesNotMatch(read('src/data/notion-content.json'), /test-signature|private.png|coverFiles/);
	assert.equal(existsSync(join(root, 'content/projects/draft-card.md')), false);
});
for (const navigation of [
	[],
	[{ title: '替代链接', path: 'https://example.com/' }],
	[{ title: '首页', path: '/' }, { title: '重复', path: '/' }],
]) {
	test('rejects empty, external or duplicate Notion links before writing', (t) => {
		const { result, read } = fixture(t, { navigation });
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /网站导航/);
		assert.equal(read('src/data/notion-content.json'), '{"before":true}');
	});
}

test('publishes Notion release links and preserves the exact Notion section order and titles', (t) => {
	const sections = [{ title: '最近写了什么', path: '/posts/' }, { title: '我做的工具', path: '/projects/' }];
	const releaseUrl = 'https://github.com/JourneyHua/WinKit/releases';
	const { result, read } = fixture(t, { sections, releaseUrl });
	assert.equal(result.status, 0, result.stderr);
	const site = JSON.parse(read('src/data/site-content.json'));
	assert.deepEqual(site.homeSections, sections);
	assert.equal(site.projectsTitle, '工具和作品');
	assert.ok(read('content/projects/published.md').includes(releaseUrl));
	assert.doesNotMatch(read('content/projects/showcase.md'), /releaseUrl|private-release/);
	assert.doesNotMatch(read('src/data/notion-content.json'), /private-release/);
});

test('omits an empty public release link', (t) => {
	const { result, read } = fixture(t, { releaseUrl: null });
	assert.equal(result.status, 0, result.stderr);
	assert.doesNotMatch(read('content/projects/published.md'), /releaseUrl/);
});

test('rejects invalid public release URLs before writing output', (t) => {
	const { result, read } = fixture(t, { releaseUrl: 'javascript:void(0)' });
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /必须是公开的 HTTPS 链接/);
	assert.equal(read('src/data/notion-content.json'), '{"before":true}');
});

test('rejects duplicate homepage sections rather than silently hiding a section', (t) => {
	const sections = [{ title: '改标题', path: '/posts/' }, { title: '重复', path: '/posts/' }];
	const { result, read } = fixture(t, { sections });
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /「首页栏目」.*不可重复/);
	assert.equal(read('src/data/notion-content.json'), '{"before":true}');
});

test('never reads a password-protected body and produces only its route while normal posts still publish', (t) => {
	const { root, read, result } = fixture(t, {
		second: [article('second', 'second', { password:'never-save-this-test-password' })],
		failBody:true,
	});
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(JSON.parse(read('src/data/locked-posts.json')), ['second']);
	assert.deepEqual(readdirSync(join(root, 'content/posts')).sort(), ['.generated.json', 'first.md']);
	assert.doesNotMatch(read('src/data/notion-content.json') + read('src/data/locked-posts.json') + result.stdout, /never-save-this-test-password/);
});
