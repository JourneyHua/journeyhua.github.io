import { emptySnapshot, type Repository, type ProjectRecord, type AgentTask, type AuditEntry, type Release, type PublicSnapshot } from '@portfolio/shared';

export interface SourceReference { path: string; sha: string; size: number; }
export interface Session { login: string; csrfToken: string; expiresAt: number; }
export interface OAuthNonce { verifier: string; stateHash: string; expiresAt: number; }
export interface Approval { repositoryId: string; privateConsent: boolean; at: string; }
export interface StoredRelease extends Release {
  versions: Record<string, string>; rollbackOf?: string; dispatchedAt?: string;
}
export interface State {
  schemaVersion: 1; repositories: Record<string, Repository>; projects: Record<string, ProjectRecord>;
  sourceRefs: Record<string, SourceReference[]>; tasks: Record<string, AgentTask>;
  sessions: Record<string, Session>; oauthNonces: Record<string, OAuthNonce>;
  approvals: Record<string, Approval>; releases: Record<string, StoredRelease>; audit: AuditEntry[];
  publicSnapshot: PublicSnapshot; publishedVersions: Record<string, string>; activeReleaseId: string | null;
  pagesRecoveryRequired?: { invalidReleaseId: string; requestedAt: string };
}
export const initialState = (): State => ({
  schemaVersion: 1, repositories: {}, projects: {}, sourceRefs: {}, tasks: {}, sessions: {}, oauthNonces: {},
  approvals: {}, releases: {}, audit: [], publicSnapshot: emptySnapshot(), publishedVersions: {}, activeReleaseId: null,
});
export const newProject = (repositoryId: string): ProjectRecord => ({
  repositoryId, state: 'draft', versions: [], approvedVersionId: null, privateConsentVersionId: null, publishedVersionId: null, aliases: [],
});
export function releaseView(release: StoredRelease): Release {
  const { versions: _versions, rollbackOf: _rollback, dispatchedAt: _dispatchedAt, ...view } = release;
  return view;
}
