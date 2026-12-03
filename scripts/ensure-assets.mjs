// 构建时补齐 GitHub 连接器传不了的二进制文件（字体、默认 OG 图）。
// 这些文件不在分支里；缺失时从主题上游仓库下载，存在则跳过。
// 本地已有文件时不做任何事；Vercel / GitHub Actions 构建时靠它补齐。
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const RAW = 'https://raw.githubusercontent.com/chrismwilliams/astro-theme-cactus/main';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const ASSETS = [
	['src/assets/roboto-mono-700.ttf', `${RAW}/src/assets/roboto-mono-700.ttf`],
	['src/assets/roboto-mono-regular.ttf', `${RAW}/src/assets/roboto-mono-regular.ttf`],
	['public/social-card.png', `${RAW}/public/social-card.png`],
];

for (const [rel, url] of ASSETS) {
	const dest = join(root, rel);
	if (existsSync(dest)) {
		console.log(`已有 ${rel}，跳过`);
		continue;
	}
	mkdirSync(dirname(dest), { recursive: true });
	const res = await fetch(url, { headers: { 'User-Agent': 'ensure-assets' } });
	if (!res.ok) throw new Error(`下载 ${rel} 失败：HTTP ${res.status}`);
	writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
	console.log(`已下载 ${rel}`);
}
