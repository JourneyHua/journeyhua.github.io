// 从 Notion 拉取网站内容，生成 Astro Cactus 主题需要的文件。
// 有环境变量 NOTION_API_KEY / NOTION_PAGE_ID / NOTION_DATABASE_ID 时走 Notion API；
// 没有时用已提交的 src/data/notion-content.json 做兜底（本地构建、Vercel 预览都靠它），
// 保证无密钥环境下构建也能通过。
//
// 生成内容：
//   - content/projects/*.md：精选 ∪ 公开的项目（frontmatter 带 public/featured/order/publishDate，公开的带 url）
//   - content/posts/*.md：文章库里 类型=文章 且 状态=已发布 的文章（frontmatter 带 publishDate/tags/description，正文由 Notion 块转 Markdown）
//   - src/data/site-content.json：首页 hero 和项目页 lead 用的两段介绍
// 不改其它主题文件。
//
// 项目库（NotionNext 式结构）：名称 / 摘要 / 标签（多选）/ 链接 / 状态（已发布/草稿/隐藏）/ 精选 / 日期 / slug / 排序
//   兼容旧列名：介绍→摘要、公开（勾选）→状态、技术栈（文本）→标签；旧库没迁完也能读。
//   状态语义：已发布=上 /projects；草稿=不上 /projects，精选的仍在首页；隐藏=完全不上站。
// 文章库（NotionNext 10 列）：标题 / 类型（文章/页面）/ 状态（已发布/草稿/隐藏）/ 摘要 / slug / 分类 / 日期 / 标签 / 图标 / 密码
//   文章库是「个人站内容」页下的子数据库，脚本从页面子块里发现它，不用再加密钥。
//   类型=页面 的行暂时跳过（以后可接单页）；只有 类型=文章 且 状态=已发布 的才生成。
//
// 改动顺序注意：先提交这个脚本（它新旧列名都认），再改 Notion 库结构；反过来会让
// 中间一次自动部署把项目全刷掉。无密钥时文章不生成不删除，只动项目（靠 JSON 兜底）。
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { blocksToMarkdown } from './notion-blocks-to-md.mjs';

const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const GITHUB_OWNER = 'JourneyHua';

const { NOTION_API_KEY, NOTION_PAGE_ID, NOTION_DATABASE_ID } = process.env;
const hasKeys = Boolean(NOTION_API_KEY && NOTION_PAGE_ID && NOTION_DATABASE_ID);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const jsonPath = join(root, 'src', 'data', 'notion-content.json');
const siteContentPath = join(root, 'src', 'data', 'site-content.json');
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
	return { name, description, stack, url, status, public: status === '已发布', featured, slug, date, order };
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
	};
}

