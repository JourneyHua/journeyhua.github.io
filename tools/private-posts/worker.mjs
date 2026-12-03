const enc = new TextEncoder();
const scope = 'https://io.ihua.run';
const slugPattern = /^\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*)\/$/;
const uuid = /^[0-9a-f-]{32,36}$/i;
const escape = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const plain = (a) => (a ?? []).map(x => x.plain_text ?? '').join('');
const headers = {
 'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store, max-age=0',
 'X-Robots-Tag':'noindex, nofollow, noarchive','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
 'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};
function html(content, status = 200, extra = {}) {
 return new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>文章 · JourneyHua</title><style>html{color-scheme:light dark}body{font:1rem/1.7 system-ui;max-width:48rem;margin:8vh auto;padding:0 1rem}a{color:inherit}input,button{font:inherit;padding:.45rem}img{max-width:100%;height:auto}pre{overflow:auto}</style><main>'+content+'<p><a href="'+scope+'/posts/">返回博客</a></p></main></html>', {status,headers:{...headers,...extra}});
}
function form(message='',status=200,extra={}) {
 return html('<h1>密码保护的文章</h1>'+(message?'<p role="alert">'+escape(message)+'</p>':'')+
 '<form method="post" autocomplete="off"><label for="pw">文章密码</label><p><input type="password" id="pw" name="password" autocomplete="off" required maxlength="128"></p><button type="submit">解锁阅读</button></form>',status,extra);
}
async function bytesAtMost(body, max){
 if (!body) throw Error('missing body');
 const reader=body.getReader();const chunks=[];let size=0;
 try {
  while(true){
   const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
   if(size>max){await reader.cancel();throw Error('body too large');}
   chunks.push(value);
  }
 } finally {reader.releaseLock();}
 const bytes=new Uint8Array(size);let offset=0;for(const data of chunks){bytes.set(data,offset);offset+=data.byteLength;}
 return bytes;
}
async function equal(a,b){
 const sha=(s)=>crypto.subtle.digest('SHA-256',enc.encode(s));
 const [x,y]=await Promise.all([sha(a),sha(b)]);
 let diff=0;const ax=new Uint8Array(x),ay=new Uint8Array(y);
 for(let i=0;i<32;i++)diff|=ax[i]^ay[i];return diff===0;
}
async function notion(env, path, body) {
 const res=await fetch('https://api.notion.com/v1'+path,{
  ...(body ? {method:'POST',body:JSON.stringify(body)} : {}),
  headers:{Authorization:'Bearer '+env.NOTION_READER_TOKEN,'Content-Type':'application/json','Notion-Version':'2025-09-03'},
  redirect:'manual',signal:AbortSignal.timeout(6000),
 });
 if(!res.ok)throw Error('notion unavailable');
 return JSON.parse(new TextDecoder().decode(await bytesAtMost(res.body,512*1024)));
}
async function postFor(env,slug){
 const collection=env.NOTION_ARTICLES_SOURCE_ID;
 if(!env.NOTION_READER_TOKEN || !uuid.test(collection ?? ''))throw Error('not configured');
 const found=await notion(env,'/data_sources/'+collection+'/query',{page_size:2,filter:{and:[
  {property:'slug',rich_text:{equals:slug}},
  {property:'状态',select:{equals:'已发布'}},
  {property:'类型',select:{equals:'文章'}},
 ]}});
 if(found.has_more || found.results?.length!==1)return null;
 const p=found.results[0];
 if(p.object!=='page'||!uuid.test(p.id)||p.in_trash||p.archived)return null;
 const props=p.properties;
 if(plain(props?.slug?.rich_text)!==slug || props?.['状态']?.select?.name!=='已发布' || props?.['类型']?.select?.name!=='文章')return null;
 const password=plain(props?.['密码']?.rich_text).trim();
 if(password.length<12 || password.length>128)return null;
 return {id:p.id,title:plain(props['标题']?.title),password};
}
function text(rich) {
 return (rich??[]).map(r=>{
  let value=escape(r.plain_text).replace(/\r?\n/g,'<br>');
  if(r.annotations?.code)value='<code>'+value+'</code>';
  if(r.annotations?.bold)value='<strong>'+value+'</strong>';
  if(r.annotations?.italic)value='<em>'+value+'</em>';
  const link=r.href ?? r.text?.link?.url;
  if(typeof link==='string'){
   try {
    const u=new URL(link);
    if(u.protocol==='https:' && !u.username && !u.password)value='<a href="'+escape(u.href)+'" rel="noreferrer noopener">'+value+'</a>';
   } catch {}
  }
  return value;
 }).join('');
}
const notionMediaHosts=new Set(['file.notion.so','secure.notion-static.com','secure.notion-static.com.s3.us-west-2.amazonaws.com','prod-files-secure.s3.us-west-2.amazonaws.com','prod-files-secure.s3.amazonaws.com']);
function validMediaURL(raw) {
 try{
  const u=new URL(raw);
  return u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&(notionMediaHosts.has(u.hostname)||(
   (u.hostname==='s3.us-west-2.amazonaws.com'||u.hostname==='s3.amazonaws.com')&&/^\/(?:secure\.notion-static\.com|prod-files-secure)\//.test(u.pathname)
  ));
 }catch{return false;}
}
function b64(bytes){
 let out='';for(let i=0;i<bytes.length;i+=8192)out+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(out);
}
function imageType(b) {
 if(b.length>8 && [137,80,78,71,13,10,26,10].every((n,i)=>b[i]===n))return 'image/png';
 if(b.length>4 && b[0]===255 && b[1]===216 && b[2]===255)return 'image/jpeg';
 if(b.length>12 && String.fromCharCode(...b.subarray(0,4))==='RIFF' && String.fromCharCode(...b.subarray(8,12))==='WEBP')return 'image/webp';
 return null;
}
async function privateImage(block,budget) {
 const url=block.file?.url;
 const caption=text(block.caption);
 if(block.type!=='file'||!validMediaURL(url)||budget.images>=6||budget.media>=4*1024*1024)return '<p>此图片无法安全显示。</p>';
 budget.images++;
 try{
  const cap=Math.min(1024*1024,4*1024*1024-budget.media);
  const res=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(4500)});
  if(!res.ok || Number(res.headers.get('content-length'))>cap)return '<p>此图片无法安全显示。</p>';
  const data=await bytesAtMost(res.body,cap);
  const type=imageType(data);
  if(!type || res.headers.get('content-type')?.split(';')[0]!==type)return '<p>此图片无法安全显示。</p>';
  budget.media+=data.byteLength;
  return '<figure><img src="data:'+type+';base64,'+b64(data)+'" alt="">'+(caption?'<figcaption>'+caption+'</figcaption>':'')+'</figure>';
 }catch{return '<p>此图片无法安全显示。</p>';}
}
async function renderBlocks(env, id, budget, depth=0) {
 if(depth>4 || !uuid.test(id))throw Error('article depth exceeds limit');
 let out='', cursor;
 const seen=new Set();
 do {
  if(++budget.calls>28)throw Error('article exceeds lookup limit');
  const query=new URLSearchParams({page_size:'100',...(cursor?{start_cursor:cursor}:{})});
  const page=await notion(env,'/blocks/'+id+'/children?'+query);
  if(!Array.isArray(page.results))throw Error('invalid blocks');
  for(const b of page.results){
   if(++budget.blocks>600)throw Error('article exceeds block limit');
   const data=b[b.type]??{};
   const content=text(data.rich_text);
   const children=b.has_children && ['bulleted_list_item','numbered_list_item','quote','toggle','callout','column','column_list'].includes(b.type) ? await renderBlocks(env,b.id,budget,depth+1):'';
   switch(b.type){
    case 'paragraph': out+='<p>'+content+'</p>';break;
    case 'heading_1': case 'heading_2': case 'heading_3': {
      const tag='h'+(Number(b.type.at(-1))+1);out+='<'+tag+'>'+content+'</'+tag+'>';break;
    }
    case 'bulleted_list_item': out+='<ul><li>'+content+children+'</li></ul>';break;
    case 'numbered_list_item': out+='<ol><li>'+content+children+'</li></ol>';break;
    case 'code': out+='<pre><code>'+escape(plain(data.rich_text))+'</code></pre>';break;
    case 'quote': case 'callout': out+='<blockquote>'+content+children+'</blockquote>';break;
    case 'toggle': out+='<details><summary>'+content+'</summary>'+children+'</details>';break;
    case 'column': case 'column_list': out+=children;break;
    case 'divider': out+='<hr>';break;
    case 'image': out+=await privateImage(data,budget);break;
    default: out+='<p>此区块暂不支持在线显示。</p>';break;
   }
  }
  cursor=page.has_more?page.next_cursor:null;
  if(page.has_more && (!cursor||seen.has(cursor)))throw Error('invalid pagination');
  seen.add(cursor);
 }while(cursor);
 return out;
}
export class UnlockLimit {
 constructor(state){this.state=state;}
 async fetch(){
  // One durable counter per logical key; no visitor IPs are stored.
  const allowed=await this.state.blockConcurrencyWhile(async()=>{
   const time=Math.floor(Date.now()/60_000);
   const old=await this.state.storage.get('window');
   const n=old?.time===time?old.count:0;
   if(n>=5)return false;
   await this.state.storage.put('window',{time,count:n+1});return true;
  });
  return new Response(null,{status:allowed?204:429});
 }
}
export default {async fetch(req,env){
 const url=new URL(req.url);
 if(url.pathname==='/health' && req.method==='GET')return new Response('OK',{headers:{'Cache-Control':'no-store'}});
 const slug=url.pathname.match(slugPattern)?.[1];
 if(!slug||slug.length>80||url.search)return html('<h1>页面不存在</h1>',404);
 if(req.method==='GET')return form();
 if(req.method!=='POST')return html('<h1>请求不受支持</h1>',405,{Allow:'GET, POST'});
 if(req.headers.get('Origin')!==url.origin || !req.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded'))
  return html('<h1>请求不受支持</h1>',403);
 if(Number(req.headers.get('Content-Length'))>2048)return form('请求过长。',413);
 let pw;
 try{
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(await bytesAtMost(req.body,2048));
  const fields=new URLSearchParams(raw);
  if(fields.getAll('password').length!==1)return form('请输入文章密码。',400);
  pw=fields.get('password');
 }catch{return form('请求无效。',400);}
 if(!pw||pw.length>128)return form('请输入有效的文章密码。',400);
 try{
  const ip=req.headers.get('CF-Connecting-IP')??'unknown';
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode('private-post:'+ip))),b=>b.toString(16).padStart(2,'0')).join('');
  const id=env.UNLOCK_LIMIT.idFromName(hash);
  if(!(await env.UNLOCK_LIMIT.get(id).fetch('https://limit.invalid/')).ok)return form('尝试次数过多，请稍后再试。',429,{'Retry-After':'60'});
  const article=await postFor(env,slug);
  if(!article||!await equal(article.password,pw))return form('密码不正确，或文章暂不可用。',401);
  const body=await renderBlocks(env,article.id,{calls:0,blocks:0,images:0,media:0});
  return html('<article><h1>'+escape(article.title)+'</h1>'+body+'</article>');
 }catch{return form('文章暂时不可用，请稍后再试。',503);}
}};
