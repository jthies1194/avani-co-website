'use strict';
// One-time Facebook-only release of these two exact broker-approved originals.
// No public route, general video scheduling, or cross-posting.
const {createHash}=require('node:crypto');
const PAGE='110122064839150', OFFICE='Avani & Co RE Southern Sands';
const APPROVAL='bc-exact-callaway-sawgrass-v1';
const API='https://graph.facebook.com/v24.0/', BS=524288, MAX_WINDOW=7200000;
const SUNSET=Date.parse('2026-12-22T02:30:00Z');
const ASSETS=Object.freeze([
 Object.freeze({sha:'80ccbdee55e9c0e435d794321b4f25508385a99a4881b4db7e3ae99da11bc98e',size:7834582,key:'dcde1badb204ce15c6116a764845dcd6',price:334500,beds:3,baths:3,sqft:1576,address:'2400 Callaway Road',hook:'A covered front porch made for slow Gulf Shores mornings.',detail:'$334,500 | 3 beds | 3 baths | 1,576 sq ft',track:'Rainbows'}),
 Object.freeze({sha:'f194bea259744f2301672a70cbbe382e514249e79d3490b16e477f21db79256e',size:5719863,key:'28cd347f15058008321e995491bac257',price:970000,beds:4,baths:3,sqft:2088,address:'6052 Sawgrass Circle',hook:'Take a look inside this Morgantown beach home in Gulf Shores.',detail:'$970,000 | 4 beds | 3 baths | 2,088 sq ft',track:'Yellow'})
]);
// Separately approved Sandpiper recovery. The older interrupted receipt stays intact.
const SANDPIPER=Object.freeze({sha:'0b302e86d621b719e0389e033ba46c04937c1a4ed7b71d5abfe9c46464854f32',size:8312777,key:'c4a810dfda0bb772e7b3694fdb9e4e3f',price:500000,beds:3,baths:2,sqft:1248,recovery:true,priorId:'1216345390817375'});
const SAND_APPROVAL='bc-exact-sandpiper-recovery-v1';
const control=a=>'growthControl:facebookExactReel:'+a.sha;
const originalReceipt=a=>'growthDispatch:facebookReel:manual:'+a.sha;
const receipt=a=>a.recovery?'growthDispatch:facebookReel:recovery:'+a.sha:originalReceipt(a);
const chunks=a=>Math.ceil(a.size/BS);
const part=(a,i)=>control(a)+':chunk:'+String(i).padStart(2,'0');
const link=a=>'https://bamacoast.com/listing/'+a.key;
const caption=a=>a.recovery?require('./facebook-reel-once').CAPTION:[a.hook,a.address+', Gulf Shores, AL | '+a.detail,'See the full gallery and request a showing: '+link(a),'Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216','Listing courtesy: Avani & Co RE Southern Sands | Baldwin REALTORS® MLS. Information deemed reliable but not guaranteed; verify independently. Price and availability subject to change. Equal Housing Opportunity.',"AI-assisted narration with Jimmy’s approved voice and actual recordings. Music: "+a.track+' by Scott Buckley (excerpt, edited and ducked), CC BY 4.0. https://www.scottbuckley.com.au/library/'+a.track.toLowerCase()+'/ https://creativecommons.org/licenses/by/4.0/','#BamaCoast #GulfShoresAL #AlabamaRealEstate'].join('\n\n');
const digits=s=>typeof s==='string'&&/^\d{1,32}$/.test(s);
function metaUploadURL(s,id){
 if(!digits(id)||typeof s!=='string')return null;
 // Meta's documented first-party upload endpoint; version segment may be supplied by Meta.
 const allowed=new RegExp('^https://rupload\\.facebook\\.com/video-upload/(?:v[1-9][0-9]{0,2}\\.[0-9]/)?'+id+'$');
 return s===s.trim()&&allowed.test(s)?s:null;
}
function approval(a,p,t){
 const issued=Date.parse(p?.approvedAt),expires=Date.parse(p?.expiresAt);
 return p?.state==='approved'&&p.sha===a.sha&&p.bytes===a.size&&p.listingKey===a.key&&p.page===PAGE&&p.channel==='facebook'&&p.release===(a.recovery?SAND_APPROVAL:APPROVAL)&&issued<=t&&t<expires&&expires-issued<=MAX_WINDOW;
}
function install(d){
 const {getSetting,setSetting,delSetting,growthReserve,siteIsPrivate,fetchExact}=d;
 const net=d.fetch||global.fetch, now=d.now||Date.now;
 const configuration=d.config||(()=>({page:process.env.META_PAGE_ID,token:process.env.META_PAGE_ACCESS_TOKEN}));
 let running=false;
 const stamp=()=>new Date(now()).toISOString();
 async function json(url,o){const r=await net(url,{redirect:'error',signal:AbortSignal.timeout(20000),...o});const j=await r.json();if(!r.ok||!j||typeof j!=='object'||j.error)throw Error('provider-response');return j}
 async function graph(c,path,p,post=false){const url=new URL(API+path),headers={Authorization:'Bearer '+c.token};if(!post)url.search=new URLSearchParams(p);return json(url.href,post?{method:'POST',headers:{...headers,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(p)}:{headers})}
 async function config(){const c=configuration();if(c?.page!==PAGE||!c.token)return null;const me=await graph(c,'me',{fields:'id'});return me.id===PAGE?c:null}
 async function facts(a){
  if(await siteIsPrivate()||(await getSetting('growthControl:settings'))?.facebook===false)return false;
  if(a.recovery){
   const rights=await getSetting('growthControl:instagramApprovedListings');
   if(!Array.isArray(rights)||!rights.some(x=>x?.key===a.key&&x.office===OFFICE&&x.rights==='brokerage-owned-approved'))return false;
  }
  const r=await fetchExact(a.key);
  // The exact listing resolver only returns active, public, IDX-visible residential listings.
  return !!r&&r.key===a.key&&r.office===OFFICE&&r.city==='Gulf Shores'&&r.price===a.price&&r.beds===a.beds&&r.baths===a.baths&&r.sqft===a.sqft;
 }
 async function load(a){const blocks=[];for(let i=0;i<chunks(a);i++){const n=Math.min(BS,a.size-i*BS),x=await getSetting(part(a,i));if(typeof x!=='string'||x.length!==4*Math.ceil(n/3)||!/^[A-Za-z0-9+/]+={0,2}$/.test(x))return null;const b=Buffer.from(x,'base64');if(b.length!==n)return null;blocks.push(b)}const b=Buffer.concat(blocks);return b.length===a.size&&b.toString('ascii',4,8)==='ftyp'&&createHash('sha256').update(b).digest('hex')===a.sha?b:null}
 async function cleanup(a){let ok=true;for(let i=0;i<chunks(a);i++)if(!await delSetting(part(a,i)))ok=false;return ok}
 function urlFor(s,id){try{const u=new URL(s,'https://www.facebook.com');if(!/^(?:https:\/\/|\/reel\/|\/watch\/|\/110122064839150\/videos\/)/.test(s)||!['www.facebook.com','facebook.com'].includes(u.hostname)||u.protocol!=='https:'||u.username||u.password||u.port||u.hash)return null;if(u.pathname==='/reel/'+id||u.pathname==='/reel/'+id+'/'||u.pathname==='/'+PAGE+'/videos/'+id+'/'||u.pathname==='/'+PAGE+'/videos/'+id||u.pathname==='/watch/'&&u.searchParams.get('v')===id)return u.href;return null}catch{return null}}
 async function refresh(a,r,c){
  const s=await graph(c,r.id,{fields:'id,status'});if(s.id!==r.id||!s.status)throw Error('provider-status');
  const ph=s.status.publishing_phase;
  if(['error','expired','upload_failed'].includes(s.status.video_status)||[s.status.uploading_phase,s.status.processing_phase,ph].some(p=>p?.status==='error')||ph?.publish_status==='error'){await setSetting(receipt(a),{...r,state:'provider-error',checkedAt:stamp()});return}
  if(!['complete','completed'].includes(ph?.status)||ph?.publish_status!=='published')return;
  const p=await graph(c,r.id,{fields:'id,permalink_url'});
  const permalink=p.id===r.id?urlFor(p.permalink_url,r.id):null;
  await setSetting(receipt(a),{...r,state:permalink?'published':'accepted',providerPublished:true,permalink,checkedAt:stamp()});
 }
 async function attempt(a){
  const k=receipt(a),kApproval=control(a),prior=await getSetting(k),p=await getSetting(kApproval);
  if(prior){
   if(prior.state!=='claimed'&&(p?.state==='approved'||p?.state==='consumed'&&p.cleanup===false)){const clean=await cleanup(a);await setSetting(kApproval,{state:'consumed',sha:a.sha,cleanup:clean,at:stamp()})}
   if(prior.state==='accepted'&&prior.page===PAGE&&digits(prior.id)&&now()-Date.parse(prior.at)<MAX_WINDOW){const c=await config();if(c)await refresh(a,prior,c)}
   return;
  }
  if(!approval(a,p,now())){
   if(p?.state==='approved'&&now()>=Date.parse(p.expiresAt)){const clean=await cleanup(a);await setSetting(kApproval,{state:clean?'expired':'approved',sha:a.sha,expiresAt:p.expiresAt,cleanup:clean,at:stamp()})}
   return;
  }
  const media=await load(a);if(!media||!approval(a,p,now()))return;
  const base={channel:'facebook',format:'reel',assetSha:a.sha,listingKey:a.key,page:PAGE,at:stamp()};
  if(!await growthReserve(k,base))return;
  let r={...base,state:'needsReview',phase:'preflight',id:null};
  try {
   if(!await facts(a)){r.state='held-facts';return}
   const c=await config();if(!c){r.state='held-page';return}
   if(!approval(a,p,now())){r.state='held-expired';return}
   if(a.recovery){
    r.phase='prior-status';
    const old=await getSetting(originalReceipt(a));
    if(old?.id!==a.priorId||old.phase!=='start'||old.state!=='needsReview'||old.page!==PAGE||old.assetSha!==a.sha||old.listingKey!==a.key){r.reason='prior-receipt-not-exact';return}
    const prior=await graph(c,a.priorId,{fields:'id,status'});
    if(prior.id!==a.priorId||!prior.status){r.reason='prior-status-unclear';return}
    const prev=prior.status,up=prev.uploading_phase?.status,proc=prev.processing_phase?.status,pub=prev.publishing_phase?.status;
    if(['complete','completed'].includes(pub)&&prev.publishing_phase?.publish_status==='published'){
     r={...r,id:a.priorId,state:'accepted',phase:'processing'};return; // read-only verification next sweep
    }
    // Our original code stopped before sending media. Meta must also positively
    // confirm it never started processing or publishing and upload is not complete.
    const unstarted=['not_started','in_progress'].includes(up)&&proc==='not_started'&&pub==='not_started'&&!prev.publishing_phase?.publish_status;
    const expired=(prev.video_status==='expired'||up==='error')&&proc==='not_started'&&pub==='not_started'&&!prev.publishing_phase?.publish_status;
    if(!unstarted&&!expired){r.reason='prior-status-not-safe-to-replace';return}
    r.priorCheck=[up,proc,pub].join('/');
   }
   r.phase='start';
   const start=await graph(c,PAGE+'/video_reels',{upload_phase:'start'},true);
   if(!digits(start.video_id)){r.reason='no-video-id';return}
   r.id=start.video_id;
   const target=metaUploadURL(start.upload_url,r.id);
   if(!target){r.reason='upload-url-outside-documented-endpoint';return}
   r.phase='upload';
   if(!await setSetting(k,{...r,state:'claimed'}))return;
   const up=await json(target,{method:'POST',headers:{Authorization:'OAuth '+c.token,offset:'0',file_size:String(media.length),'Content-Type':'application/octet-stream','Content-Length':String(media.length)},body:media,signal:AbortSignal.timeout(90000)});
   if(up.success!==true){r.reason='upload-not-confirmed';return}
   if(!approval(a,p,now())||!await facts(a)){r.state='held-after-upload';return}
   r.phase='finish';
   if(!await setSetting(k,{...r,state:'claimed'}))return;
   const done=await graph(c,PAGE+'/video_reels',{video_id:r.id,upload_phase:'finish',video_state:'PUBLISHED',description:caption(a),is_ai_generated:'true'},true);
   if(done.success!==true){r.reason='publish-not-confirmed';return}
   r={...r,state:'accepted',phase:'processing'};
  }finally {
   await setSetting(k,r);
   const clean=await cleanup(a);
   await setSetting(kApproval,{state:'consumed',sha:a.sha,cleanup:clean,at:stamp()});
  }
 }
 async function run(){if(running||now()>=SUNSET)return;running=true;try{for(const a of [...ASSETS,SANDPIPER]){try{await attempt(a)}catch{ /* Receipt is never retried as a write. */ }}}finally{running=false}}
 return {run};
}
module.exports={install,ASSETS,PAGE,APPROVAL,control,receipt,part,chunks,metaUploadURL,caption,SUNSET,SANDPIPER,SAND_APPROVAL,originalReceipt};
