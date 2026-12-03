import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const imagePath = '/notion-media/';
const perImageLimit = 12 * 1024 * 1024;
const totalLimit = 128 * 1024 * 1024;
const contentTypes = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };
const validName = /^[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif)$/;
const directHosts = new Set([
	'file.notion.so', 'secure.notion-static.com',
	'secure.notion-static.com.s3.us-west-2.amazonaws.com',
	'prod-files-secure.s3.us-west-2.amazonaws.com',
	'prod-files-secure.s3.amazonaws.com',
]);
const s3Hosts = new Set(['s3.us-west-2.amazonaws.com', 's3.amazonaws.com']);

function isNotionImageUrl(source) {
	try {
		const url = new URL(source);
		return url.protocol === 'https:' && !url.port && !url.username && !url.password && (
			directHosts.has(url.hostname) ||
			(s3Hosts.has(url.hostname) && /^\/(?:secure\.notion-static\.com|prod-files-secure)\//.test(url.pathname))
		);
	} catch {
		return false;
	}
}

function detectExtension(b) {
	if (b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
	if (b.length >= 4 && b[0] === 255 && b[1] === 216 && b[2] === 255) return 'jpg';
	if (/^GIF8[79]a$/.test(b.toString('ascii', 0, 6))) return 'gif';
	if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
	if (b.toString('ascii', 4, 8) === 'ftyp' && /^(?:avif|avis)$/.test(b.toString('ascii', 8, 12))) return 'avif';
	return null;
}

async function downloadImage(source) {
	if (!isNotionImageUrl(source)) throw new Error('Notion image host is not allowed');
	const response = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(30000) })
		.catch(() => { throw new Error('Notion image download failed'); });
	if (!response.ok || !response.body) throw new Error('Notion image returned HTTP ' + response.status);
	if (Number(response.headers.get('content-length')) > perImageLimit) {
		await response.body.cancel();
		throw new Error('Notion image exceeds 12 MiB');
	}
	const chunks = [];
	let length = 0;
	for await (const chunk of response.body) {
		length += chunk.byteLength;
		if (length > perImageLimit) throw new Error('Notion image exceeds 12 MiB');
		chunks.push(chunk);
	}
	const bytes = Buffer.concat(chunks);
	const ext = detectExtension(bytes);
	const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
	if (!ext || (mime && mime !== 'application/octet-stream' && mime !== contentTypes[ext])) {
		throw new Error('Unsupported Notion image format or mismatched content type');
	}
	const name = createHash('sha256').update(bytes).digest('hex') + '.' + ext;
	return { name, bytes };
}

export function createNotionImageStore(directory) {
	const images = new Map();
	const sources = new Map();
	let total = 0;
	return {
		async rewrite(blocks) {
			for (const block of blocks) {
				const image = block.type === 'image' ? block.image : null;
				if (image && image.type !== 'external') {
					if (image.type !== 'file' || !image.file?.url) throw new Error('Notion image has no downloadable file URL');
					const source = image.file.url;
					let name = sources.get(source);
					if (!name) {
						const downloaded = await downloadImage(source);
						({ name } = downloaded);
						if (!images.has(name)) {
							total += downloaded.bytes.byteLength;
							if (total > totalLimit) throw new Error('Notion images exceed the 128 MiB build limit');
							images.set(name, downloaded.bytes);
						}
						sources.set(source, name);
					}
					block.image = { type: 'site_asset', url: imagePath + name, caption: image.caption };
				}
				if (block.children) await this.rewrite(block.children);
			}
		},
		save() {
			if (!images.size && !existsSync(directory)) return;
			mkdirSync(directory, { recursive: true });
			for (const [name, bytes] of images) writeFileSync(join(directory, name), bytes);
			for (const file of readdirSync(directory, { withFileTypes: true })) {
				if (file.isFile() && validName.test(file.name) && !images.has(file.name)) rmSync(join(directory, file.name));
			}
		},
	};
}
