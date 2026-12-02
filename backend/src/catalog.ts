import { randomUUID } from 'node:crypto';
import { DraftSubmissionSchema, type AgentSources, type DraftVersion, type ProjectRecord, type Repository } from '@portfolio/shared';
import { z } from 'zod';
import { HttpError, requireThat } from './errors.js';
import type { GitHubReader } from './github.js';
import { allowedPath, MAX_DOCUMENT_BYTES, MAX_TOTAL_BYTES, safeExtraPath, selectReferences, sourceHash } from './sources.js';
import { newProject, type State } from './state.js';
import type { Store } from './store.js';

export const now = (): string => new Date().toISOString();
export function audit(state: State, actor: string, action: string, target: string, details: Record<string, unknown> = {}): void {
  state.audit.push({ id: randomUUID(), at: now(), actor, action, target, details });
}
export function requireRepository(state: Readonly<State>, id: string): Repository {
  const repository = state.repositories[id];
  requireThat(repository, 404, 'repository_not_found', 'Repository not found');
  requireThat(!repository.fork, 403, 'fork_excluded', 'Fork repositories are excluded');
  return repository;
}
export class Catalog {
  constructor(private store: Store, private github: GitHubReader) {}
  private queueTask(state: State, repository: Repository): boolean {
    for (const task of Object.values(state.tasks)) {
      if (task.repositoryId === repository.id && task.status !== 'completed' && (task.sourceHash !== repository.sourceHash || !repository.analysisEnabled)) task.status = 'completed';
    }
    if (!repository.analysisEnabled || Object.values(state.tasks).some(task => task.repositoryId === repository.id && task.sourceHash === repository.sourceHash)) return false;
    const id = randomUUID();
    state.tasks[id] = { id, repositoryId: repository.id, sourceHash: repository.sourceHash, status: 'pending', createdAt: now() };
    return true;
  }
  private async apply(state: State, incoming: Repository, actor: string): Promise<boolean> {
    requireThat(!incoming.fork, 403, 'fork_excluded', 'Fork repositories are excluded');
    const previous = state.repositories[incoming.id];
    const repository: Repository = { ...incoming, analysisEnabled: previous?.analysisEnabled ?? true, extraAllowedPaths: previous?.extraAllowedPaths || [] };
    const refs = repository.analysisEnabled ? selectReferences(await this.github.listReferences(repository), repository) : [];
    repository.sourceHash = sourceHash(repository, refs);
    state.repositories[repository.id] = repository;
    state.projects[repository.id] ||= newProject(repository.id);
    state.sourceRefs[repository.id] = refs;
    if (previous?.sourceHash && previous.sourceHash !== repository.sourceHash) {
      const project = state.projects[repository.id]!;
      if (!['hidden', 'archived'].includes(project.state)) project.state = 'pending_review';
      project.approvedVersionId = null; project.privateConsentVersionId = null;
      audit(state, actor, 'repository.source_changed', repository.id, { sourceHash: repository.sourceHash });
    }
    return this.queueTask(state, repository);
  }
  async sync(actor: string): Promise<{ discovered: number; tasks: number }> {
    return this.store.transaction(async state => {
      requireThat(!state.activeReleaseId, 409, 'release_in_progress', 'Wait for the current release to finish before synchronizing');
      const all = await this.github.listRepositories();
      const repositories = all.filter(repository => !repository.fork);
      const allowed = new Set(repositories.map(repository => repository.id));
      let tasks = 0;
      for (const repository of repositories) if (await this.apply(state, repository, actor)) tasks++;
      for (const previous of Object.values(state.repositories)) {
        if (!allowed.has(previous.id)) {
          previous.analysisEnabled = false;
          if (all.some(repository => repository.id === previous.id && repository.fork)) previous.fork = true;
          state.sourceRefs[previous.id] = [];
          state.projects[previous.id]!.state = 'hidden';
          this.queueTask(state, previous);
        }
      }
      audit(state, actor, 'repositories.sync', 'repositories', { discovered: repositories.length, tasks });
      return { discovered: repositories.length, tasks };
    });
  }
  async refresh(id: string, actor: string): Promise<void> {
    await this.store.transaction(async state => {
      const saved = requireRepository(state, id);
      const current = await this.github.getRepository(saved);
      requireThat(current.id === saved.id && !current.fork, 403, 'fork_excluded', 'Fork or replaced repository is excluded');
      await this.apply(state, current, actor);
    });
  }
  // Publication checks use installation metadata only: no tree/blob access and no source-hash churn.
  async refreshMetadata(ids: string[], actor: string): Promise<void> {
    if (!ids.length) return;
    await this.store.transaction(async state => {
      const current = new Map((await this.github.listRepositories()).map(repository => [repository.id, repository]));
      let excluded = 0;
      for (const id of new Set(ids)) {
        const saved = state.repositories[id]; if (!saved) continue;
        const incoming = current.get(id); const project = state.projects[id]!;
        if (!incoming || incoming.fork) {
          saved.fork ||= !!incoming?.fork; saved.analysisEnabled = false; state.sourceRefs[id] = [];
          project.state = 'hidden'; project.approvedVersionId = null; project.privateConsentVersionId = null;
          for (const task of Object.values(state.tasks)) if (task.repositoryId === id) task.status = 'completed';
          excluded++; continue;
        }
        if (saved.private !== incoming.private) {
          project.approvedVersionId = null; project.privateConsentVersionId = null;
          if (!['hidden', 'archived'].includes(project.state)) project.state = 'pending_review';
        }
        state.repositories[id] = { ...incoming, sourceHash: saved.sourceHash, analysisEnabled: saved.analysisEnabled, extraAllowedPaths: saved.extraAllowedPaths };
      }
      audit(state, actor, 'repositories.metadata_refreshed', 'repositories', { repositories: new Set(ids).size, excluded });
    });
  }
  projects() { return this.store.read(state => ({ projects: Object.values(state.repositories).filter(repository => !repository.fork).map(repository => ({ repository, project: state.projects[repository.id]! })) })); }
  adminTasks() { return this.store.read(state => ({ tasks: Object.values(state.tasks) })); }
  agentTasks() {
    return this.store.read(state => ({
      tasks: Object.values(state.tasks).filter(task => { const repo = state.repositories[task.repositoryId]; return repo && !repo.fork && repo.analysisEnabled && repo.sourceHash === task.sourceHash && task.status !== 'completed'; }),
      repositories: Object.values(state.repositories).filter(repository => !repository.fork && repository.analysisEnabled),
    }));
  }
  async claim(id: string) {
    const repositoryId = await this.store.read(state => { const task = state.tasks[id]; requireThat(task, 404, 'task_not_found', 'Task not found'); requireRepository(state, task.repositoryId); return task.repositoryId; });
    await this.refresh(repositoryId, 'agent');
    return this.store.transaction(state => {
      const task = state.tasks[id]; requireThat(task, 404, 'task_not_found', 'Task not found');
      const repo = requireRepository(state, task.repositoryId);
      requireThat(repo.analysisEnabled && task.sourceHash === repo.sourceHash && task.status !== 'completed', 409, 'stale_task', 'Task no longer matches current repository sources');
      requireThat(task.status === 'pending' || task.claimedBy === 'agent', 409, 'task_claimed', 'Task is already claimed');
      task.status = 'claimed'; task.claimedAt ||= now(); task.claimedBy = 'agent';
      audit(state, 'agent', 'task.claimed', id); return { task };
    });
  }
  async sources(id: string): Promise<AgentSources> {
    const repositoryId = await this.store.read(state => { const task = state.tasks[id]; requireThat(task, 404, 'task_not_found', 'Task not found'); requireRepository(state, task.repositoryId); return task.repositoryId; });
    await this.refresh(repositoryId, 'agent');
    return this.store.transaction(async state => {
      const task = state.tasks[id]!; const repository = requireRepository(state, task.repositoryId);
      requireThat(repository.analysisEnabled && task.sourceHash === repository.sourceHash && task.status === 'claimed' && task.claimedBy === 'agent', 409, 'stale_task', 'Claim the current task before requesting sources');
      const documents = []; let bytes = 0;
      for (const reference of state.sourceRefs[repository.id] || []) {
        requireThat(allowedPath(reference.path, repository), 403, 'source_forbidden', 'Source is outside the allowlist');
        const content = await this.github.readBlob(repository, reference);
        const size = Buffer.byteLength(content); bytes += size;
        requireThat(size <= MAX_DOCUMENT_BYTES && bytes <= MAX_TOTAL_BYTES && !content.includes('\0'), 422, 'source_limit', 'Sources exceed the text size limit');
        documents.push({ path: reference.path, sha: reference.sha, content });
      }
      audit(state, 'agent', 'sources.read', id, { documents: documents.length });
      return { repository, sourceHash: repository.sourceHash, documents };
    });
  }
  async settings(id: string, input: unknown, actor: string) {
    const settings = z.object({ analysisEnabled: z.boolean().optional(), extraAllowedPaths: z.array(z.string().max(240).refine(safeExtraPath, 'Only exact documentation paths can be granted')).max(20).optional() }).strict()
      .refine(value => value.analysisEnabled !== undefined || value.extraAllowedPaths !== undefined, 'Specify a setting').parse(input);
    return this.store.transaction(async state => {
      requireThat(!state.activeReleaseId, 409, 'release_in_progress', 'Wait for the current release to finish before changing source settings');
      const repository = requireRepository(state, id);
      if (settings.analysisEnabled !== undefined) repository.analysisEnabled = settings.analysisEnabled;
      if (settings.extraAllowedPaths) repository.extraAllowedPaths = [...new Set(settings.extraAllowedPaths)];
      const current = await this.github.getRepository(repository);
      await this.apply(state, { ...current, analysisEnabled: repository.analysisEnabled, extraAllowedPaths: repository.extraAllowedPaths }, actor);
      audit(state, actor, 'repository.settings', id, { analysisEnabled: repository.analysisEnabled, extraAllowedPaths: repository.extraAllowedPaths });
      return { repository: state.repositories[id] };
    });
  }
  async submit(input: unknown, actor: string, pathId?: string): Promise<{ version: DraftVersion }> {
    const draft = DraftSubmissionSchema.parse(input);
    requireThat(!pathId || draft.repositoryId === pathId, 400, 'repository_mismatch', 'Body repositoryId must match the URL');
    await this.refresh(draft.repositoryId, actor);
    return this.store.transaction(state => {
      const repository = requireRepository(state, draft.repositoryId); const project = state.projects[repository.id]!;
      requireThat(repository.analysisEnabled || actor !== 'agent', 403, 'analysis_disabled', 'Agent analysis is disabled');
      requireThat(repository.sourceHash === draft.sourceHash, 409, 'stale_source', 'Sources changed; synchronize and regenerate the draft');
      const latest = project.versions.at(-1);
      if (latest) {
        const newSourceTask = actor === 'agent' && draft.basedOnVersion === undefined && latest.sourceHash !== draft.sourceHash;
        requireThat(draft.basedOnVersion === latest.id || newSourceTask, 409, 'stale_version', 'basedOnVersion must match the latest immutable version');
      } else requireThat(draft.basedOnVersion === undefined, 409, 'stale_version', 'There is no base version');
      if (actor === 'agent') requireThat(Object.values(state.tasks).some(task => task.repositoryId === repository.id && task.sourceHash === draft.sourceHash && task.status === 'claimed' && task.claimedBy === 'agent'), 409, 'task_not_claimed', 'Claim the current source task before submitting');
      const version: DraftVersion = { ...draft, id: randomUUID(), createdAt: now(), actor };
      project.versions.push(version); project.approvedVersionId = null; project.privateConsentVersionId = null;
      if (!['hidden', 'archived'].includes(project.state)) project.state = 'pending_review';
      for (const task of Object.values(state.tasks)) if (task.repositoryId === repository.id && task.sourceHash === draft.sourceHash) task.status = 'completed';
      audit(state, actor, 'draft.created', version.id, { repositoryId: repository.id, sourceHash: draft.sourceHash, basedOnVersion: draft.basedOnVersion || null });
      return { version };
    });
  }
  async approve(id: string, input: unknown, actor: string): Promise<{ project: ProjectRecord }> {
    const body = z.object({ versionId: z.string().min(1).max(100), privateConsent: z.boolean() }).strict().parse(input);
    await this.refresh(id, actor);
    return this.store.transaction(state => {
      const repository = requireRepository(state, id); const project = state.projects[id]!;
      const version = project.versions.find(version => version.id === body.versionId);
      requireThat(version && project.versions.at(-1)?.id === version.id, 409, 'stale_version', 'Only the latest version can be approved');
      requireThat(version.sourceHash === repository.sourceHash, 409, 'stale_source', 'Sources changed since this version was generated');
      requireThat(!repository.private || body.privateConsent, 422, 'private_consent_required', 'Private publication requires explicit consent for this exact version');
      requireThat(!['hidden', 'archived'].includes(project.state), 409, 'project_hidden', 'Move the project to pending_review before approving');
      project.approvedVersionId = version.id; project.privateConsentVersionId = repository.private ? version.id : null; project.state = 'approved';
      state.approvals[version.id] = { repositoryId: id, privateConsent: repository.private && body.privateConsent, at: now() };
      audit(state, actor, 'draft.approved', version.id, { repositoryId: id, privateConsent: repository.private && body.privateConsent });
      return { project };
    });
  }
  audit() { return this.store.read(state => ({ entries: state.audit.slice().reverse() })); }
}
