'use strict';
const crypto=require('node:crypto');
const PERIOD=14*86400000,MAX=20;
const keyValid=k=>typeof k==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(k);
const hash=s=>crypto.createHash('sha256').update(String(s)).digest('hex');
const email=s=>String(s||'').trim().toLowerCase();
const accountHash=(id,e)=>hash(id+':'+email(e));
const detailKey=id=>'growthControl:clientViewShare:'+hash(id);
const signalKey=id=>'growthControl:clientActivity:'+hash(id);
const intakeKey=id=>'growthControl:clientRegistration:'+hash(id);
function validPhone(value){const s=String(value||'').trim(),digits=s.replace(/\D/g,'');return /^\+?[0-9() .-]+$/.test(s)&&digits.length>=10&&digits.length<=15;}
const HISTORY_NOTICE='signed-in-property-history-v1';
function intake(body){const phone=String(body?.phone||'').trim(),choice=body?.callback==='yes'?'yes':body?.callback==='no'?'no':'unanswered',notice=body?.historyNotice===HISTORY_NOTICE?HISTORY_NOTICE:null;return validPhone(phone)?{phone,choice,share:notice!==null||body?.shareViewed===true,...(notice?{historyNotice:notice}:{})}:null;}
function views(rec,now){
 if(!rec?.enabled||!Array.isArray(rec.views))return [];
 const seen=new Set();return rec.views.filter(v=>keyValid(v?.key)&&Number.isFinite(v.at)&&v.at>=now-PERIOD&&v.at<=now)
 .sort((a,b)=>b.at-a.at).filter(v=>{if(seen.has(v.key))return false;seen.add(v.key);return true;}).slice(0,MAX).map(v=>({key:v.key,at:v.at}));
}
function signalDTO(rec,expected,now){
 if(rec?.accountHash!==expected)return {recentViewCount:0,lastViewAt:null,lastActivity:null};
 const recent=Object.values(rec.views||{}).map(x=>Number(x?.at)).filter(x=>Number.isFinite(x)&&x>=now-PERIOD&&x<=now).sort((a,b)=>b-a);
 return {recentViewCount:Math.min(MAX,recent.length),lastViewAt:recent[0]||null,lastActivity:Number(rec.lastAt)>=now-PERIOD&&Number(rec.lastAt)<=now?Number(rec.lastAt):null};
}
function make({read,cas,insert,account,contact,resolve,accounts,readMany,leadRows,now=Date.now}){
 async function update(k,build){
  for(let i=0;i<3;i++){const old=await read(k),next=build(old);if(next===null)return old;if(old?await cas(k,old,next):await insert(k,next))return next;}
  throw Error('Activity preferences changed. Please retry.');
 }
 async function preference(id,e,enabled,signupNotice){
  const h=accountHash(id,e),k=detailKey(id);
  if(typeof enabled!=='boolean'){const r=await read(k);return {enabled:r?.accountHash===h&&r.enabled===true};}
  const r=await update(k,old=>({accountHash:h,enabled,consentAt:enabled?(old?.enabled&&old.accountHash===h?old.consentAt:now()):null,views:enabled&&old?.accountHash===h?views(old,now()):[],...(old?.accountHash===h&&old?.noticeVersion===HISTORY_NOTICE?{noticeVersion:old.noticeVersion}:signupNotice===HISTORY_NOTICE&&!old?{noticeVersion:HISTORY_NOTICE}:{})}));
  return {enabled:r.enabled};
 }
 async function recordView(id,e,key){
  if(!keyValid(key))return false;const h=accountHash(id,e),k=detailKey(id);
  let saved=false;
  await update(k,old=>{
   if(old?.accountHash!==h||old.enabled!==true)return null;
   const t=now(),existing=views(old,t),prior=existing.find(v=>v.key===key);
   if(prior&&t-prior.at<300000)return null;
   saved=true;return {...old,views:[{key,at:t},...existing.filter(v=>v.key!==key)].slice(0,MAX)};
  });return saved;
 }
 async function expire(k,old){if(!k.startsWith('growthControl:clientViewShare:')||!old)return false;const clean=views(old,now());if(JSON.stringify(old.views||[])===JSON.stringify(clean))return false;return cas(k,old,{...old,views:clean});}
 async function snapshot(sess,id){
  if(sess?.role!=='broker')return {status:403};
  const row=await contact(sess,id);if(!row)return {status:404};
  const l=row.value,clientId=l.clientId;
  if(typeof clientId!=='string'||!/^client_[0-9]{6,30}$/.test(clientId)||l.relationship?.mergeInto)return {status:200,linked:false};
  const c=await account(clientId);if(!c||!email(c.email)||email(c.email)!==email(l.email))return {status:200,linked:false};
  const h=accountHash(clientId,c.email);
  const [sig,details,registration]=await Promise.all([read(signalKey(clientId)),read(detailKey(clientId)),read(intakeKey(clientId))]);
  const shared=details?.accountHash===h&&details.enabled===true,t=now(),recent=shared?views(details,t):[];
  const favorites=[...new Set((Array.isArray(c.favorites)?c.favorites:[]).filter(keyValid))].slice(0,MAX);
  const searches=(Array.isArray(c.saved_searches)?c.saved_searches:[]).slice(-20).reverse().map(s=>({label:String(s?.label||'Saved search').slice(0,160),city:String(s?.city||'').slice(0,100),beds:Number(s?.beds)>0?Number(s.beds):null,maxPrice:Number(s?.price)>0?Number(s.price):null,minPrice:Number(s?.priceMin)>0?Number(s.priceMin):null,savedAt:typeof s?.savedAt==='string'&&Number.isFinite(Date.parse(s.savedAt))?s.savedAt:null}));
  const keys=[...new Set([...recent.map(v=>v.key),...favorites])].slice(0,MAX*2);const inventory=keys.length?await resolve(keys):{listings:{},lookupState:'not-needed'};
  // Verify contact still matches after inventory read; an explicit account linkage only.
  const again=await contact(sess,id);if(!again||again.value.clientId!==clientId||email(again.value.email)!==email(c.email)||again.value.relationship?.mergeInto)return {status:404};
  const final=await read(detailKey(clientId)),stillShared=final?.accountHash===h&&final.enabled===true&&shared&&final.consentAt===details.consentAt;
  const current=stillShared?views(final,now()).filter(v=>recent.some(r=>r.key===v.key)):[];
  const safeKeys=new Set([...current.map(v=>v.key),...favorites]),listings=Object.fromEntries(Object.entries(inventory.listings||{}).filter(([k])=>safeKeys.has(k)));
  return {status:200,linked:true,shared:stillShared,views:current,favorites,searches,listings,lookupState:inventory.lookupState,createdAt:c.created_at||null,lastLogin:c.last_login||null,...signalDTO(sig,h,t),phoneProvided:registration?.accountHash===h&&validPhone(registration.phone)?registration.phone:null};
 }
 // Feed uses existing detailed sharing only. No hashed activity signal,
 // new tracking, inferred email links or client history after opt-out.
 async function recentShared(sess,days=1){
  if(sess?.role!=='broker')return {status:403};
  const cutoff=now()-Math.max(1,Math.min(14,Number(days)||1))*86400000;
  const linked=rows=>{
   const groups=new Map();
   for(const l of rows||[]){if(!l?.id||l.relationship?.mergeInto||!/^client_[0-9]{6,30}$/.test(l.clientId||'')||!email(l.email))continue;
    const group=groups.get(l.clientId)||[];group.push(l);groups.set(l.clientId,group);}
   return new Map([...groups].filter(([,ls])=>ls.length===1).map(([id,ls])=>[id,ls[0]]));
  };
  const initial=linked(await leadRows(sess)),ids=[...initial.keys()];
  if(!ids.length)return {status:200,events:[],listings:{},limited:false};
  const asMap=rows=>new Map((rows||[]).map(c=>[c.id,c]));
  const accountRows=asMap(await accounts(ids)),details=await readMany(ids.map(detailKey));
  const candidates=[];
  for(const [id,l] of initial){const c=accountRows.get(id),d=details.get(detailKey(id));if(!c||email(c.email)!==email(l.email)||d?.accountHash!==accountHash(id,c.email)||d.enabled!==true)continue;
   for(const v of views(d,now()))if(v.at>=cutoff)candidates.push({leadId:String(l.id),clientId:id,key:v.key,at:v.at,consentAt:d.consentAt});}
  candidates.sort((a,b)=>b.at-a.at);const limited=candidates.length>24,selected=candidates.slice(0,24);
  const keys=[...new Set(selected.map(v=>v.key))],inventory=keys.length?await resolve(keys):{listings:{},lookupState:'not-needed'};
  // Re-check all selected account links and sharing state after the MLS lookup.
  const selectedIds=[...new Set(selected.map(v=>v.clientId))];
  if(!selectedIds.length)return {status:200,events:[],listings:{},limited:false};
  const finalLinks=linked(await leadRows(sess)),finalAccounts=asMap(await accounts(selectedIds)),finalDetails=await readMany(selectedIds.map(detailKey));
  const events=selected.filter(v=>{const l=finalLinks.get(v.clientId),c=finalAccounts.get(v.clientId),d=finalDetails.get(detailKey(v.clientId));
    return l&&String(l.id)===v.leadId&&c&&email(l.email)===email(c.email)&&d?.accountHash===accountHash(v.clientId,c.email)&&d.enabled===true&&d.consentAt===v.consentAt&&views(d,now()).some(x=>x.key===v.key&&x.at===v.at);
  }).map(({leadId,key,at})=>({leadId,key,at}));
  const safe=new Set(events.map(v=>v.key)),listings=Object.fromEntries(Object.entries(inventory.listings||{}).filter(([k])=>safe.has(k)));
  return {status:200,events,listings,limited,lookupState:inventory.lookupState};
 }
 return {preference,recordView,snapshot,expire,recentShared};
}
module.exports={make,intake,validPhone,views,signalDTO,accountHash,detailKey,signalKey,intakeKey,keyValid};
