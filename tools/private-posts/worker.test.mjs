import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker,{UnlockLimit} from './worker.mjs';
const origin='https://private.invalid';
const root='10000000-0000-4000-8000-000000000001', article='10000000-0000-4000-8000-000000000002';
const password='fictional proof string';
const slug='only-by-password';
const txt=(plain_text)=>[{plain_text}];
const select=(name)=>({select:{name}});
test('private content is fetched only after password validation and is never cached',async(t)=>{
 const original=globalThis.fetch;
 t.after(()=>{globalThis.fetch=original;});
 let blockReads=0;let invalid=false;
 globalThis.fetch=async(raw,init)=>{
  const u=new URL(raw);
  assert.equal(u.hostname,'api.notion.com');
  assert.equal(init.headers.Authorization,'Bearer test-only');
  if(u.pathname.endsWith('/query')) {
   assert.equal(JSON.parse(init.body).filter.and[0].rich_text.equals,slug);
   return Response.json({results:[{object:'page',id:article,properties:{slug:{rich_text:txt(slug)},标题:{title:txt('Private title <tag>')},密码:{rich_text:txt(password)},状态:select(invalid?'草稿':'已发布'),类型:select('文章')}}],has_more:false});
  }
  blockReads++;
  assert.equal(u.pathname,'/v1/blocks/'+article+'/children');
  return Response.json({results:[{type:'paragraph',paragraph:{rich_text:txt('CONFIDENTIAL <script>')}}],has_more:false});
 };
 const env={NOTION_READER_TOKEN:'test-only',NOTION_ARTICLES_SOURCE_ID:root,UNLOCK_LIMIT:{idFromName:(x)=>x,get:()=>({fetch:async()=>new Response(null,{status:204})})}};
 const req=(p)=>worker.fetch(new Request(origin+'/posts/'+slug+'/',p),env);
 const post=(pw,site=origin)=>req({method:'POST',headers:{Origin:site,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({password:pw})});
 const anon=await req();
 assert.equal(anon.status,200);
 assert.doesNotMatch(await anon.text(),/CONFIDENTIAL|Private title/);
 assert.equal((await post(password,'https://other.invalid')).status,403);
 const wrong=await post('another wrong password');
 assert.equal(wrong.status,401);
 assert.doesNotMatch(await wrong.text(),/CONFIDENTIAL|Private title/);
 assert.equal(blockReads,0);
 const good=await post(password);
 assert.equal(good.status,200);
 assert.match(good.headers.get('Cache-Control'),/no-store/);
 assert.match(good.headers.get('X-Robots-Tag'),/noindex/);
 const html=await good.text();
 assert.match(html,/CONFIDENTIAL &lt;script&gt;/);
 assert.doesNotMatch(html,/<script>|fictional proof string|test-only/);
 assert.equal(blockReads,1);
 invalid=true;
 assert.equal((await post(password)).status,401);
 assert.equal(blockReads,1);
});
test('durable limiter denies attempt six in one window',async(t)=>{
 t.mock.method(Date,'now',()=>12_345);
 let value;
 const l=new UnlockLimit({storage:{get:async()=>value,put:async(_,v)=>{value=v}},blockConcurrencyWhile:(f)=>f()});
 for(let i=0;i<5;i++)assert.equal((await l.fetch()).status,204);
 assert.equal((await l.fetch()).status,429);
});
