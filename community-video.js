'use strict';
const crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const ROUTE='/api/internal/community-video';
const cities=['gulf shores','orange beach','fairhope','daphne','foley','spanish fort','fort morgan'];
const licenseOk=v=>['CC BY 4.0','CC BY 3.0','CC0'].includes(v.license);
const clean=v=>String(v||'').replace(/[<>\r\n]/g,' ').trim();
function install(d){
 const {app,getSetting,setSetting,growthReserve,growthDay,siteIsPrivate,accuracy,storage,bucket,photos}=d;
 const settings=d.env||process.env;
 const enabled=()=>settings.BC_COMMUNITY_VIDEO_AUTO==='enabled'&&/^[a-f0-9]{64}$/i.test(settings.BC_COMMUNITY_VIDEO_WORKER_TOKEN||'');
 const auth=req=>{const token=settings.BC_COMMUNITY_VIDEO_WORKER_TOKEN||'',a=String(req.headers.authorization||'');return enabled()&&/^Bearer [a-f0-9]{64}$/i.test(a)&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from('Bearer '+token));};
 const key=day=>'growthControl:communityVideo:'+day;
 const link=day=>'https://bamacoast.com/discover?utm_source=youtube&utm_medium=organic_social&utm_campaign=community_'+day;
 const id=(day,items)=>'community-'+hash(JSON.stringify([day,items.map(x=>x.sha)])).slice(0,24);
 let building=null;
 async function privateBucket(){if(!storage)return false;const r=await storage.getBucket(bucket);return !r.error&&r.data?.public===false;}
 async function validJob(j){
  if(!j||j.day!==growthDay()||j.url!==link(j.day)||!Array.isArray(j.photos)||j.photos.length<4||j.photos.length>8||j.id!==id(j.day,j.photos))return false;
  const seen=new Set();for(const v of j.photos){if(!photos.meta(v)||!licenseOk(v)||!cities.includes(v.city)||!v.title.toLowerCase().includes(v.city)||seen.has(v.sha))return false;seen.add(v.sha);}
  return true;
 }
 async function prepare(day){
  const current=await getSetting(key(day));if(await validJob(current))return current;
  if(!await privateBucket())return null;
  const past=await getSetting('growthControl:communityVideoHistory')||[];
  const history=Array.isArray(past)?past.slice(-500):[];
  const out=[],seen=async k=>!!await getSetting('communityVideoPhoto:'+k);
  const offset=Number(day.slice(-2))%cities.length;
  for(let i=0;i<cities.length&&out.length<6;i++){
   if(day!==growthDay()||!enabled()||await siteIsPrivate())return null;
   const city=cities[(i+offset)%cities.length];
   const p=await photos.discover({topic:'local',city,history:[...history,...out],seen,localVideo:true});
   if(!p)continue;
   const {bytes,...safe}=p;out.push({...safe,city});
  }
  if(out.length<4){await setSetting('growthControl:communityVideoHealth',{day,state:'hold-insufficient-licensed-local-photos',count:out.length});return null;}
  const job={id:id(day,out),day,url:link(day),photos:out,state:'ready',at:new Date().toISOString()};
  if(!await setSetting(key(day),job))throw Error('Job storage failed');
  return job;
 }
 function start(day){if(!building)building=prepare(day).catch(async()=>{await setSetting('growthControl:communityVideoHealth',{day,state:'hold-source-or-storage'});return null;}).finally(()=>building=null);return building;}
 const noStore=res=>res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 function publicJob(j){return {state:j.state==='ready'?'ready':'already-staged',id:j.id,day:j.day,url:j.url,photos:j.photos.map(v=>({title:v.title,city:v.city,author:v.author,license:v.license,licenseUrl:v.licenseUrl,sourceUrl:v.sourceUrl,downloadUrl:v.downloadUrl,sha:v.sha}))};}
 app.get(ROUTE,async(req,res)=>{
  noStore(res);if(!auth(req))return res.status(403).json({state:'disabled'});
  try{if(await siteIsPrivate())return res.status(409).json({state:'private-site'});
   const day=growthDay();if(await getSetting('growthDispatch:youtube:daily:'+day))return res.json({state:'already-attempted'});
   const job=await getSetting(key(day));if(await validJob(job))return res.json(publicJob(job));
   if(!building){const health=await getSetting('growthControl:communityVideoHealth');if(health?.day===day)return res.json({state:health.state,count:health.count||0});start(day);}
   return res.json({state:'preparing'});
  }catch{return res.status(503).json({state:'unavailable'});}
 });
 const allowedVideo=b=>b.length>=1024&&b.length<=8*1024*1024&&b.toString('ascii',4,8)==='ftyp';
 async function stage(job,b,proof){
  if(!await validJob(job)||job.state!=='ready'||!await privateBucket()||!allowedVideo(b)||proof?.sha256!==hash(b)||proof?.voiceModel!=='kokoro:am_fenrir'||proof?.state!=='publication-candidate'||proof?.rightsVerified!==true||proof?.qrVerified!==true||proof?.duration<25||proof?.duration>45||!Number.isFinite(proof?.duration)||proof?.photos!==job.photos.length||proof?.url!==job.url||proof?.day!==job.day)return false;
  // Revalidate exact source bytes before allowing a candidate; never replace a photo.
  for(const p of job.photos){const fresh=await photos.retrieve(p);if(hash(fresh.bytes)!==p.sha)return false;}
  if(!await growthReserve('communityVideoStage:'+job.id))return false;
  for(const p of job.photos)for(const k of ['page:'+p.pageId,'sha:'+p.sha])if(!await growthReserve('communityVideoPhoto:'+k,{day:job.day}))return false;
  const path='community/'+job.id+'.mp4',sha=hash(b);
  const saved=await storage.from(bucket).upload(path,b,{contentType:'video/mp4',upsert:false});if(saved.error)return false;
  const history=await getSetting('growthControl:communityVideoHistory')||[];
  if(!await setSetting('growthControl:communityVideoHistory',[...(Array.isArray(history)?history:[]),...job.photos.map(p=>({pageId:p.pageId,fingerprint:p.fingerprint}))].slice(-500)))return false;
  return !!await setSetting(key(job.day),{...job,state:'staged',sha,path,proof,stagedAt:new Date().toISOString()});
 }
 app.post(ROUTE,async(req,res)=>{
  noStore(res);if(!auth(req))return res.status(403).json({state:'disabled'});
  try{if(await siteIsPrivate())return res.status(409).json({state:'private-site'});
   const j=await getSetting(key(growthDay())),v=req.body;
   if(!j||v?.id!==j.id||typeof v.media!=='string'||v.media.length>11*1024*1024||!/^([A-Za-z0-9+/]+)={0,2}$/.test(v.media))return res.status(400).json({state:'invalid'});
   if(!await stage(j,Buffer.from(v.media,'base64'),v.proof))return res.status(409).json({state:'held'});
   // Publishing is server-side only, with an atomic daily dispatch claim.
   const result=await d.publish();return res.json({state:result?.state||'held',id:result?.id||null,privacy:result?.privacy||null});
  }catch{return res.status(503).json({state:'unconfirmed'});}
 });
 async function media(j){
  if(!enabled()||await siteIsPrivate()||!await validJob(j)||j.state!=='staged'||j.path!=='community/'+j.id+'.mp4'||!await privateBucket())return null;
  const r=await storage.from(bucket).download(j.path);if(r.error||!r.data)return null;
  const b=Buffer.from(await r.data.arrayBuffer());return allowedVideo(b)&&hash(b)===j.sha?b:null;
 }
 function metadata(j){
  const title="Could Alabama's Gulf Coast be your next home?";
  const desc="Discover the communities along Alabama's Gulf Coast. Explore current homes, compare areas, and ask for personalized guidance. Find the website link on our channel profile or scan the QR code in the video.\n"+j.url+"\nJimmy Thies | Qualifying Broker | Avani & Co Real Estate Southern Sands | 251-229-3216\n"+accuracy+"\nCommunity photography (not listing photography); cropped/resized for this video:\n"+j.photos.map(p=>clean(p.title)+' — '+clean(p.author)+' · '+p.license+' · '+p.licenseUrl+' · '+p.sourceUrl).join('\n');
  return {title,description:desc,privacy:'public',madeForKids:false,synthetic:true,approved:true,mime:'video/mp4',spotlightId:j.id,generatedDay:j.day,rightsEvidence:'Wikimedia Commons exact-source CC BY/CC0 photograph licenses; source manifest and render proof stored.'};
 }
 async function autoCandidate(){const j=await getSetting(key(growthDay())),b=await media(j);return b?{...metadata(j),media:b.toString('base64')}:null;}
 async function verify(v){const j=await getSetting(key(growthDay())),b=await media(j);if(!b||v.spotlightId!==j.id||v.generatedDay!==j.day||hash(Buffer.from(v.media,'base64'))!==j.sha)return false;const expected=metadata(j);return Object.keys(expected).every(k=>v[k]===expected[k]);}
 return {autoCandidate,verify};
}
module.exports={install};
