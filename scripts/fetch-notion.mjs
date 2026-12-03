// 从 Notion 拉取网站内容，生成 Astro Cactus 主题需要的文件。
// 有环境变量 NOTION_API_KEY / NOTION_PAGE_ID / NOTION_DATABASE_ID 时走 Notion API；
// 没有时用已提交的 src/data/notion-content.json 做兜底（本地构建、Vercel 预览都靠它），
// 保证无密钥环境下构建也能通过。
//
// 项目：已发布 = 公开仓库项目；公开展示 = 可公开介绍但不链接仓库；
// 精选只控制已准许展示的项目是否上首页，草稿/隐藏永不进入产物。
// 已发布的密码文章只生成入口；正文不会被抓取或打包。
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { blocksToMarkdown, resolveArticleSync } from './notion-blocks-to-md.mjs';
import { createNotionImageStore } from './notion-image-store.mjs';

const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const GITHUB_OWNER = 'JourneyHua';

const { NOTION_API_KEY, NOTION_PAGE_ID, NOTION_DATABASE_ID, NOTION_ARTICLES_DATABASE_ID } = process.env;
const requiredKeys = [NOTION_API_KEY, NOTION_PAGE_ID, NOTION_DATABASE_ID];
const hasKeys = requiredKeys.every(Boolean);
if (!hasKeys && (requiredKeys.some(Boolean) || NOTION_ARTICLES_DATABASE_ID)) {
	throw new Error('Notion 配置不完整；请提供全部必填环境变量，或全部留空以使用本地快照');
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const jsonPath = join(root, 'src', 'data', 'notion-content.json');
const siteContentPath = join(root, 'src', 'data', 'site-content.json');
const lockedPath = join(root, 'src', 'data', 'locked-posts.json');
const projectsDir = join(root, 'content', 'projects');
const postsDir = join(root, 'content', 'posts');
const postsManifestPath = join(postsDir, '.generated.json');
const cnamePath = join(root, 'public', 'CNAME');

const plainText = (rich) => (rich ?? []).map((t) => t.plain_text ?? '').join('');
const yamlSq = (s) => `'${String(s).replace(/'/g, "''")}'`;
const slugify = (s) =>
	String(s ?? '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

// ---------- 旧列名 / 旧 JSON 的兜底 ----------
// 精选顺序（首页展示顺序）：WinKit、声库、7zipContext、macKit、shengku-dist。
const ORDER = { WinKit: 1, '声库 music-library': 2, '7zipContext': 3, macKit: 4, 'shengku-dist': 5 };
const SLUGS = {
	WinKit: 'winkit',
	'声库 music-library': 'shengku',
	'7zipContext': '7zipcontext',
	macKit: 'mackit',
	'shengku-dist': 'shengku-dist',
};
const repoOf = (p) => p.url.split('/').filter(Boolean).pop();
const isShowcase = (p) => p.status === '公开展示';
const isPublishableProject = (p) => p.public || isShowcase(p);
const slugOfProject = (p) =>
	SLUGS[p.name] ?? repoOf(p)?.toLowerCase() ?? slugify(p.name) ?? 'project';

function normalizeProject(row) {
	const p = row.properties;
	const name = plainText(p['名称']?.title);
	const description = plainText(p['摘要']?.rich_text ?? p['介绍']?.rich_text);
	const tags = p['标签']?.multi_select?.map((t) => t.name) ?? [];
	const stack = tags.length ? tags.join(' / ') : plainText(p['技术栈']?.rich_text);
	const url = p['链接']?.url ?? '';
	const status = p['状态']?.select?.name ?? (p['公开']?.checkbox ? '已发布' : '草稿');
	const featured = p['精选']?.checkbox ?? false;
	const slug = plainText(p['slug']?.rich_text) || slugOfProject({ name, url });
	const date = p['日期']?.date?.start ?? null;
	const order = p['排序']?.number ?? ORDER[name] ?? 99;
	const coverFiles = p['封面']?.files ?? [];
	const releaseUrl = p['下载与版本说明']?.url ?? '';
	return { name, description, stack, url, status, public: status === '已发布', featured, slug, date, order, coverFiles, releaseUrl };
}

// 旧版 JSON 里的项目只有 name/description/stack/url/public/featured，补齐缺失字段。
function coerceProject(entry) {
	const status = entry.status ?? (entry.public ? '已发布' : '草稿');
	return {
		name: entry.name ?? '',
		description: entry.description ?? '',
		stack: entry.stack ?? '',
		url: entry.url ?? '',
		status,
		public: status === '已发布',
		featured: entry.featured ?? false,
		slug: entry.slug || slugOfProject(entry),
		date: entry.date ?? null,
		order: entry.order ?? ORDER[entry.name] ?? 99,
		coverFiles: entry.coverFiles ?? [],
		releaseUrl: entry.releaseUrl ?? '',
	};
}

function normalizeArticle(row) {
	const p = row.properties;
	return {
		id: row.id,
		title: plainText(p['标题']?.title),
		type: p['类型']?.select?.name ?? '',
		status: p['状态']?.select?.name ?? '草稿',
		summary: plainText(p['摘要']?.rich_text),
		slug: plainText(p['slug']?.rich_text),
		category: p['分类']?.select?.name ?? '',
		date: p['日期']?.date?.start ?? null,
		tags: p['标签']?.multi_select?.map((t) => t.name) ?? [],
		hasPassword: Boolean(plainText(p['密码']?.rich_text).trim()),
		createdTime: row.created_time,
	};
}

// ---------- 内容来源：Notion API，或已提交的 JSON 兜底 ----------
async function notionFetch(path, { method = 'GET', body = null } = {}) {
	const res = await fetch(`${NOTION_API}${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${NOTION_API_KEY}`,
			'Notion-Version': NOTION_VERSION,
			'Content-Type': 'application/json',
		},
		...(body ? { body: JSON.stringify(body) } : {}),
	});
	if (!res.ok) throw new Error(`Notion ${path} 失败：HTTP ${res.status} ${await res.text()}`);
	return res.json();
}

