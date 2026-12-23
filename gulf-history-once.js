'use strict';
const {createHash}=require('node:crypto');
const ROOT='growthControl:gulfHistory20261223', OUT='growthDispatch:gulfHistory20261223';
const PAGE='110122064839150', PUBLICPAGE='1193560969841860', PART=120000;
const APPROVAL='Sentinel_2e2b459af0888191a1536c27f5a8b71c', start=Date.parse('2026-12-23T23:41:45Z'), end=Date.parse('2026-12-24T07:00:00Z');
const ASSETS={
 v:[7665107,'5f4ef6395812116d8783a36e08063ee9ed0c633a2bd500e80e1bd2ac310a8a69'],
 p1:[228728,'0a2efb698afc73271aa73be103623186ef1d239e6ed4cbe028f711bf55b13dc4'],
 p2:[223206,'0e321ed26b890e5168f0144762a3fa04fb93bcce821a6ab132ca8a018d0b7649'],
 p3:[225103,'2b3089c78cf5d6b2717627e6ff0fe2238e7dda23c2d5ba2471032cfc442b6497']
};
const TITLE='Gulf Shores, Alabama: Then & Now | BamaCoast #Shorts';
const STORY='Gulf Shores counted 356 people in 1960. The July 2025 estimate was 17,394. Look at Gulf Place and the State Park Pier from the same angle in 2006 and 2025, then tell us: what brings you back? Shrimp Fest, live music, beach volleyball, fishing, or just that white sand?';
const SITE='Explore Alabama’s Gulf Coast: https://bamacoast.com/';
const BROKER='Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216';
const TAGS='#GulfShoresAL #AlabamaGulfCoast #ShrimpFest #SandInMyBoots #BeachVolleyball #GulfCoastFishing #BamaCoast';
const ACC='All information is deemed reliable but not guaranteed and should be independently verified. Prices, property details and availability are subject to change. Equal Housing Opportunity.';
const BASE='Aerials: USDA NAIP via Geological Survey of Alabama. Beach, trail (A. E. Crane) and Bayou La Batre shrimp boats: FHWA America’s Byways / National Archives. “Hangout MusicFest 2012 – Main Stage” by Nishantgogna (resized only), CC BY-SA 3.0: https://commons.wikimedia.org/wiki/File:Hangout_MusicFest_2012_-_Main_Stage.jpg https://creativecommons.org/licenses/by-sa/3.0/';
const VIDEO='NCAA beach volleyball footage (cropped excerpt): 1st Lt. Paul Rhyne, Aviation Center of Excellence, via DVIDS: https://www.dvidshub.net/video/882968/b-roll-2023-ncaa-beach-volleyball-national-championship. The appearance of U.S. Department of War (DoW) visual information does not imply or constitute DoW endorsement. Red snapper illustration: NOAA Photo Library. Gulf Shores skyline: Jesselikeswx (CC0). Sunset: Steve Hillebrand / USFWS. Music: “House 02” by Lily J (Mixkit).';
const CAP=[STORY,SITE,BROKER,TAGS,ACC,'Credits: '+BASE+' '+VIDEO].join('\n\n');
const PHOTOS=['Gulf Shores: swipe through the roots of Shrimp Fest, the State Park Pier from the same angle in 2006 and 2025, and a look back at live music on the beach. What’s your earliest Gulf Shores memory?',SITE,BROKER,TAGS,ACC,'Credits: '+BASE].join('\n\n');
const shortPin=[SITE,BROKER,'#GulfShoresAL #BamaCoast','Gulf Shores, then and now. USDA NAIP/GSA; FHWA; Hangout MusicFest 2012 – Main Stage by Nishantgogna, resized only, CC BY-SA 3.0: https://commons.wikimedia.org/wiki/File:Hangout_MusicFest_2012_-_Main_Stage.jpg https://creativecommons.org/licenses/by-sa/3.0/','Verify details independently.'].join('\n');
const digits=x=>typeof x==='string'&&/^\d{1,32}$/.test(x);
const hash=b=>createHash('sha256').update(b).digest('hex');
const chunk=(k,i)=>ROOT+':'+k+':'+String(i).padStart(3,'0');
const receipt=k=>OUT+':'+k;
function isApproved(q,t){const a=Date.parse(q?.approvedAt),e=Date.parse(q?.expiresAt);return q?.source===APPROVAL&&q?.state==='approved'&&q.sha===ASSETS.v[1]&&a===start&&a<=t&&e>t&&e<=end;}
function acceptedLink(s,hosts){try{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&hosts.includes(u.hostname)&&u.pathname!=='/'?u.href:null;}catch{return null;}}
function uploadURL(s,id){const u=acceptedLink(s,['rupload.facebook.com']);if(!u)return null;const v=new URL(u);return !v.search&&!v.hash&&['/video-upload/'+id,'/video-upload/v24.0/'+id].includes(v.pathname)?u:null;}
async function media(get,k){const [size,sha]=ASSETS[k],out=[];for(let i=0;i<Math.ceil(size/PART);i+=8){const rows=await Promise.all(Array.from({length:Math.min(8,Math.ceil(size/PART)-i)},(_,j)=>get(chunk(k,i+j))));for(const row of rows){const j=out.length,n=Math.min(PART,size-j*PART);if(typeof row!=='string'||row.length!==4*Math.ceil(n/3)||!/^[A-Za-z0-9+/]+={0,2}$/.test(row))return null;const b=Buffer.from(row,'base64');if(b.length!==n)return null;out.push(b);}}const b=Buffer.concat(out);return b.length===size&&hash(b)===sha?b:null;}
function install(d){
 const {getSetting:get,setSetting:set,delSetting:del,growthReserve:reserve,siteIsPrivate,youtube}=d;
 const distribution=d.distribution||require('./growth-distribution'), net=d.fetch||global.fetch, now=d.now||Date.now, env=d.env||process.env;
 const lanes=['facebook','facebook-photos','youtube','tiktok','pinterest'];let active=false,last=0;
 const timestamp=()=>new Date(now()).toISOString();
 const allowed=async()=>isApproved(await get(ROOT),now())&&!await siteIsPrivate();
 async function read(url,opts){const r=await net(url,{signal:AbortSignal.timeout(25000),redirect:'error',...opts});const j=await r.json();if(!r.ok||!j||j.error)throw Error('Provider did not confirm');return j;}
 const graph=(route,fields,body)=>{const u=new URL('https://graph.facebook.com/v24.0/'+route);if(fields)u.search=new URLSearchParams({fields});return read(u.href,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+env.META_PAGE_ACCESS_TOKEN},body});};
 const fbOK=async()=>env.META_PAGE_ID===PAGE&&!!env.META_PAGE_ACCESS_TOKEN&&(await graph('me','id')).id===PAGE&&(await get('growthControl:settings'))?.facebook!==false;
 const fbLink=(s,id)=>{const pre=typeof s==='string'&&s.startsWith('/')&&!s.startsWith('//')?'https://www.facebook.com'+s:s;const x=acceptedLink(pre,['www.facebook.com','facebook.com']);if(!x)return null;const u=new URL(x);return u.pathname.split('/').includes(id)||u.searchParams.get('v')===id||u.searchParams.get('story_fbid')===id?x:null;};
 async function fbProof(k,r){
  if(!r.id||!await fbOK())return r;
  if(k==='facebook'){
   const j=await graph(r.id,'id,status');if(j.id!==r.id)return r;
   if((j.status?.publishing_phase?.publish_status)==='published'&&['complete','completed'].includes(j.status?.publishing_phase?.status)){
    const p=await graph(r.id,'id,permalink_url');const u=p.id===r.id&&fbLink(p.permalink_url,r.id);return u?{...r,state:'published',permalink:u}:r;
   }
   if(j.status?.video_status==='error'||j.status?.publishing_phase?.status==='error')return {...r,state:'provider-error'};
   return r;
  }
  const j=await graph(r.id,'id,message,is_published,permalink_url'),u=fbLink(j.permalink_url,r.id.split('_')[1]);return j.id===r.id&&j.is_published===true&&j.message===PHOTOS&&u?{...r,state:'published',permalink:u}:r;
 }
 async function fb(k,v,pics,save){
  if(!await fbOK())return {state:'held-account'};
  if(k==='facebook'){
   const a=await graph(PAGE+'/video_reels',null,new URLSearchParams({upload_phase:'start'}));const id=a.video_id,u=digits(id)&&uploadURL(a.upload_url,id);if(!u)throw Error('No upload session');
   await save({state:'staged',id});
   const b=await read(u,{method:'POST',headers:{Authorization:'OAuth '+env.META_PAGE_ACCESS_TOKEN,offset:'0',file_size:String(v.length),'Content-Type':'application/octet-stream','Content-Length':String(v.length)},body:v,signal:AbortSignal.timeout(90000)});
   if(b.success!==true||!await allowed())throw Error('Reel not ready');
   await save({state:'finalizing',id});
   const p=await graph(PAGE+'/video_reels',null,new URLSearchParams({video_id:id,upload_phase:'finish',video_state:'PUBLISHED',description:CAP}));if(p.success!==true)throw Error('Reel finish unconfirmed');
   return {state:'accepted',id};
  }
  const ids=[];
  for(const pic of pics){const form=new FormData();form.set('source',new Blob([pic],{type:'image/jpeg'}),'gulf-shores.jpg');form.set('published','false');const j=await graph(PAGE+'/photos',null,form);if(!digits(j.id))throw Error('Photo failed');ids.push(j.id);}
  if(!await allowed())throw Error('Approval expired');
  await save({state:'finalizing'});
  const form=new URLSearchParams({message:PHOTOS,published:'true'});ids.forEach((id,i)=>form.set('attached_media['+i+']',JSON.stringify({media_fbid:id})));
  const j=await graph(PAGE+'/feed',null,form);if(typeof j.id!=='string'||!j.id.startsWith(PAGE+'_')||!digits(j.id.split('_')[1]))throw Error('Photo post unconfirmed');
  return {state:'accepted',id:j.id};
 }
 const bufferHosts={tiktok:['www.tiktok.com','tiktok.com'],pinterest:['www.pinterest.com','pinterest.com','pin.it']};
 async function buffer(k,v,pics,prior){
  const c=distribution.config(env),id=c.channels[k];if(!c.buffer||!id)return prior||{state:'held-account'};
  const b=distribution.makeClient(c,net),cs=(await b.channels()).filter(x=>x.id===id&&x.service===k&&!x.isDisconnected&&!x.isLocked&&!x.isQueuePaused);
  if(cs.length!==1)return prior||{state:'held-account'};
  if(prior){const q=await b.status(prior.id);if(q?.channelId!==id||q.id!==prior.id)return prior;const u=acceptedLink(q.externalLink,bufferHosts[k]);return q.status==='sent'&&u?{...prior,state:'published',permalink:u}:['error','failed'].includes(q.status)?{...prior,state:'provider-error'}:prior;}
  if(k==='pinterest'&&!await b.boardOK())return {state:'held-account'};
  const assets=k==='tiktok'?[{video:{id:await b.asset({type:'video/mp4',bytes:v}),metadata:{thumbnailOffset:2000}}}]:[{image:{id:await b.asset({type:'image/jpeg',bytes:pics[2]})}}];
  if(!await allowed())throw Error('Approval expired');
  const result=await b.post({channelId:id,text:k==='tiktok'?CAP:shortPin,schedulingType:'automatic',mode:'shareNow',needsApproval:false,saveToDraft:false,aiAssisted:true,assets,metadata:k==='tiktok'?{tiktok:{isBrandOrganic:true,isAiGenerated:false}}:{pinterest:{boardServiceId:c.board,title:'Gulf Shores, Alabama: Then & Now',url:'https://bamacoast.com/'}}});
  return {state:'accepted',id:result.id};
 }
 async function run(){
  const t=now();if(active||t<start||t>end||t-last<45000)return;
  active=true;last=t;
  try{
   if(!await allowed())return;
   const rows=await Promise.all(lanes.map(k=>get(receipt(k))));
   const missing=lanes.filter((k,i)=>!rows[i]);
   let v,pics;
   if(missing.length){
    [v,...pics]=await Promise.all(Object.keys(ASSETS).map(k=>media(get,k)));
    if(!v||pics.some(x=>!x))return;
   }
   await Promise.all(lanes.map(async(k,i)=>{
    const prior=rows[i],key=receipt(k);
    if(prior){if(!['accepted','needsReview','finalizing'].includes(prior.state)||!prior.id)return;
     try{const proof=k.startsWith('facebook')?await fbProof(k,prior):k==='youtube'?await youtube.approvedGulfStatus(prior.id):await buffer(k,null,null,prior);if(proof?.id===prior.id&&proof.state!==prior.state)await set(key,{...prior,...proof,checkedAt:timestamp()});}catch{}return;}
    if(!await allowed()||!await reserve(key,{approval:APPROVAL,state:'claimed',at:timestamp()}))return;
    const base={approval:APPROVAL,at:timestamp()};let saved={...base,state:'claimed'};
    const save=async r=>{const x={...base,...r};if(!await set(key,x))throw Error('Could not record provider phase');saved=x;};
    try{
     const res=k.startsWith('facebook')?await fb(k,v,pics,save):k==='youtube'?await youtube.approvedGulfUpload({title:TITLE,description:CAP,privacy:'public',madeForKids:false,synthetic:false,approved:true,mime:'video/mp4',media:v.toString('base64')}):await buffer(k,v,pics);
     if(res?.id)await save({...res,state:'accepted'});else await save({state:res?.state||'held-provider',...(res?.status&&{status:res.status})});
    }catch{await set(key,{...saved,state:'needsReview'});}
   }));
   if(missing.length&&typeof del==='function'&&(await Promise.all(lanes.map(k=>get(receipt(k))))).every(Boolean)){
    const keys=Object.keys(ASSETS).flatMap(k=>Array.from({length:Math.ceil(ASSETS[k][0]/PART)},(_,i)=>chunk(k,i)));
    for(let i=0;i<keys.length;i+=8)await Promise.all(keys.slice(i,i+8).map(del));
   }
  }finally{active=false;}
 }
 return {run};
}
module.exports={install,ASSETS,ROOT,OUT,APPROVAL,chunk,receipt,isApproved,uploadURL,media,CAP,PHOTOS,TITLE};
