'use strict';
const p=require('./social-property');
const reach=require('./growth-intelligence'), relocation=require('./growth-relocation');
const ROUTE='/api/internal/community-video',FORMAT='cinematic-property-v2',PHOTO_COUNT=10,MUSIC=require('./property-music.json');
function trackFor(day,history){const recent=history.filter(x=>x.musicId).slice(-MUSIC.length+1).map(x=>x.musicId);const offset=Math.floor(Date.parse(day+'T00:00:00Z')/86400000)%MUSIC.length;return Array.from({length:MUSIC.length},(_,i)=>MUSIC[(offset+i)%MUSIC.length]).find(t=>!recent.includes(t.id));}
function install(d){
 const {app,getSetting,setSetting,growthReserve,growthDay,siteIsPrivate,accuracy,storage,bucket,fetchCandidates,fetchExact}=d;
 const verifyWorker=d.verifyWorker||require('./community-worker-auth').verifier();
 const enabled=async()=> (await getSetting('growthControl:communityVideoEnabled'))?.enabled===true;
 const auth=async req=>await enabled()&&await verifyWorker(req.headers.authorization);
 const key=day=>'growthControl:propertyVideo:'+day, historyKey='growthControl:propertyVideoHistory';
 const tikKey=day=>'growthDispatch:distribution:tiktok:'+day;
 const tikEnabled=async()=> (await getSetting('growthControl:distributionEnabled'))?.tiktok===true;
 async function approved(r){const a=await getSetting('growthControl:instagramApprovedListings');return Array.isArray(a)&&a.some(v=>v?.rights==='brokerage-owned-approved'&&v.key===r.key&&v.office===r.office)}
 const id=(day,r,photos)=>'property-'+p.hash(JSON.stringify([day,p.fingerprint(r),photos.map(x=>x.sha)])).slice(0,24);
 const noStore=res=>res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 let building;
 async function privateBucket(){if(!storage)return false;const r=await storage.getBucket(bucket);return !r.error&&r.data?.public===false}
 function valid(j){return j?.format===FORMAT&&j.day===growthDay()&&j.url===p.link(j.listing,j.purpose==='tiktok-only'?'tiktok':'youtube',j.day,'jimmythies',j.market||null)&&Array.isArray(j.photos)&&j.photos.length===PHOTO_COUNT&&j.photos.every(x=>p.photoURL(x.url)&&/^[a-f0-9]{64}$/.test(x.sha)&&j.listing.urls.includes(x.url))&&new Set(j.photos.map(x=>x.sha)).size===PHOTO_COUNT&&MUSIC.some(t=>JSON.stringify(t)===JSON.stringify(j.music))&&j.id===id(j.day,j.listing,j.photos)}
 async function unchanged(j){const r=await fetchExact(j.listing.key);return !!r&&p.fingerprint(r)===p.fingerprint(j.listing)}
 async function prepare(day,tikOnly=false){
  if(!await privateBucket())return null;
  const channel=tikOnly?'tiktok':'youtube',market=await relocation.plan(day,channel,getSetting,setSetting);
  const scheduled=reach.preferredTopic(day,['luxury','family','construction','waterfront','buyer','incentives','land'][new Date(day+'T12:00:00Z').getUTCDay()]);
  const history=await getSetting(historyKey)||[];let pool;
  if(tikOnly){const a=await getSetting('growthControl:instagramApprovedListings');pool=[];for(const v of (Array.isArray(a)?a:[]).slice(0,24)){if(v?.rights!=='brokerage-owned-approved')continue;const r=await fetchExact(v.key);if(r&&r.key===v.key&&r.office===v.office)pool.push(r)}}else pool=await fetchCandidates(scheduled);
  const recent=Array.isArray(history)?history:[],seen=recent.map(x=>x.key),usedHashes=new Set(recent.flatMap(x=>x.photoHashes||[])),music=trackFor(day,recent);if(!music)return null;
  for(let attempt=0;attempt<5;attempt++){
   if(day!==growthDay()||!await enabled()||await siteIsPrivate()||(tikOnly&&(!await tikEnabled()||await getSetting(tikKey(day)))))return null;
   const listing=p.choose(pool,day,scheduled,seen);if(!listing)break;seen.push(listing.key);
   let photos;try{photos=(await p.selectVideoPhotos(listing,PHOTO_COUNT,day,usedHashes,d.fetchPhotoNet||fetch)).map(({url,sha})=>({url,sha}));}catch{continue}
   if(!await unchanged({listing})||(tikOnly&&!await approved(listing)))continue;
   const job={format:FORMAT,id:id(day,listing,photos),day,listing,photos,music,market,url:p.link(listing,channel,day,'jimmythies',market),tags:relocation.captionTags(reach.tags(listing,channel,day),market,['instagram','tiktok'].includes(channel)?5:8),state:'ready',...(tikOnly?{purpose:'tiktok-only'}:{})};
   if(!await setSetting(key(day),job))throw Error('Job storage unavailable');return job;
  }
  await setSetting('growthControl:propertyVideoHealth',{day,state:'hold-no-verified-property'});return null;
 }
 function start(day,tikOnly){if(!building)building=prepare(day,tikOnly).catch(async()=>{await setSetting('growthControl:propertyVideoHealth',{day,state:'hold-source-or-storage'});return null}).finally(()=>building=null);return building}
 function publicJob(j){const {urls,...listing}=j.listing;return {state:j.state==='ready'?'ready':'already-staged',format:FORMAT,id:j.id,day:j.day,url:j.url,listing,photos:j.photos,music:j.music,...(j.purpose?{purpose:j.purpose}:{})}}
 app.get(ROUTE,async(req,res)=>{
  noStore(res);if(!await auth(req))return res.status(403).json({state:'disabled'});
  try{if(await siteIsPrivate())return res.status(409).json({state:'private-site'});
   const day=growthDay(),tikOnly=!!await getSetting('growthDispatch:youtube:daily:'+day);
   if(tikOnly&&(!await tikEnabled()||await getSetting(tikKey(day))))return res.json({state:'already-attempted'});
   const job=await getSetting(key(day));if(valid(job)){if(tikOnly&&job.state==='ready'&&job.purpose!=='tiktok-only')return res.json({state:'hold-existing-unstaged-property'});return res.json(publicJob(job))}
   if(!building){const health=await getSetting('growthControl:propertyVideoHealth');if(health?.day===day)return res.json({state:health.state});start(day,tikOnly)}return res.json({state:'preparing'});
  }catch{return res.status(503).json({state:'unavailable'})}
 });
 const allowed=b=>b.length>=1024&&b.length<=8*1024*1024&&b.toString('ascii',4,8)==='ftyp';
 async function stage(j,b,v){
  if(!valid(j)||j.state!=='ready'||!await privateBucket()||!allowed(b)||v?.sha256!==p.hash(b)||v.format!==FORMAT||v.musicId!==j.music.id||v.musicSha!==j.music.sha||v.motion!=='cinematic-push-pull-full-pan'||v.qrVerified!==true||v.factsChecked!==true||v.width!==720||v.height!==1280||v.photos!==PHOTO_COUNT||v.url!==j.url||v.day!==j.day||!Number.isFinite(v.duration)||v.duration<48||v.duration>59||JSON.stringify(v.sourceHashes)!==JSON.stringify(j.photos.map(x=>x.sha)))return false;
  if(!await unchanged(j)||(j.purpose==='tiktok-only'&&(!await tikEnabled()||await getSetting(tikKey(j.day))||!await approved(j.listing))))return false;
  // Re-read source bytes to prevent changed media or a stale job from publishing.
  for(const photo of j.photos){const fresh=await p.fetchPhoto(photo.url,d.fetchPhotoNet||fetch);if(fresh.sha!==photo.sha)return false}
  if(!await growthReserve('propertyVideoStage:'+j.id))return false;
  const path='property/'+j.id+'.mp4',sha=p.hash(b),store=storage.from(bucket);
  if(typeof store.list==='function'){
   const existing=await store.list('property',{limit:100});
   if(existing.error||!Array.isArray(existing.data))return false;
   const expired=existing.data.filter(f=>/^property-[a-f0-9]{24}\.mp4$/.test(f.name)&&Number.isFinite(Date.parse(f.created_at))&&Date.parse(f.created_at)<Date.now()-14*86400000);
   if(expired.length){const a=await store.remove(expired.map(f=>'property/'+f.name));if(a.error)return false}
   if(existing.data.length-expired.length>=25)return false;
  }
  const saved=await store.upload(path,b,{contentType:'video/mp4',upsert:false});if(saved.error)return false;
  const history=await getSetting(historyKey)||[];
  if(!await setSetting(historyKey,[...(Array.isArray(history)?history:[]),{key:j.listing.key,day:j.day,musicId:j.music.id,photoHashes:j.photos.map(x=>x.sha)}].slice(-90)))return false;
  return !!await setSetting(key(j.day),{...j,state:'staged',sha,path,proof:v});
 }
 app.post(ROUTE,async(req,res)=>{
  noStore(res);if(!await auth(req))return res.status(403).json({state:'disabled'});
  try{if(await siteIsPrivate())return res.status(409).json({state:'private-site'});
   const j=await getSetting(key(growthDay())),v=req.body;
   if(!j||v?.id!==j.id||typeof v.media!=='string'||v.media.length>11*1024*1024||!/^([A-Za-z0-9+/]+)={0,2}$/.test(v.media))return res.status(400).json({state:'invalid'});
   if(j.purpose!=='tiktok-only'&&await getSetting('growthDispatch:youtube:daily:'+j.day))return res.status(409).json({state:'held-youtube-already-attempted'});
   if(!await stage(j,Buffer.from(v.media,'base64'),v.proof))return res.status(409).json({state:'held'});
   if(j.purpose==='tiktok-only'){await distribution.sweep(true).catch(()=>{});const t=await getSetting(tikKey(j.day));return res.json({state:'staged-for-tiktok',tiktokState:t?.state||'waiting-worker'});}
   const result=await d.publish();await distribution.sweep(true).catch(()=>{});return res.json({state:result?.state||'held',id:result?.id||null,privacy:result?.privacy||null});
  }catch{return res.status(503).json({state:'unconfirmed'})}
 });
 async function media(j){
  if(!await enabled()||await siteIsPrivate()||!valid(j)||j.state!=='staged'||j.path!=='property/'+j.id+'.mp4'||!await privateBucket()||!await unchanged(j))return null;
  const r=await storage.from(bucket).download(j.path);if(r.error||!r.data)return null;
  const b=Buffer.from(await r.data.arrayBuffer());return allowed(b)&&p.hash(b)===j.sha?b:null;
 }
 function metadata(j){const r=j.listing;return {title:(relocation.title(j.market,r)||p.title(r,j.day)).slice(0,100),description:(j.market?relocation.hook(j.market)+'\n':'')+'Explore this current '+r.city+' property and its full photo gallery: '+j.url+'\n'+r.address+' · $'+r.price.toLocaleString('en-US')+' · '+r.beds+' beds · '+r.baths+' baths · '+r.sqft.toLocaleString('en-US')+' sq ft.\nJimmy Thies | Avani & Co Real Estate Southern Sands | 251-229-3216\nListing courtesy: '+[r.agent,r.office].filter(Boolean).join(' · ')+' | Baldwin REALTORS® MLS. Listing photos credited to their brokerage/MLS; rights remain with their owners.\nMusic: '+j.music.title+' — '+j.music.artist+' (Mixkit Stock Music Free License). '+j.music.license+'\n'+accuracy+'\n\n'+(j.tags||reach.tags(r,'youtube',j.day,null)).join(' '),privacy:'public',madeForKids:false,synthetic:true,approved:true,mime:'video/mp4',spotlightId:j.id,generatedDay:j.day,rightsEvidence:'Broker-authorized public listing media for BamaCoast social marketing with listing brokerage and MLS attribution. Exact public photos checked, no private content.',factsChecked:true}}
 async function autoCandidate(){const j=await getSetting(key(growthDay())),b=j?.purpose==='tiktok-only'?null:await media(j);return b?{...metadata(j),media:b.toString('base64')}:null}
 async function verify(v){const j=await getSetting(key(growthDay())),b=j?.purpose==='tiktok-only'?null:await media(j);if(!b||v.spotlightId!==j.id||p.hash(Buffer.from(v.media,'base64'))!==j.sha)return false;const expected=metadata(j);return Object.keys(expected).every(k=>expected[k]===v[k])}
 const distribution=require('./growth-distribution').install(d);
 const distributionTimer=setInterval(()=>distribution.sweep().catch(()=>{}),30*60000);distributionTimer.unref();
 const distributionStart=setTimeout(()=>distribution.sweep().catch(()=>{}),90000);distributionStart.unref();
 return {autoCandidate,verify};
}
module.exports={install,FORMAT,PHOTO_COUNT,trackFor};

