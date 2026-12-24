'use strict';
const history=require('./gulf-history-once');
const ROOT='growthControl:gulfInstagram20261223', KEY='growthDispatch:gulfHistory20261223:instagram';
const USER='make.alabama.home', SHA=history.ASSETS.v[1], PAGE='110122064839150';
const DIGIT=x=>typeof x==='string'&&/^\d{1,32}$/.test(x);
const isApproval=(a,t)=>a?.state==='approved'&&a.scope==='only-gulf-shores-instagram-reel'&&a.sha===SHA&&/^Sentinel_[a-z0-9]{20,40}$/i.test(a.confirmation||'')&&Date.parse(a.approvedAt)<=t&&t<Date.parse(a.expiresAt)&&Date.parse(a.expiresAt)-Date.parse(a.approvedAt)<=7200000;
const permalink=s=>{try{const u=new URL(s);return u.protocol==='https:'&&['www.instagram.com','instagram.com'].includes(u.hostname)&&!u.port&&!u.username&&!u.password&&/^\/(?:reel|reels|p)\/[a-zA-Z0-9_-]+\/?$/.test(u.pathname)?u.origin+u.pathname:null;}catch{return null;}};
function install(d){
 const get=d.getSetting,set=d.setSetting,net=d.fetch||fetch,env=d.env||process.env,now=d.now||Date.now;
 let active=false;
 const cap=history.CAP.replace(' #SandInMyBoots','').replace(' #BeachVolleyball','');
 const normalize=x=>String(x||'').replace(/\s+/g,' ').trim();
 const sameCaption=x=>[cap,history.CAP].some(y=>normalize(x)===normalize(y));
 async function allowed(){return isApproval(await get(ROOT),now())&&!await d.siteIsPrivate();}
 async function request(url,opts,phase){
  const r=await net(url,{signal:AbortSignal.timeout(25000),redirect:'error',...opts});let j;try{j=await r.json();}catch{}
  if(!r.ok||!j||j.error){const err=Error('provider');err.phase=phase;err.http=r.status;err.providerCode=Number.isSafeInteger(j?.error?.code)?j.error.code:null;throw err;}return j;
 }
 function meta(t,path,params={},method='GET',phase='verify'){
  const u=new URL('https://graph.facebook.com/v24.0/'+path),headers={Authorization:'Bearer '+t};
  if(method==='GET'){u.search=new URLSearchParams(params);return request(u.href,{headers},phase);}
  return request(u.href,{method,headers,body:new URLSearchParams(params)},phase);
 }
 async function account(){
  let id=env.BC_INSTAGRAM_ACCOUNT_ID,t=env.META_INSTAGRAM_ACCESS_TOKEN||env.BC_INSTAGRAM_ACCESS_TOKEN;
  if(!t){
   if(env.META_PAGE_ID!==PAGE||!env.META_PAGE_ACCESS_TOKEN)return null;
   t=env.META_PAGE_ACCESS_TOKEN;const m=await meta(t,PAGE,{fields:'id,instagram_business_account{id,username}'});
   if(m.id!==PAGE||m.instagram_business_account?.username?.toLowerCase()!==USER)return null;
   if(id&&id!==m.instagram_business_account.id)return null;id=m.instagram_business_account.id;
  }
  if(!DIGIT(id))return null;const a=await meta(t,id,{fields:'id,username'});
  return a.id===id&&a.username?.toLowerCase()===USER?{id,t}:null;
 }
 async function verified(a,id){
  const x=await meta(a.t,id,{fields:'id,caption,media_type,media_product_type,permalink,username'});
  const url=permalink(x.permalink);
  return x.id===id&&x.username?.toLowerCase()===USER&&(x.media_type==='VIDEO'||x.media_product_type==='REELS')&&sameCaption(x.caption)&&url?{state:'published',id,permalink:url}:null;
 }
 async function preexisting(a){
  const q=await meta(a.t,a.id+'/media',{fields:'id,caption,media_type,media_product_type,permalink,username',limit:'25'},'GET','check-recent');
  if(!Array.isArray(q.data))throw Error('incomplete recent posts');
  const hits=q.data.filter(x=>sameCaption(x.caption));
  if(hits.length!==1)return hits.length?{state:'needsReview'}:null;
  return await verified(a,hits[0].id)||{state:'needsReview',id:hits[0].id};
 }
 async function run(){
  if(active)return;active=true;
  let saved=null,wrote=false;
  const save=async value=>{const v={...value,at:new Date(now()).toISOString()};if(!await set(KEY,v))throw Error('persist');saved=v;};
  try{
   if(!await allowed())return;
   const prior=await get(KEY);
   if(prior&&(!['processing','accepted','finalizing','needsReview'].includes(prior.state)||(!prior.container&&!prior.id)))return;
   const a=await account();if(!a){if(!prior)await save({state:'held-account'});return;}
   if(prior){
    if(DIGIT(prior.id)){const proof=await verified(a,prior.id);if(proof)await save({...prior,...proof});return;}
    if(!DIGIT(prior.container))return;
    const s=await meta(a.t,prior.container,{fields:'id,status_code'},'GET','processing');if(s.id!==prior.container)return;
    if(s.status_code==='PUBLISHED'){const p=await preexisting(a);if(p)await save({...prior,...p});return;}
    if(prior.state!=='processing')return;
    if(['ERROR','EXPIRED'].includes(s.status_code)){await save({...prior,state:'provider-error',phase:'processing'});return;}
    if(s.status_code!=='FINISHED'||!await allowed()||!await d.growthReserve(KEY+':finish',{container:prior.container}))return;
    saved=prior;wrote=true;await save({...prior,state:'finalizing'});
    const p=await meta(a.t,a.id+'/media_publish',{creation_id:prior.container},'POST','publish');
    if(!DIGIT(p.id))throw Error('unconfirmed publication');
    await save({...prior,state:'accepted',id:p.id});
    const proof=await verified(a,p.id);if(proof)await save({...saved,...proof});return;
   }
   const old=await preexisting(a);if(old){await save(old);return;}
   const bytes=await history.media(get,'v');if(!bytes)return;
   if(!await allowed()||!await d.growthReserve(KEY,{scope:'approved-exact-instagram-only',sha:SHA}))return;
   wrote=true;
   const c=await meta(a.t,a.id+'/media',{media_type:'REELS',upload_type:'resumable',caption:cap,share_to_feed:'true'},'POST','create-container');
   if(!DIGIT(c.id))throw Error('missing container');
   await save({state:'transferring',container:c.id});
   const dst='https://rupload.facebook.com/ig-api-upload/v24.0/'+c.id;
   const r=await request(dst,{method:'POST',headers:{Authorization:'OAuth '+a.t,offset:'0',file_size:String(bytes.length),'Content-Type':'application/octet-stream'},body:bytes,signal:AbortSignal.timeout(90000)},'upload');
   if(r.success!==true)throw Error('upload not confirmed');
   await save({state:'processing',container:c.id});
  }catch(e){if(wrote||!await get(KEY))await save({...saved,state:'needsReview',phase:e.phase||'not-confirmed',...(Number.isSafeInteger(e.http)&&{http:e.http}),...(Number.isSafeInteger(e.providerCode)&&{providerCode:e.providerCode})}).catch(()=>{});}
  finally{active=false;}
 }
 return {run};
}
module.exports={install,isApproval,permalink,ROOT,KEY};
