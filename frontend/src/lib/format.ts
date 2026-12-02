import type { PublicProject } from '@portfolio/shared';
export const statusLabels = { active: '持续开发', maintained: '稳定维护', experimental: '探索实验', archived: '已归档' } as const;
export const reviewLabels: Record<string, string> = { draft: '草稿', pending_review: '待审核', approved: '已批准', published: '已发布', hidden: '已隐藏', archived: '已归档' };
export const releaseLabels: Record<string, string> = { queued: '排队中', building: '构建部署中', succeeded: '部署成功', failed: '发布失败' };
export function formatDate(value: string) { const date = new Date(value); return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai' }).format(date); }
export function httpsOrigin(value: string | undefined): string {
  if (!value?.trim()) return '';
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) throw new Error('PUBLIC_API_URL must be an HTTPS origin without credentials or a path');
  return url.origin;
}
export function safeHttps(value: string): string | undefined { try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined; } catch { return undefined; } }
export function jsonLd(value: unknown): string { return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'); }
export function matchesProject(project: Pick<PublicProject, 'title' | 'summary' | 'techStack' | 'category' | 'status'>, filters: { query: string; tech: string; category: string; status: string }) {
 const haystack = [project.title, project.summary, project.category, ...project.techStack].join(' ').toLocaleLowerCase();
 return haystack.includes(filters.query.trim().toLocaleLowerCase()) && (!filters.tech || project.techStack.includes(filters.tech)) && (!filters.category || project.category === filters.category) && (!filters.status || project.status === filters.status);
}
