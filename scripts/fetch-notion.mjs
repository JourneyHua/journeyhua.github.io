// 从 Notion 拉取网站内容，生成 Astro Cactus 主题需要的文件。
// 有环境变量 NOTION_API_KEY / NOTION_PAGE_ID / NOTION_DATABASE_ID 时走 Notion API；
// 没有时用已提交的 src/data/notion-content.json 做兜底（本地构建、Vercel 预览都靠它），
// 保证无密钥环境下构建也能通过。
//
// 生成内容：
//   - content/projects/*.md：精选项目各一篇（3 公开 + 2 私有；frontmatter 带
//     public/featured/order/publishDate，公开的带 url；日期取 GitHub 公开
//     接口的真实 created_at，取不到时沿用已有 md 的日期，私有项目再没有才用
//     2026-11-10；不在精选列表里的旧 md 会被删掉）
//   - src/data/site-content.json：首页 hero 和项目页 lead 用的两段介绍
// 不改其它主题文件。
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const GITHUB_OWNER = 'JourneyHua';

const { NOTION_API_KEY, NOTION_PAGE_ID, NOTION_DATABASE_ID } = process.env;
const hasKeys = Boolean(NOTION_API_KEY && NOTION_PAGE_ID && NOTION_DATABASE_ID);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const jsonPath = join(root, 'src', 'data', 'notion-content.json');
const siteContentPath = join(root, 'src', 'data', 'site-content.json');
const projectsDir = join(root, 'content', 'projects');
const cnamePath = join(root, 'public', 'CNAME');

const plainText = (rich) => (rich ?? []).map((t) => t.plain_text ?? '').join('');
const yamlSq = (s) => `'${String(s).replace(/'/g, "''")}'`;

// ---------- 内容来源：Notion API，或已提交的 JSON 兜底 ----------
async function fetchFromNotion() {
	const headers = {
		Authorization: `Bearer ${NOTION_API_KEY}`,
		'Notion-Version': NOTION_VERSION,
		'Content-Type': 'application/json',
	};
	const dbRes = await fetch(`${NOTION_API}/databases/${NOTION_DATABASE_ID}/query`, {
		method: 'POST',
		headers,
		body: JSON.stringify({ page_size: 100 }),
	});
	if (!dbRes.ok) throw new Error(`查项目库失败：HTTP ${dbRes.status} ${await dbRes.text()}`);
	const db = await dbRes.json();
	const projects = db.results.map((row) => {
		const p = row.properties;
		return {
			name: plainText(p['名称']?.title),
			description: plainText(p['介绍']?.rich_text),
			stack: plainText(p['技术栈']?.rich_text),
			url: p['链接']?.url ?? '',
			public: p['公开']?.checkbox ?? false,
			featured: p['精选']?.checkbox ?? false,
		};
	});
	const pageRes = await fetch(`${NOTION_API}/blocks/${NOTION_PAGE_ID}/children?page_size=100`, { headers });
	if (!pageRes.ok) throw new Error(`读内容页失败：HTTP ${pageRes.status} ${await pageRes.text()}`);
	const blocks = (await pageRes.json()).results;
	const textAfterHeading = (heading) => {
		const i = blocks.findIndex(
			(b) => b.type.startsWith('heading_') && plainText(b[b.type]?.rich_text) === heading,
		);
		if (i < 0) return '';
		const next = blocks[i + 1];
		return next?.type === 'paragraph' ? plainText(next.paragraph?.rich_text) : '';
	};
	return {
		homeIntro: textAfterHeading('首页介绍'),
		projectsIntro: textAfterHeading('公开项目页介绍'),
		projects,
	};
}

let content;
if (hasKeys) {
	content = await fetchFromNotion();
	mkdirSync(dirname(jsonPath), { recursive: true });
	writeFileSync(jsonPath, JSON.stringify(content, null, '\t') + '\n');
	console.log(`已从 Notion 拉取并写入 ${jsonPath}：${content.projects.length} 个项目`);
} else {
	if (!existsSync(jsonPath)) {
		console.error('缺少环境变量 NOTION_API_KEY/NOTION_PAGE_ID/NOTION_DATABASE_ID，且没有 src/data/notion-content.json 兜底，无法生成内容');
		process.exit(1);
	}
	content = JSON.parse(readFileSync(jsonPath, 'utf8'));
	console.log(`无 Notion 密钥，用已提交的 ${jsonPath} 兜底：${content.projects.length} 个项目`);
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

const repoOf = (p) => p.url.split('/').filter(Boolean).pop();

// 精选顺序（首页展示顺序）：WinKit、声库、7zipContext、macKit、shengku-dist。
const ORDER = { WinKit: 1, '声库 music-library': 2, '7zipContext': 3, macKit: 4, 'shengku-dist': 5 };
const SLUGS = {
	WinKit: 'winkit',
	'声库 music-library': 'shengku',
	'7zipContext': '7zipcontext',
	macKit: 'mackit',
	'shengku-dist': 'shengku-dist',
};
const orderOf = (p) => ORDER[p.name] ?? 99;
const slugOf = (p) => SLUGS[p.name] ?? repoOf(p)?.toLowerCase() ?? p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');

// ---------- 生成项目 md（精选 ∪ 公开，共 5 篇：3 公开 + 2 私有精选） ----------
// 首页取 featured（4 个），项目页取 public（3 个），所以两个集合都要生成文件。
mkdirSync(projectsDir, { recursive: true });
const wanted = new Set();
const toGenerate = [...new Map([...featured, ...publicProjects].map((p) => [p.name, p])).values()];
for (const p of toGenerate) {
	const slug = slugOf(p);
	wanted.add(`${slug}.md`);
	const file = join(projectsDir, `${slug}.md`);
	let fallbackDate;
	if (existsSync(file)) {
		fallbackDate = readFileSync(file, 'utf8').match(/^publishDate: '([^']+)'/m)?.[1];
	}
	let date;
	if (p.public && p.url) {
		date = await repoCreatedDate(repoOf(p), fallbackDate);
	} else {
		// 私有项目没有公开仓库，沿用已有 md 的日期，再没有用 2026-11-10（与其它项目同批）。
		date = fallbackDate ?? '2026-11-10';
	}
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
		`order: ${orderOf(p)}`,
		`publishDate: ${yamlSq(date)}`,
		'---',
	);
	const body = p.public && p.url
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

// ---------- 生成首页 hero / 项目页 lead 用的 JSON ----------
mkdirSync(dirname(siteContentPath), { recursive: true });
writeFileSync(siteContentPath, JSON.stringify({ homeIntro, projectsIntro }, null, '\t') + '\n');
console.log(`已写入 ${siteContentPath}`);

// ---------- CNAME（GitHub Pages 自定义域名） ----------
writeFileSync(cnamePath, 'io.ihua.run\n');
console.log(`已写入 ${cnamePath}`);
