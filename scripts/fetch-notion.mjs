// 从 Notion 拉取网站内容，生成 src/data/notion-content.json。
// 在 GitHub Actions 构建时运行，需要环境变量：
//   NOTION_API_KEY      Notion 集成 token（仓库 Secrets）
//   NOTION_PAGE_ID      「个人站内容」页的 id（仓库 Secrets）
//   NOTION_DATABASE_ID  「项目」库的数据源 id（仓库 Secrets）
// 本地没有这三个变量时直接报错退出，不静默用旧数据。
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = 'https://api.notion.com/v1';
const VERSION = '2022-06-28';

const { NOTION_API_KEY, NOTION_PAGE_ID, NOTION_DATABASE_ID } = process.env;
for (const [name, value] of Object.entries({ NOTION_API_KEY, NOTION_PAGE_ID, NOTION_DATABASE_ID })) {
	if (!value) {
		console.error(`缺少环境变量 ${name}，无法从 Notion 拉取内容`);
		process.exit(1);
	}
}

const headers = {
	Authorization: `Bearer ${NOTION_API_KEY}`,
	'Notion-Version': VERSION,
	'Content-Type': 'application/json',
};

const plainText = (rich) => (rich ?? []).map((t) => t.plain_text ?? '').join('');

async function queryDatabase() {
	const res = await fetch(`${API}/databases/${NOTION_DATABASE_ID}/query`, {
		method: 'POST',
		headers,
		body: JSON.stringify({ page_size: 100 }),
	});
	if (!res.ok) throw new Error(`查项目库失败：HTTP ${res.status} ${await res.text()}`);
	const data = await res.json();
	return data.results.map((row) => {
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
}

async function readPageIntros() {
	const res = await fetch(`${API}/blocks/${NOTION_PAGE_ID}/children?page_size=100`, { headers });
	if (!res.ok) throw new Error(`读内容页失败：HTTP ${res.status} ${await res.text()}`);
	const data = await res.json();
	const blocks = data.results;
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
	};
}

const [projects, intros] = await Promise.all([queryDatabase(), readPageIntros()]);

if (projects.length === 0) throw new Error('项目库是空的，拒绝生成空内容');
if (!intros.homeIntro || !intros.projectsIntro) {
	throw new Error('内容页里没找到“首页介绍”或“公开项目页介绍”后的段落');
}

const outDir = dirname(fileURLToPath(import.meta.url));
const outPath = join(outDir, '..', 'src', 'data', 'notion-content.json');
writeFileSync(outPath, JSON.stringify({ ...intros, projects }, null, '\t') + '\n');
console.log(`已写入 ${outPath}：${projects.length} 个项目`);
