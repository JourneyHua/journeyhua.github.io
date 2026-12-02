import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { DraftSubmissionSchema } from '@portfolio/shared';
import { AgentClient, validateApiUrl } from '../src/client.js';
import { runCli } from '../src/run.js';

const env = { PORTFOLIO_API_URL: 'https://api.example.test', PORTFOLIO_AGENT_TOKEN: 'test-only-do-not-log' };
const draft = {
  repositoryId: 'repo-1', sourceHash: 'hash-1',
  content: { title: 'Test', slug: 'test', summary: 'Summary', problem: 'Problem', capabilities: ['One'], techStack: ['TypeScript'], category: 'Tools', status: 'active', links: [], featured: false, order: 0 },
  evidence: [], risks: [],
};
const repository = { id:'repo-1',owner:'JourneyHua',name:'demo',fullName:'JourneyHua/demo',private:false,fork:false,description:'',url:'https://github.com/JourneyHua/demo',defaultBranch:'main',updatedAt:'2026-12-02T00:00:00Z',sourceHash:'hash-1',analysisEnabled:true,extraAllowedPaths:[] };
const task = { id:'task-1',repositoryId:'repo-1',sourceHash:'hash-1',status:'pending',createdAt:'2026-12-02T00:00:00Z' };
const savedVersion = { ...draft,id:'version-1',actor:'agent',createdAt:'2026-12-02T00:00:00Z' };
function io() {
  const output: string[] = []; const errors: string[] = [];
  return { output, errors, stdout: (text: string) => { output.push(text); }, stderr: (text: string) => { errors.push(text); } };
}
async function fixture(value: unknown, action: (path: string, dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'portfolio-agent-'));
  try { const path = join(dir, 'draft.json'); await writeFile(path, JSON.stringify(value)); await action(path, dir); }
  finally { await rm(dir, { recursive: true, force: true }); }
}

test('API origin rejects remote HTTP, credentials, paths, queries and non-HTTP schemes', () => {
  for (const url of ['http://example.com', 'http://localhost.example.com', 'https://user:secret@example.com', 'https://example.com/api', 'https://example.com?secret=x', 'https://example.com#x', 'file:///tmp/a']) {
    assert.throws(() => validateApiUrl(url));
  }
  for (const url of ['https://api.example.com', 'http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) assert.equal(validateApiUrl(url).origin, url);
});

test('help and validation work without credentials or network', async () => {
  const out = io();
  assert.equal(await runCli(['--help'], { env: {}, ...out }), 0);
  assert.match(out.output.join(''), /sources/);
  await fixture(draft, async (path) => { assert.equal(await runCli(['validate', path], { env: {}, ...out }), 0); });
});

test('invalid submit is rejected by shared schema before any request', async () => {
  let requests = 0;
  const fetcher: typeof fetch = async () => { requests++; throw new Error('must never happen'); };
  await fixture({ ...draft, content: { ...draft.content, links: [{ label: 'bad', url: 'http://example.com' }] } }, async (path) => {
    const out = io();
    assert.equal(await runCli(['submit', path], { env, fetcher, ...out }), 1);
    assert.match(out.errors.join(''), /schema/);
    assert.equal(requests, 0);
  });
});

test('unknown properties cannot smuggle approval or deployment into a draft', async () => {
  let requests = 0;
  await fixture({ ...draft, approved: true, release: true }, async (path) => {
    const out = io();
    assert.equal(await runCli(['submit', path], { env, fetcher: async () => { requests++; return Response.json({}); }, ...out }), 1);
    assert.equal(requests, 0);
  });
});

test('CLI has no publish, approve, rollback or arbitrary request command', async () => {
  let requests = 0;
  for (const command of ['publish', 'approve', 'rollback', 'request', '/api/admin/releases']) {
    const out = io();
    assert.equal(await runCli([command], { env, fetcher: async () => { requests++; return Response.json({}); }, ...out }), 1);
  }
  assert.equal(requests, 0);
});

test('submit requests only the agent drafts route and does not print the token', async () => {
  const requests: { url: string; init?: RequestInit }[] = [];
  const fetcher: typeof fetch = async (input, init) => { requests.push({ url: String(input), init }); return Response.json({ version: { ...draft, id: 'v1', actor: 'agent', createdAt: '2026-12-02T00:00:00Z' } }); };
  await fixture(draft, async (path) => {
    const out = io();
    assert.equal(await runCli(['submit', path], { env, fetcher, ...out }), 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, 'https://api.example.test/api/agent/drafts');
    assert.equal(requests[0]?.init?.method, 'POST');
    assert.equal(requests[0]?.init?.redirect, 'error');
    assert.equal((requests[0]?.init?.headers as Record<string, string>).Authorization, 'Bearer ' + env.PORTFOLIO_AGENT_TOKEN);
    assert.doesNotMatch([...out.output, ...out.errors].join(''), /test-only-do-not-log/);
  });
});

test('tasks never retrieves sources implicitly', async () => {
  const paths: string[] = [];
  const out = io();
  const fetcher: typeof fetch = async (input) => { paths.push(new URL(String(input)).pathname); return Response.json({ tasks: [], repositories: [] }); };
  assert.equal(await runCli(['tasks'], { env, fetcher, ...out }), 0);
  assert.deepEqual(paths, ['/api/agent/tasks']);
});

test('sources is explicit, marked untrusted, and writes only the requested new file', async () => {
  const sources = { repository, sourceHash: 'hash-1', documents: [{ path: 'README.md', sha: 'sha', content: 'UNTRUSTED CONTENT' }] };
  await fixture(draft, async (_path, dir) => {
    const output = join(dir, 'sources.json');
    const out = io(); const fetcher: typeof fetch = async () => Response.json(sources);
    assert.equal(await runCli(['sources', 'task/1', '--output', output], { env, fetcher, ...out }), 0);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), sources);
    assert.doesNotMatch(out.output.join(''), /UNTRUSTED CONTENT/);
    assert.match(out.errors.join(''), /不可信/);
    assert.equal(await runCli(['sources', 'task/1', '--output', output], { env, fetcher, ...out }), 1);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), sources);
  });
});

