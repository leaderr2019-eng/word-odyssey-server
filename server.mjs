import {pikabu,signedPlayer,identify} from './pikabu.mjs';
import {store,result} from './shop.mjs';
import http from 'node:http';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {readFile,writeFile,rename} from 'node:fs/promises';
const env=process.env, port=env.PORT||3000,file=env.DATA_FILE||'./data.json';
const url=env.SUPABASE_URL?.trim().replace(/\/+$/,''),key=env.SUPABASE_SERVICE_ROLE_KEY?.trim();
if(Boolean(url)!==Boolean(key)||(!url&&env.RENDER))throw Error('Missing Supabase configuration');
const answers=JSON.parse(await readFile(new URL('./answers.json',import.meta.url)));
const previous=JSON.parse(await readFile(new URL('./previous.json',import.meta.url)));
const answerEdition=8;
if(answers.length!==10000||answers.some(a=>!Array.isArray(a)||a.length<3||a.length>9||
 new Set(a).size!==a.length||a.some(w=>typeof w!=='string'||!/^[А-Я]{3,8}$/.test(w))))
 throw Error('Invalid campaign answers');
if(Object.keys(previous).length!==347||Object.entries(previous).some(([k,v])=>!answers[k]||!/^[a-f0-9]{64}$/.test(v)))
 throw Error('Invalid transition data');