function normalizeArticle(row) {
	const p = row.properties;
	return {
		id: row.id,
		title: plainText(p['标题']?.title),
		type: p['类型']?.select?.name ?? '文章',
		status: p['状态']?.select?.name ?? '草稿',
		summary: plainText(p['摘要']?.rich_text),
		slug: plainText(p['slug']?.rich_text),
		category: p['分类']?.select?.name ?? '',
		date: p['日期']?.date?.start ?? null,
		tags: p['标签']?.multi_select?.map((t) => t.name) ?? [],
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
async function fetchBlocksRecursive(blockId, depth = 0) {
	let blocks = [];
	let cursor = null;
	do {
		const page = await notionFetch(
			`/blocks/${blockId}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ''}`,
		);
		blocks = blocks.concat(page.results);
		cursor = page.has_more ? page.next_cursor : null;
	} while (cursor);
	if (depth < 1) {
		for (const b of blocks) {
			if (b.has_children && !['table', 'child_page', 'child_database'].includes(b.type)) {
				b.children = await fetchBlocksRecursive(b.id, depth + 1);
			} else if (b.type === 'table') {
				b.children = await fetchBlocksRecursive(b.id, depth + 1);
			}
		}
	}
	return blocks;
}

async function fetchFromNotion() {
	const db = await notionFetch(`/databases/${NOTION_DATABASE_ID}/query`, {
		method: 'POST',
		body: { page_size: 100 },
	});
	const projects = db.results.map(normalizeProject).filter((p) => p.name && p.status !== '隐藏');
	const blocks = await fetchBlocksRecursive(NOTION_PAGE_ID);
	const textAfterHeading = (heading) => {
		const i = blocks.findIndex(
			(b) => b.type.startsWith('heading_') && plainText(b[b.type]?.rich_text) === heading,
		);
		if (i < 0) return '';
		const next = blocks[i + 1];
		return next?.type === 'paragraph' ? plainText(next.paragraph?.rich_text) : '';
	};
	// 文章库：内容页下的子数据库，标题为「文章」
	const articlesDb = blocks.find(
		(b) => b.type === 'child_database' && b.child_database?.title === '文章',
	);
	let articles = [];
	if (articlesDb) {
		const adb = await notionFetch(`/databases/${articlesDb.id}/query`, {
			method: 'POST',
			body: { page_size: 100 },
		});
		articles = adb.results.map(normalizeArticle).filter((a) => a.title);
		console.log(`文章库 ${articlesDb.id}：${articles.length} 篇`);
	} else {
		console.log('内容页下没找到「文章」子数据库，跳过文章生成');
	}
	return {
		homeIntro: textAfterHeading('首页介绍'),
		projectsIntro: textAfterHeading('公开项目页介绍'),
		projects,
		articles,
	};
}

let content;
let articles = [];
if (hasKeys) {
	content = await fetchFromNotion();
	articles = content.articles ?? [];
	mkdirSync(dirname(jsonPath), { recursive: true });
	writeFileSync(
		jsonPath,
		JSON.stringify(
			{ homeIntro: content.homeIntro, projectsIntro: content.projectsIntro, projects: content.projects },
			null,
			'\t',
		) + '\n',
	);
	console.log(`已从 Notion 拉取并写入 ${jsonPath}：${content.projects.length} 个项目，${articles.length} 篇文章`);
} else {
	if (!existsSync(jsonPath)) {
		console.error('缺少环境变量 NOTION_API_KEY/NOTION_PAGE_ID/NOTION_DATABASE_ID，且没有 src/data/notion-content.json 兜底，无法生成内容');
		process.exit(1);
	}
	content = JSON.parse(readFileSync(jsonPath, 'utf8'));
	content.projects = (content.projects ?? []).map(coerceProject).filter((p) => p.name && p.status !== '隐藏');
	console.log(`无 Notion 密钥，用已提交的 ${jsonPath} 兜底：${content.projects.length} 个项目（文章不生成不删除）`);
}

const { homeIntro, projectsIntro, projects } = content;
if (projects.length === 0) throw new Error('项目库是空的，拒绝生成空内容');
if (!homeIntro || !projectsIntro) {
	throw new Error('内容里没找到“首页介绍”或“公开项目页介绍”');
}

const featured = projects.filter((p) => p.featured);
const publicProjects = projects.filter((p) => p.public);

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

// ---------- 生成项目 md（精选 ∪ 公开） ----------
// 首页取 featured，项目页取 public，所以两个集合都要生成文件。
mkdirSync(projectsDir, { recursive: true });
const wanted = new Set();
const toGenerate = [...new Map([...featured, ...publicProjects].map((p) => [p.name, p])).values()].sort(
	(a, b) => a.order - b.order,
);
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
	mkdirSync(postsDir, { recursive: true });
	const prevGenerated = existsSync(postsManifestPath)
		? JSON.parse(readFileSync(postsManifestPath, 'utf8'))
		: [];
	const wantedPosts = new Set();
	const publishable = articles.filter((a) => a.type === '文章' && a.status === '已发布');
	for (const a of publishable) {
		const slug = slugify(a.slug) || slugify(a.title) || a.id.replace(/-/g, '').slice(0, 8);
		wantedPosts.add(`${slug}.md`);
		const title = a.title.length > 60 ? a.title.slice(0, 57) + '...' : a.title;
		if (a.title.length > 60) console.warn(`文章标题超 60 字已截断：${a.title}`);
		const date = (a.date ?? a.createdTime ?? new Date().toISOString()).slice(0, 10);
		const fm = [
			'---',
			`title: ${yamlSq(title)}`,
			`description: ${yamlSq(a.summary)}`,
			`publishDate: ${yamlSq(date)}`,
		];
		if (a.tags.length) fm.push(`tags: [${a.tags.map((t) => yamlSq(t)).join(', ')}]`);
		fm.push('---');
		const blocks = await fetchBlocksRecursive(a.id);
		const body = blocksToMarkdown(blocks);
		writeFileSync(join(postsDir, `${slug}.md`), `${fm.join('\n')}\n\n${body}`);
		console.log(`已生成 content/posts/${slug}.md（${date}，${a.tags.length} 个标签）`);
	}
	for (const file of prevGenerated) {
		if (!wantedPosts.has(file) && existsSync(join(postsDir, file))) {
			rmSync(join(postsDir, file));
			console.log(`已删除下线文章 ${file}`);
		}
	}
	writeFileSync(postsManifestPath, JSON.stringify([...wantedPosts].sort(), null, '\t') + '\n');
	console.log(`文章清单已写入 ${postsManifestPath}：${wantedPosts.size} 篇`);
}

// ---------- 生成首页 hero / 项目页 lead 用的 JSON ----------
mkdirSync(dirname(siteContentPath), { recursive: true });
writeFileSync(siteContentPath, JSON.stringify({ homeIntro, projectsIntro }, null, '\t') + '\n');
console.log(`已写入 ${siteContentPath}`);

// ---------- CNAME（GitHub Pages 自定义域名） ----------
writeFileSync(cnamePath, 'io.ihua.run\n');
console.log(`已写入 ${cnamePath}`);
