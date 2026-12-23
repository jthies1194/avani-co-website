'use strict';
// Exact broker-approved Foley comparison. Never publishes immediately.
// Meta Page Video Reels reference: /docs/graph-api/reference/page/video_reels/
const {createHash}=require('node:crypto');
const PAGE='110122064839150',API='https://graph.facebook.com/v27.0/';
const SHA='fed5a8dc357afa4734bf18c62f9055ce63f436957e358d48427525a42b9c36e9',SIZE=12064272,PART=524288;
const WHEN='2026-12-24T00:00:00.000Z', TARGET=Date.parse(WHEN);
const MAX_APPROVAL_AGE=3600000, MIN_LEAD=30*60000, SOURCE_HASH='9b528442c044c28f371216aab892313686c8acb99e657b62d2458e08d13b2169';
const JOB='growthControl:facebookSchedule:'+SHA, RECEIPT='growthDispatch:facebookSchedule:'+SHA;
const LISTINGS=Object.freeze([['409465',304037],['393694',316610],['400188',367200]].map(Object.freeze));
const CAPTION_HASH='d797dbb8302f1c7bc4d22a15f02d8bebaff5932a0d872ddbcab0d24d18d5c99a';
const digest=s=>createHash('sha256').update(s).digest('hex');
const digits = x => typeof x==='string' && /^\d{1,32}$/.test(x);
const postId = x => typeof x==='string' && /^\d{1,32}(?:_\d{1,32})?$/.test(x);
const chunk = i => JOB+':chunk:'+String(i).padStart(2,'0');
const count = Math.ceil(SIZE/PART);
function valid(a,t){
 const at=Date.parse(a?.approvedAt),until=Date.parse(a?.expiresAt);
 return a?.state==='approved' && a.sha===SHA && a.bytes===SIZE && a.page===PAGE &&
 a.channel==='facebook' && typeof a.sourceMessage==='string' && a.sourceMessage.length<=120 && digest(a.sourceMessage)===SOURCE_HASH && typeof a.caption==='string' && a.caption.length<=2200 && digest(a.caption)===CAPTION_HASH && a.scheduleAt===WHEN && a.rightsVerified===true &&
 Number.isFinite(at) && Number.isFinite(until) && at<=t && t<until &&
 until-at<=MAX_APPROVAL_AGE && TARGET-t>=MIN_LEAD;
}
function approvedUpload(u,id){
 if(!digits(id)||typeof u!=='string')return false;
 return new RegExp('^https://rupload\\.facebook\\.com/video-upload/(?:v[1-9][0-9]{0,2}\\.[0-9]/)?'+id+'$').test(u);
}
function seconds(x){
 if(typeof x==='number' || (typeof x==='string'&&/^\d{10}$/.test(x))) return Number(x);
 if(typeof x==='string')return Date.parse(x)/1000;
 return NaN;
}
function install(d){
 const {getSetting,setSetting,delSetting,growthReserve,siteIsPrivate,fetchFacts}=d;
 const cfg=d.config||(()=>({page:process.env.META_PAGE_ID,token:process.env.META_PAGE_ACCESS_TOKEN}));
 const net=d.fetch||global.fetch,now=d.now||Date.now,TARGET_SEC=TARGET/1000;
 let running=false;
 async function json(url,opts={}){
  const r=await net(url,{redirect:'error',signal:AbortSignal.timeout(20000),...opts});
  const obj=await r.json();if(!r.ok||!obj||typeof obj!=='object'||obj.error)throw Error('provider-unconfirmed');return obj;
 }
 function graph(c,path,data={},post=false){
  const u=new URL(API+path), p=new URLSearchParams(data); if(!post)u.search=p;
  return json(u.href,{headers:{Authorization:'Bearer '+c.token},...(post?{method:'POST',body:p}:{})});
 }
 async function enabled(){return !await siteIsPrivate()&&(await getSetting('growthControl:settings'))?.facebook!==false;}
 async function exactFacts(){
  const current=await fetchFacts(LISTINGS.map(([id])=>id));
  return Array.isArray(current) && current.length===LISTINGS.length && LISTINGS.every(([id,price])=>
   current.filter(x=>x.id===id&&x.price===price&&x.status==='Active'&&String(x.city||'').trim().toLowerCase()==='foley').length===1);
 }
 async function media(){
  const parts=[];
  for(let i=0;i<count;i++){
   const v=await getSetting(chunk(i)), expected=Math.min(PART,SIZE-i*PART);
   if(typeof v?.base64!=='string'||v.base64.length!==4*Math.ceil(expected/3)||!/^[-+a-zA-Z0-9/=]+$/.test(v.base64))return null;
   const buf=Buffer.from(v.base64,'base64');if(buf.length!==expected||buf.toString('base64')!==v.base64)return null;parts.push(buf);
  }
  const data=Buffer.concat(parts);
  return data.length===SIZE&&data.toString('ascii',4,8)==='ftyp'&&createHash('sha256').update(data).digest('hex')===SHA?data:null;
 }
 async function save(r){return (await setSetting(RECEIPT,r))===true;}
 async function verify(c,r){
  if(!postId(r.postId))return null;
  const j=await graph(c,r.postId,{fields:'id,from,is_published,scheduled_publish_time,permalink_url'});
  if(j.id!==r.postId||!(j.from?.id===PAGE||(!j.from&&j.id.startsWith(PAGE+'_'))))return null;
  if(j.is_published===true&&now()<TARGET)return {state:'needsReview',reason:'published-before-requested-time'};
  if(seconds(j.scheduled_publish_time)!==TARGET_SEC)return null;
  if(j.is_published===false)return {state:'scheduled',verifiedAt:new Date(now()).toISOString()};
  if(j.is_published===true){
   const url=typeof j.permalink_url==='string'&&/^https:\/\/(?:www\.)?facebook\.com\//i.test(j.permalink_url)?j.permalink_url:null;
   return {state:'published',permalink:url,verifiedAt:new Date(now()).toISOString()};
  }
  return null;
 }
 async function runOnce(){
  if(now()>TARGET+86400000)return;
  const old=await getSetting(RECEIPT);
  if(old){
   // Accepted is not proof of a date. Read-only checks can recover late receipts.
   if(!['accepted','scheduled'].includes(old.state)||now()>TARGET+86400000)return;
   const c=cfg(); if(c?.page!==PAGE||!c.token)return;
   try{const found=await verify(c,old);if(found&&found.state!==old.state)await save({...old,...found});}catch{}
   return;
  }
  if(now()>TARGET-MIN_LEAD)return;
  const a=await getSetting(JOB); if(!valid(a,now())||!await enabled())return;
  const c=cfg();if(c?.page!==PAGE||typeof c.token!=='string'||!c.token)return;
  if(!await exactFacts())return;
  const bytes=await media();if(!bytes)return;
  const me=await graph(c,'me',{fields:'id'});if(me.id!==PAGE)return;
  if(!valid(await getSetting(JOB),now())||!await enabled())return;
  let r={state:'needsReview',page:PAGE,sha:SHA,scheduledFor:WHEN,phase:'start',id:null,postId:null,at:new Date(now()).toISOString()};
  if(!await growthReserve(RECEIPT,{...r,state:'claimed'}))return;
  try{
   const s=await graph(c,PAGE+'/video_reels',{upload_phase:'start'},true);
   if(!digits(s.video_id)||!approvedUpload(s.upload_url,s.video_id))return;
   r={...r,id:s.video_id,phase:'upload'};
   if(!await save({...r,state:'claimed'}))return;
   if(!valid(await getSetting(JOB),now())||!await enabled())return;
   const up=await json(s.upload_url,{method:'POST',headers:{Authorization:'OAuth '+c.token,offset:'0',file_size:String(bytes.length),'Content-Type':'application/octet-stream','Content-Length':String(bytes.length)},body:bytes,signal:AbortSignal.timeout(90000)});
   if(up.success!==true)return;
   r={...r,phase:'schedule'};
   if(!await save({...r,state:'claimed'}))return;
   const current=await getSetting(JOB);
   if(!valid(current,now())||!await enabled()||!await exactFacts()){r.state='held';return;}
   const done=await graph(c,PAGE+'/video_reels',{
    upload_phase:'finish',video_id:r.id,video_state:'SCHEDULED',
    scheduled_publish_time:String(TARGET_SEC),description:current.caption
   },true);
   if(done.success!==true)return;
   r={...r,state:'accepted',postId:postId(done.post_id)?done.post_id:null};
   if(!await save(r))return;
   try{const proof=await verify(c,r);if(proof)r={...r,...proof};}catch{}
  }catch{}finally{
   // A claim can never be reset here; do not repeat unknown-effect POSTs.
   const recorded=await save(r).catch(()=>false);
   if(recorded)for(let i=0;i<count;i++)await Promise.resolve(delSetting(chunk(i))).catch(()=>{});
  }
 }
 async function run(){
  if(running)return;running=true;try{await runOnce();}finally{running=false;}
 }
 return {run};
}
// The separately approved text-only job shares this existing worker tick, not Foley's state.
function installWithColorado(d){
 const foley=install(d),colorado=require('./facebook-colorado-text').install(d);
 return {...foley,run:async()=>{const [result]=await Promise.all([foley.run(),colorado.run().catch(()=>{})]);return result;}};
}
module.exports={install:installWithColorado,valid,approvedUpload,seconds,JOB,RECEIPT,SHA,SIZE,PAGE,WHEN,LISTINGS,SOURCE_HASH,CAPTION_HASH,PART,chunk};
