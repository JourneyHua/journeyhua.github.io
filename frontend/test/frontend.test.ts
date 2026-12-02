import assert from 'node:assert/strict';
import test from 'node:test';
import { emptySnapshot, toPublicProject, type AdminProject, type DraftVersion, type ProjectContent, type PublicSnapshot, type Repository } from '@portfolio/shared';
import { createAdminApi, ApiError } from '../src/lib/admin-api';
import { contentDiff, makeSubmission, mergeReleasePreview } from '../src/lib/admin-model';
import { httpsOrigin, jsonLd, matchesProject, safeHttps } from '../src/lib/format';
import { orderedProjects, parseSnapshot, projectRoutes } from '../src/lib/snapshot';

const repo: Repository = { id:'repo-1', owner:'JourneyHua', name:'public-demo', fullName:'JourneyHua/public-demo', private:false, fork:false, description:'A small verified example', url:'https://github.com/JourneyHua/public-demo', defaultBranch:'main', updatedAt:'2026-11-01T00:00:00.000Z', sourceHash:'source-hash-1', analysisEnabled:true, extraAllowedPaths:[] };
const content: ProjectContent = { title:'Demo project', slug:'demo-project', summary:'A real task, carefully described.', problem:'A concise account of the real problem.', capabilities:['Search validated data'], techStack:['TypeScript'], category:'工具', status:'maintained', links:[], featured:false, order:0 };
const version: DraftVersion = { repositoryId:repo.id, sourceHash:repo.sourceHash, content, evidence:[{field:'summary',source:'README.md',confidence:'high'}], risks:['Verify published links'], id:'version-1', createdAt:'2026-11-01T00:00:00.000Z', actor:'JourneyHua' };
const row: AdminProject = { repository:repo, project:{ repositoryId:repo.id, state:'approved', versions:[version], approvedVersionId:version.id, privateConsentVersionId:null, publishedVersionId:null, aliases:['old-demo'] } };
function snapshot(projects: PublicSnapshot['projects'] = []): PublicSnapshot { return { ...emptySnapshot(), projects }; }

