import { matchesProject, httpsOrigin } from '../lib/format';
import type { PublicProject } from '@portfolio/shared';
const root = document.querySelector<HTMLElement>('[data-portfolio]');
if (root) {
 const query = document.querySelector<HTMLInputElement>('#project-query')!;
 const tech = document.querySelector<HTMLSelectElement>('#project-tech')!;
 const status = document.querySelector<HTMLSelectElement>('#project-status')!;
 const category = document.querySelector<HTMLSelectElement>('#project-category')!;
 const sort = document.querySelector<HTMLSelectElement>('#project-sort')!;
 const grid = document.querySelector<HTMLElement>('#project-grid')!;
 const cards = [...grid.querySelectorAll<HTMLElement>('[data-project]')];
 function update() {
  const filters = {query:query.value,tech:tech.value,status:status.value,category:category.value};
  let visible = 0;
  for (const card of cards) { const data = JSON.parse(card.dataset.project || '{}') as PublicProject; card.hidden = !matchesProject(data,filters); if (!card.hidden) visible++; }
  const sorted = [...cards].sort((a,b) => sort.value === 'updated' ? (b.dataset.updated || '').localeCompare(a.dataset.updated || '') : sort.value === 'title' ? (a.dataset.title || '').localeCompare(b.dataset.title || '', 'zh-CN') : Number(b.dataset.featured) - Number(a.dataset.featured) || Number(a.dataset.order) - Number(b.dataset.order) || (b.dataset.updated || '').localeCompare(a.dataset.updated || ''));
  for (const card of sorted) grid.append(card);
  const count = document.querySelector('#result-count'); if (count) count.textContent = cards.length ? `显示 ` + visible + ' / ' + cards.length + ' 个项目' : '尚无公开项目';
  const empty = document.querySelector<HTMLElement>('#no-results'); if (empty) empty.hidden = visible > 0 || !cards.length;
  const reset = document.querySelector<HTMLElement>('#reset-filters'); if (reset) reset.hidden = !Object.values(filters).some(Boolean) && sort.value === 'featured';
 }
 for (const input of [query,tech,status,category,sort]) input.addEventListener('input',update);
 for (const id of ['reset-filters','empty-reset']) document.getElementById(id)?.addEventListener('click',() => { query.value = tech.value = status.value = category.value = ''; sort.value = 'featured'; update(); query.focus(); });
 document.addEventListener('keydown',(event) => { if (event.key === '/' && !event.ctrlKey && !event.metaKey && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement) && !(event.target instanceof HTMLSelectElement)) { event.preventDefault(); query.focus(); } });
 update();
 // The API only signals a newer release. Static cards always keep their generated routes.
 const api = httpsOrigin(root.dataset.api);
 if (api) { void fetch(api + '/api/public/snapshot', {credentials:'omit',signal:AbortSignal.timeout(4500)}).then((response) => response.ok ? response.json() as Promise<{releaseId?:unknown}> : null).then((snapshot) => { if (snapshot && typeof snapshot.releaseId === 'string' && snapshot.releaseId !== root.dataset.release) { const notice = document.querySelector<HTMLElement>('#snapshot-update'); if (notice) notice.hidden = false; } }).catch(() => {}); }
}
