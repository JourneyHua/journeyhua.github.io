import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Keep the upstream revision and SHA-256 values in sync when updating Cactus assets.
const RAW = 'https://raw.githubusercontent.com/chrismwilliams/astro-theme-cactus/a6f7485cf89de38cea647a1809691fd23c4dfb5c';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = [
	['src/assets/roboto-mono-700.ttf', '1af3ab6150330d6d9610c220bad84bf787eb0eec9ad8111439fd9061f54877f4'],
	['src/assets/roboto-mono-regular.ttf', 'e5cde272fc50de9904ab0816462a1234bc1c45635b56f65d8c0c654f0f671773'],
	['public/social-card.png', '1c642ae3a0a89c43f4c256184aed78db5bfe15591b58e885155d456970c7ae88'],
];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
for (const [rel, expected] of ASSETS) {
	const dest = join(root, rel);
	if (existsSync(dest) && sha256(readFileSync(dest)) === expected) continue;
	const response = await fetch(RAW + '/' + rel, { redirect: 'error', signal: AbortSignal.timeout(30000) });
	if (!response.ok) throw new Error('Cactus asset HTTP ' + response.status + ': ' + rel);
	const bytes = Buffer.from(await response.arrayBuffer());
	if (sha256(bytes) !== expected) throw new Error('Cactus asset SHA-256 mismatch: ' + rel);
	mkdirSync(dirname(dest), { recursive: true });
	writeFileSync(dest, bytes);
}