// 取一个块的全部子块（含分页）；带子块的块再递归取一层子块（列表嵌套、引用、Toggle 用）。
async function fetchBlocksRecursive(blockId, depth = 0, maxDepth = 1) {
	let blocks = [];
	let cursor = null;
	do {
		const page = await notionFetch(
			`/blocks/${blockId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`,
		);
		blocks = blocks.concat(page.results);
		cursor = page.has_more ? page.next_cursor : null;
	} while (cursor);
	if (depth < maxDepth) {
		for (const b of blocks) {
			// Do not resolve synchronized content from another page/workspace into a public article.
			if (b.type === 'synced_block' && b.synced_block?.synced_from) continue;
			if (b.has_children && !['table', 'child_page', 'child_database'].includes(b.type)) {
				b.children = await fetchBlocksRecursive(b.id, depth + 1, maxDepth);
			} else if (b.type === 'table') {
				b.children = await fetchBlocksRecursive(b.id, depth + 1, maxDepth);
			}
		}
	}
	return blocks;
}

async function queryDatabase(databaseId) {
	const results = [];
	const seen = new Set();
	let cursor;
	do {
		const page = await notionFetch(`/databases/${databaseId}/query`, {
			method: 'POST',
			body: { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
		});
		if (!Array.isArray(page.results) || typeof page.has_more !== 'boolean') {
			throw new Error('Notion 数据库返回格式异常，取消生成');
		}
		results.push(...page.results);
		if (!page.has_more) break;
		cursor = page.next_cursor;
		if (!cursor || seen.has(cursor)) throw new Error('Notion 数据库分页游标缺失或重复');
		seen.add(cursor);
	} while (cursor);
	return results;
}

function parseHomePostLimit(value) {
	const raw = String(value ?? '').trim();
	if (!raw) return 5;
	if (!/^(?:[1-9]|[1-4][0-9]|50)$/.test(raw)) {
		console.warn('「首页文章篇数」须为 1–50 的整数，使用默认值 5');
		return 5;
	}
	return Number(raw);
}

const DEFAULT_HOME_SECTIONS = [{"title":"精选项目","path":"/projects/"},{"title":"最新文章","path":"/posts/"}];

// A linked list provides a stable section key independently of its editable label.
function readLinkedList(blocks, name, paths, fallback) {
	const headings = blocks.flatMap((b, i) =>
		b.type.startsWith('heading_') && plainText(b[b.type]?.rich_text).trim() === name ? [i] : [],
	);
	if (!headings.length && fallback) return fallback;
	if (headings.length !== 1) throw new Error('请在「个人站内容」中保留唯一的「' + name + '」标题');
	const items = [];
	const seen = new Set();
	const base = 'https://io.ihua.run';
	for (const block of blocks.slice(headings[0] + 1)) {
		if (block.type !== 'bulleted_list_item') break;
		const rich = block.bulleted_list_item?.rich_text ?? [];
		const title = plainText(rich).trim();
		const urls = new Set(rich.filter((part) => part.plain_text?.trim()).map((part) => part.href ?? part.text?.link?.url));
		const [href] = urls;
		const path = typeof href === 'string' && href.startsWith(base + '/') ? href.slice(base.length) : null;
		if (!title || title.length > 24 || urls.size !== 1 || !paths.includes(path) || seen.has(path)) {
			throw new Error('「' + name + '」每一项需使用原本站链接，不可重复，名称最多 24 字');
		}
		items.push({ title, path });
		seen.add(path);
	}
	if (!items.length || (fallback && items.length !== paths.length)) {
		throw new Error('「' + name + '」须保留' + (fallback ? '两个' : '至少一个') + '带本站链接的项目符号');
	}
	return items;
}

function validateReleaseUrl(project) {
	if (!project.public || !project.releaseUrl) return;
	let url;
	try { url = new URL(project.releaseUrl); } catch {}
	if (!url || url.protocol !== 'https:' || url.username || url.password || /[\s\\]/.test(project.releaseUrl)) {
		throw new Error('项目「' + project.name + '」的「下载与版本说明」必须是公开的 HTTPS 链接');
	}
}
async function fetchFromNotion() {
	const projects = (await queryDatabase(NOTION_DATABASE_ID)).map(normalizeProject);
	const blocks = await fetchBlocksRecursive(NOTION_PAGE_ID);
	const textAfterHeading = (heading) => {
		const i = blocks.findIndex(
			(b) => b.type.startsWith('heading_') && plainText(b[b.type]?.rich_text) === heading,
		);
		if (i < 0) return '';
		const next = blocks[i + 1];
		return next?.type === 'paragraph' ? plainText(next.paragraph?.rich_text) : '';
	};
	const articleCandidates = blocks.filter(
		(b) => b.type === 'child_database' && b.child_database?.title === '文章',
	);
	const articleDatabaseId = NOTION_ARTICLES_DATABASE_ID || (
		articleCandidates.length === 1 ? articleCandidates[0].id : null
	);
	if (!articleDatabaseId) {
		throw new Error('未找到唯一「文章」库；请检查库名称，或配置 NOTION_ARTICLES_DATABASE_ID');
	}
	const articleRows = await queryDatabase(articleDatabaseId);
	if (articleRows.some(({ properties }) => !properties?.['标题']?.title || !properties?.['状态'] || !properties?.['类型'])) {
		throw new Error('文章库字段不匹配，需包含「标题」「状态」「类型」，取消发布');
	}
	const articles = articleRows.map(normalizeArticle);
	return {
		homeIntro: textAfterHeading('首页介绍'),
		projectsIntro: textAfterHeading('公开项目页介绍'),
		projectsTitle: textAfterHeading('项目页标题').trim() || '公开项目',
		homePostLimit: parseHomePostLimit(textAfterHeading('首页文章篇数')),
		homeSections: readLinkedList(blocks, '首页栏目', ['/projects/', '/posts/'], DEFAULT_HOME_SECTIONS),
		navigation: readLinkedList(blocks, '网站导航', ['/', '/about/', '/projects/', '/posts/']),
		projects,
		articles,
	};
}

const content = hasKeys
	? await fetchFromNotion()
	: JSON.parse(readFileSync(jsonPath, 'utf8'));
const { homeIntro, projectsIntro, navigation, projectsTitle = '公开项目', homeSections = DEFAULT_HOME_SECTIONS } = content;
const homePostLimit = parseHomePostLimit(content.homePostLimit);
if (!homeIntro?.trim() || !projectsIntro?.trim()) {
	throw new Error('内容里没找到“首页介绍”或“公开项目页介绍”');
}

function validateSlug(slug, seen, kind) {
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug ?? '')) {
		throw new Error(`${kind}的 slug 无效，请使用小写字母、数字及连字符`);
	}
	if (seen.has(slug)) throw new Error(`${kind}有重复的 slug：${slug}`);
	seen.add(slug);
}

