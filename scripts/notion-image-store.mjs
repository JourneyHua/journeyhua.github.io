import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const imagePath = '/notion-media/';
const perImageLimit = 12 * 1024 * 1024;
const totalLimit = 128 * 1024 * 1024;
const imageTypes = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' };
const mediaTypes = {
	pdf: ['application/pdf'], zip: ['application/zip','application/x-zip-compressed'],
	mp4: ['video/mp4','audio/mp4'], webm: ['video/webm','audio/webm'],
	mp3: ['audio/mpeg','audio/mp3'], ogg: ['audio/ogg','video/ogg','application/ogg'],
	wav: ['audio/wav','audio/x-wav','audio/wave'],
};
const supported = new Set(['image', 'file', 'pdf', 'video', 'audio']);
const validName = /^[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif|pdf|zip|mp4|webm|mp3|ogg|wav)$/;
const directHosts = new Set([
	'file.notion.so', 'file.notion.com', 'secure.notion-static.com',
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

function detectMedia(b, mime) {
	if (b.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
	if (b.length >= 4 && b[0] === 80 && b[1] === 75 && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6))) return 'zip';
	if (b.toString('ascii', 4, 8) === 'ftyp' && mediaTypes.mp4.includes(mime)) return 'mp4';
	if (b.subarray(0, 4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])) && mediaTypes.webm.includes(mime)) return 'webm';
	if (b.toString('ascii', 0, 4) === 'OggS') return 'ogg';
	if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE') return 'wav';
	if (b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 255 && (b[1] & 224) === 224 && mediaTypes.mp3.includes(mime))) return 'mp3';
	return null;
}

async function downloadMedia(source, kind) {
	const limit = kind === 'image' ? perImageLimit : 30 * 1024 * 1024;
	if (!isNotionImageUrl(source)) throw new Error('Notion image host is not allowed');
	const response = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(30000) })
		.catch(() => { throw new Error('Notion image download failed'); });
	if (!response.ok || !response.body) throw new Error('Notion image returned HTTP ' + response.status);
	if (Number(response.headers.get('content-length')) > limit) {
		await response.body.cancel();
		throw new Error('Notion ' + kind + ' exceeds ' + (limit / 1024 / 1024) + ' MiB');
	}
	const chunks = [];
	let length = 0;
	for await (const chunk of response.body) {
		length += chunk.byteLength;
		if (length > limit) throw new Error('Notion ' + kind + ' exceeds ' + (limit / 1024 / 1024) + ' MiB');
		chunks.push(chunk);
	}
	const bytes = Buffer.concat(chunks);
	const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
	const ext = kind === 'image' ? detectExtension(bytes) : detectMedia(bytes, mime);
	const allowedTypes = kind === 'image' ? [imageTypes[ext]] : mediaTypes[ext];
	const permitted = kind === 'image' || kind === 'file' || (kind === 'pdf' && ext === 'pdf') ||
		(kind === 'audio' && ['mp3','wav','ogg','mp4','webm'].includes(ext)) ||
		(kind === 'video' && ['mp4','webm','ogg'].includes(ext));
	if (!ext || !permitted || (mime && mime !== 'application/octet-stream' && !allowedTypes?.includes(mime))) {
		if (kind === 'image') throw new Error('Unsupported Notion image format or mismatched content type');
		return null;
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
				const kind = block.type;
				const image = supported.has(kind) ? block[kind] : null;
				if (image && image.type !== 'external') {
					if (image.type !== 'file' || !image.file?.url) {
						if (kind === 'image') throw new Error('Notion image has no downloadable file URL');
						continue;
					}
					const source = image.file.url;
					const cacheKey = kind + ':' + source;
					let name = sources.get(cacheKey);
					if (!name) {
						const downloaded = await downloadMedia(source, kind);
						if (!downloaded) { console.warn('Skipped unsupported Notion ' + kind); continue; }
						({ name } = downloaded);
						if (!images.has(name)) {
							total += downloaded.bytes.byteLength;
							if (total > totalLimit) throw new Error('Notion media exceeds the 128 MiB build limit');
							images.set(name, downloaded.bytes);
						}
						sources.set(cacheKey, name);
					}
					block[kind] = { type: 'site_asset', url: imagePath + name, caption: image.caption, name: image.name };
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
