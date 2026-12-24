'use strict';
// Internal, hard-bound one-off owner-approved asset. No HTTP routes, no credential exposure, no new daily scheduling.
const crypto=require('node:crypto'), fb=require('./facebook-reel-once'), exact=require('./facebook-two-approved');
const SHA=fb.SHA,SIZE=fb.SIZE,LISTING='c4a810dfda0bb772e7b3694fdb9e4e3f',OFFICE='Avani & Co RE Southern Sands';
const CONTROL='growthControl:manualVideo:'+SHA,RECEIPT='growthDispatch:manualVideo:'+SHA;
const TITLE='Waterfront Gulf Shores Condo | Sandpiper Lane Unit 209 | BamaCoast #Shorts';
const CHUNKS=16,BS=524288;
function chunk(i){return CONTROL+':chunk:'+String(i).padStart(2,'0')}
const terminal=new Set(['published','provider-error','held','held-preflight','held-facts-or-rights','held-page','held-media','needsReview','already-attempted','already-attempted-or-unavailable','held-or-failed']);
function validApproval(a,now){return a?.state==='approved'&&a.sha===SHA&&a.bytes===SIZE&&a.listingKey===LISTING&&a.sourceMessage==='Sentinel_a71e297f17d88191b590eb10aaded50e'&&Array.isArray(a.channels)&&a.channels.join(',')==='facebook,youtube'&&Number.isFinite(Date.parse(a.approvedAt))&&Number.isFinite(Date.parse(a.expiresAt))&&Date.parse(a.approvedAt)<=now&&Date.parse(a.expiresAt)>now&&Date.parse(a.expiresAt)-Date.parse(a.approvedAt)<=7200000;}
const mediaHash=b=>crypto.createHash('sha256').update(b).digest('hex');
function install(d){
 const {getSetting,setSetting,delSetting,growthReserve,siteIsPrivate,fetchExact,facebook,youtube}=d, now=d.now||Date.now;
 let active=false;
 const iso=()=>new Date(now()).toISOString();
 async function facts(){if(await siteIsPrivate())return false;const a=await getSetting('growthControl:instagramApprovedListings');if(!Array.isArray(a)||!a.some(x=>x?.key===LISTING&&x.office===OFFICE&&x.rights==='brokerage-owned-approved'))return false;let r=await fetchExact(LISTING);return !!r&&r.key===LISTING&&r.office===OFFICE&&r.price===500000&&r.beds===3&&r.baths===2&&r.sqft===1248&&Array.isArray(r.urls)&&r.urls.length===44;}
 async function load(){let b=[];for(let i=0;i<CHUNKS;i++){const v=await getSetting(chunk(i));if(typeof v!=='string'||! /^[A-Za-z0-9+/]+={0,2}$/.test(v))return null;const part=Buffer.from(v,'base64');if(part.length!==Math.min(BS,SIZE-i*BS))return null;b.push(part);}const bytes=Buffer.concat(b);return bytes.length===SIZE&&bytes.toString('ascii',4,8)==='ftyp'&&mediaHash(bytes)===SHA?bytes:null;}
 async function cleanup(){let ok=true;for(let i=0;i<CHUNKS;i++)if(!await delSetting(chunk(i)))ok=false;return ok;}
 async function refresh(receipt){let changed=false;for(const ch of ['facebook','youtube']){const old=receipt[ch];if(!old?.id||terminal.has(old.state))continue;try{const n=ch==='facebook'?await facebook.status():await youtube.approvedManualStatus(old.id);if(n?.id===old.id&&n.state!==old.state){receipt[ch]={...old,...n};changed=true}}catch{}}
  if(changed)await setSetting(RECEIPT,{...receipt,checkedAt:iso()});return receipt;}
 async function run(){if(active)return;active=true;try{
  const receipt=await getSetting(RECEIPT);if(receipt){if(receipt.facebook&&receipt.youtube&&(!terminal.has(receipt.facebook.state)||!terminal.has(receipt.youtube.state))&&now()-Date.parse(receipt.at)<7200000)await refresh(receipt);return;}
  const a=await getSetting(CONTROL);if(!validApproval(a,now())){if(a?.state==='approved'&&Date.parse(a.expiresAt)<=now())await cleanup();return;}
  const bytes=await load();if(!bytes)return; // no provider requests if partial/corrupt
  if(!await growthReserve(RECEIPT,{mediaSha:SHA,listingKey:LISTING,approval:a.sourceMessage}))return;
  const result={state:'attempted',assetSha:SHA,listingKey:LISTING,at:iso(),facebook:{state:'held'},youtube:{state:'held'},cleanup:false};
  try{
   if(!await facts()){result.facebook={state:'held-facts-or-rights'};result.youtube={state:'held-facts-or-rights'};return;}
   // Never retry either channel if response is uncertain. Independent calls, no other social channels.
   try{result.facebook=await facebook.publish(bytes)}catch{result.facebook={state:'needsReview'}}
   await setSetting(RECEIPT,result);
   // A direct broker-approved upload may already have used exactly this hash while the queue was prepared.
   const prior=await getSetting('growthDispatch:youtube:'+SHA);
   if(prior){result.youtube=/^[a-zA-Z0-9_-]{11}$/.test(prior.id||'')?{state:prior.state==='accepted'&&prior.privacy==='public'?'accepted':'needsReview',id:prior.id,privacy:prior.privacy||'unknown'}:{state:'needsReview'};return;}
   if(!await facts()){result.youtube={state:'held-facts-or-rights'};return;}
   try{result.youtube=await youtube.approvedManualUpload({title:TITLE,description:fb.CAPTION,privacy:'public',madeForKids:false,synthetic:true,approved:true,mime:'video/mp4',media:bytes.toString('base64')})}catch{result.youtube={state:'needsReview'}}
  }finally{result.cleanup=await cleanup();await setSetting(RECEIPT,result);await setSetting(CONTROL,{state:'consumed',sha:SHA,at:iso(),cleanup:result.cleanup});}
 }finally{active=false;}}
 const pair=exact.install(d), foley=require("./foley-local-photo-once").install(d), relocate=require("./approved-relocation-tag-edit").install(d);
 const gulf=require('./gulf-history-once').install(d), gulfInstagram=require('./gulf-instagram-once').install(d);
 const mobileJobs=require('./mobile-jobs-schedule').install(d);
 return {run:async()=>{await Promise.all([run(),mobileJobs.run().catch(()=>{}),gulf.run().catch(()=>{}),gulfInstagram.run().catch(()=>{}),pair.run(),foley.run().catch(()=>{}),relocate.run().catch(()=>{})]);}};
}
module.exports={install,CONTROL,RECEIPT,SHA,SIZE,validApproval,chunk};

