import assert from 'node:assert/strict';
import test from 'node:test';
import { AdminProjectsResponseSchema, AdminSessionSchema, AdminTasksResponseSchema, AuditResponseSchema, DraftResponseSchema, LogoutResponseSchema, ProjectResponseSchema, ProjectStateResponseSchema, PublicSnapshotSchema, ReleaseResponseSchema, ReleasesResponseSchema, RepositoryResponseSchema, SyncResponseSchema, emptySnapshot, toPublicProject, type ApiResponseSchema, type AdminProject, type DraftVersion, type ProjectContent, type PublicSnapshot, type Repository } from '@portfolio/shared';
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
  assert.deepEqual(orderedProjects([a,b]).map(project=>project.id), ['project-other','project-demo-project']);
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
  await api('/api/admin/projects',LogoutResponseSchema,{method:'PATCH',body:'{}'});
  assert.equal(captured?.url.origin,'https://admin.example.test');
  assert.equal(new Headers(captured?.init.headers).get('X-CSRF-Token'),'csrf-test');
  assert.equal(captured?.init.credentials,'same-origin');
  await assert.rejects(api('https://evil.example.test/api/admin/projects',LogoutResponseSchema),/同源/);
  const denied=createAdminApi('https://admin.example.test',()=> '',async()=>new Response(JSON.stringify({error:'configuration_not_ready',message:'Not configured'}),{status:503}) as Response);
  await assert.rejects(denied('/api/admin/session',AdminSessionSchema),error=>error instanceof ApiError && error.status===503 && error.code==='configuration_not_ready');
});
test('admin successes require concrete schemas for every endpoint shape and hide issue content', async () => {
  const task={id:'task-1',repositoryId:repo.id,sourceHash:repo.sourceHash,status:'pending',createdAt:version.createdAt};
  const release={id:'release-1',status:'building',createdAt:version.createdAt,snapshot:snapshot([toPublicProject(repo,version)]),selections:[{repositoryId:repo.id,versionId:version.id}],runId:1,runUrl:'https://github.com/JourneyHua/demo/actions/runs/1'};
  const examples: {schema:ApiResponseSchema<unknown>;path:string;valid:unknown;invalid:unknown}[] = [
    {schema:AdminSessionSchema,path:'/api/admin/session',valid:{login:'JourneyHua',csrfToken:'csrf'},invalid:{login:'JourneyHua',csrfToken:42}},
    {schema:AdminProjectsResponseSchema,path:'/api/admin/projects',valid:{projects:[row]},invalid:{projects:[{...row,repository:{...repo,private:'false'}}]}},
    {schema:AdminTasksResponseSchema,path:'/api/admin/tasks',valid:{tasks:[task]},invalid:{tasks:[{...task,status:'approved'}]}},
    {schema:SyncResponseSchema,path:'/api/admin/sync',valid:{discovered:1,tasks:1},invalid:{discovered:-1,tasks:'1'}},
    {schema:RepositoryResponseSchema,path:'/api/admin/projects/repo-1/settings',valid:{repository:repo},invalid:{repository:{...repo,url:'PRIVATE SOURCE RESPONSE'}}},
    {schema:DraftResponseSchema,path:'/api/admin/projects/repo-1/drafts',valid:{version},invalid:{version:{...version,content:{...content,featured:undefined}}}},
    {schema:ProjectResponseSchema,path:'/api/admin/projects/repo-1/approve',valid:{project:row.project},invalid:{project:{...row.project,approvedVersionId:42}}},
    {schema:ProjectStateResponseSchema,path:'/api/admin/projects/repo-1/state',valid:{project:row.project,release,message:'已提交撤回发布。'},invalid:{project:row.project,release:{...release,status:'cancelled'},message:'已提交撤回发布。'}},
    {schema:AuditResponseSchema,path:'/api/admin/audit',valid:{entries:[{id:'audit-1',at:version.createdAt,actor:'admin',action:'draft.created',target:version.id,details:{count:1}}]},invalid:{entries:[{id:'audit-1',at:42,actor:'admin',action:'draft.created',target:version.id,details:{}}]}},
    {schema:ReleasesResponseSchema,path:'/api/admin/releases',valid:{releases:[release]},invalid:{releases:[{...release,snapshot:{...release.snapshot,projects:[{...toPublicProject(repo,version),id:repo.id}]}}]}},
    {schema:ReleaseResponseSchema,path:'/api/admin/releases/release-1/rollback',valid:{release},invalid:{release:{...release,selections:[{repositoryId:repo.id,versionId:42}]}}},
    {schema:LogoutResponseSchema,path:'/auth/logout',valid:{ok:true},invalid:{ok:false}},
    {schema:PublicSnapshotSchema,path:'/api/public/snapshot',valid:release.snapshot,invalid:{...release.snapshot,projects:[{...toPublicProject(repo,version),sourceHash:'private-hash'}]}},
  ];
  for (const example of examples) {
    const valid=createAdminApi('https://admin.example.test',()=> 'csrf',async()=>Response.json(example.valid));
    assert.deepEqual(await valid(example.path,example.schema),example.valid);
    for (const body of [example.invalid,{...Object(example.valid),'PRIVATE SOURCE ISSUE KEY':true}]) {
      const invalid=createAdminApi('https://admin.example.test',()=> 'csrf',async()=>Response.json(body));
      await assert.rejects(invalid(example.path,example.schema),error=>error instanceof ApiError && error.code==='invalid_api_response' && error.message==='管理 API 数据不符合契约，请刷新后重试。');
    }
  }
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
  const publishedVersion={...version,id:'published-version',repositoryId:'old-repo',content:{...content,slug:'old-project',title:'Existing live project'}};
  const publishedRow: AdminProject={repository:{...repo,id:'old-repo',name:'old-project',fullName:'JourneyHua/old-project',sourceHash:'changed-source'},project:{...row.project,repositoryId:'old-repo',state:'pending_review',versions:[publishedVersion,{...publishedVersion,id:'unapproved-new-version',content:{...publishedVersion.content,title:'Unapproved title'}}],approvedVersionId:null,publishedVersionId:publishedVersion.id,aliases:[]}};
  const preview=mergeReleasePreview(snapshot([live]),[approvedRow,publishedRow],[{repositoryId:repo.id,versionId:version.id}]);
  assert.deepEqual(preview.projects.map(project=>project.id).sort(),['project-demo-project','project-old-project']);
  assert.equal(preview.projects.find(project=>project.id==='project-old-project')?.title,'Existing live project');
  assert.throws(()=>mergeReleasePreview(snapshot(),[{...approvedRow,project:{...approvedRow.project,approvedVersionId:null}}],[{repositoryId:repo.id,versionId:version.id}]));
});
test('release preview replaces old public slugs, aliases, and legacy provider IDs', () => {
  const renamed={...version,id:'renamed-version',content:{...content,slug:'renamed-demo'}};
  const selected: AdminProject={...row,project:{...row.project,versions:[version,renamed],approvedVersionId:renamed.id,publishedVersionId:version.id,aliases:['old-demo','demo-project']}};
  const old=toPublicProject(repo,version);
  for (const previous of [old,{...old,id:repo.id},{...old,id:'project-old-demo',slug:'old-demo'}]) {
    const preview=mergeReleasePreview(snapshot([previous]),[selected],[{repositoryId:repo.id,versionId:renamed.id}]);
    assert.deepEqual(preview.projects.map(project=>project.id),['project-renamed-demo']);
    assert.deepEqual(preview.projects[0]?.aliases,['old-demo','demo-project']);
  }
});
test('release preview excludes unproven, forked, and withdrawn retained projects', () => {
  const live=toPublicProject(repo,version);
  const published: AdminProject={...row,project:{...row.project,publishedVersionId:version.id}};
  assert.equal(mergeReleasePreview(snapshot([live]),[published],[]).projects.length,1);
  for (const rows of [[],[row],[{...published,repository:{...repo,fork:true}}],[{...published,project:{...published.project,state:'hidden' as const}}],[{...published,project:{...published.project,versions:[]}}]]) {
    assert.equal(mergeReleasePreview(snapshot([live]),rows,[]).projects.length,0);
  }
  assert.equal(mergeReleasePreview(snapshot([{...live,title:'Unapproved replacement'}]),[published],[]).projects.length,0);
});
test('private release needs per-version independent consent', () => {
  const privateRepo={...repo,id:'private',name:'secret-repo',fullName:'JourneyHua/secret-repo',private:true};
  const privateVersion={...version,repositoryId:'private',content:{...content,slug:'independent'} };
  const privateRow: AdminProject={repository:privateRepo,project:{...row.project,repositoryId:'private',versions:[privateVersion],approvedVersionId:privateVersion.id,privateConsentVersionId:null}};
  assert.throws(()=>mergeReleasePreview(snapshot(),[privateRow],[{repositoryId:'private',versionId:privateVersion.id}]),/独立公开授权/);
  assert.equal(mergeReleasePreview(snapshot(),[{...privateRow,project:{...privateRow.project,privateConsentVersionId:privateVersion.id}}],[{repositoryId:'private',versionId:privateVersion.id}]).projects[0]?.sourceUrl,null);
});
