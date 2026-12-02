import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);
export const SlugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);
export const SafeUrlSchema = z.string().url().max(2048).refine((value) => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
}, 'Only HTTPS URLs without embedded credentials are allowed');
export const LinkSchema = z.object({ label: text(60), url: SafeUrlSchema }).strict();
export const ProjectContentSchema = z.object({
  title: text(100), slug: SlugSchema, summary: text(240), problem: text(3000),
  capabilities: z.array(text(500)).max(16), techStack: z.array(text(40)).max(24),
  category: text(50), status: z.enum(['active', 'maintained', 'experimental', 'archived']),
  links: z.array(LinkSchema).max(10), featured: z.boolean().default(false), order: z.number().int().min(-10000).max(10000).default(0),
}).strict();
export type ProjectContent = z.infer<typeof ProjectContentSchema>;
function publicStrings(content: ProjectContent, aliases: string[] = []): string[] {
  return [content.title, content.slug, content.summary, content.problem, content.category, ...content.capabilities, ...content.techStack, ...content.links.flatMap(link => [link.label, link.url]), ...aliases];
}
function normalized(value: string): string {
  try { value = decodeURIComponent(value); } catch { /* Invalid percent text remains literal. */ }
  return value.normalize('NFKC').toLowerCase();
}
function exposesGitHubSource(content: ProjectContent): boolean {
  return publicStrings(content).some(value => /\b(?:[a-z0-9-]+\.)*(?:github\.com|githubusercontent\.com)\b/.test(normalized(value)));
}
export const EvidenceSchema = z.object({ field: text(100), source: text(2048), confidence: z.enum(['high', 'medium', 'low']) }).strict();
export const DraftSubmissionSchema = z.object({
  repositoryId: text(100), sourceHash: text(128), content: ProjectContentSchema,
  evidence: z.array(EvidenceSchema).max(100), risks: z.array(text(500)).max(30),
  basedOnVersion: z.string().max(100).optional(),
}).strict();
export type DraftSubmission = z.infer<typeof DraftSubmissionSchema>;
export type ReviewState = 'draft' | 'pending_review' | 'approved' | 'published' | 'hidden' | 'archived';
export interface Repository {
  id: string; owner: string; name: string; fullName: string; private: boolean; fork: boolean;
  description: string; url: string; defaultBranch: string; updatedAt: string;
  sourceHash: string; analysisEnabled: boolean; extraAllowedPaths: string[];
}
export interface DraftVersion extends DraftSubmission {
  id: string; createdAt: string; actor: string;
}
export interface ProjectRecord {
  repositoryId: string; state: ReviewState; versions: DraftVersion[];
  approvedVersionId: string | null; privateConsentVersionId: string | null;
  publishedVersionId: string | null; aliases: string[];
}
export interface AgentTask {
  id: string; repositoryId: string; sourceHash: string;
  status: 'pending' | 'claimed' | 'completed'; createdAt: string;
  claimedAt?: string; claimedBy?: string;
}
export interface SourceDocument { path: string; sha: string; content: string; }
export interface AgentSources { repository: Repository; sourceHash: string; documents: SourceDocument[]; }
export interface AuditEntry { id: string; at: string; actor: string; action: string; target: string; details: Record<string, unknown>; }
export const PublicProjectSchema = ProjectContentSchema.extend({
  id: text(100), visibility: z.enum(['public-source', 'private-project']),
  updatedAt: z.string().datetime(), sourceUrl: SafeUrlSchema.nullable(), aliases: z.array(SlugSchema).max(100),
}).strict();
export type PublicProject = z.infer<typeof PublicProjectSchema>;
export const PublicSnapshotSchema = z.object({
  schemaVersion: z.literal(1), releaseId: text(100), publishedAt: z.string().datetime(),
  profile: z.object({ name: text(100), title: text(150), introduction: text(500), githubUrl: SafeUrlSchema }).strict(),
  projects: z.array(PublicProjectSchema).max(1000),
}).strict().superRefine((snapshot, ctx) => {
  const paths = new Set<string>();
  for (const project of snapshot.projects) {
    for (const slug of [project.slug, ...project.aliases]) {
      if (paths.has(slug)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Duplicate project URL: ' + slug });
      paths.add(slug);
    }
    if (project.visibility === 'private-project') {
      if (project.sourceUrl !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Private project cannot expose its repository URL' });
      if (project.id !== 'project-' + project.slug) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Private project requires an independent public identifier' });
      if (exposesGitHubSource(project)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Private project cannot expose internal GitHub links' });
    }
  }
});
export type PublicSnapshot = z.infer<typeof PublicSnapshotSchema>;
export interface Release {
  id: string; status: 'queued' | 'building' | 'succeeded' | 'failed';
  createdAt: string; completedAt?: string; snapshot: PublicSnapshot;
  selections: { repositoryId: string; versionId: string }[];
  runId?: number; runUrl?: string; error?: string;
}
export interface AdminProject { repository: Repository; project: ProjectRecord; }
export interface AdminSession { login: string; csrfToken: string; }
export const defaultProfile = {
  name: 'Journey_Hua', title: 'Journey_Hua 的项目集',
  introduction: '这里展示我做过的项目、解决的问题与实践中的取舍。',
  githubUrl: 'https://github.com/JourneyHua',
};
export function emptySnapshot(): PublicSnapshot {
  return { schemaVersion: 1, releaseId: 'initial', publishedAt: '2026-12-02T00:00:00.000Z', profile: { ...defaultProfile }, projects: [] };
}
// Explicit projection is the only boundary into public static data.
export function toPublicProject(repository: Repository, version: DraftVersion, aliases: string[] = []): PublicProject {
  if (repository.fork) throw new Error('Fork repositories are excluded');
  if (repository.private) {
    const name = normalized(repository.name);
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const identity = new RegExp('(^|[^\\p{L}\\p{N}])' + escaped + '($|[^\\p{L}\\p{N}])', 'u');
    const sourceSlug = name.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const values = publicStrings(version.content, aliases).map(normalized);
    if (values.some(value => value.includes(normalized(repository.fullName)) || identity.test(value)) || version.content.slug === sourceSlug) {
      throw new Error('Private project requires an independent public identity');
    }
    if (exposesGitHubSource(version.content)) throw new Error('Private project cannot expose internal GitHub links');
  }
  return PublicProjectSchema.parse({
    ...ProjectContentSchema.parse(version.content), id: repository.private ? 'project-' + version.content.slug : repository.id,
    visibility: repository.private ? 'private-project' : 'public-source',
    updatedAt: version.createdAt, sourceUrl: repository.private ? null : repository.url, aliases,
  });
}
export function isDefaultAllowedPath(path: string, isPrivate: boolean): boolean {
  if (path.includes('..') || path.startsWith('/') || /[\\%?#:\x00-\x1f]/.test(path)) return false;
  const lower = path.toLowerCase();
  if (/^(?:readme|readme(?:[.-][a-z0-9-]+)?\.(?:md|mdx|txt|rst)|(?:license|licence|copying)(?:-[a-z0-9-]+)?(?:\.(?:md|txt|rst))?)$/.test(lower)) return true;
  if (/^(package\.json|pyproject\.toml|cargo\.toml|go\.mod|composer\.json|gemfile|requirements\.txt|[^/]+\.csproj|pubspec\.yaml)$/.test(lower)) return true;
  return !isPrivate && /^docs\/[^?#]+\.(md|mdx|txt|rst)$/.test(lower);
}
