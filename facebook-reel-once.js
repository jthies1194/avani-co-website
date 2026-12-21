'use strict';
// One owner-approved Sandpiper cut; no routes, timers, or automatic retries.
// Meta: https://developers.facebook.com/documentation/video-api/guides/reels-publishing
const {createHash}=require('node:crypto');
const API='https://graph.facebook.com/v24.0/';
const SHA='0b302e86d621b719e0389e033ba46c04937c1a4ed7b71d5abfe9c46464854f32';
const SIZE=8312777, LISTING='c4a810dfda0bb772e7b3694fdb9e4e3f', OFFICE='Avani & Co RE Southern Sands';
const KEY='growthDispatch:facebookReel:manual:'+SHA;
const LINK='https://bamacoast.com/listing/'+LISTING;
const CAPTION=`Waterfront living on Little Lagoon in Gulf Shores. 1516 Sandpiper Lane, Unit 209 | $500,000 | 3 beds | 2 baths | 1,248 sq ft. See all 44 photos and request a showing: ${LINK}
Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216
Listing courtesy: Avani & Co RE Southern Sands | Baldwin REALTORS® MLS. All information is deemed reliable but not guaranteed and should be independently verified. Prices, property details and availability are subject to change. Equal Housing Opportunity.
AI-assisted narration using Jimmy’s approved voice and actual recordings. Music: 'Drift' by Scott Buckley – CC BY 4.0 (excerpt, ducked); https://www.scottbuckley.com.au/library/drift/ https://creativecommons.org/licenses/by/4.0/
#GulfShoresAL #BamaCoast #LittleLagoon #WaterfrontLiving.`;
const digits=s=>typeof s==='string'&&/^\d{1,32}$/.test(s);
const hash=b=>createHash('sha256').update(b).digest('hex');
function uploadURL(value,id){try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='rupload.facebook.com'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&['/video-upload/'+id,'/video-upload/v24.0/'+id].includes(u.pathname)?u.href:null}catch{return null}}
function permalink(value){try{if(typeof value!=='string'||!(value.startsWith('https://')||value.startsWith('/')&&!value.startsWith('//')))return null;const u=new URL(value,'https://www.facebook.com');return u.protocol==='https:'&&['www.facebook.com','facebook.com'].includes(u.hostname)&&!u.username&&!u.password&&!u.port&&u.pathname!=='/'?u.href:null}catch{return null}}
function config(e=process.env){return digits(e.META_PAGE_ID)&&typeof e.META_PAGE_ACCESS_TOKEN==='string'&&e.META_PAGE_ACCESS_TOKEN?{page:e.META_PAGE_ID,token:e.META_PAGE_ACCESS_TOKEN}:null}
function install(d){
 const {getSetting,setSetting,growthReserve,siteIsPrivate,fetchExact}=d;
 const net=d.fetch||global.fetch,configuration=d.config||config;
 const record=()=>({channel:'facebook',format:'reel',listingKey:LISTING,assetSha:SHA,mediaHash:SHA,link:LINK});
 const at=()=>new Date().toISOString();
 async function json(url,options={}){const r=await net(url,{redirect:'error',signal:AbortSignal.timeout(20000),...options});let j;try{j=await r.json()}catch{}if(!r.ok||!j||typeof j!=='object'||j.error)throw Error('Facebook Reel provider response uncertain');return j}
 async function graph(c,path,params={},post=false){const u=new URL(API+path),headers={Authorization:'Bearer '+c.token};if(!post)u.search=new URLSearchParams(params);return json(u.href,post?{method:'POST',headers:{...headers,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params)}:{headers})}
 async function verifiedConfig(){const c=configuration();if(!c||!digits(c.page)||!c.token)return null;const me=await graph(c,'me',{fields:'id'});return me.id===c.page?c:null}
 async function allowed(){if(await siteIsPrivate()||(await getSetting('growthControl:settings'))?.facebook===false)return false;
  const a=await getSetting('growthControl:instagramApprovedListings');if(!Array.isArray(a)||!a.some(x=>x?.key===LISTING&&x.office===OFFICE&&x.rights==='brokerage-owned-approved'))return false;
  const r=await fetchExact(LISTING);return !!r&&r.key===LISTING&&r.office===OFFICE&&r.price===500000&&r.beds===3&&r.baths===2&&r.sqft===1248&&Array.isArray(r.urls)&&r.urls.length===44;
 }
 async function readProvider(c,id){const j=await graph(c,id,{fields:'status'});if(j.id!==id||!j.status||typeof j.status!=='object')throw Error('Facebook Reel status uncertain');
  const s=j.status,ph=s.publishing_phase,complete=['complete','completed'].includes(ph?.status),published=complete&&ph?.publish_status==='published';
  if(published){let url=null;try{const p=await graph(c,id,{fields:'id,permalink_url'});if(p.id===id)url=permalink(p.permalink_url)}catch{}return {state:'published',id,permalink:url,checkedAt:at()}}
  const error=['error','expired','upload_failed'].includes(s.video_status)||[s.uploading_phase,s.processing_phase,ph].some(p=>p?.status==='error')||ph?.publish_status==='error';
  return {state:error?'provider-error':'accepted',id,permalink:null,checkedAt:at()};
 }
 async function status(){let r;try{r=await getSetting(KEY);if(!r)return {state:'not-attempted'};const out={state:r.state,id:digits(r.id)?r.id:null,permalink:permalink(r.permalink)};if(!out.id)return out;
  const c=await verifiedConfig();if(!c||r.page!==c.page)return {...out,state:'needsReview'};const proof=await readProvider(c,out.id);if(proof.state==='accepted'&&(!['accepted','published'].includes(r.state)))proof.state='needsReview';return {...out,...proof};
 }catch{return {state:'needsReview',id:digits(r?.id)?r.id:null,permalink:null}}}
 async function publish(media){let claimed=false,id=null,phase='preflight',page=null;
  // The caller must separately authenticate the worker and verify the current
  // private staged owner approval. Never expose publish() as a generic API.
  if(!Buffer.isBuffer(media)||media.length!==SIZE||media.toString('ascii',4,8)!=='ftyp'||hash(media)!==SHA)return {state:'held-media'};
  try{if(await getSetting(KEY))return {state:'already-attempted'};
   if(!await allowed())return {state:'held-facts-or-rights'};
   const c=await verifiedConfig();if(!c)return {state:'held-page'};page=c.page;
   if(!await growthReserve(KEY,{...record(),phase:'start',page}))return {state:'already-attempted-or-unavailable'};claimed=true;phase='start';
   const a=await graph(c,page+'/video_reels',{upload_phase:'start'},true);if(!digits(a.video_id))throw Error('Facebook Reel start uncertain');id=a.video_id;const u=uploadURL(a.upload_url,id);if(!u)throw Error('Unexpected upload host');
   phase='upload';if(!await setSetting(KEY,{...record(),state:'claimed',phase,id,page,at:at()}))throw Error('Claim persistence unavailable');
   const b=await json(u,{method:'POST',headers:{Authorization:'OAuth '+c.token,offset:'0',file_size:String(media.length),'Content-Type':'application/octet-stream','Content-Length':String(media.length)},body:media,signal:AbortSignal.timeout(90000)});if(b.success!==true)throw Error('Facebook Reel upload uncertain');
   // Rights, current facts and opt-out checked again just before publishing.
   if(!await allowed())throw Error('Facts or rights changed before finish');
   phase='finish';if(!await setSetting(KEY,{...record(),state:'claimed',phase,id,page,at:at()}))throw Error('Claim persistence unavailable');
   const p=await graph(c,page+'/video_reels',{video_id:id,upload_phase:'finish',video_state:'PUBLISHED',description:CAPTION,is_ai_generated:'true'},true);if(p.success!==true)throw Error('Facebook Reel finish uncertain');
   phase='processing';const accepted={...record(),state:'accepted',phase,id,page,at:at()};if(!await setSetting(KEY,accepted))throw Error('Publication persistence uncertain');
   let outcome;try{outcome=await readProvider(c,id)}catch{return {state:'accepted',id,permalink:null}};
   if(!await setSetting(KEY,{...accepted,...outcome}))return {state:'needsReview',id,permalink:null};return outcome;
  }catch{if(claimed){try{await setSetting(KEY,{...record(),state:'needsReview',phase,id,page,at:at()})}catch{}}return {state:claimed?'needsReview':'held-preflight',id,permalink:null}}
 }
 return {publish,status};
}
module.exports={install,KEY,SHA,SIZE,CAPTION,LINK};
