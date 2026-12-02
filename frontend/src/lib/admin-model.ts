import { DraftSubmissionSchema, ProjectContentSchema, PublicProjectSchema, PublicSnapshotSchema, toPublicProject, type AdminProject, type DraftSubmission, type DraftVersion, type ProjectContent, type PublicProject, type PublicSnapshot } from '@portfolio/shared';
export const contentFieldLabels: Record<keyof ProjectContent, string> = { title:'项目名称', slug:'URL 路径', summary:'摘要', problem:'问题描述', capabilities:'项目能力', techStack:'技术栈', category:'类型', status:'状态', links:'外部链接', featured:'置顶', order:'排序' };
export function contentDiff(before: ProjectContent | undefined, after: ProjectContent) {
  return (Object.keys(contentFieldLabels) as (keyof ProjectContent)[]).flatMap((field) => {
    const previous = before?.[field]; const next = after[field];
    return JSON.stringify(previous) === JSON.stringify(next) ? [] : [{ field, label: contentFieldLabels[field], before: previous, after: next }];
  });
}
export function lines(value: string) { return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean); }
export function makeSubmission(row: AdminProject, content: unknown, evidence: DraftVersion['evidence'], risks: string[]): DraftSubmission {
  const newest = row.project.versions.at(-1);
  return DraftSubmissionSchema.parse({ repositoryId: row.repository.id, sourceHash: row.repository.sourceHash, content: ProjectContentSchema.parse(content), evidence, risks, ...(newest ? { basedOnVersion: newest.id } : {}) });
}
export function mergeReleasePreview(snapshot: PublicSnapshot, rows: AdminProject[], selections: { repositoryId: string; versionId: string }[]): PublicSnapshot {
  function belongsTo(row: AdminProject, item: PublicProject) {
    const slugs = [...row.project.aliases, ...row.project.versions.map(version => version.content.slug)];
    return item.id === row.repository.id || slugs.some(slug => item.slug === slug || item.id === 'project-' + slug);
  }
  const selectedIds = new Set(selections.map(selection => selection.repositoryId));
  if (selectedIds.size !== selections.length) throw new Error('同一项目只能选择一个发布版本。');
  const projects = new Map<string, PublicProject>();
  for (const item of snapshot.projects) {
    const row = rows.find(row => belongsTo(row, item));
    if (!row || selectedIds.has(row.repository.id) || row.repository.fork || ['hidden','archived'].includes(row.project.state)) continue;
    const version = row.project.versions.find(version => version.id === row.project.publishedVersionId);
    if (!version) continue;
    try {
      const expected = toPublicProject(row.repository, version, item.aliases);
      const previous = PublicProjectSchema.safeParse({ ...item, id: expected.id });
      // A newer pending draft must not replace the immutable version already published.
      if (previous.success && JSON.stringify(previous.data) === JSON.stringify(expected)) projects.set(expected.id, expected);
    } catch { /* An unsafe retained projection is omitted from this release. */ }
  }
  for (const selection of selections) {
    const row = rows.find(row => row.repository.id === selection.repositoryId);
    if (!row || row.repository.fork || row.project.approvedVersionId !== selection.versionId || row.project.versions.at(-1)?.id !== selection.versionId || ['hidden','archived'].includes(row.project.state)) throw new Error('预览中包含未批准或已撤回的版本。');
    const version = row.project.versions.find(version => version.id === selection.versionId);
    if (!version || version.sourceHash !== row.repository.sourceHash) throw new Error('被选择的版本或资料已更新，请重新审核。');
    if (row.repository.private && row.project.privateConsentVersionId !== version.id) throw new Error('私有项目缺少此版本的独立公开授权。');
    const previous = snapshot.projects.filter(item => belongsTo(row, item));
    const aliases = [...new Set([...row.project.aliases, ...previous.flatMap(item => [item.slug, ...item.aliases])])].filter(alias => alias !== version.content.slug);
    let project: PublicProject;
    try { project = toPublicProject(row.repository, version, aliases); }
    catch { throw new Error('此版本无法安全投影为公开项目，请重新审核内容。'); }
    projects.set(project.id, project);
  }
  const result = PublicSnapshotSchema.safeParse({ ...snapshot, projects: [...projects.values()] });
  if (!result.success) throw new Error('发布预览不符合公开契约，请检查项目路径与内容。');
  return result.data;
}
