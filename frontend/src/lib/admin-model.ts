import { DraftSubmissionSchema, ProjectContentSchema, PublicSnapshotSchema, toPublicProject, type AdminProject, type DraftSubmission, type DraftVersion, type ProjectContent, type PublicSnapshot } from '@portfolio/shared';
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
  const projects = new Map(snapshot.projects.map(project => [project.id, project]));
  function removeRow(row: AdminProject) {
    projects.delete(row.repository.id);
    if (row.repository.private) for (const version of row.project.versions) projects.delete('project-' + version.content.slug);
  }
  for (const row of rows.filter(row => ['hidden','archived'].includes(row.project.state))) removeRow(row);
  for (const selection of selections) {
    const row = rows.find(row => row.repository.id === selection.repositoryId);
    if (!row || row.project.approvedVersionId !== selection.versionId || ['hidden','archived'].includes(row.project.state)) throw new Error('预览中包含未批准或已撤回的版本。');
    const version = row.project.versions.find(version => version.id === selection.versionId);
    if (!version) throw new Error('找不到被选择的版本。');
    if (row.repository.private && row.project.privateConsentVersionId !== version.id) throw new Error('私有项目缺少此版本的独立公开授权。');
    removeRow(row);
    const aliases = row.project.aliases.filter(alias => alias !== version.content.slug);
    const project = toPublicProject(row.repository, version, aliases);
    projects.set(project.id, project);
  }
  return PublicSnapshotSchema.parse({ ...snapshot, projects: [...projects.values()] });
}
