'use strict';
// First-party broker-only Google integration. Never expose provider tokens.
const crypto=require('node:crypto');
const reach=require('./growth-intelligence');
const ORIGIN='https://bamacoast.com', CALLBACK=ORIGIN+'/api/social/google/callback';
const CHANNEL='UCmZGxVZkAxRDT9AtcKGORxA', SITE='sc-domain:bamacoast.com';
const scopes={search:['https://www.googleapis.com/auth/webmasters.readonly'],youtube:['https://www.googleapis.com/auth/youtube.readonly','https://www.googleapis.com/auth/youtube.upload']};
const keyFor=m=>'growthControl:google:'+m;
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const rand=()=>crypto.randomBytes(32).toString('hex');
const noStore=r=>r.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
function config(e=process.env){
 if(!e.BC_GOOGLE_CLIENT_ID||!e.BC_GOOGLE_CLIENT_SECRET||!/^[a-f0-9]{64}$/i.test(e.BC_GOOGLE_TOKEN_KEY||''))return null;
 return {id:e.BC_GOOGLE_CLIENT_ID,secret:e.BC_GOOGLE_CLIENT_SECRET,key:Buffer.from(e.BC_GOOGLE_TOKEN_KEY,'hex')};
}
function seal(value,c,mode){const iv=crypto.randomBytes(12),ciph=crypto.createCipheriv('aes-256-gcm',c.key,iv);ciph.setAAD(Buffer.from('BamaCoast:google:'+mode));const data=Buffer.concat([ciph.update(JSON.stringify(value)),ciph.final()]);return {iv:iv.toString('base64'),tag:ciph.getAuthTag().toString('base64'),data:data.toString('base64')};}
function unseal(v,c,mode){const dec=crypto.createDecipheriv('aes-256-gcm',c.key,Buffer.from(v.iv,'base64'));dec.setAAD(Buffer.from('BamaCoast:google:'+mode));dec.setAuthTag(Buffer.from(v.tag,'base64'));return JSON.parse(Buffer.concat([dec.update(Buffer.from(v.data,'base64')),dec.final()]).toString());}
function authURL(c,mode,state,verifier){const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');u.search=new URLSearchParams({client_id:c.id,redirect_uri:CALLBACK,response_type:'code',scope:scopes[mode].join(' '),access_type:'offline',prompt:'consent select_account',state,code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',login_hint:'jimmysellsal@gmail.com'});return u.href;}
function dates(now=new Date()){const day=n=>new Date(now.getTime()-n*86400000).toISOString().slice(0,10);return {startDate:day(30+3),endDate:day(4)};}
function validVideo(v,accuracy,check){
 if(!v||typeof v.title!=='string'||!v.title.trim()||[...v.title].length>100||/[<>]/.test(v.title)||typeof v.description!=='string'||Buffer.byteLength(v.description)>5000||/[<>]/.test(v.description)||!v.description.includes(accuracy)||!v.description.includes('https://bamacoast.com/')||!check(v.title+'\n'+v.description)||!['private','public','unlisted'].includes(v.privacy)||typeof v.madeForKids!=='boolean'||v.approved!==true||typeof v.synthetic!=='boolean')return false;
 if(v.publishAt && (v.privacy!=='private'||!Number.isFinite(Date.parse(v.publishAt))||Date.parse(v.publishAt)<Date.now()+15*60000))return false;
 return ['video/mp4','video/webm'].includes(v.mime||'video/mp4')&&typeof v.media==='string'&&v.media.length<11*1024*1024&&/^[a-zA-Z0-9+/]+={0,2}$/.test(v.media);
}
function install(d){
 const {app,requireSession,getSetting,setSetting,growthReserve,growthDay,siteIsPrivate,accuracy,checkTemplate}=d;
 const net=d.fetch||global.fetch, getConfig=d.config||config;
 async function json(url,opts={}){const r=await net(url,{redirect:'error',signal:AbortSignal.timeout(15000),...opts});let p;try{p=await r.json();}catch{}if(!r.ok||!p){const e=new Error('Google API request failed');e.status=r.status;e.invalidGrant=p?.error==='invalid_grant';throw e;}return p;}
 async function token(c,params){return json('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:c.id,client_secret:c.secret,...params})});}
 const bearer=t=>({Authorization:'Bearer '+t});
 async function target(mode,t){
   if(mode==='search'){const p=await json('https://www.googleapis.com/webmasters/v3/sites/'+encodeURIComponent(SITE),{headers:bearer(t)});if(p.siteUrl!==SITE||!['siteOwner','siteFullUser','siteRestrictedUser'].includes(p.permissionLevel))throw Error('Wrong Search Console property');return SITE;}
   const p=await json('https://www.googleapis.com/youtube/v3/channels?part=id&mine=true',{headers:bearer(t)});if(p.items?.length!==1||p.items[0].id!==CHANNEL)throw Error('Wrong YouTube channel');return CHANNEL;
 }
 async function access(mode){const c=getConfig(),r=await getSetting(keyFor(mode));if(!c||!r?.sealed||r.clientHash!==hash(c.id))return null;
  try{const v=unseal(r.sealed,c,mode);const t=await token(c,{grant_type:'refresh_token',refresh_token:v.refresh});if(typeof t.access_token!=='string')throw Error('No access token');await target(mode,t.access_token);return t.access_token;}catch(e){if(e.invalidGrant)await setSetting(keyFor(mode),{state:'reauthorize'});throw e;}
 }
 async function broker(req,res){noStore(res);const s=await requireSession(req,res);if(!s)return null;if(s.role!=='broker'){res.status(403).json({error:'Broker only.'});return null;}return s;}
 const postOK=req=>req.headers.origin===ORIGIN&&String(req.headers['content-type']||'').startsWith('application/json');
 app.post('/api/crm/google/connect',async(req,res)=>{
  const s=await broker(req,res);if(!s)return;
  const mode=req.body?.mode,c=getConfig();if(!postOK(req)||!Object.hasOwn(scopes,mode))return res.status(400).json({error:'Invalid connection request.'});
  if(!c)return res.status(409).json({error:'Google OAuth client is not configured on the host.'});
  if(mode==='youtube'&&req.body?.consent!==true)return res.status(400).json({error:'Review the YouTube terms and privacy notice first.'});
  try{const state=rand(),binding=rand(),verifier=rand();
   if(!await setSetting('growthControl:googleState:'+hash(state),{mode,broker:s.agentId,binding:hash(binding),verifier,expires:Date.now()+600000}))throw Error();
   res.cookie('__Host-bcGoogle',binding,{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:600000});
   res.json({url:authURL(c,mode,state,verifier)});
  }catch{res.status(503).json({error:'Could not start authorization.'});}
 });
 app.get('/api/social/google/callback',async(req,res)=>{
  noStore(res);const done=ok=>{res.clearCookie('__Host-bcGoogle',{httpOnly:true,secure:true,sameSite:'lax',path:'/'});return res.redirect(303,'/?googleConnection='+(ok?'connected':'failed')+'#campaign-center');};
  const c=getConfig(),state=req.query.state,code=req.query.code,binding=(String(req.headers.cookie||'').match(/(?:^|;\s*)__Host-bcGoogle=([a-f0-9]{64})(?:;|$)/)||[])[1];
  if(!c||typeof state!=='string'||!/^[a-f0-9]{64}$/.test(state)||!binding||typeof code!=='string'||!code||code.length>2048||req.query.error)return done(false);
  try{const h=hash(state),r=await getSetting('growthControl:googleState:'+h);if(!r||r.expires<Date.now()||r.binding!==hash(binding)||!r.broker||!Object.hasOwn(scopes,r.mode))return done(false);
   if(!await growthReserve('growthDispatch:googleOAuth:'+h))return done(false);
   const p=await token(c,{grant_type:'authorization_code',code,redirect_uri:CALLBACK,code_verifier:r.verifier});
   if(typeof p.refresh_token!=='string'||typeof p.access_token!=='string'||!scopes[r.mode].every(x=>String(p.scope||'').split(' ').includes(x)))return done(false);
   await target(r.mode,p.access_token);
   if(!await setSetting(keyFor(r.mode),{sealed:seal({refresh:p.refresh_token},c,r.mode),clientHash:hash(c.id),state:'connected',at:new Date().toISOString()}))return done(false);
   return done(true);
  }catch{return done(false);}
 });
 async function report(force=false){
  if(!getConfig())return null;const k='growthControl:googleSearchReport',old=await getSetting(k);
  if(!force&&old?.attemptDay===growthDay())return old;
  const day=growthDay();if(!await getSetting(keyFor('search')))return null;
  try{const t=await access('search');if(!t)return null;const date=dates(),url='https://www.googleapis.com/webmasters/v3/sites/'+encodeURIComponent(SITE)+'/searchAnalytics/query';
   const query=dimensions=>json(url,{method:'POST',headers:{...bearer(t),'Content-Type':'application/json'},body:JSON.stringify({...date,dimensions,rowLimit:20,type:'web',dataState:'final'})});
   const [total,keywords,pages]=await Promise.all([query([]),query(['query']),query(['page'])]);
   const row=x=>({clicks:Number(x?.clicks)||0,impressions:Number(x?.impressions)||0,ctr:Number(x?.ctr)||0,position:Number(x?.position)||0});
   const list=x=>(x.rows||[]).slice(0,20).map(r=>({label:String(r.keys?.[0]||'').slice(0,300),...row(r)}));
   const result={...date,attemptDay:day,at:new Date().toISOString(),total:row(total.rows?.[0]),keywords:list(keywords),pages:list(pages),state:'ok'};
   await setSetting(k,result);return result;
  }catch(e){const result={...old,attemptDay:day,state:e.invalidGrant?'reauthorize':'unavailable'};await setSetting(k,result);return result;}
 }
 app.get('/api/crm/google/status',async(req,res)=>{if(!await broker(req,res))return;try{const c=getConfig(),s={configured:!!c,report:await getSetting('growthControl:googleSearchReport'),lastUpload:await getSetting('growthControl:youtubeLastUpload'),day:growthDay(),accuracy};for(const m of Object.keys(scopes)){const r=await getSetting(keyFor(m));s[m]=!c?'not configured':r?.sealed&&r.clientHash===hash(c.id)?'authorized':r?.state==='reauthorize'?'reauthorize':'not connected';}res.json(s);}catch{res.status(503).json({error:'Google status unavailable.'});}});
 app.post('/api/crm/google/search/refresh',async(req,res)=>{if(!await broker(req,res))return;if(!postOK(req))return res.sendStatus(400);try{const r=await report(true);res.json({report:r});}catch{res.sendStatus(503);}});
 app.post('/api/crm/google/disconnect',async(req,res)=>{
  if(!await broker(req,res))return;if(!postOK(req))return res.sendStatus(400);
  try{const c=getConfig();for(const m of Object.keys(scopes)){const r=await getSetting(keyFor(m));if(c&&r?.sealed){const v=unseal(r.sealed,c,m);const resp=await net('https://oauth2.googleapis.com/revoke',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:v.refresh}),redirect:'error',signal:AbortSignal.timeout(15000)});if(!resp.ok&&resp.status!==400)throw Error();}
   if(!await setSetting(keyFor(m),{state:'disconnected'}))throw Error();}
   if(!await setSetting('growthControl:googleSearchReport',null)||!await setSetting('growthControl:youtubeLastUpload',null))throw Error();res.json({ok:true});
  }catch{res.status(503).json({error:'Could not fully disconnect. Revoke access in your Google account.'});}
 });
 app.post('/api/crm/google/youtube/upload',async(req,res)=>{
  if(!await broker(req,res))return;
  if(!postOK(req))return res.sendStatus(400);
  return upload(req.body,res);
 });
 async function upload(v,res){
  if(!validVideo(v,accuracy,checkTemplate))return res.status(400).json({error:'Review all fields, accuracy disclaimer, rights and video settings. MP4 or WebM up to 8 MB.'});
  if(await siteIsPrivate())return res.status(409).json({error:'Website is private; publishing paused.'});
  if(v.spotlightId){try{if(!d.verifySpotlight||!await d.verifySpotlight(v))return res.status(409).json({error:'Spotlight facts, date, destination or rights check failed. Rebuild or review the latest draft. Managed spotlight publishing must be immediate.'});}catch{return res.status(503).json({error:'Spotlight recheck unavailable; upload held.'});}}else if(d.verifySpotlight&&v.generatedDay)return res.status(409).json({error:'Daily video requires a current checked spotlight. Manually selected independent videos remain available.'});
  const media=Buffer.from(v.media,'base64'),mime=v.mime||'video/mp4',isVideo=mime==='video/mp4'?media.toString('ascii',4,8)==='ftyp':media.subarray(0,4).toString('hex')==='1a45dfa3';
  if(media.length>8*1024*1024||media.length<32||!isVideo)return res.status(400).json({error:'Select an MP4 or WebM video up to 8 MB.'});
  if(v.generatedDay&&v.generatedDay!==growthDay())return res.status(409).json({error:'This draft is out of date. Prepare today’s draft again.'});
  const id=v.generatedDay?'daily:'+v.generatedDay:hash(media);let claimed=false;
  try{const t=await access('youtube');if(!t)return res.status(409).json({error:'Connect the verified YouTube channel first.'});
   if(!await growthReserve('growthDispatch:youtube:'+id))return res.status(409).json({error:'This video was already attempted. Check YouTube Studio before retrying.'});claimed=true;
   const meta={snippet:{title:v.title,description:v.description,categoryId:'27'},status:{privacyStatus:v.privacy,selfDeclaredMadeForKids:v.madeForKids,containsSyntheticMedia:v.synthetic,...(v.publishAt?{publishAt:new Date(v.publishAt).toISOString()}:{})}};
   const init=await net('https://youtube.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet%2Cstatus&notifySubscribers=false',{method:'POST',headers:{...bearer(t),'Content-Type':'application/json','X-Upload-Content-Type':mime,'X-Upload-Content-Length':String(media.length)},body:JSON.stringify(meta),signal:AbortSignal.timeout(15000),redirect:'error'});
   const loc=new URL(init.headers.get('location')||'https://invalid.invalid');if(!init.ok||loc.protocol!=='https:'||!['youtube.googleapis.com','www.googleapis.com'].includes(loc.hostname)||loc.username||loc.password||loc.port||!loc.pathname.startsWith('/upload/youtube/'))throw Error();
   const p=await json(loc.href,{method:'PUT',headers:{...bearer(t),'Content-Type':mime,'Content-Length':String(media.length)},body:media,signal:AbortSignal.timeout(90000)});
   if(!/^[a-zA-Z0-9_-]{11}$/.test(p.id||'')||p.snippet?.channelId!==CHANNEL)throw Error();
   const value={state:v.privacy==='public'&&p.status?.privacyStatus!=='public'?'needsReview':'accepted',day:growthDay(),id:p.id,privacy:p.status?.privacyStatus||'unknown',publishAt:p.status?.publishAt||null,at:new Date().toISOString(),...(v.spotlightId?{spotlightId:v.spotlightId,rightsEvidence:v.rightsEvidence,factsChecked:true,mediaHash:hash(media)}:{})};
   await setSetting('growthControl:youtubeLastUpload',value);await setSetting('growthDispatch:youtube:'+id,value);res.json(value);
  }catch{if(claimed){await setSetting('growthControl:youtubeLastUpload',{state:'needsReview',day:growthDay(),at:new Date().toISOString()});await setSetting('growthDispatch:youtube:'+id,{state:'needsReview'});}res.status(503).json({error:'Upload not confirmed. Check YouTube Studio; automatic retry is disabled.'});}
 }
 let autoRunning;
 async function autoPublish(){
  if(autoRunning)return autoRunning;
  autoRunning=(async()=>{
   const candidate=d.autoCandidate||d.verifySpotlight?.autoCandidate;
   if(typeof candidate!=='function'||await siteIsPrivate())return {state:'disabled'};
   if(await getSetting('growthDispatch:youtube:daily:'+growthDay()))return {state:'already-attempted'};
   const v=await candidate();if(!v||v.privacy!=='public'||v.generatedDay!==growthDay()||!v.spotlightId)return {state:'hold'};
   let result={state:'hold'},status=200;
   const r={status(n){status=n;return this},json(body){result=status===200?body:{state:'held-or-failed',status};return this}};
   await upload(v,r);return result;
  })().finally(()=>autoRunning=null);
  return autoRunning;
 }
 const autoTimer=setInterval(()=>autoPublish().catch(()=>{}),30*60000);autoTimer.unref();
 const autoStart=setTimeout(()=>autoPublish().catch(()=>{}),300000);autoStart.unref();
 const timer=setInterval(()=>report().catch(()=>{}),30*60000);timer.unref();const start=setTimeout(()=>report().catch(()=>{}),240000);start.unref();
 let reachRunning=false;
 async function reachSweep(){if(reachRunning||await siteIsPrivate())return;reachRunning=true;try{await reach.collect({getSetting,setSetting,access,net,day:growthDay(),channel:CHANNEL,relocationAnalytics:d.relocationAnalytics});}finally{reachRunning=false;}}
 const reachTimer=setInterval(()=>reachSweep().catch(()=>{}),30*60000);reachTimer.unref();
 const reachStart=setTimeout(()=>reachSweep().catch(()=>{}),45000);reachStart.unref();
 // Internal-only exact owner-approved Sandpiper release helper. No new HTTP route.
 const MANUAL_SHA='0b302e86d621b719e0389e033ba46c04937c1a4ed7b71d5abfe9c46464854f32';
 async function approvedManualUpload(v){
  if(!v||v.spotlightId||v.generatedDay||v.privacy!=='public'||v.synthetic!==true||typeof v.media!=='string'||hash(Buffer.from(v.media,'base64'))!==MANUAL_SHA)return {state:'held-media'};
  let result={state:'held'},status=200;const r={status(n){status=n;return this},json(body){result=status===200?body:{state:'held-or-failed',status};return this}};
  await upload(v,r);return result;
 }
 async function approvedStatus(id,assetSha){
  if(!/^[a-zA-Z0-9_-]{11}$/.test(id||''))return {state:'needsReview'};
  const receipt=await getSetting('growthDispatch:youtube:'+assetSha);if(receipt?.id!==id)return {state:'needsReview'};
  try{const t=await access('youtube');if(!t)return {state:'accepted',id};const u=new URL('https://www.googleapis.com/youtube/v3/videos');u.search=new URLSearchParams({part:'snippet,status,processingDetails',id});const p=await json(u.href,{headers:bearer(t)});const item=p.items?.[0];if(item?.id!==id||item.snippet?.channelId!==CHANNEL)return {state:'needsReview',id};
   const st=item.status||{},proc=item.processingDetails?.processingStatus;const failed=['failed','rejected','deleted'].includes(st.uploadStatus)||['failed','terminated'].includes(proc);
   return {state:failed?'provider-error':st.privacyStatus==='public'&&st.uploadStatus==='processed'&&(!proc||proc==='succeeded')?'published':'accepted',id,privacy:st.privacyStatus||'unknown',permalink:'https://www.youtube.com/watch?v='+id};
  }catch{return {state:'accepted',id};}
 }
 const gulf=require('./gulf-history-once'), gulfSha=gulf.ASSETS.v[1];
 const approvedManualStatus=id=>approvedStatus(id,MANUAL_SHA);
 const approvedGulfStatus=id=>approvedStatus(id,gulfSha);
 async function approvedGulfUpload(v){
  if(!v||v.spotlightId||v.generatedDay||v.privacy!=='public'||v.synthetic!==false||v.title!==gulf.TITLE||v.description!==gulf.CAP||typeof v.media!=='string'||hash(Buffer.from(v.media,'base64'))!==gulfSha||!gulf.isApproved(await getSetting(gulf.ROOT),Date.now()))return {state:'held-media'};
  let result={state:'held'},status=200;const r={status(n){status=n;return this},json(body){result=status===200?body:{state:'held-or-failed',status};return this}};
  await upload(v,r);return result;
 }
 const jobs=()=>require('./mobile-jobs-schedule');
 async function approvedJobsUpload(v){
  const j=jobs();
  if(!v||v.spotlightId||v.generatedDay||v.title!==j.TITLE||v.description!==j.CAP||v.privacy!=='private'||v.publishAt!==j.WHEN||v.synthetic!==false||v.madeForKids!==false||v.mime!=='video/mp4'||
   typeof v.media!=='string'||hash(Buffer.from(v.media,'base64'))!==j.SHA||!j.valid(await getSetting(j.ROOT),Date.now()))return {state:'held-media'};
  let result={state:'held'},status=200;
  const r={status(n){status=n;return this;},json(body){result=status===200?body:{state:'held-or-failed',status};return this;}};
  await upload(v,r);return result;
 }
 async function approvedJobsStatus(id){
  const j=jobs();
  const p=await approvedStatus(id,j.SHA);
  if(p.state==='published')return {...p,state:Date.now()<j.TARGET?'published-early':'published'};
  if(p.state==='provider-error')return {state:p.state,id};
  try{
   const t=await access('youtube');if(!t||p.id!==id)return null;
   const u=new URL('https://www.googleapis.com/youtube/v3/videos');
   u.search=new URLSearchParams({part:'snippet,status',id});
   const r=(await json(u.href,{headers:bearer(t)})).items?.[0];
   if(r?.id!==id||r.snippet?.channelId!==CHANNEL||r.snippet.title!==j.TITLE||r.snippet.description!==j.CAP)return null;
   const s=r.status||{};
   if(s.privacyStatus==='private'&&s.uploadStatus==='processed'&&Date.parse(s.publishAt)===j.TARGET)return {state:'scheduled',id,verifiedAt:new Date().toISOString()};
  }catch{}
  return null;
 }
 return {report,autoPublish,reachSweep,approvedManualUpload,approvedManualStatus,approvedGulfUpload,approvedGulfStatus,approvedJobsUpload,approvedJobsStatus};
}
module.exports={install,config,seal,unseal,authURL,dates,validVideo,CALLBACK,CHANNEL,SITE};
