'use strict';
const crypto=require('node:crypto');
const ORIGIN='https://bamacoast.com', STORE='growthControl:spotlightQueue';
const DAY=86400000;
const sources=[
 {id:'north-hills-at-fairhope',title:'North Hills at Fairhope',kind:'community',path:'/discover/north-hills-at-fairhope',source:'https://www.northhillsatfairhope.com/builders'},
 {id:'gulf-shores',title:'Gulf Shores community spotlight',kind:'community',path:'/homes/gulf-shores'},
 {id:'orange-beach',title:'Orange Beach community spotlight',kind:'community',path:'/homes/orange-beach'},
 {id:'fairhope',title:'Fairhope community spotlight',kind:'community',path:'/homes/fairhope'},
 {id:'foley',title:'Foley community spotlight',kind:'community',path:'/homes/foley'},
 {id:'daphne',title:'Daphne community spotlight',kind:'community',path:'/homes/daphne'},
 {id:'spanish-fort',title:'Spanish Fort community spotlight',kind:'community',path:'/homes/spanish-fort'},
 {id:'tower',title:'Tower Homes',kind:'builder',path:'/discover/custom-builders',source:'https://www.towerhomes.com/new-homes-available/baldwin-county/'},
 {id:'maronda',title:'Maronda Homes',kind:'builder',path:'/discover/custom-builders',source:'https://www.marondahomes.com/al/foley/foley-pointe-36535.html'},
 {id:'dsld',title:'DSLD Homes',kind:'builder',path:'/discover/custom-builders',source:'https://www.dsldhomes.com/communities/alabama/foley'},
 {id:'adams',title:'Adams Homes',kind:'builder',path:'/discover/custom-builders',source:'https://www.adamshomes.com/communities/alabama/baldwin-county'},
 {id:'crocker',title:'Crocker Homes',kind:'builder',path:'/discover/custom-builders',source:'https://crocker-homes.com/services/'},
 {id:'farmstead',title:'Farmstead Built',kind:'builder',path:'/discover/custom-builders',source:'https://www.farmsteadbuilt.com/about-2/'},
 {id:'frostholm',title:'Frostholm Construction',kind:'builder',path:'/discover/custom-builders',source:'https://www.frostholmconstruction.com/about'}
];
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const clean=x=>String(x||'').slice(0,250);

 // Normalize real Baldwin IDX records, never documents/video or private fields.
