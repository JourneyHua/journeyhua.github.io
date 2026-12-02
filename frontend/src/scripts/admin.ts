import { AdminProjectsResponseSchema, AdminSessionSchema, AdminTasksResponseSchema, AuditResponseSchema, DraftResponseSchema, LogoutResponseSchema, ProjectResponseSchema, ProjectStateResponseSchema, PublicSnapshotSchema, ReleaseResponseSchema, ReleasesResponseSchema, RepositoryResponseSchema, SyncResponseSchema, type AdminProject, type DraftVersion, type ProjectContent, type Release } from '@portfolio/shared';
import { ApiError, createAdminApi } from '../lib/admin-api';
import { contentDiff, lines, makeSubmission, mergeReleasePreview } from '../lib/admin-model';
import { httpsOrigin, safeHttps, reviewLabels, releaseLabels, statusLabels, formatDate } from '../lib/format';

const shell = document.querySelector<HTMLElement>('[data-admin-shell]');
if (shell) void startAdmin(shell);

async function startAdmin(shell: HTMLElement) {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const setup = byId('admin-setup');
  const login = byId('admin-login');
  const dashboard = byId('admin-dashboard');
  const flash = byId('admin-flash');
  let csrfToken = '';
  let rows: AdminProject[] = [];
  let releases: Release[] = [];
  let selectedId = '';
  let selectedVersionId = '';
  let refreshTimer: number | undefined;
  let flashTimer: number | undefined;
  let saving = false;
  let polling = false;
  const checkedVersions = new Map<string, string>();
  const request = createAdminApi(window.location.origin, () => csrfToken);

  function node<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function button(label: string, action: () => void, className = 'quiet-button') {
    const el = node('button', label, className);
    el.type = 'button';
    el.addEventListener('click', action);
    return el;
  }
  function externalLink(label: string, href: string, className = 'text-link') {
    const safe = safeHttps(href);
    if (!safe) return node('span', label + '（非安全链接已忽略）', 'muted');
    const a = node('a', label, className);
    a.href = safe; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  }
  function showMessage(message: string, bad = false) {
    flash.textContent = message; flash.classList.toggle('is-error', bad); flash.hidden = false;
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => { flash.hidden = true; }, bad ? 14000 : 8000);
  }
  function report(error: unknown) {
    if (error instanceof ApiError && error.status === 401) { csrfToken = ''; loginState(); stopPolling(); showMessage('会话已过期，请重新登录。', true); return; }
    const message = error instanceof Error ? error.message : '请求失败，请稍后重试。';
    showMessage(error instanceof ApiError && error.status === 409 ? '版本或资料已更新，未覆盖现有内容。请刷新后重新检查。' + message : message, true);
  }
  function showSetup(message: string, href?: string) {
    setup.hidden = false; dashboard.hidden = true; login.hidden = true;
    byId('setup-title').textContent = href ? '前往安全的管理入口' : '管理入口尚未就绪';
    byId('setup-copy').textContent = message;
    const action = byId<HTMLAnchorElement>('setup-action'); action.hidden = !href;
    if (href) action.href = href;
  }
  function loginState() {
    setup.hidden = true; dashboard.hidden = true; login.hidden = false;
    login.querySelector<HTMLAnchorElement>('.login-action')!.href = window.location.origin + '/auth/github/login';
  }
  async function mutate(action: () => Promise<void>) {
    if (saving) return;
    saving = true; shell.setAttribute('aria-busy', 'true');
    const controls = [...shell.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    controls.forEach(control => { control.disabled = true; });
    try { await action(); } catch (error) { report(error); }
    finally { saving = false; shell.setAttribute('aria-busy', 'false'); controls.forEach(control => { control.disabled = false; }); }
  }
  function latest(row: AdminProject) { return row.project.versions.at(-1); }
  function currentRow() { return rows.find(row => row.repository.id === selectedId); }
  function versionFor(row: AdminProject, id?: string) { return row.project.versions.find(version => version.id === id); }
  function navigate(section: string) {
    const labels: Record<string, string> = { projects: '项目审核', releases: '发布记录', tasks: 'Agent 任务', audit: '操作审计' };
    document.querySelectorAll<HTMLElement>('[data-panel]').forEach(panel => panel.classList.toggle('active', panel.dataset.panel === section));
    document.querySelectorAll<HTMLElement>('[data-admin-tab]').forEach(tab => tab.classList.toggle('active', tab.dataset.adminTab === section));
    byId('admin-section-title').textContent = labels[section] || '项目审核';
    if (section === 'releases') void loadReleases().catch(report);
    if (section === 'tasks') void loadTasks().catch(report);
    if (section === 'audit') void loadAudit().catch(report);
  }
  document.querySelectorAll<HTMLAnchorElement>('[data-admin-tab]').forEach(tab => tab.addEventListener('click', event => {
    event.preventDefault(); const section = tab.dataset.adminTab || 'projects'; navigate(section);
    history.replaceState(null, '', '#' + section + '-panel');
  }));

  async function loadRows() {
    const data = await request('/api/admin/projects', AdminProjectsResponseSchema);
    rows = data.projects;
    byId('pending-badge').textContent = String(rows.filter(row => ['draft', 'pending_review'].includes(row.project.state)).length);
    renderProjectList();
  }
  function renderProjectList() {
    const list = byId('admin-project-list'); list.replaceChildren();
    const query = byId<HTMLInputElement>('admin-project-query').value.trim().toLocaleLowerCase();
    const matching = rows.filter(({ repository, project }) => [repository.fullName, repository.description, ...project.versions.map(version => version.content.title)].join(' ').toLocaleLowerCase().includes(query));
    if (!matching.length) { list.append(node('p', rows.length ? '没有匹配的项目。' : '还没有同步到项目。先点击右上角同步。', 'subtle-empty')); return; }
    for (const row of matching) {
      const item = button('', () => { selectedId = row.repository.id; selectedVersionId = ''; renderProjectList(); renderReview(); }, 'project-list-item');
      item.classList.toggle('selected', row.repository.id === selectedId);
      item.setAttribute('aria-pressed', String(row.repository.id === selectedId));
      const info = node('span', undefined, 'project-list-title');
      info.append(node('b', latest(row)?.content.title || row.repository.name), node('small', row.repository.fullName), node('small', (row.repository.private ? '私有 · ' : '公开 · ') + row.project.versions.length + ' 个版本 · ' + (row.repository.analysisEnabled ? '允许分析' : '分析关闭')));
      item.append(info, node('span', reviewLabels[row.project.state] || row.project.state, 'review-tag')); list.append(item);
    }
  }
  byId('admin-project-query').addEventListener('input', renderProjectList);
  function renderContentPreview(content: ProjectContent, heading = '公开内容预览') {
    const section = node('section', undefined, 'version-content-preview');
    section.append(node('p', heading, 'eyebrow'), node('h3', content.title), node('p', content.summary));
    section.append(node('h4', '从什么问题出发'), node('p', content.problem, 'preserve-lines'));
    const capabilities = node('ul'); for (const capability of content.capabilities) capabilities.append(node('li', capability));
    section.append(node('h4', '项目能力'), capabilities);
    const tags = node('div', undefined, 'tech-tags'); for (const tech of content.techStack) tags.append(node('span', tech));
    section.append(node('h4', '技术与工具'), tags, node('h4', '类型与状态'), node('p', content.category + ' · ' + statusLabels[content.status]));
    for (const link of content.links) section.append(externalLink(link.label + ' ↗', link.url));
    return section;
  }
  function diffSection(before: ProjectContent | undefined, after: ProjectContent) {
    const section = node('section', undefined, 'diff-panel'); section.append(node('h3', '字段对比 / JSON Diff'));
    const differences = contentDiff(before, after);
    if (!differences.length) section.append(node('p', '内容字段没有差异。', 'muted'));
    const dl = node('dl', undefined, 'field-diff');
    for (const difference of differences) {
      dl.append(node('dt', difference.label));
      const dd = node('dd', undefined, 'diff-values');
      dd.append(node('span', JSON.stringify(difference.before) ?? '（首次建立）', 'diff-before'), node('span', '→'), node('span', JSON.stringify(difference.after), 'diff-after')); dl.append(dd);
    }
    section.append(dl);
    const details = node('details'); details.append(node('summary', '展开结构化 JSON 对比', 'quiet-button'));
    details.append(node('pre', JSON.stringify({ before: before || null, after, changedFields: differences.map(d => d.field) }, null, 2), 'diff-json')); section.append(details);
    return section;
  }
  function renderReview() {
    const target = byId('review-detail'); target.replaceChildren(); const row = currentRow();
    if (!row) { const empty = node('div', undefined, 'review-placeholder'); empty.append(node('span', '✳'), node('h3', '从左侧选择一个项目'), node('p', '查看历史版本、核对证据，并逐项确认发布权限。')); target.append(empty); return; }
    const { repository: repo, project } = row;
    const candidate = versionFor(row, selectedVersionId) || latest(row); selectedVersionId = candidate?.id || '';
    const heading = node('div', undefined, 'review-heading');
    heading.append(node('p', repo.fullName, 'eyebrow'), node('h2', candidate?.content.title || repo.name), node('p', repo.description || '暂无仓库描述', 'review-repo-description'), node('span', repo.private ? '私有仓库 · 需独立公开授权' : '公开仓库', 'visibility-note'));
    target.append(heading);
    const tools = node('div', undefined, 'review-actions');
    tools.append(button('新建编辑版本', () => renderEditor(row, candidate), 'button secondary compact'), button('项目设置', () => renderSettings(row), 'button secondary compact'));
    target.append(tools);
    if (candidate) {
      const pickerLabel = node('label', '当前查看版本', 'version-picker-label'); const picker = node('select');
      for (const version of [...project.versions].reverse()) { const option = node('option', version.id + ' · ' + version.actor); option.value = version.id; picker.append(option); }
      picker.value = candidate.id; picker.addEventListener('change', () => { selectedVersionId = picker.value; renderReview(); }); pickerLabel.append(picker); target.append(pickerLabel);
      target.append(renderContentPreview(candidate.content));
      const evidence = node('section', undefined, 'version-history'); evidence.append(node('h3', '证据与置信度'));
      const evidenceList = node('ul', undefined, 'evidence-list');
      for (const entry of candidate.evidence) {
        const item = node('li'); const label = node('b', entry.field); label.append(node('span', { high: '高置信度', medium: '中置信度', low: '低置信度' }[entry.confidence], 'confidence ' + entry.confidence));
        item.append(label, node('p', entry.source)); evidenceList.append(item);
      }
      evidence.append(candidate.evidence.length ? evidenceList : node('p', '未提供证据；批准前请人工核对。', 'review-notice'));
      evidence.append(node('h4', '风险与待核实项'));
      const risks = node('ul', undefined, 'risk-list'); for (const risk of candidate.risks) risks.append(node('li', risk));
      evidence.append(candidate.risks.length ? risks : node('p', '此版本未声明风险；这不代表已经消除全部风险。', 'review-notice')); target.append(evidence);
      const compare = node('label', '与其他版本对比', 'version-picker-label'); const compareSelect = node('select');
      compareSelect.append(Object.assign(node('option', '首次内容 / 无基线'), { value: '' }));
      for (const version of project.versions.filter(v => v.id !== candidate.id)) compareSelect.append(Object.assign(node('option', version.id + (version.id === project.publishedVersionId ? ' · 当前线上版' : '')), { value: version.id }));
      const previous = versionFor(row, project.publishedVersionId || '')?.id !== candidate.id ? project.publishedVersionId || '' : project.versions[project.versions.indexOf(candidate) - 1]?.id || '';
      compareSelect.value = previous; compare.append(compareSelect); target.append(compare);
      const diffHost = node('div'); const updateComparison = () => diffHost.replaceChildren(diffSection(versionFor(row, compareSelect.value)?.content, candidate.content));
      compareSelect.addEventListener('change', updateComparison); updateComparison(); target.append(diffHost);
      const approval = node('section', undefined, 'approval-box'); approval.append(node('h3', '人工批准此版本'), node('p', project.approvedVersionId === candidate.id ? '该版本已批准。更改内容会创建新版本并需要重新审核。' : '核对公开内容、证据和风险后再批准。批准不会立即发布。', 'muted'));
      let consent: HTMLInputElement | undefined;
      if (repo.private) { const label = node('label', undefined, 'consent-check'); consent = node('input'); consent.type = 'checkbox'; consent.checked = false; label.append(consent, node('span', '我独立授权公开此版本的项目介绍，已确认没有私有仓库标识、内部链接或机密内容。')); approval.append(label); }
      approval.append(button('批准版本 ' + candidate.id.slice(0, 10), () => {
        if (repo.private && !consent?.checked) { showMessage('请先独立确认此版本的私有项目公开授权。', true); return; }
        void mutate(async () => { await request('/api/admin/projects/' + encodeURIComponent(repo.id) + '/approve', ProjectResponseSchema, { method: 'POST', body: JSON.stringify({ versionId: candidate.id, privateConsent: repo.private && Boolean(consent?.checked) }) }); await loadRows(); renderReview(); showMessage('版本已批准。可在发布记录中勾选、预览后发布。'); });
      }, 'button primary compact'));
      target.append(approval);
    } else target.append(node('p', '尚无内容版本。可新建人工草稿，或先启用分析并同步 Agent 任务。', 'subtle-empty'));
    const states = node('section', undefined, 'version-history'); states.append(node('h3', '项目可见性'), node('p', '隐藏或归档将创建撤回发布。只有静态部署成功后，公开页面才会移除项目；失败时保留旧版。', 'review-notice'));
    const actions = node('div', undefined, 'state-actions');
    for (const state of ['hidden', 'archived', 'pending_review'] as const) actions.append(button(state === 'hidden' ? '撤回并隐藏' : state === 'archived' ? '归档项目' : '重新送审', () => {
      if (state !== 'pending_review' && !window.confirm('确认' + (state === 'hidden' ? '撤回隐藏' : '归档') + '此项目？公开页面会在新部署成功后才更新。')) return;
      void mutate(async () => { const result = await request('/api/admin/projects/' + encodeURIComponent(repo.id) + '/state', ProjectStateResponseSchema, { method: 'POST', body: JSON.stringify({ state }) }); await loadRows(); renderReview(); if (result.release) await loadReleases(); showMessage(result.message || (result.release ? '已提交撤回发布，静态部署成功后生效。' : '项目审核状态已更新。')); });
    })); states.append(actions); target.append(states);
    const history = node('section', undefined, 'version-history'); const historyHeading = node('div', undefined, 'subsection-heading');
    historyHeading.append(node('h3', '不可变版本历史'), node('span', project.versions.length + ' 个版本', 'muted')); history.append(historyHeading);
    for (const version of [...project.versions].reverse()) {
      const item = node('article', undefined, 'version-item'); const head = node('div', undefined, 'version-top');
      head.append(node('b', version.content.title), node('span', project.publishedVersionId === version.id ? '当前线上版' : project.approvedVersionId === version.id ? '已批准' : '草稿版本', 'review-tag'), node('time', formatDate(version.createdAt)));
      item.append(head, node('p', version.id + ' · ' + version.actor, 'version-meta'), button('查看与对比', () => { selectedVersionId = version.id; renderReview(); })); history.append(item);
    }
    target.append(history);
  }

  function addField(form: HTMLElement, labelText: string, name: string, value: string, multiline = false, hint = '') {
    const label = node('label', undefined, 'editor-field'); label.append(node('span', labelText));
    const control = multiline ? node('textarea') : node('input'); control.name = name; control.value = value;
    if (multiline) (control as HTMLTextAreaElement).rows = name === 'problem' ? 5 : 3;
    label.append(control); if (hint) label.append(node('small', hint)); form.append(label); return control;
  }
  function valueOf(form: ParentNode, name: string) { return form.querySelector<HTMLInputElement | HTMLTextAreaElement>('[name="' + name + '"]')?.value || ''; }
  function editorContent(form: HTMLFormElement): ProjectContent {
    return { title: valueOf(form, 'title').trim(), slug: valueOf(form, 'slug').trim(), summary: valueOf(form, 'summary').trim(), problem: valueOf(form, 'problem').trim(), capabilities: lines(valueOf(form, 'capabilities')), techStack: lines(valueOf(form, 'techStack')), category: valueOf(form, 'category').trim(), status: valueOf(form, 'status') as ProjectContent['status'], links: JSON.parse(valueOf(form, 'links') || '[]') as ProjectContent['links'], order: Number(valueOf(form, 'order')), featured: Boolean(form.querySelector<HTMLInputElement>('[name=featured]')?.checked) };
  }
  function renderEditor(row: AdminProject, base?: DraftVersion) {
    const target = byId('review-detail'); target.replaceChildren();
    const seed: ProjectContent = base?.content || { title: row.repository.private ? '' : row.repository.name, slug: row.repository.private ? '' : row.repository.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), summary: '', problem: '', capabilities: [], techStack: [], category: '', status: 'experimental', links: [], featured: false, order: 0 };
    const heading = node('div', undefined, 'editor-title'); heading.append(node('p', 'IMMUTABLE DRAFT / 人工整理', 'eyebrow'), node('h2', '创建新的内容版本')); target.append(heading);
    target.append(node('p', '编辑内容来自 ' + (base?.id || '首次草稿') + '，并基于当前最新版本 ' + (latest(row)?.id || '（无）') + ' 防止并发覆盖。保存不会改变已批准或已发布的内容。', 'review-notice'));
    if (row.repository.private) target.append(node('p', '私有项目需要独立公开名称与 slug，不得使用仓库名称或内部链接。', 'review-notice'));
    const form = node('form', undefined, 'project-editor');
    const name = addField(form, '项目名称', 'title', seed.title) as HTMLInputElement; name.required = true; name.maxLength = 100;
    const slug = addField(form, 'URL 路径（slug）', 'slug', seed.slug, false, '仅小写字母、数字与连字符。') as HTMLInputElement; slug.required = true; slug.pattern = '[a-z0-9]+(-[a-z0-9]+)*'; slug.maxLength = 80;
    const summary = addField(form, '一句话摘要', 'summary', seed.summary); summary.required = true; summary.maxLength = 240;
    const problem = addField(form, '解决的问题与实践取舍', 'problem', seed.problem, true); problem.required = true; problem.maxLength = 3000;
    addField(form, '项目能力（一行一项）', 'capabilities', seed.capabilities.join('\n'), true);
    addField(form, '技术栈（一行一项）', 'techStack', seed.techStack.join('\n'), true);
    const category = addField(form, '项目类型', 'category', seed.category); category.required = true; category.maxLength = 50;
    const statusLabel = node('label', undefined, 'editor-field'); statusLabel.append(node('span', '项目状态')); const status = node('select'); status.name = 'status';
    for (const [value, label] of Object.entries(statusLabels)) status.append(Object.assign(node('option', label), { value })); status.value = seed.status; statusLabel.append(status); form.append(statusLabel);
    const order = addField(form, '排序值（越小越靠前）', 'order', String(seed.order)) as HTMLInputElement; order.type = 'number'; order.min = '-10000'; order.max = '10000'; order.step = '1';
    const featured = node('label', undefined, 'consent-check'); const check = node('input'); check.type = 'checkbox'; check.name = 'featured'; check.checked = seed.featured; featured.append(check, node('span', '精选置顶展示')); form.append(featured);
    addField(form, '外部链接 JSON', 'links', JSON.stringify(seed.links, null, 2), true, '格式 [{"label":"访问项目","url":"https://…"}]。仅允许 HTTPS，无嵌入凭据。');
    addField(form, '证据 JSON（字段 / 来源 / 置信度）', 'evidence', JSON.stringify(base?.evidence || [], null, 2), true, '格式 [{"field":"summary","source":"README.md","confidence":"high"}]，置信度 high / medium / low。证据不会发布。');
    addField(form, '风险与待核实事项（一行一项）', 'risks', (base?.risks || []).join('\n'), true);
    const diffHost = node('div'); diffHost.style.gridColumn = '1 / -1';
    const preview = node('details'); preview.style.gridColumn = '1 / -1'; preview.append(node('summary', '展开公开内容预览', 'quiet-button')); const previewHost = node('div'); preview.append(previewHost);
    const update = () => { try { const content = editorContent(form); diffHost.replaceChildren(diffSection(base?.content, content)); previewHost.replaceChildren(renderContentPreview(content)); } catch { diffHost.replaceChildren(node('p', '链接 JSON 格式不完整，修正后会更新对比。', 'review-notice')); } };
    form.addEventListener('input', update); form.append(diffHost, preview);
    const actions = node('div', undefined, 'editor-actions'); const save = node('button', '创建不可变新版本', 'button primary'); save.type = 'submit';
    actions.append(button('取消返回审核', renderReview), save); form.append(actions); target.append(form); update();
    form.addEventListener('submit', event => {
      event.preventDefault();
      try {
        const evidence = JSON.parse(valueOf(form, 'evidence') || '[]') as DraftVersion['evidence'];
        const body = makeSubmission(row, editorContent(form), evidence, lines(valueOf(form, 'risks')));
        void mutate(async () => { const result = await request('/api/admin/projects/' + encodeURIComponent(row.repository.id) + '/drafts', DraftResponseSchema, { method: 'POST', body: JSON.stringify(body) }); selectedVersionId = result.version.id; await loadRows(); renderReview(); showMessage('新版本已保存，旧版未被覆盖。请重新核对并批准。'); });
      } catch (error) { showMessage(error instanceof Error ? '请检查字段：' + error.message : '字段验证未通过。', true); }
    });
  }
  function renderSettings(row: AdminProject) {
    const target = byId('review-detail'); target.replaceChildren(); target.append(node('h2', '项目分析设置'));
    const form = node('form', undefined, 'project-editor'); const toggle = node('label', undefined, 'consent-check'); const checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.name = 'enabled'; checkbox.checked = row.repository.analysisEnabled;
    toggle.append(checkbox, node('span', '允许对此项目创建 Agent 分析任务')); form.append(toggle);
    addField(form, '额外允许读取的资料路径（每行一个）', 'paths', row.repository.extraAllowedPaths.join('\n'), true, '后端会执行路径白名单、类型与体积限制；不允许读取环境变量、密钥等敏感文件。');
    const actions = node('div', undefined, 'editor-actions'); const save = node('button', '保存设置', 'button primary'); save.type = 'submit'; actions.append(button('返回项目审核', renderReview), save); form.append(actions); target.append(form);
    form.addEventListener('submit', event => { event.preventDefault(); void mutate(async () => { await request('/api/admin/projects/' + encodeURIComponent(row.repository.id) + '/settings', RepositoryResponseSchema, { method: 'PATCH', body: JSON.stringify({ analysisEnabled: checkbox.checked, extraAllowedPaths: lines(valueOf(form, 'paths')) }) }); await loadRows(); renderReview(); showMessage('项目设置已保存。'); }); });
  }

  async function loadTasks() {
    const { tasks } = await request('/api/admin/tasks', AdminTasksResponseSchema); const host = byId('task-list'); host.replaceChildren();
    if (!tasks.length) { host.append(node('p', '目前没有 Agent 任务。同步启用分析的项目后，这里会出现待处理项。', 'subtle-empty')); return; }
    const table = node('table', undefined, 'admin-table'); const head = node('thead'); const tr = node('tr');
    for (const label of ['任务', '项目', '状态', '领取者', '创建时间']) tr.append(node('th', label)); head.append(tr); table.append(head); const body = node('tbody');
    const labels = { pending: '等待领取', claimed: '正在分析', completed: '已提交草稿' };
    for (const task of [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) { const tr = node('tr'); tr.append(node('td', task.id, 'mono-cell'), node('td', rows.find(row => row.repository.id === task.repositoryId)?.repository.fullName || task.repositoryId), node('td', labels[task.status]), node('td', task.claimedBy || '—'), node('td', formatDate(task.createdAt))); body.append(tr); }
    table.append(body); host.append(table);
  }
  async function loadAudit() {
    const { entries } = await request('/api/admin/audit', AuditResponseSchema); const host = byId('audit-list'); host.replaceChildren();
    if (!entries.length) { host.append(node('p', '暂无审计记录。', 'subtle-empty')); return; }
    for (const entry of [...entries].sort((a, b) => b.at.localeCompare(a.at))) { const item = node('article', undefined, 'audit-item'); const top = node('div', undefined, 'audit-top'); top.append(node('b', entry.action), node('time', formatDate(entry.at)), node('span', entry.actor, 'audit-actor')); item.append(top, node('p', entry.target, 'audit-target')); const details = node('details'); details.append(node('summary', '查看操作详情', 'quiet-button'), node('pre', JSON.stringify(entry.details, null, 2), 'audit-details')); item.append(details); host.append(item); }
  }
  byId('tasks-refresh').addEventListener('click', () => void loadTasks().catch(report));
  byId('audit-refresh').addEventListener('click', () => void loadAudit().catch(report));
  byId('sync-button').addEventListener('click', () => void mutate(async () => {
    const result = await request('/api/admin/sync', SyncResponseSchema, { method: 'POST', body: '{}' });
    await loadRows(); renderReview(); await loadTasks(); await loadReleases(); showMessage('同步完成：发现 ' + result.discovered + ' 个项目，创建 ' + result.tasks + ' 个任务。');
  }));
  byId('logout-button').addEventListener('click', () => void mutate(async () => { await request('/auth/logout', LogoutResponseSchema, { method: 'POST', body: '{}' }); csrfToken = ''; stopPolling(); loginState(); showMessage('已安全退出工作台。'); }));

  async function loadReleases() {
    const value = await request('/api/admin/releases', ReleasesResponseSchema); releases = [...value.releases].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    renderReleases(); if (releases.some(release => ['queued', 'building'].includes(release.status))) startPolling(); else stopPolling();
  }
  function candidates() { return rows.filter(row => row.project.approvedVersionId && !['hidden', 'archived'].includes(row.project.state)).flatMap(row => { const version = versionFor(row, row.project.approvedVersionId!); return version ? [{ row, version }] : []; }); }
  function renderReleases() {
    const selection = byId('release-selection'); selection.replaceChildren(); const approved = candidates();
    for (const [id, versionId] of checkedVersions) if (!approved.some(value => value.row.repository.id === id && value.version.id === versionId)) checkedVersions.delete(id);
    if (!approved.length) selection.append(node('p', '暂无可发布版本。请先在项目审核中批准草稿。隐藏和归档项目不参与选择。', 'subtle-empty'));
    for (const { row, version } of approved) { const label = node('label', undefined, 'release-choice'); const checkbox = node('input'); checkbox.type = 'checkbox'; checkbox.checked = checkedVersions.get(row.repository.id) === version.id; checkbox.addEventListener('change', () => { if (checkbox.checked) checkedVersions.set(row.repository.id, version.id); else checkedVersions.delete(row.repository.id); byId('release-preview')?.remove(); }); const text = node('span', undefined, 'release-choice-name'); text.append(node('b', version.content.title), node('small', row.repository.fullName + ' · ' + version.id + (row.repository.private ? ' · 已独立授权' : ''))); label.append(checkbox, text); selection.append(label); }
    const host = byId('release-list'); host.replaceChildren();
    if (!releases.length) { host.append(node('p', '暂无发布记录。首个发布会在这里显示部署进度。', 'subtle-empty')); return; }
    for (const release of releases) {
      const item = node('article', undefined, 'release-item'); const head = node('div', undefined, 'release-item-head'); head.append(node('span', releaseLabels[release.status], 'release-status ' + release.status), node('b', release.id), node('time', formatDate(release.createdAt)));
      item.append(head, node('p', release.selections.length + ' 个选择版本 · ' + release.snapshot.projects.length + ' 个公开项目' + (release.runId ? ' · Run #' + release.runId : ''), 'release-meta'));
      if (release.error) item.append(node('p', release.error, 'release-error'));
      if (release.runUrl) item.append(externalLink('查看 GitHub Actions 运行 ↗', release.runUrl));
      if (release.status === 'queued' || release.status === 'building') item.append(node('p', '每 5 秒检查 GitHub 运行。只有对应运行完成且成功，才会启用此版本。', 'review-notice'));
      if (release.status === 'failed') item.append(node('p', '部署失败，公开 API 与页面保持上次成功版本。', 'review-notice'));
      if (release.status === 'succeeded') { const actions = node('div', undefined, 'release-actions'); actions.append(button('回滚至此版本（创建新发布）', () => {
        if (!window.confirm('回滚将创建一个新发布。新静态部署成功后才会切换，是否继续？')) return;
        void mutate(async () => { await request('/api/admin/releases/' + encodeURIComponent(release.id) + '/rollback', ReleaseResponseSchema, { method: 'POST', body: '{}' }); await loadReleases(); showMessage('已提交回滚发布；构建成功前仍保留当前公开版本。'); });
      })); item.append(actions); }
      host.append(item);
    }
  }
  byId('create-release-button').textContent = '预览所选批准版本 →';
  byId('create-release-button').addEventListener('click', () => void mutate(async () => {
    const selections = [...checkedVersions].map(([repositoryId, versionId]) => ({ repositoryId, versionId }));
    if (!selections.length) { showMessage('请勾选至少一个已批准版本。', true); return; }
    const current = PublicSnapshotSchema.parse(await request('/api/public/snapshot', PublicSnapshotSchema));
    const preview = mergeReleasePreview(current, rows, selections);
    byId('release-preview')?.remove(); const panel = node('section', undefined, 'release-preview'); panel.id = 'release-preview';
    panel.append(node('h3', '确认发布预览'), node('p', '合并 ' + selections.length + ' 个批准版本后将有 ' + preview.projects.length + ' 个公开项目。未选择的线上项目保持不变，隐藏和归档项目会移除。此处不改变任何公开内容。'));
    const cards = node('div', undefined, 'project-grid');
    for (const project of preview.projects) { const card = node('article', undefined, 'project-card'); card.append(node('p', project.category + ' · ' + statusLabels[project.status], 'eyebrow'), node('h3', project.title), node('p', project.summary, 'card-summary')); const tags = node('div', undefined, 'tech-tags'); for (const tech of project.techStack) tags.append(node('span', tech)); card.append(tags); cards.append(card); }
    panel.append(cards); const actions = node('div', undefined, 'preview-actions');
    actions.append(button('取消预览', () => panel.remove()), button('确认发布这 ' + selections.length + ' 个版本', () => void mutate(async () => {
      await request('/api/admin/releases', ReleaseResponseSchema, { method: 'POST', body: JSON.stringify({ selections }) }); checkedVersions.clear(); panel.remove(); await loadReleases(); showMessage('发布已提交。工作台会检查构建状态，失败时保留旧版。');
    }), 'button primary'));
    panel.append(actions); byId('release-selection').after(panel); panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }));
  function startPolling() {
    if (refreshTimer) return;
    refreshTimer = window.setInterval(() => {
      if (document.hidden || polling || saving) return;
      polling = true;
      void loadReleases().then(() => loadRows()).catch(report).finally(() => { polling = false; });
    }, 5000);
  }
  function stopPolling() { if (refreshTimer) clearInterval(refreshTimer); refreshTimer = undefined; }
  window.addEventListener('pagehide', stopPolling);

  let api = '';
  try { api = httpsOrigin(shell.dataset.api); } catch { showSetup('PUBLIC_API_URL 必须是正确的 HTTPS 后端 origin，不含路径、凭据或参数。'); return; }
  if (api && api !== window.location.origin) {
    showSetup('当前是公开站点地址。管理会话只能在后端同源使用，不会在这里跨域登录。即将前往安全工作台。', api + '/admin/');
    window.location.replace(api + '/admin/'); return;
  }
  try {
    const session = await request('/api/admin/session', AdminSessionSchema);
    if (!session || typeof session.csrfToken !== 'string' || !session.csrfToken || typeof session.login !== 'string') throw new ApiError(503, '后端没有提供有效会话，请检查管理服务配置。');
    csrfToken = session.csrfToken; byId('session-login').textContent = session.login;
    setup.hidden = true; login.hidden = true; dashboard.hidden = false;
    await loadRows();
    const results = await Promise.allSettled([loadTasks(), loadAudit(), loadReleases()]); for (const result of results) if (result.status === 'rejected') report(result.reason);
    const section = location.hash.replace('#', '').replace('-panel', ''); if (['projects', 'releases', 'tasks', 'audit'].includes(section)) navigate(section);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) { loginState(); return; }
    showSetup('此入口尚未连接可用的管理服务。请从后端同源 /admin/ 打开；首次部署需要配置 GitHub OAuth、管理员账号与会话密钥。' + (error instanceof ApiError && error.code === 'configuration_not_ready' ? ' 后端报告：配置尚未就绪。' : ''));
  }
}
