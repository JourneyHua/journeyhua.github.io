// Static-site publish triggers. This Worker never serves website pages.
const AUTO_DELAY = 90_000;
const MAX_DELAY = 4 * 60_000;
const COOLDOWN = 45_000;
const EVENT_AGE = 24 * 60 * 60_000;
const MAX_BODY = 64 * 1024;
const BUILD = 'https://api.github.com/repos/JourneyHua/journeyhua.github.io/actions/workflows/deploy.yml/dispatches';
const change = new Set([
 'page.created', 'page.content_updated', 'page.properties_updated', 'page.deleted', 'page.undeleted',
 'page.moved', 'data_source.content_updated', 'database.content_updated',
]);
const enc=new TextEncoder();
const id=(s)=>typeof s==='string' && /^[a-f0-9-]{32,36}$/i.test(s) ? s.replaceAll('-','').toLowerCase() : '';
const out=(status,value)=>Response.json(value,{status,headers:{'Cache-Control':'no-store'}});
async function equals(a,b) {
 if(!a || !b || a.length>200 || b.length>200) return false;
 const digest=(s)=>crypto.subtle.digest('SHA-256',enc.encode(s));
 const [x,y]=await Promise.all([digest(a),digest(b)]);
 let diff=0;const xx=new Uint8Array(x),yy=new Uint8Array(y);
 for(let i=0;i<32;i++)diff|=xx[i]^yy[i];
 return diff===0;
}
const bearer=(r)=>r.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9_.~-]{32,128})$/)?.[1];
async function read(r){
 if(Number(r.headers.get('content-length'))>MAX_BODY)throw Error('body too large');
 if(!r.body)throw Error('missing body');
 const stream=r.body.getReader();const chunks=[];let size=0;
 while(true){
  const {done,value}=await stream.read();
  if(done)break;
  size+=value.byteLength;
  if(size>MAX_BODY){await stream.cancel();throw Error('body too large');}
  chunks.push(value);
 }
 const bytes=new Uint8Array(size);let offset=0;
 for(const part of chunks){bytes.set(part,offset);offset+=part.byteLength;}
 return bytes;
}
async function verify(bytes,raw,secret){
 const sig=raw?.match(/^sha256=([0-9a-f]{64})$/i)?.[1];
 if(!sig || !secret)return false;
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
 return crypto.subtle.verify('HMAC',key,Uint8Array.from(sig.match(/../g),x=>parseInt(x,16)),bytes);
}
function configuredForest(env){
 return new Set(String(env.NOTION_SCOPE_IDS??'').split(/\s*,\s*/).map(id).filter(Boolean));
}
export function isInScope(payload,env) {
 const ids=configuredForest(env);
 if(!change.has(payload?.type) || !id(payload?.id))return false;
 if(env.NOTION_SUBSCRIPTION_ID && id(payload.subscription_id)!==id(env.NOTION_SUBSCRIPTION_ID))return false;
 return ids.has(id(payload.entity?.id)) || ids.has(id(payload.data?.parent?.id));
}
function call(env,path,data){
 const stub=env.PUBLISH_QUEUE.get(env.PUBLISH_QUEUE.idFromName('journeyhua-pages'));
 return stub.fetch('https://internal.invalid/'+path, data===undefined?undefined:{method:'POST',body:JSON.stringify(data)});
}
export default {async fetch(r,env){
 const path=new URL(r.url).pathname;
 if(path==='/health' && r.method==='GET') return out(200,{service:'notion-publish',active:env.PUBLISH_ENABLED==='true'});
 if(path==='/status' && r.method==='GET' && await equals(bearer(r),env.OPERATOR_TOKEN))
  return call(env,'status');
 if(path==='/setup' && r.method==='GET' && !env.NOTION_VERIFICATION_TOKEN && await equals(bearer(r),env.OPERATOR_TOKEN))
  return call(env,'setup');
 if(r.method!=='POST')return out(404,{error:'not found'});
 if(path==='/publish'){
  if(!await equals(bearer(r),env.BUTTON_TOKEN))return out(401,{error:'unauthorized'});
  return call(env,'queue',{source:'manual'});
 }
 if(!env.NOTION_HOOK_PATH || !path.startsWith('/notion/') ||
    !await equals(path.slice(8),env.NOTION_HOOK_PATH))return out(404,{error:'not found'});
 let bytes;try{bytes=await read(r)}catch{return out(400,{error:'invalid body'});}
 if(env.NOTION_VERIFICATION_TOKEN && !await verify(bytes,r.headers.get('X-Notion-Signature'),env.NOTION_VERIFICATION_TOKEN))
  return out(401,{error:'unauthorized'});
 let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
 catch{return out(400,{error:'invalid body'});}
 if(!env.NOTION_VERIFICATION_TOKEN){
  if(!payload || Object.keys(payload).length!==1 || !/^secret_[A-Za-z0-9_-]{10,110}$/.test(payload.verification_token))
   return out(503,{error:'subscription not configured'});
  return call(env,'setup',{token:payload.verification_token});
 }
 const age=Date.now()-Date.parse(payload?.timestamp);
 if(!isInScope(payload,env) || !Number.isFinite(age) || age>EVENT_AGE || age< -300_000)
  return out(200,{ignored:true});
 return call(env,'queue',{source:'auto',eventId:id(payload.id)});
}};