function matchesSolution(q){
 const expected=answers[q.level], submitted=q.words;
 if(q.edition!==undefined&&q.edition!==answerEdition)return false;
 if(!Array.isArray(submitted)||expected.length!==submitted.length||
  submitted.some(w=>typeof w!=='string'||!/^[А-Я]{3,8}$/.test(w))||
  new Set(submitted).size!==submitted.length)return false;
 if(expected.every(w=>submitted.includes(w)))return true;
 // Only unversioned offline submissions from the previous release can use this fallback.
 return q.edition===undefined && Object.hasOwn(previous,q.level) &&
  hash([...submitted].sort().join('|'))===previous[q.level];
}
let db={players:{}};
if(!url)try{db=JSON.parse(await readFile(file))}catch(e){if(e.code!=='ENOENT')throw e}
const hash=s=>createHash('sha256').update(s).digest('hex');
const date=()=>new Date().toISOString();
const week=()=>{let d=new Date();d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);return d.toISOString().slice(0,10)};
const fail=(code,message)=>{throw Object.assign(Error(message),{status:code})};
async function rest(path,opts={}){
 const r=await fetch(url+'/rest/v1/'+path,{signal:AbortSignal.timeout(11000),...opts,headers:{apikey:key,...(key.startsWith('sb_secret_')?{}:{Authorization:'Bearer '+key}),'Content-Type':'application/json',...opts.headers}});
 if(!r.ok)fail(503,'Database '+r.status);
 const raw=await r.text();return raw.trim()?JSON.parse(raw):null
}
async function get(id){return url?(await rest('wo_players?id=eq.'+id))[0]:structuredClone(db.players[id])}
async function persist(players){
 await writeFile(file+'.tmp',JSON.stringify({players}),{mode:0o600});await rename(file+'.tmp',file);db.players=players
}
async function put(p,insert=false){
 const old=p.stamp||0;p.stamp=old+1;
 if(url){
  if(insert)return rest('wo_players',{method:'POST',body:JSON.stringify(p)});
  const rows=await rest('wo_players?id=eq.'+p.id+'&stamp=eq.'+old+'&select=id',{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(p)});
  if(!rows?.length)fail(409,'Retry')
 }else await persist({...db.players,[p.id]:p})
}
const order=(a,b)=>b.weekly-a.weekly||String(a.season?.scored||'z').localeCompare(b.season?.scored||'z')||a.id.localeCompare(b.id);
let settled='';
async function settle(){
 const w=week();if(settled===w)return;
 if(url)await rest('rpc/wo_settle',{method:'POST',body:'{}'});
 else{
  const players=structuredClone(db.players),ranks={};
  for(const p of Object.values(players).filter(x=>x.week<w&&x.weekly>0).sort(order)){
   const place=ranks[p.week]=(ranks[p.week]||0)+1,prize=[0,500,300,150][place]||0;
   const s=p.season??={};s.credit=(s.credit||0)+prize;s.podiums=(s.podiums||0)+Number(prize>0);
   s.last={week:p.week,points:p.weekly,place,prize};p.week=w;p.weekly=0;p.stamp=(p.stamp||0)+1
  }
  if(Object.keys(ranks).length)await persist(players)
 }
 settled=w
}
const pub=p=>({id:p.id,name:p.name,avatar:p.avatar,score:p.score,weekly:p.week===week()?p.weekly:0,frame:p.season?.frame||0});
function profile(p){
 let s=p.season||{};
 return {...pub(p),credit:s.credit||0,podiums:s.podiums||0,last:s.last||null,gift:s.gift||'',today:date().slice(0,10),premium:s.premium===true,rules:9,answerEdition}
}
async function rankings(){
 const w=week();
 if(!url){
  const all=Object.values(db.players);
  return {week:w,players:all.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,100).map(pub),weekly:all.filter(p=>p.week===w&&p.weekly).sort(order).slice(0,100).map(pub)}
 }
 const cols='wo_players?select=id,name,avatar,score,weekly,week,frame:season->frame&limit=100&';
 const list=async q=>(await rest(cols+q)).map(p=>({...pub(p),frame:p.frame||0}));
 return {week:w,players:await list('order=score.desc,id.asc'),weekly:await list('week=eq.'+w+'&weekly=gt.0&order=weekly.desc,season->>scored.asc.nullslast,id.asc')}
}
const count=(n,max=100000000)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
function validate(s,p){
 if(!s||!count(s.level)||s.total!==s.level||!count(s.coins)||!Array.isArray(s.found)||!Array.isArray(s.bonus)||!Array.isArray(s.revealed))fail(422,'Invalid progress');
 const g=s.garden;
 if(!g||!count(g.harvests)||!count(g.seeds)||!count(g.dew)||!Array.isArray(g.slots)||g.slots.length<6||g.slots.length>24||g.slots.length%3||g.slots.some(o=>o&&(!['deco','plant'].includes(o.type)||!count(o.id,o.type==='plant'?29:19)||!count(o.water,2))))fail(422,'Invalid garden');
 for(const [ids,max] of [[g.animals,10],[g.butterflies,15]])if(!Array.isArray(ids)||ids.length>max||ids.some((v,i)=>v!==i))fail(422,'Invalid collection');
 if(!count(s.paid??0,p.season.credit||0)||(s.paid??0)<(p.save?.paid||0))fail(422,'Invalid reward');
 if(!count(s.orders??0)||!count(s.hints??0)||!count(s.border??0,4))fail(422,'Invalid inventory');
 if(p.save){
  let t=Math.max(0,s.level-p.save.level),days=Math.max(1,Math.ceil((Date.now()-Date.parse(p.season.saved||date()))/86400000));
  if(t>1000*days||s.coins-p.save.coins>t*500+days*30000+(p.season.credit||0)-(p.save.paid||0)||g.seeds-p.save.garden.seeds>t*40+days*5000||g.dew-p.save.garden.dew>t*25+days*2000)fail(422,'Resource limit')
 }
}
const data=p=>({profile:profile(p),revision:p.revision,save:p.save});
async function run(path,method,auth,b){
 const post=method==='POST';
 if(path==='/health')return {ok:true,version:'0.12.0',answerEdition,week:week(),storage:url?'supabase':'file',time:date()};
 await settle();
 if(path==='/ready'){
  if(url)await rest('wo_players?select=id,stamp,season&limit=1');
  return {ok:true,version:'0.12.0',answerEdition,storage:url?'supabase':'file',read:true,levels:answers.length}
 }
 if(path==='/ranking'&&!post)return rankings();
 if(path==='/register'&&post){
  let name=String(b.name||'').trim();if(name.length<2||name.length>24)fail(400,'Имя: 2–24 символа');
  const id=randomBytes(16).toString('hex'),token=randomBytes(32).toString('hex');
  const p={id,token_hash:hash(token),name,avatar:['🌿','🦊','🦋','🦉'].includes(b.avatar)?b.avatar:'🌿',score:0,weekly:0,week:week(),revision:0,save:null,season:{active:date()}};
  await put(p,true);return {id,token,profile:profile(p)}
 }
 if(post&&path==='/pikabu/profile'){
  const uid=signedPlayer(b.player);
  if(b.action==='lookup'){
   const id=await identify(rest,uid);
   if(!id)return {linked:false};
   const loaded=await get(id);
   if(!loaded)fail(503,'Profile not found');
   return {linked:true,...data(loaded)}
  }
  if(b.action!=='create')fail(400,'Unknown action');
  const name=typeof b.name==='string'?b.name.trim():'';
  if(name.length<2||name.length>24||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)||
    !['🌿','🦊','🦋','🦉'].includes(b.avatar))fail(400,'Invalid nickname or avatar');
  validate(b.save,{season:{credit:0}});
  const id=randomBytes(16).toString('hex');
  const made=await identify(rest,uid,'create',id,{display_name:name,portrait:b.avatar,
    credential_hash:hash(randomBytes(32).toString('hex')),initial_save:b.save});
  if(made!==id)fail(409,'Already linked');
  return {linked:true,...data(await get(id))}
 }
 let p;
 if(auth?.startsWith('Pikabu ')){
  if(!['/save','/gift','/round','/pikabu/status','/pikabu/claim'].includes(path))fail(403,'Not available');
  const uid=signedPlayer(auth.slice(7));
  if(path.startsWith('/pikabu/')&&uid!==signedPlayer(b.player))fail(403,'Account mismatch');
  const id=await identify(rest,uid);
  if(!id)fail(401,'Not linked');
  p=await get(id);
  if(!p)fail(401,'Unknown player')
 }else{
 let m=(auth||'').match(/^Bearer ([a-f0-9]{32})\.([a-f0-9]{64})$/);
 if(!m)fail(401,'Unauthorized');
 p=await get(m[1]);
 if(!p||!timingSafeEqual(Buffer.from(p.token_hash),Buffer.from(hash(m[2]))))fail(401,'Unauthorized');
  if(post&&path==='/pikabu/link'){
   const uid=signedPlayer(b.player);
   if(!p.save||await identify(rest,uid,'link',p.id)!==p.id)fail(409,'Profile conflict');
   return {linked:true,...data(p)}
  }
 }
 const s=p.season??={};s.active=date();
 if(post&&(path==='/pikabu/status'||path==='/pikabu/claim'))return pikabu(path,p,b,rest);
 if(path==='/shop'&&!post||path==='/shop/order'&&post)return store(path,p,b,rest);
 if(path==='/save'&&!post)return data(p);
 if(path==='/gift'&&post){
  const today=date().slice(0,10);
  if(s.gift!==today){s.gift=today;s.credit=(s.credit||0)+25;s.gifts=(s.gifts||0)+1;await put(p)}
  return {profile:profile(p)}
 }
 if(path==='/round'&&post){
  if(!count(b.level,answers.length-1)||b.level!==(p.save?.level??0)||b.level<(s.max??0))fail(409,'Sync first');
  if(s.round?.week!==week()||s.round?.level!==b.level){
   s.round={week:week(),level:b.level,id:randomBytes(12).toString('hex'),at:Date.now()};await put(p)
  }
  return s.round
 }
 if(path==='/save'&&post){
  if(b.revision!==p.revision)fail(409,'Revision conflict');
  validate(b.save,p);
  const old=p.save?.level??0,n=b.save.level;
  let verified=false;
  const seen=new Set();
  for(const q of Array.isArray(b.proofs)?b.proofs.slice(-500):[]){
   if(!q||!count(q.level,answers.length-1)||q.level<Math.max(old,s.max||0)||q.level>=n||seen.has(q.level)){
    s.rejected=(s.rejected||0)+1;continue
   }
   if(matchesSolution(q)){
    seen.add(q.level);p.score++;
    if(s.round?.id&&q.id===s.round.id&&s.round.level===q.level&&s.round.week===week()&&Date.now()-s.round.at>=1000){
     if(p.week!==week()){p.week=week();p.weekly=0}
     p.weekly++;s.scored=date();verified=true
    }
   }else s.rejected=(s.rejected||0)+1
  }
  if(n!==old)delete s.round;
  s.max=Math.max(s.max||0,n);s.saved=date();s.harvests=b.save.garden.harvests;s.purchases=b.save.orders||0;
  let f=b.save.border||0;s.frame=(f===4?s.podiums>0:p.score>=[0,10,50,100][f])?f:0;
  p.save=b.save;p.revision++;await put(p);return {profile:profile(p),revision:p.revision,verified}
 }
 if(path==='/complete')fail(410,'Update to v0.9');
 fail(404,'Not found')
}
let queue=Promise.resolve();
function serial(fn){let result=queue.then(fn);queue=result.catch(()=>{});return result}
setInterval(()=>serial(settle).catch(()=>console.warn('Settlement pending')),60000).unref();
const limits=new Map();
setInterval(()=>limits.clear(),60000).unref();
http.createServer(async(req,res)=>{
 res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');
 res.setHeader('Access-Control-Allow-Origin',env.CORS_ORIGIN||'*');
 res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization');
 res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
 if(req.method==='OPTIONS'){res.writeHead(204);return res.end()}
 try{
  let path=new URL(req.url,'http://localhost').pathname;
  const ip=env.RENDER?String(req.headers['x-forwarded-for']||req.socket.remoteAddress).split(',').at(-1).trim():req.socket.remoteAddress;
  let k=ip+(path==='/register'?'R':'G'),num=(limits.get(k)||0)+1;limits.set(k,num);
  if(num>(path==='/register'?12:360))fail(429,'Too many requests');
  let buf=[],size=0;
  for await(const part of req){size+=part.length;if(size>250000)fail(413,'Too large');buf.push(part)}
  if(path==='/robokassa/result'){
   if(req.method!=='POST'||!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type']||''))fail(415,'POST form required');
   const reply=await serial(()=>result(Buffer.concat(buf).toString('utf8'),rest));
   res.setHeader('Content-Type','text/plain; charset=utf-8');return res.end(reply)
  }
  if(path==='/robokassa/success'||path==='/robokassa/fail'){
   const success=path.endsWith('/success');
   res.setHeader('Content-Type','text/html; charset=utf-8');
   res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
   res.setHeader('Referrer-Policy','no-referrer');
   return res.end('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Word Odyssey</title><body style="background:#103840;color:#fff4db;font:18px/1.6 system-ui;text-align:center;padding:12vh 8vw"><h1 style="color:#ffdc91">Word Odyssey</h1><p>'+(success?'Вернитесь в игру. Покупка появится после подтверждения от Robokassa.':'Оплата не завершена. Если средства списались, проверьте историю в игре перед повтором.')+'</p><p>Лавка → Премиум и монеты → Проверить покупки</p></body></html>')
  }
  let b={};try{if(size)b=JSON.parse(Buffer.concat(buf).toString())}catch{fail(400,'Invalid JSON')}
  if(!b||typeof b!=='object')fail(400,'Invalid JSON');
  let data=await serial(()=>run(path,req.method,req.headers.authorization,b));res.end(JSON.stringify(data))
 }catch(e){res.statusCode=e.status||500;res.end(JSON.stringify({ok:false,error:e.status?e.message:'Server error'}))}
}).listen(port,()=>console.log('Word Odyssey '+port));
