'use strict';
// Fixed, broker-approved organic editorial batch. This does not change the
// existing listing/video publishers or their claims, credentials or schedules.
const crypto=require('node:crypto'), assets=require('./growth-editorial-assets.json');
const distribution=require('./growth-distribution');
const ORIGIN='https://bamacoast.com', BATCH='2026-12-20-buyer-seller-v1', API='https://graph.facebook.com/v24.0/';
const plan=[
 ['buyer','facebook',0],['buyer','instagram',8],['buyer','pinterest',10],['buyer','google-business',12],
 ['seller','facebook',26],['seller','instagram',28],['seller','pinterest',30],['seller','google-business',32]
];
const data={
 buyer:{slug:'/discover/five-bedroom-homes-under-400k',topic:'family',title:'5+ Bedroom Homes Up to $400K in Baldwin County, Alabama',
  facebook:'🏡 Five or more bedrooms for $400K or less in Baldwin County?\n\nLooking for more space without stretching your budget? Explore current listings, compare homes, and request a personalized search when you’re ready.\n\nSee the current homes: {link}\n\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\n\n#BaldwinCountyAL #AlabamaHomesForSale #GulfCoastRealEstate #BamaCoast\n\nPrices and availability may change.',
  instagram:'Five or more bedrooms. Up to $400K. Explore what your budget could buy in Baldwin County, Alabama. Tap the link in our bio (BamaCoast.com/instagram) and choose 5+ Bedroom Homes, or call/text Jimmy at 251-229-3216. Prices and availability may change.\nJimmy Thies | Avani & Co Real Estate | Southern Sands\n#BaldwinCountyAL #AlabamaRealEstate #GulfCoastHomes #BamaCoast #HomesForSale',
  pinterest:'Explore current real estate listings, compare locations and get a personalized home search. Prices and availability may change. Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216.',
  'google-business':'Searching for five or more bedrooms in Baldwin County for up to $400,000? Browse current listings and request a personalized home search with local broker Jimmy Thies. Prices and availability may change. Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216.'},
 seller:{slug:'/discover/sell-your-home',topic:'seller',title:'Selling a Home in Baldwin County? Get a Free Local Valuation',
  facebook:'🏠 What could your Gulf Coast home actually sell for today?\n\nDon’t guess. Find out what similar homes have sold for, what’s competing with yours, and how your property’s condition and timing could affect its value.\n\nRequest your free, personalized home valuation: {link}. No pressure. No obligation.\n\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\n\n#BaldwinCountyAL #GulfShoresAL #HomeValuation #SellYourHome #BamaCoast',
  instagram:'Your home’s value isn’t just a number on a screen. Local comparable sales, competition and condition all matter. Get a personalized Gulf Coast valuation with no obligation. Tap the link in our bio (BamaCoast.com/instagram), then choose Get Your Home Value, or call/text 251-229-3216.\nJimmy Thies | Avani & Co Real Estate | Southern Sands\n#BaldwinCountyAL #GulfCoastRealEstate #HomeValue #SellYourHome #BamaCoast',
  pinterest:'A real local broker can help you compare sales and competing inventory. Request a market-based home value review without obligation. Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216.',
  'google-business':'Curious what your Baldwin County home could sell for? Request a free, personalized comparative market analysis based on recent comparable sales, current competition, condition and timing. No obligation. A broker’s opinion is not an appraisal. Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216.'}
};
function buildBatch({BATCH,plan,data,assets,maxSlotDelayHours=168}){
const prefix='growthDispatch:editorial:'+BATCH+':';
const keys=Object.keys(data);
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x);
const digits=x=>typeof x==='string'&&/^\d{1,32}$/.test(x);
const pathFor=k=>'/campaign-creative/'+BATCH+'-'+k+'.jpg';
function creative(k){const a=assets[k];if(!a)return null;const b=Buffer.from(a.jpeg,'base64');return b.length>8000&&b.length<8000000&&b[0]===255&&b[1]===216&&hash(b)===a.sha256?b:null}
function content(k,ch,day,board){const row=data[k],link=ORIGIN+row.slug+'?'+new URLSearchParams({utm_source:ch,utm_medium:'organic_social',utm_campaign:'bamacoast_growth_'+row.topic+'_'+day});
 return {link,copy:row[ch].replace('{link}',link)+'\nEqual Housing Opportunity.',metadata:ch==='pinterest'?{pinterest:{boardServiceId:board,title:row.title,url:link}}:ch==='google-business'?{google:{type:'whats_new',detailsWhatsNew:{button:'learn_more',link}}}:null};}
