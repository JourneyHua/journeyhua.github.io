import test from 'node:test';
import assert from 'node:assert/strict';
import { DraftSubmissionSchema, PublicSnapshotSchema, defaultProfile, emptySnapshot, isDefaultAllowedPath, toPublicProject, type DraftVersion, type Repository } from '../src/index.js';
const repo = (privateRepo = false, fork = false): Repository => ({
  id: '123', owner: 'JourneyHua', name: privateRepo ? 'secret-source' : 'portfolio',
  fullName: privateRepo ? 'JourneyHua/secret-source' : 'JourneyHua/portfolio',
  private: privateRepo, fork, description: 'Description', url: 'https://github.com/JourneyHua/portfolio',
  defaultBranch: 'main', updatedAt: '2026-12-02T00:00:00.000Z', sourceHash: 'a'.repeat(64),
  analysisEnabled: true, extraAllowedPaths: [],
});
const version: DraftVersion = {
  id: 'v1', repositoryId: '123', sourceHash: 'a'.repeat(64), actor: 'JourneyHua', createdAt: '2026-12-02T00:00:00.000Z',
  content: { title: 'Portfolio', slug: 'portfolio', summary: 'A project', problem: 'Problem', capabilities: ['Does things'], techStack: ['TypeScript'], category: 'Web', status: 'active', links: [], featured: false, order: 0 },
  evidence: [{ field: 'summary', source: 'README.md', confidence: 'high' }], risks: [],
};
test('private public projection hides source identity, repository id, and source URL', () => {
  const result = toPublicProject(repo(true), { ...version, repositoryId: 'private-uuid', content: { ...version.content, title: 'A different public name', slug: 'public-project' } });
  assert.equal(result.id, 'project-public-project');
  assert.equal(result.sourceUrl, null);
  assert.equal(result.visibility, 'private-project');
  assert.equal(JSON.stringify(result).includes('secret-source'), false);
});
test('private projection rejects repository-derived slug and GitHub source links', () => {
  assert.throws(() => toPublicProject(repo(true), { ...version, content: { ...version.content, slug: 'secret-source' } }), /independent public identity/);
  assert.throws(() => toPublicProject(repo(true), { ...version, content: { ...version.content, links: [{ label: 'Source', url: 'https://github.com/JourneyHua/private' }] } }), /internal GitHub links/);
});
test('private identity cannot leak through title, description, aliases, or encoded source URLs', () => {
  for (const change of [{ title: 'Secret-Source' }, { summary: 'Built from secret-source internally' }, { problem: 'https://github.com./JourneyHua/internal' }, { problem: 'https%3A%2F%2Fapi.github.com%2Frepos%2Fhidden' }]) {
    assert.throws(() => toPublicProject(repo(true), { ...version, content: { ...version.content, ...change } }), /independent public identity|internal GitHub links/);
  }
  assert.throws(() => toPublicProject(repo(true), version, ['secret-source']), /independent public identity/);
});
test('private snapshots enforce public identifiers and reject GitHub links in every copy field', () => {
  const projected = toPublicProject(repo(true), version);
  const snapshot = { ...emptySnapshot(), projects: [projected] };
  assert.equal(PublicSnapshotSchema.parse(snapshot).projects[0]?.id, 'project-portfolio');
  assert.throws(() => PublicSnapshotSchema.parse({ ...snapshot, projects: [{ ...projected, id: 'private-internal-id' }] }), /independent public identifier/);
  for (const url of ['https://github.com./internal', 'https://api.github.com/internal', 'https://raw.githubusercontent.com/internal']) {
    assert.throws(() => PublicSnapshotSchema.parse({ ...snapshot, projects: [{ ...projected, links: [{ label: 'Detail', url }] }] }), /internal GitHub links/);
  }
});
test('all public projections use slug-derived IDs instead of provider repository identifiers', () => {
  const projected = toPublicProject(repo(), version);
  assert.equal(projected.id, 'project-portfolio');
  const snapshot = { ...emptySnapshot(), projects: [projected] };
  assert.equal(PublicSnapshotSchema.safeParse(snapshot).success, true);
  for (const id of ['123', 'JourneyHua/portfolio', 'project-previous-slug']) {
    assert.equal(PublicSnapshotSchema.safeParse({ ...snapshot, projects: [{ ...projected, id }] }).success, false);
  }
});
test('fork repositories cannot be projected', () => assert.throws(() => toPublicProject(repo(false, true), version), /Fork repositories are excluded/));
test('snapshot rejects extra/private fields, duplicate routes, and private repository URLs', () => {
  const empty = emptySnapshot();
  assert.equal(empty.projects.length, 0);
  assert.equal(empty.profile.name, 'Journey_Hua');
  assert.equal(defaultProfile.title, 'Journey_Hua 的项目集');
  assert.throws(() => PublicSnapshotSchema.parse({ ...empty, privateToken: 'no' }));
  const published = { ...version.content, id: 'one', visibility: 'private-project' as const, updatedAt: '2026-12-02T00:00:00.000Z', sourceUrl: 'https://github.com/JourneyHua/private', aliases: [] };
  assert.throws(() => PublicSnapshotSchema.parse({ ...empty, projects: [published] }), /cannot expose its repository URL/);
  assert.throws(() => PublicSnapshotSchema.parse({ ...empty, projects: [ { ...published, sourceUrl: null }, { ...published, id: 'two', sourceUrl: null, aliases: ['portfolio'] } ] }), /Duplicate project URL/);
});
test('agent JSON rejects unknown keys, insecure links, and malformed slugs', () => {
  const base = { repositoryId: '123', sourceHash: 'a'.repeat(64), content: version.content, evidence: version.evidence, risks: [] };
  assert.equal(DraftSubmissionSchema.parse(base).content.slug, 'portfolio');
  assert.throws(() => DraftSubmissionSchema.parse({ ...base, token: 'exfiltrate' }));
  assert.throws(() => DraftSubmissionSchema.parse({ ...base, content: { ...version.content, slug: '../private' } }));
  assert.throws(() => DraftSubmissionSchema.parse({ ...base, content: { ...version.content, links: [{ label: 'Source', url: 'javascript:alert(1)' }] } }));
});
test('source allowlist keeps private documents and all source files outside default set', () => {
  assert.equal(isDefaultAllowedPath('README.md', true), true);
  assert.equal(isDefaultAllowedPath('LICENSE', true), true);
  assert.equal(isDefaultAllowedPath('package.json', true), true);
  assert.equal(isDefaultAllowedPath('docs/design.md', false), true);
  assert.equal(isDefaultAllowedPath('docs/private.md', true), false);
  assert.equal(isDefaultAllowedPath('src/index.ts', false), false);
  assert.equal(isDefaultAllowedPath('../README.md', false), false);
  assert.equal(isDefaultAllowedPath('/README.md', false), false);
  assert.equal(isDefaultAllowedPath('README.zh-CN.md', true), true);
  for (const path of ['README.ts', 'README.py', 'docs/a%2fprivate.md', 'docs/file.md?raw', 'docs/secret\x00.md']) assert.equal(isDefaultAllowedPath(path, false), false);
});