const projectSlugs = new Set();
const toGenerate = content.projects
	.map(coerceProject)
	.filter(isPublishableProject)
	.sort((a, b) => a.order - b.order);
if (!toGenerate.length) throw new Error('未发现可公开的项目，拒绝覆盖网站');
for (const p of toGenerate) {
	if (!p.name.trim()) throw new Error('已公开项目缺少名称');
	validateSlug(p.slug, projectSlugs, '项目');
	validateReleaseUrl(p);
}

const articleSlugs = new Set();
const publishable = (content.articles ?? [])
	.filter((a) => a.type === '文章' && a.status === '已发布')
	.map((a) => {
		if (!a.title.trim()) throw new Error('已发布文章缺少标题');
		const slug = slugify(a.slug) || slugify(a.title) || a.id.replace(/-/g, '').slice(0, 8);
		validateSlug(slug, articleSlugs, '文章');
		if (a.hasPassword && a.slug !== slug) throw new Error('密码文章需要填写唯一的小写英文 slug');
		return { ...a, slug };
	});
const prevGenerated = hasKeys && existsSync(postsManifestPath)
	? JSON.parse(readFileSync(postsManifestPath, 'utf8'))
	: [];
if (!Array.isArray(prevGenerated) || prevGenerated.some(
	(file) => typeof file !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(file),
)) throw new Error('文章生成清单格式无效');
const lockedSlugs = publishable.filter(a => a.hasPassword).map(a => a.slug);
const publicPosts = publishable.filter(a => !a.hasPassword);
for (const a of publishable) {
	const file = `${a.slug}.md`;
	if (existsSync(join(postsDir, file)) && !prevGenerated.includes(file)) {
		throw new Error(`文章 slug 与现有非同步文件冲突：${a.slug}`);
	}
}
// 先拉齐所有正文；任何源站错误都在写文件前中止。
const imageStore = createNotionImageStore(join(root, 'public', 'notion-media'));
const projectCovers = new Map();
for (const p of toGenerate) {
	if (!hasKeys || !p.coverFiles.length) continue;
	const [file] = p.coverFiles;
	if (file?.type !== 'file' || !file.file?.url) {
		throw new Error('项目「封面」请直接上传图片文件，不要使用外部链接');
	}
	const coverBlock = { type: 'image', image: { type: 'file', file: file.file } };
	await imageStore.rewrite([coverBlock]);
	projectCovers.set(p.slug, coverBlock.image.url);
}
const articleBodies = new Map();
for (const a of publicPosts) {
	const blocks = resolveArticleSync(await fetchBlocksRecursive(a.id, 0, 6));
	await imageStore.rewrite(blocks);
	articleBodies.set(a.slug, blocksToMarkdown(blocks));
}
console.log(`发布清单：项目 ${[...projectSlugs].join(', ')}；${hasKeys ? `文章 ${publicPosts.map(a => a.slug).join(', ') || '无'}` : '文章沿用仓库快照'}`);
if (hasKeys) {
	mkdirSync(dirname(jsonPath), { recursive: true });
	const projects = toGenerate.map(({ coverFiles, ...p }) => ({ ...p, url: p.public ? p.url : '', releaseUrl: p.public ? p.releaseUrl : '' }));
	writeFileSync(jsonPath, JSON.stringify({ homeIntro, projectsIntro, projectsTitle, homeSections, homePostLimit, navigation, projects }, null, '\t') + '\n');
}

