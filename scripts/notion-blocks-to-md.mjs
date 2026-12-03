// Notion 块 → Markdown（供 fetch-notion.mjs 把文章库的正文转成博客文章用）。
// 覆盖常用块：段落、标题 1-3、项目符号/数字/待办列表、引用、代码、
// 分割线、图片、Callout、Toggle、书签/嵌入、表格、公式。
// 附件、媒体和图表用本站的安全组件渲染；不复制原始 HTML。

export function richTextToMd(rich) {
	return (rich ?? [])
		.map((t) => {
			let s = t.plain_text ?? '';
			const a = t.annotations ?? {};
			if (t.type === 'equation') s = `$${t.equation?.expression ?? ''}$`;
			if (t.href) {
				s = `[${s}](${t.href})`;
			} else if (a.code) {
				s = `\`${s}\``;
			}
			if (a.bold) s = `**${s}**`;
			if (a.italic) s = `*${s}*`;
			if (a.strikethrough) s = `~~${s}~~`;
			return s;
		})
		.join('');
}

const plain = (rich) => (rich ?? []).map((t) => t.plain_text ?? '').join('');
const label = (value) => value.replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&').trim();

function safeTarget(raw) {
	if (/^\/notion-media\/[a-f0-9]{64}\.[a-z0-9]{2,5}$/.test(raw ?? '')) return raw;
	try {
		const url = new URL(raw);
		if (url.protocol !== 'https:' || url.username || url.password) return null;
		return url.href.replace(/["()[\]<>\\]/g, (c) => '%' + c.charCodeAt(0).toString(16));
	} catch { return null; }
}

function directive(name, title, body, depth, attrs = '') {
	const fence = ':'.repeat(12 - depth);
	return [fence + name + '[' + label(title) + ']' + attrs, '', ...body, '', fence];
}

export function resolveArticleSync(blocks) {
	const originals = new Map();
	function index(items) {
		for (const b of items) {
			if (b.type === 'synced_block' && !b.synced_block?.synced_from && b.id) originals.set(b.id, b);
			if (b.children?.length) index(b.children);
		}
	}
	index(blocks);
	function materialize(items, seen = new Set(), depth = 0) {
		if (depth > 6) return [];
		return items.map((block) => {
			if (block.type !== 'synced_block') {
				return block.children ? { ...block, children: materialize(block.children, seen, depth + 1) } : block;
			}
			const ref = block.synced_block?.synced_from?.block_id || block.id;
			const original = originals.get(ref);
			return { ...block, children: original && !seen.has(ref)
				? materialize(original.children ?? [], new Set([...seen, ref]), depth + 1) : [] };
		});
	}
	return materialize(blocks);
}

const isList = (b) =>
	b.type === 'bulleted_list_item' || b.type === 'numbered_list_item' || b.type === 'to_do';

// 渲染一个块，返回行数组；带子块的（列表项、引用、Toggle、Callout）在后面追加缩进的子块。
function renderBlock(block, renderChildren, depth) {
	const b = block[block.type] ?? {};
	switch (block.type) {
		case 'paragraph':
			return [richTextToMd(b.rich_text)];
		case 'heading_1':
			return [`## ${richTextToMd(b.rich_text)}`];
		case 'heading_2':
			return [`### ${richTextToMd(b.rich_text)}`];
		case 'heading_3':
			return [`#### ${richTextToMd(b.rich_text)}`];
		case 'bulleted_list_item':
			return [`- ${richTextToMd(b.rich_text)}`, ...renderChildren('  ')];
		case 'numbered_list_item':
			// Markdown 会自动编号，每项都写 1. 即可
			return [`1. ${richTextToMd(b.rich_text)}`, ...renderChildren('   ')];
		case 'to_do':
			return [`- [${b.checked ? 'x' : ' '}] ${richTextToMd(b.rich_text)}`, ...renderChildren('  ')];
		case 'quote':
			return [`> ${richTextToMd(b.rich_text)}`, ...renderChildren('> ')];
		case 'code': {
			const source = (b.rich_text ?? []).map((t) => t.plain_text ?? '').join('');
			if (b.language?.toLowerCase() === 'mermaid' && source.length <= 12000) {
				return directive('notion-diagram', plain(b.caption) || 'Mermaid 图表', [], depth, '{source="' + encodeURIComponent(source) + '"}');
			}
			const info = String(b.language ?? '').toLowerCase().replace(/^plain text$/, '').replace(/[^a-z0-9+.#-]/g, '');
			const fence = '~'.repeat(Math.max(3, ...Array.from(source.matchAll(/~+/g), (run) => run[0].length + 1)));
			const caption = plain(b.caption);
			return [fence + info, source, fence, ...(caption ? ['', '*' + label(caption) + '*'] : [])];
		}
		case 'divider':
			return ['---'];
		case 'image': {
			const src = safeTarget(b.type === 'site_asset' ? b.url : b.external?.url);
			if (!src) return [];
			const caption = plain(b.caption);
			return directive('notion-figure', caption, ['![' + (label(caption) || '图片') + '](' + src + ')'], depth);
		}
		case 'callout': {
			const icon = b.icon?.emoji ? `${b.icon.emoji} ` : '';
			const fence = ':'.repeat(12 - depth);
			return [fence + 'note[提示]', '', icon + richTextToMd(b.rich_text), '', ...renderChildren(''), '', fence];
		}
		case 'toggle': {
			const fence = ':'.repeat(12 - depth);
			const title = (b.rich_text ?? []).map((t) => t.plain_text ?? '').join('')
				.replace(/\s+/g, ' ').replace(/[\\[\]]/g, '\\$&').trim() || '展开内容';
			return [fence + 'notion-toggle[' + title + ']', '', ...renderChildren(''), '', fence];
		}
		case 'bookmark':
		case 'link_preview':
		case 'embed':
		case 'video':
		case 'audio':
		case 'pdf':
		case 'file': {
			const url = safeTarget(b.url ?? b.external?.url);
			const names = { bookmark: '网页书签', link_preview: '相关链接', embed: '嵌入网页',
				video: '视频', audio: '音频', pdf: 'PDF 附件', file: '下载附件' };
			const title = plain(b.caption) || b.name || names[block.type];
			return url ? directive('notion-media', title, [], depth, '{kind="' + block.type + '" src="' + url + '"}')
				: ['> ' + names[block.type] + '暂不可用'];
		}
		case 'column_list':
			return directive('notion-columns', '', renderChildren(''), depth);
		case 'column':
			return directive('notion-column', '', renderChildren(''), depth);
		case 'synced_block':
			return block.children?.length ? renderChildren('') : ['> 此同步块的原文不在本文中，未公开显示。'];
		case 'table_of_contents':
			return ['[查看文章目录](#toc)'];
		case 'equation': {
			const expression = b.expression ?? '';
			return expression.trim() ? ['$$', expression, '$$'] : [];
		}
		case 'table': {
			// 子块是 table_row，渲染成 Markdown 表格
			const rows = (block.children ?? [])
				.filter((c) => c.type === 'table_row')
				.map((r) => `| ${r.table_row.cells.map((cell) => richTextToMd(cell).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')).join(' | ')} |`);
			if (rows.length === 0) return [];
			const cols = (block.children?.[0]?.table_row?.cells?.length ?? 1);
			rows.splice(1, 0, `| ${Array(cols).fill('---').join(' | ')} |`);
			return rows;
		}
		default:
			return [];
	}
}

export function blocksToMarkdown(blocks, depth = 0) {
	const chunks = [];
	let listBuf = [];
	const flushList = () => {
		if (listBuf.length) {
			chunks.push(listBuf.join('\n'));
			listBuf = [];
		}
	};
	for (const block of blocks ?? []) {
		const renderChildren = (indent) => {
			if (!block.children?.length || depth >= 6) return [];
			const lines = blocksToMarkdown(block.children, depth + 1).trimEnd().split('\n');
			return lines.map((line) => line || indent === '> ' ? indent + line : '');
		};
		const lines = renderBlock(block, renderChildren, depth);
		if (lines.length === 0) continue;
		if (isList(block)) {
			listBuf.push(...lines);
		} else {
			flushList();
			chunks.push(lines.join('\n'));
		}
	}
	flushList();
	return chunks.join('\n\n').trim() + '\n';
}
