// Notion 块 → Markdown（供 fetch-notion.mjs 把文章库的正文转成博客文章用）。
// 覆盖常用块：段落、标题 1-3、项目符号/数字/待办列表、引用、代码、
// 分割线、图片、Callout、Toggle、书签/嵌入、表格、公式。
// 未覆盖的块（子页面、子数据库、同步块等）直接跳过。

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
			const info = String(b.language ?? '').toLowerCase().replace(/^plain text$/, '').replace(/[^a-z0-9+.#-]/g, '');
			const fence = '~'.repeat(Math.max(3, ...Array.from(source.matchAll(/~+/g), (run) => run[0].length + 1)));
			return [fence + info, source, fence];
		}
		case 'divider':
			return ['---'];
		case 'image': {
			const src = b.type === 'site_asset' ? b.url : b.external?.url;
			if (!src) return [];
			return [`![${richTextToMd(b.caption) || '图片'}](${src})`];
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
		case 'embed':
		case 'video': {
			const url = b.url ?? b.external?.url ?? '';
			const caption = richTextToMd(b.caption);
			return url ? [`[${caption || url}](${url})`] : [];
		}
		case 'equation':
			return [`$$${b.expression ?? ''}$$`];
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