// ---------- GitHub 仓库真实建库日期（公开接口，无需认证） ----------
async function repoCreatedDate(repo, fallback) {
	try {
		const res = await fetch(`https://api.github.com/repos/${GITHUB_OWNER}/${repo}`, {
			headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'fetch-notion' },
		});
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const data = await res.json();
		return String(data.created_at).slice(0, 10);
	} catch (err) {
		console.warn(`取 ${repo} 的 created_at 失败（${err.message}），沿用 ${fallback ?? '今天'}`);
		return fallback ?? new Date().toISOString().slice(0, 10);
	}
}

async function resolveProjectDate(p, file) {
	if (p.date) return p.date.slice(0, 10);
	let fallbackDate;
	if (file && existsSync(file)) {
		fallbackDate = readFileSync(file, 'utf8').match(/^publishDate: '([^']+)'/m)?.[1];
	}
	if (p.public && p.url) {
		return repoCreatedDate(repoOf(p), fallbackDate);
	}
	// 私有项目没有公开仓库，沿用已有 md 的日期，再没有用 2026-11-10（与其它项目同批）。
	return fallbackDate ?? '2026-11-10';
}

// ---------- 仅生成显式公开的项目 ----------
mkdirSync(projectsDir, { recursive: true });
const wanted = new Set();
for (const p of toGenerate) {
	const slug = p.slug;
	wanted.add(`${slug}.md`);
	const file = join(projectsDir, `${slug}.md`);
	const date = await resolveProjectDate(p, file);
	const fm = [
		'---',
		`title: ${yamlSq(p.name)}`,
		`description: ${yamlSq(p.description)}`,
		`stack: ${yamlSq(p.stack)}`,
	];
	if (p.public && p.url) {
		fm.push(`url: ${yamlSq(p.url)}`);
	}
	if (p.public && p.releaseUrl) fm.push('releaseUrl: ' + yamlSq(p.releaseUrl));
	if (projectCovers.has(slug)) fm.push(`cover: ${yamlSq(projectCovers.get(slug))}`);
	fm.push(
		`public: ${p.public}`,
		`featured: ${p.featured}`,
		`order: ${p.order}`,
		`publishDate: ${yamlSq(date)}`,
		'---',
	);
	const body =
		p.public && p.url
			? `${p.description}\n\n仓库：[${GITHUB_OWNER}/${repoOf(p)}](${p.url})\n`
			: `${p.description}\n`;
	writeFileSync(file, `${fm.join('\n')}\n\n${body}`);
	console.log(`已生成 ${file}（${date}，公开=${p.public}）`);
}
for (const file of readdirSync(projectsDir)) {
	if (file.endsWith('.md') && !wanted.has(file)) {
		rmSync(join(projectsDir, file));
		console.log(`已删除不在精选列表里的项目文件 ${file}`);
	}
}