function install(d){
 const c=d.editorialConfig||distribution.config(),net=d.editorialNet||fetch,client=d.editorialClient||distribution.makeClient(c,net),now=d.editorialNow||Date.now;
 const {app,getSetting,setSetting,growthReserve,growthDay,siteIsPrivate}=d;
 let running=false;
 const request=async(url,opt={})=>{const r=await net(url,{redirect:'error',signal:AbortSignal.timeout(20000),...opt});if(!r.ok)throw Error('provider unavailable');return r};
 async function meta(path,token,params={},method='GET'){if(!token)throw Error('provider unconfigured');const u=new URL(API+path);const headers={Authorization:'Bearer '+token};if(method==='GET')u.search=new URLSearchParams(params);
  const r=await request(u.href,method==='POST'?{method,headers:{...headers,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params)}:{headers});const j=await r.json();if(j.error)throw Error('provider returned error');return j;}
 const safePermalink=(url,ch)=>{try{const u=new URL(url);return u.protocol==='https:'&&(ch==='facebook'?['www.facebook.com','facebook.com'].includes(u.hostname):ch==='instagram'?u.hostname==='www.instagram.com':ch==='pinterest'?['www.pinterest.com','pinterest.com'].includes(u.hostname):['www.google.com','google.com','local.google.com','maps.google.com','g.page','maps.app.goo.gl'].includes(u.hostname))?u.href:null}catch{return null}};
 // MLS 2.7: owner approval of the creative or attribution is not the listing broker's consent.
 async function rightsApproved(k,ch=null){const g=data[k]?.listingGuard;if(!g)return true;if(!validId(g.key)||typeof g.office!=='string'||!g.office)return false;if(g.rights==='brokerage-owned-approved'){const allow=await getSetting('growthControl:instagramApprovedListings');return Array.isArray(allow)&&allow.some(a=>a.key===g.key&&a.office===g.office&&a.rights==='brokerage-owned-approved')}
  const consents=await getSetting('growthControl:externalListingConsents');return Array.isArray(consents)&&consents.some(a=>a?.listingKey===g.key&&a?.office===g.office&&a?.assetSha===assets[k]?.sha256&&a?.listingBrokerConsent===true&&a?.photoReuse===true&&a?.websiteCreative===true&&typeof a.consentReference==='string'&&a.consentReference.trim().length>=12&&Number.isFinite(Date.parse(a.confirmedAt))&&Date.parse(a.confirmedAt)<=now()&&(!a.validThrough||Number.isFinite(Date.parse(a.validThrough))&&Date.parse(a.validThrough)>=now())&&Array.isArray(a.channels)&&a.channels.some(c=>['facebook','instagram','pinterest','google-business'].includes(c))&&(!ch||a.channels.includes(ch)))}
 async function verifyAsset(k){const b=creative(k);if(!b)throw Error('creative corrupted');const r=await request(ORIGIN+pathFor(k));if(hash(Buffer.from(await r.arrayBuffer()))!==hash(b))throw Error('public release not verified');return b}
 async function preflight(k,ch){
  if(await siteIsPrivate())throw Error('private site');
  if(!await rightsApproved(k,ch))throw Error('listing broker consent or photo use not verified');
  // Never release from preview: the approved creative must be reachable and byte-identical on production.
  const bytes=await verifyAsset(k),day=growthDay(),v=content(k,ch,day,c.board),r=await request(v.link),body=await r.text();
  const row=data[k];
  if(!body.includes(row.slug)||!body.includes(row.cta||(k==='buyer'?'Alert me to 5+ bedroom homes up to $400K':'Request my free home valuation')))throw Error('destination unavailable');
  if((k==='buyer'||row.requireListings)&&!body.includes('class="listing"'))throw Error('no verified matching homes');
  if(row.listingGuard){
   const g=row.listingGuard;
   if(!body.includes('class="status">Active</div>')||!body.includes(g.address)||!body.includes('class="price">$'+g.price.toLocaleString('en-US')+'</p>'))throw Error('featured listing not verified');
   const search=ORIGIN+'/api/search?'+new URLSearchParams({city:g.address,status:'Active'});
   const result=await (await request(search)).json(),listing=result.value?.find(x=>x.ListingKey===g.key);
   if(!listing||listing.StandardStatus!=='Active'||listing.ListOfficeName!==g.office||listing.ListPrice!==g.price||!Object.entries(g.fields||{}).every(([field,value])=>listing[field]===value))throw Error('featured listing facts changed');
  }
  if(ch==='facebook'){if((await getSetting('growthControl:settings'))?.facebook===false||!digits(c.page)||!c.meta)throw Error('facebook disabled');const me=await meta('me',c.meta,{fields:'id'});if(me.id!==c.page)throw Error('wrong page');}
  else{const ctl=await getSetting('growthControl:distributionEnabled');if(ctl?.[ch]!==true)throw Error('channel disabled');
   if(ch==='instagram'){if(!await client.igOK()||!digits(c.ig)||!c.igToken)throw Error('instagram not verified');if(!await client.igBioOK())throw Error('instagram profile link not verified');}
   else{const channelId=c.channels[ch],expected=ch==='pinterest'?'pinterest':'googlebusiness',channels=await client.channels();if(!validId(channelId)||!channels.some(x=>x.id===channelId&&x.service===expected&&!x.isDisconnected&&!x.isLocked&&!x.isQueuePaused))throw Error('channel not verified');if(ch==='pinterest'&&!await client.boardOK())throw Error('board not verified');}
  }
  return {bytes,...content(k,ch,day,c.board),day};
 }
 async function publish(k,ch,prepared){
  const url=ORIGIN+pathFor(k),caption=prepared.copy;
  if(ch==='facebook'){
   const p=await meta(c.page+'/photos',c.meta,{url,caption,published:'true'},'POST');
   if(!digits(p.id))throw Error('Facebook response uncertain');
   const id=validId(p.post_id)?p.post_id:p.id;
   let permalink=null;try{const proof=await meta(id,c.meta,{fields:'id,permalink_url'});if(proof.id===id)permalink=safePermalink(proof.permalink_url,ch)}catch{}
   return {id,state:'published',permalink};
  }
  if(ch==='instagram'){
   const p=await meta(c.ig+'/media',c.igToken,{image_url:url,caption},'POST');
   if(!digits(p.id))throw Error('Instagram container uncertain');
   for(let i=0;i<6;i++){const s=await meta(p.id,c.igToken,{fields:'status_code'});if(s.status_code==='FINISHED'){
     const res=await meta(c.ig+'/media_publish',c.igToken,{creation_id:p.id},'POST');
     if(!digits(res.id))throw Error('Instagram publish uncertain');
     let permalink=null;try{const proof=await meta(res.id,c.igToken,{fields:'id,permalink'});if(proof.id===res.id)permalink=safePermalink(proof.permalink,ch)}catch{}return {id:res.id,state:'published',permalink};
    }if(s.status_code!=='IN_PROGRESS')throw Error('Instagram container not ready');await new Promise(resolve=>setTimeout(resolve,1500));}
    throw Error('Instagram container timed out');
  }
  const asset=await client.asset({type:'image/jpeg',bytes:prepared.bytes});
  const res=await client.post({channelId:c.channels[ch],text:caption,schedulingType:'automatic',mode:'shareNow',needsApproval:false,saveToDraft:false,aiAssisted:true,assets:[{image:{id:asset}}],metadata:prepared.metadata});
  return {id:res.id,state:res.status==='sent'?'published':'accepted',permalink:null};
 }
 async function sweep(){
  if(running)return;running=true;
  try{
   if(await siteIsPrivate())return;
   // Batch has no future standing permission: eligibility ends seven days after first activation.
   // Activation requires the live approved creative, not private preview or source installation.
   let start=await getSetting(prefix+'start');
   if(!start){let ready=false;for(const k of keys){if(await rightsApproved(k)){try{await verifyAsset(k);ready=true;break}catch{}}}if(!ready)return;if(!await growthReserve(prefix+'start',{approvedBatch:BATCH}))return;start=await getSetting(prefix+'start');}
   const origin=Date.parse(start?.at||'');if(!Number.isFinite(origin)||now()<origin||now()-origin>7*86400000)return;
   for(const [k,ch] of plan){const key=prefix+k+':'+ch,old=await getSetting(key);if(old?.state==='accepted'&&validId(old.id)&&['pinterest','google-business'].includes(ch)){
    try{const proof=await client.status(old.id);if(proof?.id===old.id&&proof.channelId===c.channels[ch]&&['sent','error'].includes(proof.status)){await setSetting(key,{...old,state:proof.status==='sent'?'published':'provider-error',permalink:safePermalink(proof.externalLink,ch),checkedAt:new Date(now()).toISOString()})}}catch{}
   }}
   for(const [k,ch,offset] of plan){if(now()-origin<offset*3600000||now()-origin>(offset+maxSlotDelayHours)*3600000)continue;const key=prefix+k+':'+ch;if(await getSetting(key))continue;
    let prepared;try{prepared=await preflight(k,ch)}catch{continue;}
    if(!await rightsApproved(k,ch))continue;
    if(!await growthReserve(key,{channel:ch,kind:k,link:prepared.link,assetSha:hash(prepared.bytes)}))continue;
    try{const outcome=await publish(k,ch,prepared);await setSetting(key,{...outcome,channel:ch,kind:k,link:prepared.link,at:new Date(now()).toISOString(),assetSha:hash(prepared.bytes)})}
    catch{await setSetting(key,{state:'needsReview',channel:ch,kind:k,link:prepared.link,at:new Date(now()).toISOString()})}
    break; // at most one new external post per sweep; do not retry uncertain writes.
   }
  }catch{}finally{running=false}
 }
 app.get(keys.map(pathFor),async(req,res)=>{if(await siteIsPrivate())return res.sendStatus(404);const k=keys.find(k=>req.path===pathFor(k));if(!k||!await rightsApproved(k))return res.set({'Cache-Control':'no-store'}).sendStatus(404);const b=creative(k);if(!b)return res.sendStatus(404);res.set({'Cache-Control':data[k].listingGuard?.rights!=='brokerage-owned-approved'&&data[k].listingGuard?'no-store':'public,max-age=3600','X-Content-Type-Options':'nosniff'}).type('image/jpeg').send(b)});
 if(!d.editorialTest){const a=setTimeout(()=>sweep(),240000),b=setInterval(()=>sweep(),15*60000);a.unref();b.unref();}
 return {sweep};
}
return {install,content,creative,plan,pathFor,BATCH};
}
const original=buildBatch({BATCH,plan,data,assets});
module.exports={...original,buildBatch,install(d){const first=original.install(d);const additional=require('./growth-editorial-next').install(d);return {...first,additional}}};
