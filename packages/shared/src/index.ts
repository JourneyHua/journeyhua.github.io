import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max);
export const SlugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);
export const SafeUrlSchema = z.string().url().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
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
export type ApiResponseSchema<T> = Pick<z.ZodType<T>, 'safeParse'>;
const identifier = z.string().min(1).max(100);
const sourceHash = z.string().min(1).max(128);
const timestamp = z.string().datetime();
const responseContent = ProjectContentSchema.extend({ featured: z.boolean(), order: z.number().int().min(-10000).max(10000) });
export const ReviewStateSchema = z.enum(['draft', 'pending_review', 'approved', 'published', 'hidden', 'archived']);
export type ReviewState = z.infer<typeof ReviewStateSchema>;
export const RepositorySchema = z.object({
  id: identifier, owner: text(100), name: text(100), fullName: text(250), private: z.boolean(), fork: z.boolean(),
  description: z.string().max(10000), url: SafeUrlSchema, defaultBranch: text(255), updatedAt: timestamp,
  sourceHash, analysisEnabled: z.boolean(), extraAllowedPaths: z.array(z.string().min(1).max(240)).max(20),
}).strict();
export type Repository = z.infer<typeof RepositorySchema>;
export const DraftVersionSchema = DraftSubmissionSchema.extend({
  content: responseContent, id: identifier, createdAt: timestamp, actor: text(200),
}).strict();
export type DraftVersion = z.infer<typeof DraftVersionSchema>;
export const ProjectRecordSchema = z.object({
  repositoryId: identifier, state: ReviewStateSchema, versions: z.array(DraftVersionSchema),
  approvedVersionId: identifier.nullable(), privateConsentVersionId: identifier.nullable(), publishedVersionId: identifier.nullable(), aliases: z.array(SlugSchema).max(100),
}).strict();
export type ProjectRecord = z.infer<typeof ProjectRecordSchema>;
export const AgentTaskSchema = z.object({
  id: identifier, repositoryId: identifier, sourceHash, status: z.enum(['pending', 'claimed', 'completed']), createdAt: timestamp,
  claimedAt: timestamp.optional(), claimedBy: text(200).optional(),
}).strict();
export type AgentTask = z.infer<typeof AgentTaskSchema>;
export const SourceDocumentSchema = z.object({
  path: z.string().min(1).max(2048).refine(path => !path.includes('..') && !path.startsWith('/') && !/[\\%?#:\x00-\x1f]/.test(path)),
  sha: sourceHash, content: z.string().max(64 * 1024).refine(value => !value.includes('\0') && new TextEncoder().encode(value).length <= 64 * 1024),
}).strict();
export type SourceDocument = z.infer<typeof SourceDocumentSchema>;
export const AgentSourcesSchema = z.object({ repository: RepositorySchema, sourceHash, documents: z.array(SourceDocumentSchema).max(32) }).strict().superRefine((value, ctx) => {
  if (value.repository.fork || value.sourceHash !== value.repository.sourceHash || value.documents.reduce((sum, document) => sum + new TextEncoder().encode(document.content).length, 0) > 256 * 1024) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Sources do not match the repository contract' });
  }
  if (value.documents.some(document => !isDefaultAllowedPath(document.path, value.repository.private) && !value.repository.extraAllowedPaths.includes(document.path))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Source path is outside the documentation allowlist' });
  }
});
export type AgentSources = z.infer<typeof AgentSourcesSchema>;
export const AuditEntrySchema = z.object({ id: identifier, at: timestamp, actor: text(200), action: text(200), target: text(500), details: z.record(z.unknown()) }).strict();
export type AuditEntry = z.infer<typeof AuditEntrySchema>;
export const PublicProjectSchema = responseContent.extend({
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
    if (project.id !== 'project-' + project.slug) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['projects', snapshot.projects.indexOf(project), 'id'], message: 'Project requires an independent public identifier matching its slug' });
    if (project.visibility === 'private-project') {
      if (project.sourceUrl !== null) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Private project cannot expose its repository URL' });
      if (exposesGitHubSource(project)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Private project cannot expose internal GitHub links' });
    }
  }
});
export type PublicSnapshot = z.infer<typeof PublicSnapshotSchema>;
export const ReleaseSelectionSchema = z.object({ repositoryId: identifier, versionId: identifier }).strict();
export const ReleaseSchema = z.object({
  id: identifier, status: z.enum(['queued', 'building', 'succeeded', 'failed']), createdAt: timestamp, completedAt: timestamp.optional(), snapshot: PublicSnapshotSchema,
  selections: z.array(ReleaseSelectionSchema).max(1000), runId: z.number().int().positive().optional(), runUrl: SafeUrlSchema.optional(), error: z.string().max(3000).optional(),
}).strict();
export type Release = z.infer<typeof ReleaseSchema>;
export const AdminProjectSchema = z.object({ repository: RepositorySchema, project: ProjectRecordSchema }).strict();
export type AdminProject = z.infer<typeof AdminProjectSchema>;
export const AdminSessionSchema = z.object({ login: text(100), csrfToken: z.string().min(1).max(256) }).strict();
export type AdminSession = z.infer<typeof AdminSessionSchema>;
export const AdminProjectsResponseSchema = z.object({ projects: z.array(AdminProjectSchema) }).strict();
export const AdminTasksResponseSchema = z.object({ tasks: z.array(AgentTaskSchema) }).strict();
export const AgentTasksResponseSchema = z.object({ tasks: z.array(AgentTaskSchema), repositories: z.array(RepositorySchema) }).strict();
export const AgentClaimResponseSchema = z.object({ task: AgentTaskSchema }).strict();
export const DraftResponseSchema = z.object({ version: DraftVersionSchema }).strict();
export const RepositoryResponseSchema = z.object({ repository: RepositorySchema }).strict();
export const ProjectResponseSchema = z.object({ project: ProjectRecordSchema }).strict();
export const ProjectStateResponseSchema = z.object({ project: ProjectRecordSchema, release: ReleaseSchema.optional(), message: text(3000) }).strict();
export const AuditResponseSchema = z.object({ entries: z.array(AuditEntrySchema) }).strict();
export const ReleaseResponseSchema = z.object({ release: ReleaseSchema }).strict();
export const ReleasesResponseSchema = z.object({ releases: z.array(ReleaseSchema) }).strict();
export const SyncResponseSchema = z.object({ discovered: z.number().int().nonnegative(), tasks: z.number().int().nonnegative() }).strict();
export const LogoutResponseSchema = z.object({ ok: z.literal(true) }).strict();
export const HealthResponseSchema = z.object({ status: z.literal('ok') }).strict();
export const DeployValidationResponseSchema = z.object({ valid: z.literal(true), snapshotHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const ApiErrorResponseSchema = z.object({
  error: z.string().min(1).max(100), message: text(3000),
  issues: z.array(z.object({ path: z.string().max(3000), message: z.string().max(3000) }).strict()).optional(),
}).strict();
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
    ...ProjectContentSchema.parse(version.content), id: 'project-' + version.content.slug,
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
