import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blocksToMarkdown, resolveArticleSync } from './notion-blocks-to-md.mjs';
import { parseCalendar } from './github-contributions.mjs';
import { createNotionImageStore } from './notion-image-store.mjs';

const block = (type, value) => ({ type, [type]: value });
const paragraph = (plain_text) => block('paragraph', { rich_text: [{ plain_text }] });
test('writes multiline math and controlled media without emitting unsafe URLs', () => {
	const markdown = blocksToMarkdown([
		block('equation', { expression: 'x^2' }),
		block('bookmark', { url: 'javascript:alert(1)' }),
		block('link_preview', { url: 'https://example.org/hello(a)' }),
		block('video', { external: { url: 'https://youtu.be/abcdefghijk' } }),
		block('code', { language: 'mermaid', rich_text: [{ plain_text: 'graph TD\nA-->B' }] }),
	]);
	assert.match(markdown, /\$\$\nx\^2\n\$\$/);
	assert.match(markdown, /kind="link_preview" src="https:\/\/example\.org\/hello%28a%29"/);
	assert.match(markdown, /kind="video"/);
	assert.match(markdown, /notion-diagram/);
	assert.doesNotMatch(markdown, /javascript:/);
});
test('only resolves sync sources present inside the public article and prevents cycles', () => {
	const copy = (id) => block('synced_block', { synced_from: { block_id: id } });
	const original = { ...block('synced_block', { synced_from: null }), id: 'own', children: [paragraph('same article'), copy('own')] };
	const blocked = { ...copy('other-page'), children: [paragraph('do not export this')] };
	const result = blocksToMarkdown(resolveArticleSync([copy('own'), original, blocked]));
	assert.equal((result.match(/same article/g) ?? []).length, 2);
	assert.doesNotMatch(result, /do not export this/);
});
test('copies checked PDF and rejects disguised HTML without storing signed links', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'site-attachments-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const prior = globalThis.fetch;
	globalThis.fetch = async (url) => url.includes('valid.pdf')
		? new Response('%PDF-1.4\n%fixture\n%%EOF', { headers: { 'content-type': 'application/pdf' } })
		: new Response('<html>content</html>', { headers: { 'content-type': 'application/pdf' } });
	t.after(() => { globalThis.fetch = prior; });
	const files = ['valid.pdf', 'other.pdf'].map(name => block('pdf', {
		type:'file', file: { url: 'https://file.notion.com/' + name + '?signature=test-value' },
	}));
	const store = createNotionImageStore(dir);
	await store.rewrite(files);
	store.save();
	const [file] = readdirSync(dir);
	assert.match(file, /^[a-f0-9]{64}\.pdf$/);
	const markdown = blocksToMarkdown(files);
	assert.match(markdown, /kind="pdf" src="\/notion-media\//);
	assert.doesNotMatch(markdown, /test-value|file\.notion\.com/);
	assert.equal(readdirSync(dir).length, 1);
});
test('calendar extracts a contiguous year of real public dates without copying source markup', () => {
	const snapshot = JSON.parse(readFileSync(new URL('../src/data/github-contributions.json', import.meta.url)));
	const html = snapshot.days.map(({ date, level, count }, i) =>
		'<td data-date="' + date + '" class="ContributionCalendar-day" id="d-' + i + '" data-level="' + level + '"></td>' +
		'<tool-tip for="d-' + i + '">' + (count || 'No') + ' contributions on day.</tool-tip>').join('');
	assert.deepEqual(parseCalendar(html, snapshot.fetchedAt), snapshot);
	assert.throws(() => parseCalendar('<p>Unavailable</p>'), /incomplete/);
	assert.throws(() => parseCalendar(html.replace(/<td[^>]+id="d-20"[^>]*><\/td>/, '')), /incomplete/);
});