test('strict public snapshot accepts zero projects and rejects private extras', () => {
  assert.equal(parseSnapshot(emptySnapshot()).projects.length, 0);
  assert.throws(() => parseSnapshot({ ...emptySnapshot(), internalNotes:'do not publish' }));
  assert.throws(() => parseSnapshot({ ...emptySnapshot(), projects:[{ ...toPublicProject(repo,version), reviewEvidence:version.evidence }] }));
});
test('public snapshot rejects an internal GitHub link for a private project', () => {
  const privateRepo = { ...repo, id:'private-id', name:'internal-repository', fullName:'JourneyHua/internal-repository', private:true };
  const independent: DraftVersion = { ...version, content:{ ...content, slug:'independent-tool' } };
  const allowed = toPublicProject(privateRepo, independent);
  assert.equal(allowed.id, 'project-independent-tool');
  assert.equal(allowed.sourceUrl, null);
  assert.throws(() => parseSnapshot(snapshot([{ ...allowed, links:[{ label:'Internal', url:'https://github.com/JourneyHua/internal-repository' }] }])));
});
test('canonical routes and aliases remain explicit, featured projects sort first', () => {
  const a = toPublicProject(repo,version,['old-demo']);
  const newer: DraftVersion = { ...version, id:'version-2', content:{ ...content, slug:'other', featured:true, order:80 } };
  const b = toPublicProject({ ...repo, id:'repo-2', name:'other', fullName:'JourneyHua/other' },newer);
  assert.deepEqual(projectRoutes(snapshot([a])) .map(route=>route.params.slug), ['demo-project','old-demo']);
  assert.deepEqual(orderedProjects([a,b]).map(project=>project.id), ['repo-2','repo-1']);
});
test('project search combines keyword, stack, category and status without HTML', () => {
  const filters={query:'typescript',tech:'TypeScript',category:'工具',status:'maintained'};
  assert.equal(matchesProject(content,filters),true);
  assert.equal(matchesProject(content,{...filters,query:'<script>'}),false);
  assert.equal(safeHttps('javascript:alert(1)'),undefined);
  assert.equal(httpsOrigin('https://api.example.test'),'https://api.example.test');
  assert.throws(()=>httpsOrigin('https://user:secret@api.example.test/path'));
});
test('JSON-LD cannot end its script element', () => {
  const payload = { title:'</script><script>alert(1)</script>', separator:'\u2028' };
  const encoded = jsonLd(payload);
  assert.equal(encoded.includes('</script>'),false);
  assert.equal(encoded.includes('<'),false);
  assert.deepEqual(JSON.parse(encoded),payload);
});
test('admin requests attach CSRF and stay same-origin', async () => {
  let captured: { url:URL; init:RequestInit } | undefined;
  const fetcher = async (input:URL | RequestInfo, init?:RequestInit) => { captured={url:new URL(String(input)),init:init||{}}; return new Response(JSON.stringify({ok:true}),{status:200,headers:{'Content-Type':'application/json'}}); };
  const api=createAdminApi('https://admin.example.test',()=> 'csrf-test',fetcher as typeof fetch);
  await api('/api/admin/projects',{method:'PATCH',body:'{}'});
  assert.equal(captured?.url.origin,'https://admin.example.test');
  assert.equal(new Headers(captured?.init.headers).get('X-CSRF-Token'),'csrf-test');
  assert.equal(captured?.init.credentials,'same-origin');
  await assert.rejects(api('https://evil.example.test/api/admin/projects'),/同源/);
  const denied=createAdminApi('https://admin.example.test',()=> '',async()=>new Response(JSON.stringify({error:'configuration_not_ready',message:'Not configured'}),{status:503}) as Response);
  await assert.rejects(denied('/api/admin/session'),error=>error instanceof ApiError && error.status===503 && error.code==='configuration_not_ready');
});
test('admin version edits use newest base and never replace evidence', () => {
  const second: DraftVersion = { ...version,id:'version-2',createdAt:'2026-11-02T00:00:00.000Z',content:{...content,title:'Updated title'} };
  const currentRow={...row,project:{...row.project,versions:[version,second]}};
  const submission=makeSubmission(currentRow,{...content,title:'Next version'},second.evidence,second.risks);
  assert.equal(submission.basedOnVersion,'version-2');
  assert.equal(submission.content.title,'Next version');
  assert.notEqual(submission,second);
  assert.equal(contentDiff(content,submission.content)[0]?.field,'title');
  assert.throws(()=>makeSubmission(currentRow,{...content,slug:'Bad Slug'},[],[]));
});
test('release preview only merges approved versions and preserves other live projects', () => {
  const live = toPublicProject({ ...repo,id:'old-repo',name:'old-project',fullName:'JourneyHua/old-project',sourceHash:'old' },{ ...version,repositoryId:'old-repo',content:{...content,slug:'old-project',title:'Existing live project'} });
  const approvedRow={...row,project:{...row.project,publishedVersionId:null,state:'approved' as const}};
  const preview=mergeReleasePreview(snapshot([live]),[approvedRow],[{repositoryId:repo.id,versionId:version.id}]);
  assert.deepEqual(preview.projects.map(project=>project.id).sort(),['old-repo','repo-1']);
  assert.throws(()=>mergeReleasePreview(snapshot(),[{...approvedRow,project:{...approvedRow.project,approvedVersionId:null}}],[{repositoryId:repo.id,versionId:version.id}]));
});
test('private release needs per-version independent consent', () => {
  const privateRepo={...repo,id:'private',name:'secret-repo',fullName:'JourneyHua/secret-repo',private:true};
  const privateVersion={...version,repositoryId:'private',content:{...content,slug:'independent'} };
  const privateRow: AdminProject={repository:privateRepo,project:{...row.project,repositoryId:'private',versions:[privateVersion],approvedVersionId:privateVersion.id,privateConsentVersionId:null}};
  assert.throws(()=>mergeReleasePreview(snapshot(),[privateRow],[{repositoryId:'private',versionId:privateVersion.id}]),/独立公开授权/);
  assert.equal(mergeReleasePreview(snapshot(),[{...privateRow,project:{...privateRow.project,privateConsentVersionId:privateVersion.id}}],[{repositoryId:'private',versionId:privateVersion.id}]).projects[0]?.sourceUrl,null);
});
