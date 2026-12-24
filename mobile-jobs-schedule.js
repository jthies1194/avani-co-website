'use strict';
// One exact approved video and four existing organic connections. No new route.
const {createHash}=require('node:crypto');
const {uploadURL}=require('./gulf-history-once');
const {permalink:igLink}=require('./gulf-instagram-once');
const B=require('./growth-distribution');
const SHA='219599f9feb6ba8a5c227cbfd2602c4b9b7a5c8dcc97940e53ead4a2de035d87';
const SIZE=4676315, PART=120000, COUNT=Math.ceil(SIZE/PART);
const ROOT='growthControl:mobileJobs20261227',OUT='growthDispatch:mobileJobs20261227';
const APPROVAL='Sentinel_861d0c1b122c8191a4c652f5d552d996',AT='2026-12-24T01:02:10Z';
const WHEN='2026-12-28T00:00:00.000Z',TARGET=Date.parse(WHEN),START=Date.parse(AT);
const IG_START=TARGET-45*60000, END=TARGET+15*60000, CHECK_END=TARGET+6*3600000;
const PAGE='110122064839150', USER='make.alabama.home', SITE='https://bamacoast.com/';
const CHANNELS=Object.freeze(['facebook','instagram','youtube','pinterest']);
const TITLE='Moving to South Alabama for Work? Mobile Shipyard Jobs | BamaCoast #Shorts';
const ACC='All information is deemed reliable but not guaranteed and should be independently verified. Prices, property details and availability are subject to change. Equal Housing Opportunity.';
const CREDIT='Footage: Austin Rooney and Ryan Carter / U.S. Navy via DVIDS. The appearance of U.S. Department of War (DoW) visual information does not imply or constitute DoW endorsement. Music: “Our Anthem” by Michael Ramir C. (Mixkit).';
const CAP=['Moving to South Alabama for work? Start with the job, then plan the move. Austal’s Mobile listings checked Dec. 23 showed up to $40/hr for A Class pipe welders and up to $35.85/hr for B Class pipe welders, depending on experience. Verify current pay and availability directly with Austal.',
'Text RELOCATE to Jimmy Thies at 251-229-3216 for local job boards, training options, and help getting your bearings. I’m a local real estate broker, not a recruiter. Apply directly with employers.',
SITE+' | Avani & Co Real Estate | Southern Sands',ACC,CREDIT,
'#MovingToAlabama #MobileAL #AlabamaJobs #GulfCoastJobs #BamaCoast'].join('\n\n');
const PIN=['Moving for work? Mobile employers: apply directly. Text RELOCATE to Jimmy Thies, local broker (not a recruiter), 251-229-3216. Avani & Co Real Estate | Southern Sands. Verify pay and openings. Equal Housing Opportunity.',CREDIT,'#MobileAL #AlabamaJobs #MovingToAlabama #BamaCoast'].join('\n');
const numeric=x=>typeof x==='string'&&/^\d{1,32}$/.test(x);
const pid=x=>typeof x==='string'&&/^\d{1,32}(?:_\d{1,32})?$/.test(x);
const ytID=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{11}$/.test(x);
const chunk=i=>ROOT+':v:'+String(i).padStart(3,'0');
const receipt=k=>OUT+':'+k;
const hash=b=>createHash('sha256').update(b).digest('hex');
function valid(a,t){return a?.state==='approved'&&a.approval===APPROVAL&&a.sha===SHA&&a.bytes===SIZE&&Date.parse(a.approvedAt)===START&&a.scheduleAt===WHEN&&Date.parse(a.expiresAt)===END&&Array.isArray(a.channels)&&a.channels.join(',')===CHANNELS.join(',')&&t>=START&&t<END;}
const sec=x=>typeof x==='number'||(typeof x==='string'&&/^\d{10}$/.test(x))?Number(x):Date.parse(x)/1000;
function link(raw,hosts,id=null){try{const u=new URL(raw);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&hosts.includes(u.hostname)&&u.pathname!=='/'&&(!id||u.pathname.split('/').includes(id)||u.searchParams.get('v')===id||u.searchParams.get('story_fbid')===id)?u.href:null;}catch{return null;}}
async function load(get){
 const parts=[];
 for(let i=0;i<COUNT;i+=7){
  const rows=await Promise.all(Array.from({length:Math.min(7,COUNT-i)},(_,j)=>get(chunk(i+j))));
  for(const v of rows){
   const n=Math.min(PART,SIZE-parts.length*PART);
   if(typeof v!=='string'||v.length!==4*Math.ceil(n/3)||!/^[a-zA-Z0-9+/]+={0,2}$/.test(v))return null;
   const b=Buffer.from(v,'base64');if(b.length!==n)return null;parts.push(b);
  }
 }
 const b=Buffer.concat(parts);
 return b.length===SIZE&&b.toString('ascii',4,8)==='ftyp'&&hash(b)===SHA?b:null;
}
function install(d){
 const {getSetting:get,setSetting:set,delSetting:del,growthReserve:reserve,siteIsPrivate,youtube}=d;
 const net=d.fetch||global.fetch,env=d.env||process.env,now=d.now||Date.now,buff=d.distribution||B;
 let active=false,last=-Infinity,lastPinProof=-Infinity,purged=false;
 const iso=()=>new Date(now()).toISOString();
 const allowed=async()=>valid(await get(ROOT),now())&&!await siteIsPrivate();
 async function read(url,opts={}){
  const r=await net(url,{signal:AbortSignal.timeout(25000),redirect:'error',...opts});let j;try{j=await r.json();}catch{}
  if(!r.ok||!j||j.error){const e=Error('Provider did not confirm');e.http=r.status;e.providerCode=Number.isInteger(j?.error?.code)?j.error.code:null;throw e;}return j;
 }
 function graph(token,route,params={},post=false,version='v27.0'){
  const u=new URL('https://graph.facebook.com/'+version+'/'+route),body=new URLSearchParams(params);
  if(!post)u.search=body;
  return read(u.href,{headers:{Authorization:'Bearer '+token},...(post?{method:'POST',body}:{})});
 }
 async function facebookAccount(){
  const t=env.META_PAGE_ACCESS_TOKEN;
  return !!t&&env.META_PAGE_ID===PAGE&&(await get('growthControl:settings'))?.facebook!==false&&(await graph(t,'me',{fields:'id'})).id===PAGE?t:null;
 }
 async function facebook(t,v,save){
  if(!await allowed()||now()>TARGET-30*60000)return {state:'held'};
  const a=await graph(t,PAGE+'/video_reels',{upload_phase:'start'},true),id=a.video_id;
  const url=typeof a.upload_url==='string'&&numeric(id)&&(/^https:\/\/rupload\.facebook\.com\/video-upload\/v27\.0\//.test(a.upload_url)?a.upload_url==='https://rupload.facebook.com/video-upload/v27.0/'+id&&a.upload_url:uploadURL(a.upload_url,id));
  if(!url)throw Error('No verified upload URL');
  await save({state:'transferring',id});
  if(!await allowed())return {state:'held',id};
  const u=await read(url,{method:'POST',headers:{Authorization:'OAuth '+t,offset:'0',file_size:String(v.length),'Content-Type':'application/octet-stream','Content-Length':String(v.length)},body:v,signal:AbortSignal.timeout(90000)});
  if(u.success!==true||!await allowed()||now()>TARGET-30*60000)throw Error('Schedule not confirmed');
  await save({state:'finalizing',id});
  const p=await graph(t,PAGE+'/video_reels',{upload_phase:'finish',video_state:'SCHEDULED',video_id:id,scheduled_publish_time:String(TARGET/1000),description:CAP},true);
  if(p.success!==true)throw Error('Schedule not accepted');
  return {state:'accepted',id,postId:pid(p.post_id)?p.post_id:null};
 }
 async function fbProof(t,r){
  if(pid(r.postId)){
   try{
    const p=await graph(t,r.postId,{fields:'id,from,is_published,scheduled_publish_time,permalink_url'});
    if(p.id===r.postId&&(p.from?.id===PAGE||(!p.from&&r.postId.startsWith(PAGE+'_')))){
     if(now()<TARGET&&p.is_published===false&&sec(p.scheduled_publish_time)===TARGET/1000)return {state:'scheduled',verifiedAt:iso()};
     const raw=p.permalink_url?.startsWith('/')?'https://www.facebook.com'+p.permalink_url:p.permalink_url;
     const url=link(raw,['www.facebook.com','facebook.com'],r.postId.split('_').pop());
     if(p.is_published===true&&url)return {state:now()<TARGET?'published-early':'published',permalink:url};
    }
   }catch{}
  }
  const v=await graph(t,r.id,{fields:'id,status,permalink_url'});if(v.id!==r.id)return null;
  if(v.status?.video_status==='error'||v.status?.publishing_phase?.status==='error')return {state:'provider-error'};
  if(v.status?.publishing_phase?.publish_status==='published'&&['complete','completed'].includes(v.status.publishing_phase.status)){
   const raw=v.permalink_url?.startsWith('/')?'https://www.facebook.com'+v.permalink_url:v.permalink_url;
   const url=link(raw,['www.facebook.com','facebook.com'],r.id);
   if(url)return {state:now()<TARGET?'published-early':'published',permalink:url};
  }
  return null;
 }
 async function instagramAccount(){
  let id=env.BC_INSTAGRAM_ACCOUNT_ID,t=env.META_INSTAGRAM_ACCESS_TOKEN||env.BC_INSTAGRAM_ACCESS_TOKEN;
  if(!t){
   if(env.META_PAGE_ID!==PAGE||!env.META_PAGE_ACCESS_TOKEN)return null;
   t=env.META_PAGE_ACCESS_TOKEN;
   const m=await graph(t,PAGE,{fields:'id,instagram_business_account{id,username}'},false,'v24.0');
   if(m.id!==PAGE||m.instagram_business_account?.username?.toLowerCase()!==USER||(id&&id!==m.instagram_business_account.id))return null;
   id=m.instagram_business_account.id;
  }
  if(!numeric(id))return null;
  const m=await graph(t,id,{fields:'id,username'},false,'v24.0');
  return m.id===id&&m.username?.toLowerCase()===USER?{id,t}:null;
 }
 const norm=x=>String(x||'').replace(/\s+/g,' ').trim();
 const igMatch=x=>x.username?.toLowerCase()===USER&&(x.media_product_type==='REELS'||x.media_type==='VIDEO')&&norm(x.caption)===norm(CAP)&&igLink(x.permalink);
 const igFields='id,username,caption,media_type,media_product_type,permalink';
 async function instagram(a,v,save){
  const existing=await graph(a.t,a.id+'/media',{fields:igFields,limit:'25'},false,'v24.0');
  if(!Array.isArray(existing.data)||existing.data.some(x=>norm(x.caption)===norm(CAP)))return {state:'held-possible-duplicate'};
  if(!await allowed()||now()<IG_START||now()>=END)return {state:'held'};
  const c=await graph(a.t,a.id+'/media',{upload_type:'resumable',media_type:'REELS',caption:CAP,share_to_feed:'true'},true,'v24.0');
  if(!numeric(c.id))throw Error('Missing container');
  await save({state:'transferring',container:c.id});
  if(!await allowed())return {state:'held',container:c.id};
  const r=await read('https://rupload.facebook.com/ig-api-upload/v24.0/'+c.id,{method:'POST',headers:{Authorization:'OAuth '+a.t,offset:'0',file_size:String(v.length),'Content-Type':'application/octet-stream'},body:v,signal:AbortSignal.timeout(90000)});
  if(r.success!==true)throw Error('Transfer not verified');
  return {state:'preparing',container:c.id};
 }
 async function igProof(a,r,save){
  if(numeric(r.id)){
   const p=await graph(a.t,r.id,{fields:igFields},false,'v24.0'),url=igMatch(p);
   if(p.id===r.id&&url)return {state:now()<TARGET?'published-early':'published',permalink:url};
   return null;
  }
  if(!numeric(r.container))return null;
  const c=await graph(a.t,r.container,{fields:'id,status_code'},false,'v24.0');
  if(c.id!==r.container)return null;
  if(c.status_code==='PUBLISHED'){
   const recent=await graph(a.t,a.id+'/media',{fields:igFields,limit:'25'},false,'v24.0');
   const hits=recent.data?.filter(x=>numeric(x.id)&&igMatch(x))||[];
   return hits.length===1?{state:now()<TARGET?'published-early':'published',id:hits[0].id,permalink:igMatch(hits[0])}:null;
  }
  if(['ERROR','EXPIRED'].includes(c.status_code))return {state:'provider-error'};
  if(!['preparing','ready'].includes(r.state)||c.status_code!=='FINISHED')return null;
  if(now()<TARGET)return {state:'ready'};
  if(now()>=END||!await allowed()||!await reserve(receipt('instagram')+':publish',{container:r.container,approval:APPROVAL}))return null;
  await save({...r,state:'finalizing'});
  const p=await graph(a.t,a.id+'/media_publish',{creation_id:r.container},true,'v24.0');
  if(!numeric(p.id))throw Error('Publication not confirmed');
  return {state:'accepted',id:p.id};
 }
 async function pinAccount(){
  const c=buff.config(env),id=c.channels.pinterest;
  if(!c.buffer||!id)return null;
  const b=buff.makeClient(c,net),matched=(await b.channels()).filter(x=>x.id===id&&x.service==='pinterest'&&!x.isDisconnected&&!x.isLocked&&!x.isQueuePaused);
  return matched.length===1&&await b.boardOK()?{b,c,id}:null;
 }
 async function pinterest(a,v){
  const id=await a.b.asset({type:'video/mp4',bytes:v});
  if(!await allowed()||now()>TARGET-30*60000||PIN.length>500)throw Error('Not eligible');
  const p=await a.b.post({channelId:a.id,text:PIN,schedulingType:'automatic',mode:'customScheduled',dueAt:WHEN,needsApproval:false,saveToDraft:false,aiAssisted:true,assets:[{video:{id,metadata:{thumbnailOffset:2000}}}],metadata:{pinterest:{boardServiceId:a.c.board,title:'Moving to South Alabama for Work? Mobile Shipyard Jobs',url:SITE}}});
  return {state:'accepted',id:p.id};
 }
 async function pinProof(a,r){
  const p=await a.b.status(r.id,true);
  if(p?.id!==r.id||p.channelId!==a.id||p.text!==PIN)return null;
  const url=link(p.externalLink,['www.pinterest.com','pinterest.com','pin.it']);
  if(p.status==='sent'&&url)return {state:now()<TARGET?'published-early':'published',permalink:url};
  if(['error','failed'].includes(p.status))return {state:'provider-error'};
  if(['scheduled','buffer'].includes(p.status)&&p.isCustomScheduled===true&&Date.parse(p.dueAt)===TARGET&&p.schedulingType==='automatic')return {state:'scheduled',verifiedAt:iso()};
  return null;
 }
 async function ytUpload(v){
  const p=await youtube.approvedJobsUpload({title:TITLE,description:CAP,privacy:'private',publishAt:WHEN,madeForKids:false,synthetic:false,approved:true,mime:'video/mp4',media:v.toString('base64')});
  return ytID(p?.id)?{state:'accepted',id:p.id}:{state:p?.state||'held-provider',...(p?.status&&{http:p.status})};
 }
 function ytProof(r){return youtube.approvedJobsStatus(r.id);}
 async function run(){
  const t=now();if(active||t<START||t>CHECK_END||t-last<55000)return;active=true;last=t;
  try{
   const gate=await get(ROOT);if(gate?.approval!==APPROVAL||gate.sha!==SHA)return;
   const rows=await Promise.all(CHANNELS.map(k=>get(receipt(k))));
   const can=valid(gate,t)&&!await siteIsPrivate();
   const eligible=(k,r)=>can&&(!r||(k==='instagram'&&r.state==='queued'))&&(k==='instagram'?t>=IG_START:t<=TARGET-30*60000);
   const v=CHANNELS.some((k,i)=>eligible(k,rows[i]))?await load(get):null;
   await Promise.all(CHANNELS.map(async(k,i)=>{
    const r=rows[i],key=receipt(k);let saved=r;
    const save=async x=>{const value={...x,sha:SHA,approval:APPROVAL,scheduledFor:WHEN,at:r?.at||iso()};if(!await set(key,value))throw Error('Receipt unavailable');saved=value;};
    try{
     if(k==='instagram'&&can&&!r&&t<IG_START){
      if(await instagramAccount()&&await reserve(key+':queue',{sha:SHA,approval:APPROVAL}))await save({state:'queued',via:'BamaCoast'});
      return;
     }
     if(eligible(k,r)&&v){
      const account=k==='facebook'?await facebookAccount():k==='instagram'?await instagramAccount():k==='pinterest'?await pinAccount():true;
      if(!account){await save({state:'held-account'});return;}
      if(!await allowed()||!await reserve(key+':upload',{sha:SHA,approval:APPROVAL}))return;
      await save({state:'claimed'});
      const result=k==='facebook'?await facebook(account,v,save):k==='instagram'?await instagram(account,v,save):k==='pinterest'?await pinterest(account,v):await ytUpload(v);
      await save(result);return;
     }
     if(!r||!['needsReview','preparing','ready','finalizing','accepted','scheduled'].includes(r.state)||(!r.id&&!r.container))return;
     if(k==='pinterest'){
      // A provider-confirmed schedule does not need minute-by-minute Buffer reads.
      // Let the provider publish, then sample; do not touch the scheduled post.
      const at=Date.parse(r.at);
      if(t<TARGET&&(r.state==='scheduled'||!Number.isFinite(at)||t-at>=60*60000))return;
      if(t>=TARGET&&t<TARGET+3*60000)return;
      if(t-lastPinProof<15*60000)return;
      lastPinProof=t;
     }
     const a=k==='facebook'?await facebookAccount():k==='instagram'?await instagramAccount():k==='pinterest'?await pinAccount():true;
     if(!a)return;
     const p=k==='facebook'?await fbProof(a,r):k==='instagram'?await igProof(a,r,save):k==='pinterest'?await pinProof(a,r):await ytProof(r);
     if(p&&p.state!==r.state)await save({...r,...p});
    }catch(e){
     if(saved?.state==='finalizing'||saved?.state==='claimed'||saved?.state==='transferring')await save({...saved,state:'needsReview',...(Number.isInteger(e.http)&&{http:e.http}),...(Number.isInteger(e.providerCode)&&{providerCode:e.providerCode})}).catch(()=>{});
    }
   }));
   if(t>=END&&!purged&&typeof del==='function'){
    let ok=true;
    for(let i=0;i<COUNT;i+=7){
     const deleted=await Promise.all(Array.from({length:Math.min(7,COUNT-i)},(_,j)=>del(chunk(i+j))));
     if(deleted.some(x=>x!==true))ok=false;
    }
    purged=ok;
   }
  }finally{active=false;}
 }
 return {run};
}
module.exports={install,valid,load,receipt,chunk,SHA,SIZE,ROOT,APPROVAL,AT,WHEN,END,TARGET,IG_START,CHANNELS,CAP,PIN,TITLE,COUNT};
