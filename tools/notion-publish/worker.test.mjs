import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import worker, { PublishQueue } from './worker.mjs';
const root='10000000-0000-4000-8000-000000000001';
const database='20000000-0000-4000-8000-000000000002';
const post='30000000-0000-4000-8000-000000000003';
const fakeId='40000000-0000-4000-8000-000000000004';
const other='50000000-0000-4000-8000-000000000005';
const key='secret_fixture_not_a_credential';
const auth='F'.repeat(40), operator='G'.repeat(40), hook='H'.repeat(40);
const evt=(overrides={})=>({ id:fakeId,type:'page.properties_updated',timestamp:new Date().toISOString(),entity:{id:post},data:{parent:{id:database}},...overrides });
function fixture(overrides={}){
 const data=new Map(); let due;
 const store={
  async get(k){return structuredClone(data.get(k));},
  async put(k,v){data.set(k,structuredClone(v));},
  async setAlarm(t){due=t;},
 };
 let queue;
 const env={NOTION_VERIFICATION_TOKEN:key,NOTION_HOOK_PATH:hook,NOTION_SCOPE_IDS:[root,database].join(','),BUTTON_TOKEN:auth,OPERATOR_TOKEN:operator,
  PUBLISH_QUEUE:{idFromName:(s)=>s,get:()=>({fetch:(url,init)=>queue.fetch(new Request(url,init))})},...overrides};
 queue=new PublishQueue({storage:store,blockConcurrencyWhile:(f)=>f()},env);
 const req=(path,init)=>worker.fetch(new Request('https://relay.invalid'+path,init),env);
 const signed=(payload,secret=key)=>{
  const body=JSON.stringify(payload,null,1);
  const sig=createHmac('sha256',secret).update(body).digest('hex');
  return req('/notion/'+hook,{method:'POST',body,headers:{'X-Notion-Signature':'sha256='+sig}});
 };
 return {env, store, queue, req, signed, due:()=>due, press:()=>req('/publish',{method:'POST',headers:{Authorization:'Bearer '+auth}})};
}
test('Notion requests are authenticated, scoped and deduplicated',async()=>{
 const f=fixture();
 assert.equal((await f.signed(evt(),'wrong')).status,401);
 const unrelated=await f.signed(evt({data:{parent:{id:other}}}));
 assert.deepEqual(await unrelated.json(),{ignored:true});
 assert.deepEqual(await (await f.signed(evt({timestamp:'2025-01-01T00:00:00Z'}))).json(),{ignored:true});
 assert.equal((await f.signed(evt())).status,202);
 assert.deepEqual(await (await f.signed(evt())).json(),{duplicate:true});
 const current=f.due();
 assert.ok(current>Date.now()+80_000);
 assert.equal((await f.signed(evt({id:other,entity:{id:root},type:'page.content_updated'}))).status,202);
 assert.ok(f.due()>=current && f.due()<Date.now()+95_000);
});
test('manual button requires its own token and advances pending automatic build',async()=>{
 const f=fixture();
 await f.signed(evt());
 assert.equal((await f.req('/publish',{method:'POST'})).status,401);
 assert.equal((await f.req('/publish',{method:'POST',headers:{authorization:'Bearer '+operator}})).status,401);
 assert.equal((await f.press()).status,202);
 assert.ok(f.due()<Date.now()+3000);
 await f.queue.alarm();
 const result=await f.req('/status',{headers:{authorization:'Bearer '+operator}});
 assert.equal((await result.json()).lastResult,'preview');
 assert.equal((await f.req('/status')).status,404);
 assert.equal((await f.press()).status,202);
 assert.ok(f.due()>=Date.now()+40_000);
});
test('setup receipt is private and cannot enqueue a deployment',async()=>{
 const f=fixture({NOTION_VERIFICATION_TOKEN:undefined});
 const request={method:'POST',body:JSON.stringify({verification_token:key})};
 assert.equal((await f.req('/notion/not-the-key',request)).status,404);
 assert.equal((await f.req('/notion/'+hook,request)).status,200);
 assert.equal(f.due(),undefined);
 assert.equal((await f.req('/setup')).status,404);
 const r=await f.req('/setup',{headers:{Authorization:'Bearer '+operator}});
 assert.deepEqual(await r.json(),{verification_token:key});
 f.env.NOTION_VERIFICATION_TOKEN=key;
 assert.equal((await f.req('/setup',{headers:{Authorization:'Bearer '+operator}})).status,404);
});
test('live dispatcher uses only the pinned workflow and branch; retries transient failures',async(t)=>{
 const f=fixture({PUBLISH_ENABLED:'true',GITHUB_DISPATCH_TOKEN:'fixture-not-a-secret'});
 const orig=globalThis.fetch;t.after(()=>{globalThis.fetch=orig;});
 const dispatchCalls=[];
 globalThis.fetch=async(url,init)=>{
  dispatchCalls.push({url,init});
  return new Response(null,{status:dispatchCalls.length===1?503:204});
 };
 assert.equal((await f.press()).status,202);
 await assert.rejects(f.queue.alarm(),/transient/);
 await f.queue.alarm();
 assert.equal(dispatchCalls.length,2);
 assert.equal(dispatchCalls[1].url,'https://api.github.com/repos/JourneyHua/journeyhua.github.io/actions/workflows/deploy.yml/dispatches');
 assert.deepEqual(JSON.parse(dispatchCalls[1].init.body),{ref:'master'});
 assert.equal(dispatchCalls[1].init.redirect,'error');
 assert.equal((await f.store.get('job')).lastResult,'dispatched');
});