// ---------- 生成文章 md（只在有密钥时；无密钥不生成不删除） ----------
if (hasKeys) {
	imageStore.save();
	mkdirSync(postsDir, { recursive: true });
	const wantedPosts = new Set();
	for (const a of publicPosts) {
		const { slug } = a;
		wantedPosts.add(`${slug}.md`);
		const title = a.title.length > 60 ? a.title.slice(0, 57) + '...' : a.title;
		if (a.title.length > 60) console.warn(`文章标题超 60 字已截断：${a.title}`);
		const rawDate = a.date ?? a.createdTime ?? new Date().toISOString();
		const withTime = Boolean(a.date && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(a.date));
		// The API normally includes an offset. Interpret floating local times in the site timezone.
		const date = withTime
			? (/(?:Z|[+-]\d{2}:\d{2})$/.test(rawDate) ? rawDate : rawDate + '+08:00')
			: rawDate.slice(0, 10);
		const fm = [
			'---',
			`title: ${yamlSq(title)}`,
			`description: ${yamlSq(a.summary)}`,
			`publishDate: ${yamlSq(date)}`,
			...(withTime ? ['publishTime: true'] : []),
		];
		if (a.tags.length) fm.push(`tags: [${a.tags.map((t) => yamlSq(t)).join(', ')}]`);
		fm.push('---');
		const body = articleBodies.get(slug);
		writeFileSync(join(postsDir, `${slug}.md`), `${fm.join('\n')}\n\n${body}`);
		console.log(`已生成 content/posts/${slug}.md（${date}，${a.tags.length} 个标签）`);
	}
	for (const file of prevGenerated) {
		if (!wantedPosts.has(file) && existsSync(join(postsDir, file))) {
			rmSync(join(postsDir, file));
			console.log(`已删除下线文章 ${file}`);
		}
	}
	writeFileSync(lockedPath, JSON.stringify(lockedSlugs.sort(), null, '\t') + '\n');
	writeFileSync(postsManifestPath, JSON.stringify([...wantedPosts].sort(), null, '\t') + '\n');
	console.log(`文章清单已写入 ${postsManifestPath}：${wantedPosts.size} 篇`);
}

// ---------- 生成首页 hero / 项目页 lead 用的 JSON ----------
mkdirSync(dirname(siteContentPath), { recursive: true });
writeFileSync(siteContentPath, JSON.stringify({ homeIntro, projectsIntro, projectsTitle, homeSections, homePostLimit, navigation }, null, '\t') + '\n');
console.log(`已写入 ${siteContentPath}`);

// ---------- CNAME（GitHub Pages 自定义域名） ----------
writeFileSync(cnamePath, 'io.ihua.run\n');
console.log(`已写入 ${cnamePath}`);