function normalizeBaldwin(r,identity){
 if(!r||r.StandardStatus!=='Active'||r.PropertyType!=='Residential'||r.InternetEntireListingDisplayYN===false||r.InternetAddressDisplayYN===false||r.IDXParticipationYN===false)return null;
 const key=String(r.ListingKey||''),subtype=String(r.PropertySubType||'').trim();
 const status=String(r.BALDWIN_ConstructionStatus||'').trim();
 const condition=Array.isArray(r.PropertyCondition)?r.PropertyCondition.join(' '):String(r.PropertyCondition||'');
 const uncertain=/under construction|to be built|est(?:imated)?\.?\s*completion|proposed construction|rendering|pre.?construction/i.test([r.PublicRemarks,condition,status].join(' '))||
  ((r.NewConstructionYN===true||/new construction/i.test(condition+' '+status))&&!/^(complete|completed|new construction complete|new construction completed)$/i.test(status));
 const photos=[...new Set((Array.isArray(r.Media)?r.Media:[]).filter(m=>m&&typeof m==='object'&&String(m.MediaCategory).toLowerCase()==='photo'&&/^image\/(jpeg|jpg|png|webp)$/i.test(String(m.MimeType||''))).map(m=>m.MediaURL||m.MediaUrl).filter(u=>typeof u==='string'&&/^https:\/\/[^/]+\/[^?#]+\.(jpe?g|png|webp)(?:[?#]|$)/i.test(u)))].sort();
 const full=r.BathroomsFull, half=r.BathroomsHalf;
 const baths=full!=null&&half!=null&&Number.isInteger(Number(full))&&Number.isInteger(Number(half))&&Number(full)>=0&&Number(half)>=0?Number(full)+.5*Number(half):null;
 const address=String(r.UnparsedAddress||'').trim(), office=String(r.ListOfficeName||'').trim();
 return {key,identity,status:r.StandardStatus,house:/^(residential detached|single family(?: residence)?|single family residential)$/i.test(subtype),addressVisible:true,constructionUncertain:uncertain,price:Number(r.ListPrice),beds:Number(r.BedroomsTotal)||0,baths,sqft:Number(r.LivingArea)||0,address,city:String(r.City||''),credit:office?'Listed by: '+office:'',photoCount:photos.length,photoFingerprint:hash(photos),photoDigests:photos.map(hash),modified:String(r.ModificationTimestamp||'')};
}

function eligible(r){
 return !!(r&&r.key&&/^[a-zA-Z0-9_-]{1,64}$/.test(r.key)&&r.identity&&r.status==='Active'&&r.price>0&&r.beds>0&&r.baths>0&&r.sqft>0&&r.credit&&r.address&&r.photoCount>=8&&typeof r.photoFingerprint==='string'&&r.photoFingerprint.length>=16&&r.house===true&&r.addressVisible===true&&r.constructionUncertain!==true);
}
const fingerprint=r=>hash([r.key,r.identity,r.status,r.price,r.beds,r.baths,r.sqft,r.address,r.credit,r.photoCount,r.photoFingerprint,r.modified]);
function plan(day,history,rows,permitted=null){
 const dow=new Date(day+'T12:00:00Z').getUTCDay();
 const kind=['community','home','builder','home','community','builder','home'][dow];
 const cutoff=(days)=>Date.parse(day+'T00:00:00Z')-days*DAY;
 const used=(id,days)=>history.some(h=>h.identity===id&&Date.parse(h.day+'T00:00:00Z')>=cutoff(days));
 let c;
 if(kind==='home'){
  const pool=rows.filter(eligible).filter(r=>!used(r.identity,60));
  // Alternate between striking, high-price homes and more accessible price points.
  const luxury=dow===6;
  pool.sort((a,b)=>Number((luxury?b.price>=1e6:b.price<1e6))-Number((luxury?a.price>=1e6:a.price<1e6))||b.photoCount-a.photoCount||a.key.localeCompare(b.key));
  for(const r of pool){const candidate={id:r.key,identity:r.identity,title:'Home spotlight · '+clean(r.city||'Baldwin County'),kind:'home',path:'/listing/'+r.key,listing:r,fingerprint:fingerprint(r)};if(!permitted||permitted(candidate)){c=candidate;break;}}
 }
 if(!c){
  const preferred=kind==='builder'?'builder':'community';
  const choose=type=>sources.filter(x=>x.kind===type&&!used(x.id,30)).map(x=>({...x,identity:x.id})).find(x=>!permitted||permitted(x));
  c=choose(preferred)|| (permitted?choose(preferred==='builder'?'community':'builder'):null);
 }
 if(!c)return null;return {...c,day,queueId:hash([day,c.identity]).slice(0,24),state:'needs-media-and-review',createdAt:new Date().toISOString()};
}
function link(p,channel){
 const u=new URL(p.path,ORIGIN);u.searchParams.set('utm_source',channel);u.searchParams.set('utm_medium','organic_social');u.searchParams.set('utm_campaign','bamacoast_growth_spotlight_'+p.day);return u.href;
}
function describe(p,accuracy,credit){
 const r=p.listing;
 const details=r?'Listing checked: '+r.address+' | '+r.price.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0})+' | '+r.beds+' beds | '+r.baths+' baths | '+r.sqft+' sq ft. '+r.credit:'Explore '+p.title+' and request personalized local guidance. Confirm current availability and details with the official source before any specific claims.';
 const copy=channel=>p.title+'\n'+details+'\nExplore more: '+link(p,channel)+'\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\n'+(r?credit+'\n':'')+accuracy;
 return {id:p.queueId,kind:p.kind,day:p.day,title:p.title,state:p.state,source:p.source||null,listing:r||null,link:link(p,'youtube'),description:copy('youtube'),facebook:copy('facebook'),tiktok:copy('tiktok'),script:'25–45 seconds. Use 8–12 real permitted photos; no construction-site photos. Narrate conversationally using the approved natural voice. Do not say Jimmy’s last name or the brand name aloud. End: Scan the QR code or use the website link on our channel profile. Show BamaCoast.com, contact, property credit, accuracy statement and Equal Housing Opportunity. No auto-publishing.'};
}
function install(d){
 const {app,getSetting,setSetting,growthDay,siteIsPrivate,requireSession,fetchCandidates,fetchExact,accuracy,credit,storage,bucket}=d;
 let running=null;
 const read=async()=>await getSetting(STORE)||{history:[]};
 const mediaKey=id=>'growthControl:spotlightMedia:'+id;
 const mimeOK=x=>['video/mp4','video/webm'].includes(x);
 const byteHash=buf=>crypto.createHash('sha256').update(buf).digest('hex');
 async function privateBucket(){
  if(!storage||!bucket||!/^[a-z0-9-]{3,63}$/.test(bucket))return null;
  let result=await storage.getBucket(bucket);
  // Provision only this new dedicated bucket, never modify any existing bucket.
  if(result.error&&d.autoProvision===true&&bucket==='bamacoast-spotlight-previews'&&typeof storage.listBuckets==='function'){
   const all=await storage.listBuckets();
   if(all.error||!Array.isArray(all.data))return null;
   if(!all.data.some(b=>b.id===bucket)){
    const created=await storage.createBucket(bucket,{public:false,fileSizeLimit:8*1024*1024,allowedMimeTypes:['video/mp4','video/webm']});
    if(created.error)return null;
   }
   result=await storage.getBucket(bucket);
  }
  return !result.error&&result.data?.public===false?storage.from(bucket):null;
 }
 const workerOK=(req)=>{
   const secret=d.workerToken||process.env.BC_SPOTLIGHT_WORKER_TOKEN||'';
   const actual=String(req.headers.authorization||'');
   if(!/^[a-f0-9]{64}$/i.test(secret)||!/^Bearer [a-f0-9]{64}$/i.test(actual))return false;
   return crypto.timingSafeEqual(Buffer.from(actual.slice(7)),Buffer.from(secret));
  };
  const autoEnabled=()=> /^[a-f0-9]{64}$/i.test(d.workerToken||process.env.BC_SPOTLIGHT_WORKER_TOKEN||'')&& (d.autoYouTube??process.env.BC_SPOTLIGHT_AUTO_YOUTUBE)==='enabled'&& (d.autoPolicy??process.env.BC_SPOTLIGHT_AUTO_YOUTUBE_POLICY)==='rights-cleared-v1';
  const workerGrant=(p)=>{
   // One-time explicit rights grants. No IDX permission is inferred. Exact photo URLs,
   // a documented permission record and validity date are required for the worker.
   let grants;try{grants=JSON.parse(d.workerGrants||process.env.BC_SPOTLIGHT_MEDIA_GRANTS||'[]');}catch{return null;}
   if(!Array.isArray(grants))return null;
   const g=grants.find(g=>g&&g.identity===p.identity&&typeof g.evidence==='string'&&g.evidence.length>=12&&g.evidence.length<=500&&g.license==='social-video'&&Date.parse(g.expires)>Date.now()&&g.cameraReady===true);
   if(!g||!Array.isArray(g.photos)||g.photos.length<8||g.photos.length>12||new Set(g.photos).size!==g.photos.length)return null;
   if(g.photos.some(x=>typeof x!=='string'||!/^https:\/\//.test(x)||x.length>2000))return null;
   if(p.listing&&(!Array.isArray(p.listing.photoDigests)||g.photos.some(u=>!p.listing.photoDigests.includes(hash(u)))))return null;
   const source=p.listing?link(p,'youtube'):p.source;
   if(!source)return null;
   return {photos:g.photos,evidence:g.evidence,source,credit:p.listing?.credit||clean(g.credit),expires:g.expires,autoPublic:g.autoPublic===true};
  };
  const originOK=req=>req.headers.origin===ORIGIN&&String(req.headers['content-type']||'').startsWith('application/json');
 const broker=async(req,res)=>{res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});const sess=await requireSession(req,res);if(!sess)return null;if(sess.role!=='broker'){res.sendStatus(403);return null;}return sess;};

 async function sweep(){
  if(running)return running;
  running=(async()=>{if(await siteIsPrivate())return null;const day=growthDay(),old=await read();if(old.current?.day===day)return old.current;
   const dow=new Date(day+'T12:00:00Z').getUTCDay();const rows=[1,3,6].includes(dow)?await fetchCandidates():[];const history=(old.history||[]).filter(h=>Date.parse(h.day+'T00:00:00Z')>=Date.parse(day+'T00:00:00Z')-65*DAY);
   // A configured worker prefers topics with a fresh, exact media grant. If none
   // exist, preserve the manual CRM draft and let the worker explicitly hold.
   const hasWorker=/^[a-f0-9]{64}$/i.test(d.workerToken||process.env.BC_SPOTLIGHT_WORKER_TOKEN||'');
   const allow=c=>!!workerGrant({...c,day})?.credit;
   const p=(hasWorker&&plan(day,history,rows,allow))||plan(day,history,rows);if(!p)return null;
   if(!await setSetting(STORE,{current:p,history:[...history,{identity:p.identity,day}].slice(-90)}))throw Error('Could not store spotlight');
   if(d.autoProvision===true)await privateBucket().catch(()=>null);
   return p;})().finally(()=>running=null);return running;
 }
 async function verify(v){
  const p=(await read()).current;
  if(!p||p.queueId!==v.spotlightId||p.day!==growthDay()||v.generatedDay!==p.day||v.publishAt)return false;
  if(typeof v.rightsEvidence!=='string'||v.rightsEvidence.trim().length<12||v.rightsEvidence.length>500||typeof v.factsChecked!=='boolean'||v.factsChecked!==true)return false;
  if(!v.description.includes(link(p,'youtube')))return false;
  const staged=await getSetting(mediaKey(p.queueId));
  if(staged&&staged.hash!==byteHash(Buffer.from(v.media,'base64')))return false;
  if(p.listing){const r=await fetchExact(p.listing.key);if(!eligible(r)||fingerprint(r)!==p.fingerprint)return false;}
  return true;
 }
 app.get('/api/crm/spotlights',async(req,res)=>{
  res.set('Cache-Control','no-store');const s=await requireSession(req,res);if(!s)return;if(s.role!=='broker')return res.sendStatus(403);
  try{const p=await sweep();res.json({spotlight:p?describe(p,accuracy,credit):null,state:p?'needs-media-and-review':'no-candidate',renderer:'external scheduled preparation; no automatic upload'});}catch{res.status(503).json({error:'Spotlight preparation unavailable. No publication attempted.'});}
 });
 app.get('/api/internal/spotlight-worker',async(req,res)=>{
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  if(!workerOK(req))return res.sendStatus(403);
  try{
   const p=await sweep();if(!p)return res.json({state:'hold-no-candidate'});
   if(await getSetting(mediaKey(p.queueId)))return res.json({state:'already-staged'});
   const g=workerGrant(p);if(!g||!g.credit)return res.json({state:'hold-media-rights'});
   if(p.listing){const current=await fetchExact(p.listing.key);if(!eligible(current)||fingerprint(current)!==p.fingerprint)return res.json({state:'hold-stale-listing'});}
   return res.json({state:'ready-private',spotlight:describe(p,accuracy,credit),media:g,renderMode:autoEnabled()&&p.listing&&g.autoPublic?'publication-candidate':'private-review'});
  }catch{return res.status(503).json({state:'hold-data-error'});}
 });
 app.post('/api/internal/spotlight-worker',async(req,res)=>{
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  if(!workerOK(req))return res.sendStatus(403);
  if(!String(req.headers['content-type']||'').startsWith('application/json'))return res.sendStatus(400);
  try{const p=(await read()).current;const g=p&&workerGrant(p);
  if(!p||!g||!g.credit||p.day!==growthDay()||req.body?.spotlightId!==p.queueId)return res.status(409).json({state:'hold-rights-or-stale'});
  if(p.listing){const current=await fetchExact(p.listing.key);if(!eligible(current)||fingerprint(current)!==p.fingerprint)return res.status(409).json({state:'hold-stale-listing'});}
  const publicCandidate=autoEnabled()&&!!p.listing&&g.autoPublic&&req.body?.renderMode==='publication-candidate';
  if(req.body?.renderMode==='publication-candidate'&&!publicCandidate)return res.status(409).json({state:'hold-public-policy'});
  return await stage(req,res,publicCandidate?hash(g):null);
  }catch{return res.status(503).json({state:'hold-data-error'});}
 });
 app.post('/api/crm/spotlights/preview',async(req,res)=>{
  if(!await broker(req,res))return;if(!originOK(req))return res.sendStatus(400);
  return stage(req,res);
 });
 async function stage(req,res,grantHash=null){
  if(await siteIsPrivate())return res.status(409).json({error:'Website is private.'});
  try{const p=(await read()).current,v=req.body||{};
   if(!p||p.day!==growthDay()||v.spotlightId!==p.queueId||!mimeOK(v.mime)||typeof v.media!=='string'||v.media.length>11*1024*1024||! /^[a-zA-Z0-9+/]+={0,2}$/.test(v.media))return res.status(400).json({error:'Invalid or stale preview.'});
   const b=Buffer.from(v.media,'base64'),valid=v.mime==='video/mp4'?b.toString('ascii',4,8)==='ftyp':b.subarray(0,4).toString('hex')==='1a45dfa3';
   if(!valid||b.length<32||b.length>8*1024*1024)return res.status(400).json({error:'Invalid video or file exceeds 8 MB.'});
   const store=await privateBucket();if(!store)return res.status(503).json({error:'Private spotlight storage has not been configured.'});
   const digest=byteHash(b),path='spotlights/'+p.queueId+'-'+digest.slice(0,16)+(v.mime==='video/mp4'?'.mp4':'.webm');
   const prev=await getSetting(mediaKey(p.queueId));if(prev?.hash===digest)return res.json({ok:true,unchanged:true});
   // Never overwrite or proliferate historical versions: only one stored preview per day.
   if(prev)return res.status(409).json({error:'A preview already exists for this spotlight. Use the stored preview or prepare a new topic.'});
   // No unlimited storage: refuse additional uploads if the dedicated bucket reaches 25 files.
   if(typeof store.list==='function'){
    const listing=await store.list('spotlights',{limit:26});
    if(listing.error||!Array.isArray(listing.data))return res.status(503).json({error:'Preview storage could not be checked.'});
    const expired=bucket==='bamacoast-spotlight-previews'?listing.data.filter(f=>/^[a-f0-9]{24}-[a-f0-9]{16}\.(mp4|webm)$/.test(f.name)&&Number.isFinite(Date.parse(f.created_at))&&Date.parse(f.created_at)<Date.now()-14*DAY):[];
    if(expired.length){const removed=await store.remove(expired.map(f=>'spotlights/'+f.name));if(removed.error)return res.status(503).json({error:'Could not expire temporary previews.'});}
    if(listing.data.length-expired.length>=25)return res.status(409).json({error:'Private preview storage limit reached.'});
   }
   const {error}=await store.upload(path,b,{contentType:v.mime,upsert:false,cacheControl:'0'});if(error)throw Error();
   if(!await setSetting(mediaKey(p.queueId),{path,hash:digest,mime:v.mime,at:new Date().toISOString(),...(grantHash?{autoGrantHash:grantHash}:{} )}))throw Error();
   res.json({ok:true});
  }catch{return res.status(503).json({error:'Private preview could not be stored; no upload to YouTube was attempted.'});}
 }
 app.get('/api/crm/spotlights/preview',async(req,res)=>{
  if(!await broker(req,res))return;
  try{const p=(await read()).current;if(!p||p.day!==growthDay())return res.sendStatus(404);
   const m=await getSetting(mediaKey(p.queueId));if(!m||!mimeOK(m.mime)||!m.path.startsWith('spotlights/'+p.queueId+'-'))return res.sendStatus(404);
   const store=await privateBucket();if(!store)return res.sendStatus(503);
   const {data,error}=await store.download(m.path);if(error||!data)return res.sendStatus(503);
   const b=Buffer.from(await data.arrayBuffer());if(b.length>8*1024*1024||byteHash(b)!==m.hash)return res.sendStatus(503);
   res.type(m.mime).send(b);
  }catch{res.sendStatus(503);}
 });
 // Only an authorized scheduled worker's candidate may be published automatically.
 // All manual and legacy private previews remain private; no public route exists.
 async function autoCandidate(){
   if(!autoEnabled()||await siteIsPrivate())return null;
   const p=(await read()).current;
   if(!p||p.day!==growthDay()||!p.listing)return null;
   const g=workerGrant(p),m=await getSetting(mediaKey(p.queueId));
   if(!g?.autoPublic||!g.credit||!m||m.autoGrantHash!==hash(g)||!mimeOK(m.mime)||!m.path.startsWith('spotlights/'+p.queueId+'-'))return null;
   const current=await fetchExact(p.listing.key);
   if(!eligible(current)||fingerprint(current)!==p.fingerprint)return null;
   const store=await privateBucket();if(!store)return null;
   const {data,error}=await store.download(m.path);if(error||!data)return null;
   const bytes=Buffer.from(await data.arrayBuffer());if(bytes.length>8*1024*1024||byteHash(bytes)!==m.hash)return null;
   const metadata=describe(p,accuracy,credit);
   const v={title:metadata.title,description:metadata.description,spotlightId:p.queueId,generatedDay:p.day,rightsEvidence:g.evidence,factsChecked:true,privacy:'public',madeForKids:false,synthetic:false,approved:true,mime:m.mime,media:bytes.toString('base64')};
   return await verify(v)?v:null;
 }
 const timer=setInterval(()=>sweep().catch(()=>{}),30*60000);timer.unref();const start=setTimeout(()=>sweep().catch(()=>{}),120000);start.unref();
 verify.autoCandidate=autoCandidate; // Internal server function, not an external route.
 return {sweep,verify,autoCandidate};
}
module.exports={install,plan,eligible,fingerprint,link,describe,sources,normalizeBaldwin};
