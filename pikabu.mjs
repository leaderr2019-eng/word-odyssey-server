import {createHmac,timingSafeEqual} from 'node:crypto';
const products=new Map([['premium',0],['coins500',500],['coins1200',1200],['coins3000',3000],['coins7000',7000]]);
function fail(status){throw Object.assign(Error('Pikabu payment unavailable'),{status})}
function verify(token,key){
 if(typeof token!=='string'||token.length>16384||!/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+\.[-_A-Za-z0-9]{43}$/.test(token))fail(403);
 const [header,data,sig]=token.split('.');
 const mac=createHmac('sha256',key).update(header+'.'+data).digest('base64url');
 if(mac.length!==sig.length||!timingSafeEqual(Buffer.from(mac),Buffer.from(sig)))fail(403);
 try{
  const decode=s=>JSON.parse(Buffer.from(s,'base64url').toString('utf8'));
  const h=decode(header),d=decode(data);
  if(h.alg!=='HS256'||h.typ!=='JWT'||!d||typeof d!=='object')fail(403);
  return d
 }catch{fail(403)}
}
const valid=v=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f]/.test(v);
export async function pikabu(path,p,b,rest){
 const key=process.env.PIKABU_SECRET;
 if(!key||!process.env.SUPABASE_URL||process.env.WO_PIKABU_ENABLED!=='YES')fail(503);
 const user=verify(b?.player,key);
 if(!valid(user.id)||user.isAuthorized!==true||'purchaseId' in user)fail(403);
 const args={wo_id:p.id,pk_id:user.id,receipt_id:null,item:null};
 if(path==='/pikabu/claim'){
  const r=verify(b.purchase,key);
  if(r.isTestPurchase!==false||r.playerId!==user.id||!valid(r.purchaseId)||
     !products.has(r.productId)||r.isConsumable!==(r.productId!=='premium')||
     r.developerPayload!=='wo1:'+p.id||r.purchaseId!==b.purchaseId||r.productId!==b.productId)fail(403);
  args.receipt_id=r.purchaseId;args.item=r.productId;
 }
 const result=await rest('rpc/wo_pikabu',{method:'POST',body:JSON.stringify(args)});
 if(result?.success!==true)fail(409);
 return result
}

// Authentication is independent of the payment switch. No credentials in saves.
export function signedPlayer(jwt){
 const secret=process.env.PIKABU_SECRET;
 if(!secret||!process.env.SUPABASE_URL)fail(503);
 const u=verify(jwt,secret);
 if(!valid(u.id)||u.isAuthorized!==true||'purchaseId' in u||'productId' in u)fail(403);
 return u.id
}
export function identify(rest,pk_id,act='lookup',wo_id=null,details={}){
 const params={pk_id,act,wo_id,display_name:null,portrait:null,credential_hash:null,initial_save:null,...details};
 return rest('rpc/wo_pk_identity',{method:'POST',body:JSON.stringify(params)})
}