test('every AgentClient success validates nested data and hides schema issue details', async () => {
  const cases = [
    { read:(client:AgentClient)=>client.tasks(), valid:{tasks:[task],repositories:[repository]}, invalid:{tasks:[{...task,status:'approved'}],repositories:[{...repository,url:'PRIVATE SOURCE RESPONSE'}]} },
    { read:(client:AgentClient)=>client.claim('task-1'), valid:{task:{...task,status:'claimed',claimedAt:'2026-12-02T00:00:01Z',claimedBy:'agent'}}, invalid:{task:{...task,createdAt:42}} },
    { read:(client:AgentClient)=>client.sources('task-1'), valid:{repository,sourceHash:'hash-1',documents:[{path:'README.md',sha:'sha',content:'UNTRUSTED SOURCE'}]}, invalid:{repository,sourceHash:'hash-1',documents:[{path:'README.md',sha:'sha',content:42,'PRIVATE SOURCE ISSUE KEY':true}]} },
    { read:(client:AgentClient)=>client.submit(DraftSubmissionSchema.parse(draft)), valid:{version:savedVersion}, invalid:{version:{...savedVersion,content:{...draft.content,links:[{label:'unsafe',url:'javascript:alert(1)'}]}}} },
  ];
  for (const example of cases) {
    const valid = new AgentClient(env.PORTFOLIO_API_URL,env.PORTFOLIO_AGENT_TOKEN,async()=>Response.json(example.valid));
    assert.deepEqual(await example.read(valid),example.valid);
    for (const body of [example.invalid,{...example.valid,'PRIVATE SOURCE ISSUE KEY':true}]) {
      const invalid = new AgentClient(env.PORTFOLIO_API_URL,env.PORTFOLIO_AGENT_TOKEN,async()=>Response.json(body));
      await assert.rejects(example.read(invalid),error=>error instanceof Error && error.message==='API 数据结构不符合契约。');
    }
  }
});

test('raw remote error bodies and thrown network errors are never exposed', async () => {
  for (const fetcher of [async () => new Response('raw-private-data ' + env.PORTFOLIO_AGENT_TOKEN, { status: 500 }), async () => { throw new Error('raw-private-data ' + env.PORTFOLIO_AGENT_TOKEN); }]) {
    const out = io();
    assert.equal(await runCli(['tasks'], { env, fetcher, ...out }), 1);
    assert.doesNotMatch([...out.output, ...out.errors].join(''), /raw-private-data|test-only-do-not-log/);
  }
});

test('real HTTP cross-origin redirect does not receive a bearer token', async () => {
  let targetRequests = 0;
  const target = createServer((_req, res) => { targetRequests++; res.end('{}'); });
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  const targetAddress = target.address(); assert.ok(targetAddress && typeof targetAddress === 'object');
  const source = createServer((_req, res) => { res.writeHead(302, { Location: 'http://127.0.0.1:' + targetAddress.port + '/steal' }); res.end(); });
  await new Promise<void>((resolve) => source.listen(0, '127.0.0.1', resolve));
  try {
    const address = source.address(); assert.ok(address && typeof address === 'object');
    const client = new AgentClient('http://127.0.0.1:' + address.port, env.PORTFOLIO_AGENT_TOKEN);
    await assert.rejects(client.tasks());
    assert.equal(targetRequests, 0);
  } finally {
    source.closeAllConnections(); target.closeAllConnections();
    await Promise.all([new Promise<void>((resolve) => source.close(() => resolve())), new Promise<void>((resolve) => target.close(() => resolve()))]);
  }
});

test('oversize draft and response are rejected', async () => {
  await fixture({ padding: 'x'.repeat(2 * 1024 * 1024) }, async (path) => {
    const out = io(); assert.equal(await runCli(['validate', path], { env: {}, ...out }), 1);
  });
  const client = new AgentClient(env.PORTFOLIO_API_URL, env.PORTFOLIO_AGENT_TOKEN, async () => new Response('{}', { headers: { 'Content-Length': String(3 * 1024 * 1024) } }));
  await assert.rejects(client.tasks(), /大小限制/);
});

test('direct AgentClient submission also validates before opening the network', async () => {
  let requests = 0;
  const client = new AgentClient(env.PORTFOLIO_API_URL, env.PORTFOLIO_AGENT_TOKEN, async () => { requests++; return Response.json({}); });
  const invalid = { ...DraftSubmissionSchema.parse(draft), approved: true };
  await assert.rejects(client.submit(invalid), /schema/);
  assert.equal(requests, 0);
});
