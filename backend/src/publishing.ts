import { createHash, randomUUID } from 'node:crypto';
import { PublicSnapshotSchema, toPublicProject, type DraftVersion, type ProjectRecord, type PublicProject, type PublicSnapshot, type Repository } from '@portfolio/shared';
import { z } from 'zod';
import type { Config } from './config.js';
import { audit, now, requireRepository } from './catalog.js';
import { HttpError, notReady, requireThat } from './errors.js';
import type { Publisher, WorkflowRun } from './github.js';
import { releaseView, type State, type StoredRelease } from './state.js';
import type { Store } from './store.js';

const selectionSchema = z.object({ repositoryId: z.string().min(1).max(100), versionId: z.string().min(1).max(100) }).strict();
type Selection = z.infer<typeof selectionSchema>;
const MISSING_RUN_TIMEOUT_MS = 30 * 60_000;
function projectFor(snapshot: PublicSnapshot, repositoryId: string, version?: DraftVersion): PublicProject | undefined {
  return snapshot.projects.find(project => project.id === repositoryId || (version && project.id === 'project-' + version.content.slug));
}
function publicProjection(repository: Repository, version: DraftVersion, aliases: string[]): PublicProject {
  if (repository.private) {
    const content = JSON.stringify(version.content).toLowerCase();
    const escaped = repository.name.toLowerCase().replace(/[.*+?^${}()|[]\\]/g, '\\$&');
    const name = new RegExp('(^|[^a-z0-9])' + escaped + '([^a-z0-9]|$)', 'i');
    requireThat(!name.test(content) && !content.includes(repository.fullName.toLowerCase()) && !/https?:\/\/(?:www\.)?(?:github\.com|api\.github\.com|[^/]*githubusercontent\.com)(?:[/:]|$)/i.test(content),
      422, 'private_identity_exposed', 'Private content requires an independent public name and must not expose internal GitHub identities');
  }
  try { return toPublicProject(repository, version, aliases); }
  catch { throw new HttpError(422, 'public_projection_rejected', 'The approved version cannot be safely projected to the public snapshot'); }
}
export class Publishing {
  constructor(private store: Store, private publisher: Publisher, private config: Config, private injected = false, private refresh?: (id: string, actor: string) => Promise<void>, private refreshMetadata?: (ids: string[], actor: string) => Promise<void>) {}
  private configured(): void { if (!this.injected && !this.config.publisher) notReady('GitHub publisher App'); if (!this.config.deployToken) notReady('DEPLOY_TOKEN'); }
  private approved(state: State, repositoryId: string, versionId: string, rollback = false) {
    const repository = requireRepository(state, repositoryId); const project = state.projects[repositoryId]!;
    const version = project.versions.find(version => version.id === versionId);
    requireThat(version, 404, 'version_not_found', 'Draft version not found');
    requireThat(!['hidden', 'archived'].includes(project.state), 409, 'project_hidden', 'Hidden or archived projects cannot be published');
    const approval = state.approvals[version.id];
    requireThat(approval && approval.repositoryId === repositoryId, 409, 'version_not_approved', 'This immutable version has not been approved');
    if (!rollback) {
      requireThat(project.approvedVersionId === version.id && project.versions.at(-1)?.id === version.id, 409, 'stale_version', 'Select the current approved version');
      requireThat(version.sourceHash === repository.sourceHash, 409, 'stale_source', 'Sources changed after approval');
    }
    requireThat(!repository.private || (approval.privateConsent && (rollback || project.privateConsentVersionId === version.id)), 422, 'private_consent_required', 'Consent is required for this exact immutable private version');
    return { repository, project, version };
  }
  private retained(state: State, snapshot: PublicSnapshot, repositoryId: string, versionId: string) {
    const repository = state.repositories[repositoryId]; const project = state.projects[repositoryId];
    const version = project?.versions.find(version => version.id === versionId); const approval = state.approvals[versionId];
    const item = projectFor(snapshot, repositoryId, version);
    if (!repository || repository.fork || !project || !version || !item || ['hidden', 'archived'].includes(project.state)
      || !approval || approval.repositoryId !== repositoryId) return null;
    if (repository.private) {
      if (item.visibility !== 'private-project' || !approval.privateConsent) return null;
      try { publicProjection(repository, version, item.aliases); } catch { return null; }
    }
    return { repository, project, version, item };
  }
  private active(state: Readonly<State>, id: string): StoredRelease {
    const release = state.releases[id]; requireThat(release, 404, 'release_not_found', 'Release not found');
    requireThat(state.activeReleaseId === id && ['queued', 'building'].includes(release.status), 409, 'release_not_active', 'Only the active queued or building release can be downloaded');
    return release;
  }
  private snapshotHash(snapshot: PublicSnapshot): string {
    return createHash('sha256').update(JSON.stringify(PublicSnapshotSchema.parse(snapshot))).digest('hex');
  }
  private eligible(state: State, release: StoredRelease): boolean {
    return Object.keys(release.versions).length === release.snapshot.projects.length
      && Object.entries(release.versions).every(([id, versionId]) => this.retained(state, release.snapshot, id, versionId));
  }
  private invalidate(state: State, release: StoredRelease): void {
    release.status = 'failed'; release.completedAt = now(); release.error = 'Repository publication eligibility changed; create a new release after review';
    if (state.activeReleaseId === release.id) state.activeReleaseId = null;
    audit(state, 'publisher', 'release.invalidated', release.id);
  }
  private queue(state: State, selections: Selection[], actor: string, rollback?: StoredRelease): StoredRelease {
    requireThat(!state.activeReleaseId, 409, 'release_in_progress', 'Only one release can be active at a time');
    requireThat(new Set(selections.map(selection => selection.repositoryId)).size === selections.length, 400, 'duplicate_selection', 'Select a repository only once');
    let snapshot: PublicSnapshot;
    let versions: Record<string, string>;
    if (rollback) {
      versions = {}; const projects: PublicProject[] = [];
      for (const [repositoryId, versionId] of Object.entries(rollback.versions)) {
        const retained = this.retained(state, rollback.snapshot, repositoryId, versionId);
        if (!retained) continue;
        projects.push(retained.item); versions[repositoryId] = versionId;
      }
      snapshot = { ...rollback.snapshot, projects };
    } else {
      snapshot = structuredClone(state.publicSnapshot); versions = { ...state.publishedVersions };
      for (const [repositoryId, versionId] of Object.entries(versions)) {
        if (!this.retained(state, snapshot, repositoryId, versionId)) {
          const version = state.projects[repositoryId]?.versions.find(version => version.id === versionId);
          const existing = projectFor(snapshot, repositoryId, version);
          snapshot.projects = snapshot.projects.filter(item => item !== existing); delete versions[repositoryId];
        }
      }
      for (const selection of selections) {
        const { repository, project, version } = this.approved(state, selection.repositoryId, selection.versionId);
        const oldVersionId = state.publishedVersions[repository.id];
        const oldVersion = project.versions.find(version => version.id === oldVersionId);
        const existing = projectFor(snapshot, repository.id, oldVersion);
        const aliases = [...new Set([...project.aliases, ...(existing ? [...existing.aliases, existing.slug] : [])])].filter(alias => alias !== version.content.slug);
        const projected = publicProjection(repository, version, aliases);
        snapshot.projects = snapshot.projects.filter(item => item !== existing); snapshot.projects.push(projected); versions[repository.id] = version.id;
      }
    }
    const id = randomUUID(); const createdAt = now(); snapshot.releaseId = id; snapshot.publishedAt = createdAt;
    snapshot.projects.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
    const checked = PublicSnapshotSchema.safeParse(snapshot);
    requireThat(checked.success, 409, 'public_route_conflict', 'Public slugs or aliases collide, or the public snapshot is invalid');
    // Published and historical aliases stay reserved to their originating project.
    for (const [repositoryId, versionId] of Object.entries(versions)) {
      const version = state.projects[repositoryId]!.versions.find(version => version.id === versionId)!;
      const item = projectFor(snapshot, repositoryId, version)!;
      for (const other of Object.values(state.projects)) if (other.repositoryId !== repositoryId) {
        requireThat(![item.slug, ...item.aliases].some(path => other.aliases.includes(path)), 409, 'public_route_conflict', 'A historical project alias already owns this route');
      }
    }
    const release: StoredRelease = { id, status: 'queued', createdAt, snapshot: checked.data, selections, versions, ...(rollback ? { rollbackOf: rollback.id } : {}) };
    state.releases[id] = release; state.activeReleaseId = id;
    audit(state, actor, rollback ? 'release.rollback_queued' : 'release.queued', id, { selections, ...(rollback ? { rollbackOf: rollback.id } : {}) });
    return release;
  }
  async create(input: unknown, actor: string) {
    this.configured();
    const { selections } = z.object({ selections: z.array(selectionSchema).max(1000) }).strict().parse(input);
    const publishedIds = await this.store.read(state => {
      requireThat(!state.activeReleaseId, 409, 'release_in_progress', 'Only one release can be active at a time');
      return Object.keys(state.publishedVersions);
    });
    await this.refreshMetadata?.([...new Set([...publishedIds, ...selections.map(selection => selection.repositoryId)])], actor);
    for (const selection of selections) await this.refresh?.(selection.repositoryId, actor);
    const release = await this.store.transaction(state => this.queue(state, selections, actor));
    await this.dispatch(release.id); return { release: await this.get(release.id) };
  }
  private async dispatch(id: string): Promise<void> {
    const claimed = await this.store.transaction(state => {
      const release = state.releases[id];
      if (!release || state.activeReleaseId !== id || release.dispatchedAt) return false;
      release.dispatchedAt = now(); release.status = 'building'; audit(state, 'publisher', 'release.dispatch_started', id); return true;
    });
    if (!claimed) return;
    try { await this.publisher.dispatch(id); }
    catch (error) {
      const uncertain = error instanceof HttpError && error.code === 'github_unavailable';
      await this.store.transaction(state => {
        const release = state.releases[id]!;
        release.error = uncertain ? 'Workflow dispatch outcome is unknown; waiting for GitHub reconciliation' : 'GitHub workflow dispatch failed';
        if (!uncertain) { release.status = 'failed'; release.completedAt = now(); if (state.activeReleaseId === id) state.activeReleaseId = null; }
        audit(state, 'publisher', uncertain ? 'release.dispatch_unknown' : 'release.dispatch_failed', id);
      });
      if (error instanceof HttpError && error.statusCode === 503) throw error;
    }
  }
  private matches(release: StoredRelease, run: WorkflowRun): boolean {
    return run.displayTitle === 'publish:' + release.id && (!release.runId || release.runId === run.id)
      && run.event === 'workflow_dispatch' && run.branch === this.config.publishRef
      && run.workflowPath.split('@')[0] === '.github/workflows/publish.yml' && Date.parse(run.createdAt) >= Date.parse(release.createdAt) - 60_000;
  }
  async reconcile(id?: string, options: { recoverPages?: boolean } = {}): Promise<void> {
    let release = await this.store.read(state => {
      const target = id || state.activeReleaseId;
      if (!target) return null;
      const current = state.releases[target]; requireThat(current, 404, 'release_not_found', 'Release not found');
      return state.activeReleaseId === target && ['queued', 'building'].includes(current.status) ? current : null;
    });
    if (!release) { if (options.recoverPages !== false) await this.startRecoveryIfNeeded(); return; }
    if (!release.dispatchedAt) { await this.dispatch(release.id); release = await this.store.read(state => state.releases[release!.id]!); }
    const run = await this.publisher.findRun(release);
    if (!run || !this.matches(release, run)) {
      const dispatchedAt = Date.parse(release.dispatchedAt || '');
      if (!release.runId && Number.isFinite(dispatchedAt) && Date.now() - dispatchedAt >= MISSING_RUN_TIMEOUT_MS) {
        await this.store.transaction(state => {
          const current = state.releases[release!.id];
          if (!current || state.activeReleaseId !== current.id || !['queued', 'building'].includes(current.status) || current.runId) return;
          const currentDispatchedAt = Date.parse(current.dispatchedAt || '');
          if (!Number.isFinite(currentDispatchedAt) || Date.now() - currentDispatchedAt < MISSING_RUN_TIMEOUT_MS) return;
          current.status = 'failed'; current.completedAt = now();
          current.error = 'No matching GitHub workflow run appeared within 30 minutes; create a new release';
          state.activeReleaseId = null; audit(state, 'publisher', 'release.dispatch_expired', current.id);
        });
      }
      if (options.recoverPages !== false) await this.startRecoveryIfNeeded();
      return;
    }
    if (run.status === 'completed' && run.conclusion === 'success') {
      await this.refreshMetadata?.(Object.keys(release.versions), 'publisher');
    }
    await this.store.transaction(state => {
      const current = state.releases[release!.id]!;
      if (state.activeReleaseId !== current.id || !['queued', 'building'].includes(current.status) || !this.matches(current, run)) return;
      current.runId = run.id; current.runUrl = run.url; current.status = 'building';
      if (run.status !== 'completed') return;
      current.completedAt = now();
      if (run.conclusion !== 'success') { current.status = 'failed'; current.error = 'GitHub workflow concluded: ' + (run.conclusion || 'unknown'); audit(state, 'publisher', 'release.failed', current.id, { runId: run.id }); }
      else if (!this.eligible(state, current)) {
        state.pagesRecoveryRequired = { invalidReleaseId: current.id, requestedAt: now() };
        this.invalidate(state, current);
        audit(state, 'publisher', 'release.pages_recovery_required', current.id); return;
      }
      else {
        current.status = 'succeeded'; delete current.error;
        state.publicSnapshot = PublicSnapshotSchema.parse(current.snapshot); state.publishedVersions = { ...current.versions };
        for (const project of Object.values(state.projects)) {
          const versionId = current.versions[project.repositoryId]; project.publishedVersionId = versionId || null;
          if (versionId) {
            const version = project.versions.find(version => version.id === versionId)!;
            const item = projectFor(current.snapshot, project.repositoryId, version)!;
            project.aliases = [...new Set([...project.aliases, ...item.aliases, item.slug])];
            if (project.approvedVersionId === versionId && !['hidden', 'archived'].includes(project.state)) project.state = 'published';
          }
        }
        delete state.pagesRecoveryRequired;
        audit(state, 'publisher', 'release.succeeded', current.id, { runId: run.id });
      }
      state.activeReleaseId = null;
    });
    if (options.recoverPages !== false) await this.startRecoveryIfNeeded();
  }
  private async startRecoveryIfNeeded(): Promise<void> {
    const ids = await this.store.read(state => state.pagesRecoveryRequired && !state.activeReleaseId ? Object.keys(state.publishedVersions) : null);
    if (!ids) return;
    this.configured();
    await this.refreshMetadata?.(ids, 'publisher');
    const release = await this.store.transaction(state => {
      if (!state.pagesRecoveryRequired || state.activeReleaseId) return null;
      const recovery = this.queue(state, [], 'publisher');
      audit(state, 'publisher', 'release.pages_recovery_queued', recovery.id, { invalidReleaseId: state.pagesRecoveryRequired.invalidReleaseId });
      return recovery;
    });
    if (release) await this.dispatch(release.id);
  }
  async list() {
    await this.reconcile();
    return this.store.read(state => ({ releases: Object.values(state.releases).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(releaseView) }));
  }
  async get(id: string) { return this.store.read(state => { const release = state.releases[id]; requireThat(release, 404, 'release_not_found', 'Release not found'); return releaseView(release); }); }
  async snapshot(id: string): Promise<{ snapshot: PublicSnapshot; snapshotHash: string }> {
    const ids = await this.store.read(state => Object.keys(this.active(state, id).versions));
    try { await this.refreshMetadata?.(ids, 'publisher'); }
    catch (error) {
      await this.store.transaction(state => { const release = state.releases[id]; if (release && state.activeReleaseId === id) this.invalidate(state, release); });
      throw error;
    }
    const snapshot = await this.store.transaction(state => {
      const release = this.active(state, id);
      if (!this.eligible(state, release)) { this.invalidate(state, release); return null; }
      return PublicSnapshotSchema.parse(release.snapshot);
    });
    requireThat(snapshot, 409, 'release_invalidated', 'The frozen release is no longer eligible; create a new release after review');
    return { snapshot, snapshotHash: this.snapshotHash(snapshot) };
  }
  async validate(id: string, input: unknown): Promise<{ valid: true; snapshotHash: string }> {
    const { snapshotHash } = z.object({ snapshotHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(input);
    const ids = await this.store.read(state => Object.keys(this.active(state, id).versions));
    try { await this.refreshMetadata?.(ids, 'publisher'); }
    catch (error) {
      await this.store.transaction(state => { const release = state.releases[id]; if (release && state.activeReleaseId === id) this.invalidate(state, release); });
      throw error;
    }
    const result = await this.store.transaction(state => {
      const release = this.active(state, id);
      if (!this.eligible(state, release)) { this.invalidate(state, release); return 'ineligible' as const; }
      return this.snapshotHash(release.snapshot) === snapshotHash ? 'valid' as const : 'mismatch' as const;
    });
    requireThat(result === 'valid', 409, result === 'ineligible' ? 'release_invalidated' : 'release_snapshot_mismatch',
      result === 'ineligible' ? 'The frozen release is no longer eligible; create a new release after review' : 'The downloaded snapshot does not match this active release');
    return { valid: true, snapshotHash };
  }
  async rollback(id: string, actor: string) {
    this.configured();
    const repositories = await this.store.read(state => { const original = state.releases[id]; requireThat(original?.status === 'succeeded', 409, 'rollback_not_succeeded', 'Only a successful release can be rolled back to'); return Object.keys(original.versions); });
    await this.refreshMetadata?.(repositories, actor);
    const release = await this.store.transaction(state => {
      const original = state.releases[id]; requireThat(original?.status === 'succeeded', 409, 'rollback_not_succeeded', 'Only a successful release can be rolled back to');
      return this.queue(state, [], actor, original);
    });
    await this.dispatch(release.id); return { release: await this.get(release.id) };
  }
  async state(id: string, input: unknown, actor: string): Promise<{ project: ProjectRecord; release?: ReturnType<typeof releaseView>; message: string }> {
    const body = z.object({ state: z.enum(['hidden', 'archived', 'pending_review']) }).strict().parse(input);
    if (body.state !== 'pending_review') {
      this.configured();
      const ids = await this.store.read(state => {
        requireThat(!state.activeReleaseId, 409, 'release_in_progress', 'Wait for the active release before changing project visibility');
        return Object.keys(state.publishedVersions);
      });
      await this.refreshMetadata?.(ids, actor);
    }
    const result = await this.store.transaction(state => {
      requireThat(!state.activeReleaseId, 409, 'release_in_progress', 'Wait for the active release before changing project visibility');
      requireRepository(state, id); const project = state.projects[id]!;
      project.state = body.state; project.approvedVersionId = null; project.privateConsentVersionId = null;
      audit(state, actor, 'project.state_changed', id, { state: body.state });
      const release = body.state !== 'pending_review' ? this.queue(state, [], actor) : undefined;
      return { project, release };
    });
    if (result.release) await this.dispatch(result.release.id);
    return { project: result.project, ...(result.release ? { release: await this.get(result.release.id) } : {}), message: result.release ? '已安排新的静态发布；对应 GitHub Pages 工作流成功后才会移除公开内容。' : '项目已移至待审核状态。' };
  }
  async withdrawIfNeeded(actor: string): Promise<void> {
    await this.startRecoveryIfNeeded();
    const needed = await this.store.read(state => !state.activeReleaseId && Object.entries(state.publishedVersions).some(([id, versionId]) => {
      const repository = state.repositories[id]; const project = state.projects[id];
      const version = project?.versions.find(version => version.id === versionId);
      const published = projectFor(state.publicSnapshot, id, version);
      return !repository || repository.fork || !project || ['hidden', 'archived'].includes(project.state) || (repository.private && published?.visibility === 'public-source');
    }));
    if (needed) await this.create({ selections: [] }, actor);
  }
}
