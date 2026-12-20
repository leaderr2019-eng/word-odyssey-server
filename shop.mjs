import {createHash,timingSafeEqual,randomBytes} from 'node:crypto';
const env=process.env;
const products=[
 ['premium','Премиум навсегда',299,0],
 ['coins500','500 монет',49,500],
 ['coins1200','1 200 монет',99,1200],
 ['coins3000','3 000 монет',199,3000],
 ['coins7000','7 000 монет',399,7000]
].map(([sku,title,rub,coins])=>({sku,title,rub,coins}));
const mode=env.ROBOKASSA_MODE||'off', test=mode==='test';
const login=env.ROBOKASSA_LOGIN, prefix=test?'ROBOKASSA_TEST_':'ROBOKASSA_LIVE_';
const pass1=env[prefix+'PASS1'],pass2=env[prefix+'PASS2'];
const active=['live','test'].includes(mode)&&!!env.SUPABASE_URL&&!!login&&!!pass1&&!!pass2&&pass1!==pass2&&
 (test?/^[a-f0-9]{32}$/.test(env.WO_TEST_PLAYER||''):env.WO_LIVE_CONFIRMED==='YES');
const digest=s=>createHash('sha256').update(s,'utf8').digest('hex');
const enabled=p=>active&&(!test||p.id===env.WO_TEST_PLAYER);
const fail=(status,message)=>{throw Object.assign(new Error(message),{status})};
export async function store(path,p,b,rest){
 const allow=enabled(p);
 const base='wo_shop_orders?player_id=eq.'+p.id+'&mode=eq.'+mode;
 if(path==='/shop'){
  const history=allow?await rest(base+'&select=id,sku,rub,coins,created_at,paid_at&order=id.desc&limit=30'):[];
  return {mode:allow?mode:'off',products,history,credit:p.season.credit||0,premium:p.season.premium===true};
 }
 if(!allow)fail(503,'Store disabled');
 if(!p.save)fail(409,'Sync first');
 const item=products.find(x=>x.sku===b.sku);
 if(!item||item.rub!==b.rub||b.mode!==mode||item.coins!==b.coins)fail(409,'Refresh catalog');
 if(item.sku==='premium'&&p.season.premium)fail(409,'Already purchased');
 // Reuse an unfinished invoice, including after a cancelled browser session.
 const pending=base+'&sku=eq.'+item.sku+'&paid_at=is.null&limit=1';
 let [row]=await rest(pending);
 if(!row){
  [row]=await rest('wo_shop_orders',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({
   player_id:p.id,mode,sku:item.sku,rub:item.rub,coins:item.coins,nonce:randomBytes(16).toString('hex')
  })})
 }
 if(row.rub!==item.rub||row.coins!==item.coins||row.paid_at)fail(409,'Pending invoice differs');
 const inv=String(row.id),amount=row.rub+'.00';
 const signature=digest([login,amount,inv,pass1,'Shp_wo='+row.nonce].join(':'));
 const q=new URLSearchParams({MerchantLogin:login,OutSum:amount,InvId:inv,
  Description:'Word Odyssey — '+item.title,SignatureValue:signature,Shp_wo:row.nonce,Culture:'ru',Encoding:'utf-8'});
 if(test)q.set('IsTest','1');
 return {id:row.id,url:'https://auth.robokassa.ru/Merchant/Index.aspx?'+q};
}
export async function result(raw,rest){
 if(!active)fail(503,'Disabled');
 const form=new URLSearchParams(raw),values=new Map();
 for(const [name,v] of form){
  const k=name.toLowerCase();
  if(values.has(k)||k.startsWith('shp_')&&name!=='Shp_wo')fail(400,'Invalid fields');
  values.set(k,v);
 }
 const out=values.get('outsum')||'',inv=values.get('invid')||'',sig=values.get('signaturevalue')||'',tag=values.get('shp_wo')||'';
 if(!/^[1-9][0-9]{0,5}(?:\.0{1,6})?$/.test(out)||!/^[1-9][0-9]{0,9}$/.test(inv)||Number(inv)>2147483647||
  !/^[a-f0-9]{32}$/.test(tag)||!/^[a-f0-9]{64}$/i.test(sig))fail(400,'Invalid fields');
 const expected=digest([out,inv,pass2,'Shp_wo='+tag].join(':'));
 if(!timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(sig,'hex')))fail(403,'Invalid signature');
 const ok=await rest('rpc/wo_shop_settle',{method:'POST',body:JSON.stringify({invoice:Number(inv),amount_rub:Number(out),shop_mode:mode,tag})});
 if(ok!==true)fail(409,'Invoice mismatch');
 return 'OK'+inv;
}