export class PublishQueue {
 constructor(ctx,env){this.state=ctx;this.storage=ctx.storage;this.env=env;}
 async fetch(r){
  const path=new URL(r.url).pathname;
  if(path==='/status'){
   const {due=0,lastAt=0,lastResult='none'}=await this.storage.get('job')??{};
   return out(200,{pending:!!due,lastDispatch:lastAt||null,lastResult,active:this.env.PUBLISH_ENABLED==='true'});
  }
  if(path==='/setup'){
   if(this.env.NOTION_VERIFICATION_TOKEN)return out(404,{error:'not found'});
   if(r.method==='GET'){
    const setup=await this.storage.get('setup');
    return setup && setup.expires>Date.now()?out(200,{verification_token:setup.token}):out(404,{error:'not received'});
   }
   const {token}=await r.json();
   await this.storage.put('setup',{token,expires:Date.now()+900_000});
   return out(200,{received:true});
  }
  if(path!=='/queue')return out(404,{error:'not found'});
  const {source,eventId}=await r.json();
  return this.state.blockConcurrencyWhile(async()=>{
   const now=Date.now();
   const job=await this.storage.get('job')??{};
   const events=Object.fromEntries(Object.entries(job.events??{}).filter(([,t])=>now-t<EVENT_AGE));
   if(eventId && Object.hasOwn(events,eventId))return out(200,{duplicate:true});
   if(eventId){
    if(Object.keys(events).length>=768) delete events[Object.keys(events)[0]];
    events[eventId]=now;
   }
   const first=job.first||now;
   const earliest=(job.lastAt??0)+COOLDOWN;
   const manual=source==='manual'||Boolean(job.manual);
   const target=manual ? now : Math.min(now+AUTO_DELAY, first+MAX_DELAY);
   const due=Math.max(earliest,manual && job.manual?Math.min(job.due,target):target);
   await this.storage.put('job',{...job,events,first,due,manual});
   await this.storage.setAlarm(due);
   return out(202,{queued:true,preview:this.env.PUBLISH_ENABLED!=='true'});
  });
 }
 async alarm(){
  await this.state.blockConcurrencyWhile(async()=>{
   const job=await this.storage.get('job');
   if(!job?.due)return;
   const now=Date.now();
   if(job.due>now){await this.storage.setAlarm(job.due);return;}
   let lastResult='preview';
   if(this.env.PUBLISH_ENABLED==='true'){
    if(!this.env.GITHUB_DISPATCH_TOKEN)lastResult='missing GitHub token';
    else {
     const r=await fetch(BUILD,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10_000),
      headers:{Authorization:'Bearer '+this.env.GITHUB_DISPATCH_TOKEN,'Content-Type':'application/json',
       Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'journeyhua-notion-publish'},
      body:JSON.stringify({ref:'master'}),
     });
     if(r.status===429||r.status>=500)throw Error('transient GitHub dispatcher failure');
     lastResult=r.ok?'dispatched':'GitHub HTTP '+r.status;
    }
   }
   await this.storage.put('job',{...job,due:0,first:0,manual:false,lastAt:now,lastResult});
  });
 }
}
