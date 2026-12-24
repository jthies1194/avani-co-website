'use strict';
// Official provider APIs only. No credentials in logs or responses, no public queue
// until the owner has configured exact account IDs and enabled the provider.
const p=require('./social-property'), reach=require('./growth-intelligence'), relocation=require('./growth-relocation');
const CONTROL='growthControl:distribution', IG_APPROVED='growthControl:instagramApprovedListings', ORIGIN='https://bamacoast.com';
const SERVICES={tiktok:'tiktok',pinterest:'pinterest','google-business':'googlebusiness'};
const validId=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
const config=(e=process.env)=>({buffer:e.BC_BUFFER_API_KEY||'',org:e.BC_BUFFER_ORG_ID||'',channels:{tiktok:e.BC_BUFFER_TIKTOK_ID||'',pinterest:e.BC_BUFFER_PINTEREST_ID||'','google-business':e.BC_BUFFER_GOOGLE_ID||''},board:e.BC_BUFFER_PINTEREST_BOARD_ID||'',ig:e.BC_INSTAGRAM_ACCOUNT_ID||'',igToken:e.META_INSTAGRAM_ACCESS_TOKEN||e.BC_INSTAGRAM_ACCESS_TOKEN||'',igUsername:'make.alabama.home',page:e.META_PAGE_ID||'',meta:e.META_PAGE_ACCESS_TOKEN||'',enabled:e.BC_DISTRIBUTION_ENABLED==='1'});
function makeClient(c,net=fetch){
 const read=async(url,opt={})=>{const r=await net(url,{redirect:'error',signal:AbortSignal.timeout(25000),...opt});if(!r.ok)throw Error('provider request failed');const j=await r.json();if(j.errors||j.error)throw Error('provider returned error');return j};
 async function graphql(query,variables={}){const j=await read('https://api.buffer.com',{method:'POST',headers:{Authorization:'Bearer '+c.buffer,'Content-Type':'application/json'},body:JSON.stringify({query,variables})});if(!j.data)throw Error('No data');return j.data}
 async function channels(){if(!c.buffer)return [];const orgs=await graphql('query { account { organizations { id } } }');const allowed=orgs.account?.organizations||[];if(!c.org&&allowed.length===1&&validId(allowed[0].id))c.org=allowed[0].id;if(!validId(c.org)||!allowed.some(x=>x.id===c.org))throw Error('Wrong organization');const a=await graphql('query($org: OrganizationId!) { channels(input:{organizationId:$org}) { id name service isDisconnected isLocked isQueuePaused } }',{org:c.org});return a.channels||[]}
 async function boardOK(){if(!validId(c.board)||!validId(c.channels.pinterest))return false;const r=await graphql('query($id:ChannelId!){channel(input:{id:$id}){metadata{... on PinterestMetadata{boards{id serviceId name isShared}}}}}',{id:c.channels.pinterest});const matches=(r.channel?.metadata?.boards||[]).filter(x=>(x.id===c.board||x.serviceId===c.board)&&validId(x.serviceId)&&x.name==='Alabama Gulf Coast Homes & Coastal Living'&&x.isShared===false);if(matches.length!==1)return false;c.board=matches[0].serviceId;return true}
 async function asset(photo){const video=photo.type==='video/mp4';const type=video?'mp4':photo.type==='image/jpeg'?'jpg':photo.type==='image/png'?'png':photo.type==='image/webp'?'webp':null;if(!type||!Buffer.isBuffer(photo.bytes)||photo.bytes.length<(video?1024:8000)||photo.bytes.length>8*1024*1024)throw Error('Invalid asset');const r=await read('https://uploads.buffer.com/uploads',{method:'POST',headers:{Authorization:'Bearer '+c.buffer,'Tus-Resumable':'1.0.0','Content-Type':'application/offset+octet-stream','Upload-Length':String(photo.bytes.length),'Upload-Metadata':'filename '+Buffer.from('listing.'+type).toString('base64')+',organizationId '+Buffer.from(c.org).toString('base64')},body:photo.bytes});if(!validId(r.id)||r.status!=='ready'||r.type!==(video?'video':'image'))throw Error('Asset not ready');return r.id}
 async function post(input){const r=await graphql('mutation($input:CreatePostInput!){createPost(input:$input){... on PostActionSuccess{post{id status}}... on MutationError{message}}}',{input});const value=r.createPost?.post;if(!validId(value?.id)||!['buffer','sent','scheduled'].includes(value.status))throw Error('Post not accepted');return {id:value.id,status:value.status}}
 async function status(id,scheduled=false){const r=await graphql('query($id: PostId!){post(input:{id:$id}){id status externalLink channelId'+(scheduled?' dueAt isCustomScheduled schedulingType text':'')+'}}',{id});return r.post}
 const meta=async(path,params={},method='GET')=>{const u=new URL('https://graph.facebook.com/v24.0/'+path);const headers={Authorization:'Bearer '+(c.igToken||c.meta)};if(method==='GET'){u.search=new URLSearchParams(params);return read(u.href,{headers})}return read(u.href,{method,headers:{...headers,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params)})};
 let igId=null;
 async function igOK(){igId=null;let id;if(c.igToken){if(!/^\d+$/.test(c.ig))return false;id=c.ig}else{if(!c.meta||!/^\d+$/.test(c.page))return false;const page=await meta(c.page,{fields:'id,instagram_business_account{id,username}'}),account=page.instagram_business_account;if(page.id!==c.page||!/^\d+$/.test(account?.id||'')||account.username?.toLowerCase()!==c.igUsername||(c.ig&&account.id!==c.ig))return false;id=account.id}const v=await meta(id,{fields:'id,username'});if(v.id!==id||v.username?.toLowerCase()!==c.igUsername)return false;const quota=await meta(id+'/content_publishing_limit',{fields:'config,quota_usage'});if(!Array.isArray(quota.data)||!quota.data.length)return false;igId=id;return igId;}
 async function igBioOK(){if(!igId)return false;try{const v=await meta(igId,{fields:'id,username,website'});const u=new URL(v.website);return v.id===igId&&v.username?.toLowerCase()===c.igUsername&&u.protocol==='https:'&&u.hostname==='bamacoast.com'&&!u.port&&!u.username&&!u.password&&/^\/instagram\/?$/.test(u.pathname)&&!u.search&&!u.hash}catch{return false}}
 async function instagram(urls,caption){if(!igId||!await igOK())throw Error('Instagram not verified');const children=[];for(const u of urls){if(!p.photoURL(u))throw Error('Invalid image');const r=await meta(igId+'/media',{image_url:u,is_carousel_item:'true'},'POST');if(!/^\d+$/.test(r.id||''))throw Error('Invalid container');children.push(r.id)}
 const parent=await meta(igId+'/media',{media_type:'CAROUSEL',children:children.join(','),caption},'POST');if(!/^\d+$/.test(parent.id||''))throw Error('Invalid parent');
 // The platform may still be processing. Do not publish until it reports FINISHED.
 for(let i=0;i<5;i++){const state=await meta(parent.id,{fields:'status_code'});if(state.status_code==='FINISHED'){const r=await meta(igId+'/media_publish',{creation_id:parent.id},'POST');if(!/^\d+$/.test(r.id||''))throw Error('No Instagram post ID');let proof={};try{const post=await meta(r.id,{fields:'id,permalink,timestamp'});if(post.id===r.id&&typeof post.permalink==='string'&&/^https:\/\/www\.instagram\.com\/p\/[A-Za-z0-9_-]+\/?$/.test(post.permalink)){proof={permalink:post.permalink,providerTimestamp:post.timestamp||null}}}catch{}return {id:r.id,status:'sent',...proof}}if(!['IN_PROGRESS','FINISHED'].includes(state.status_code))throw Error('Container not ready');await new Promise(resolve=>setTimeout(resolve,2000))}throw Error('Container processing timeout')}
 return {channels,boardOK,asset,post,status,igOK,igBioOK,instagram}
}
function content(r,channel,day,accuracy,board,market=null){
 const link=p.link(r,channel,day,'jimmythies',market),price='$'+r.price.toLocaleString('en-US'),facts=r.city+', AL • '+price+' • '+r.beds+' beds • '+r.baths+' baths • '+r.sqft.toLocaleString('en-US')+' sq ft';
 const credit='Listing courtesy: '+[r.agent,r.office].filter(Boolean).join(' · ')+' | Baldwin REALTORS® MLS.';
 const broker='Jimmy Thies | Avani & Co Real Estate | Southern Sands';
 const title=relocation.title(market,r)||(r.waterfront?'Waterfront living in '+r.city:r.newBuild?'Explore new construction in '+r.city:r.price>=1000000?'Luxury home in '+r.city:'Take a look inside this '+r.city+' home');
 const disclaimer='Information deemed reliable, not guaranteed. Verify independently. Price and availability subject to change. Equal Housing Opportunity.';
 const socialTags=relocation.captionTags(reach.tags(r,channel,day),market,channel==='instagram'?5:8);
 const copy=channel==='instagram'?('🏡 '+title+'\n'+facts+'\n\n'+r.address.replace(/#\s*(\d+)/g,'Unit $1')+'\n\nTap the link in our bio (BamaCoast.com/instagram) to see the full gallery and request a showing, or call/text Jimmy at 251-229-3216.\n\n'+broker+'\n'+credit+'\n'+disclaimer+'\n\n'+socialTags.slice(0,5).join(' ')):channel==='google-business'?title+'\n'+facts+'\nSee the photos and request a private tour via Learn more.\n'+broker+'\n'+credit+'\n'+disclaimer:channel==='pinterest'?title+' • '+facts+'. Explore the full gallery and request a tour. '+credit+' '+broker+'. '+disclaimer:('🏡 '+title+'\n'+facts+'\nWhich feature would you want in your next home? Explore BamaCoast.com for the complete gallery and request a showing.\n'+broker+' | 251-229-3216\n'+link+'\n'+credit+'\n'+disclaimer+'\n'+relocation.captionTags(reach.tags(r,channel,day),market,channel==='instagram'?5:8).join(' '));
 return {link,title:title.slice(0,100),copy,metadata:channel==='pinterest'?{pinterest:{boardServiceId:board,title:title.slice(0,100),url:link}}:channel==='google-business'?{google:{type:'whats_new',detailsWhatsNew:{button:'learn_more',link}}}:channel==='tiktok'?{tiktok:{isBrandOrganic:true,isAiGenerated:true}}:null};
}
// Photo channels do not depend on the YouTube renderer. Only explicitly
// approved brokerage-owned listing keys may be used. Keep TikTok's independent
// staged-video proof gate and existing Instagram listing approval key.
async function approvedPhotoJob(d,job,day,channel,net){
 const approved=await d.getSetting(IG_APPROVED);
 if(!Array.isArray(approved))return null;
 const candidates=approved.filter(a=>a?.rights==='brokerage-owned-approved'&&validId(a.key)&&typeof a.office==='string'&&a.office.length>0).slice(0,24);
 if(!candidates.length)return null;
 const recent=[], count=channel==='instagram'?3:1;
 for(let i=1;i<=14;i++){const date=new Date(Date.parse(day+'T12:00:00Z')-i*86400000).toISOString().slice(0,10),old=await d.getSetting('growthDispatch:distribution:'+channel+':'+date);if(old)recent.push(old)}
 const used=new Set(recent.flatMap(x=>Array.isArray(x.photoHashes)?x.photoHashes:[]));
 const rank=a=>{const index=recent.findIndex(x=>x.listingKey===a.key);return index===-1?100:index;};
 candidates.sort((a,b)=>rank(b)-rank(a)||Number(b.key===job?.listing?.key)-Number(a.key===job?.listing?.key)||p.hash(day+a.key).localeCompare(p.hash(day+b.key)));
 for(const a of candidates){
  if(await d.siteIsPrivate()||d.growthDay()!==day)return null;
  const listing=await d.fetchExact(a.key);
  if(!listing||listing.key!==a.key||listing.office!==a.office)continue;
  // Exact listing and image bytes are independently revalidated at dispatch.
  try{const photos=await p.selectVideoPhotos(listing,count,channel==='instagram'?day:day+':'+channel,used,net);
   if(photos.length!==count||photos.some(x=>x.type!=='image/jpeg'))continue;
   return {day,state:'approved-photo-ready',listing,photos:photos.map(({url,sha})=>({url,sha}))};
  }catch{}
 }
 return null;
}
function install(d){
 require('./growth-instagram-bio').install(d);
 const {getSetting,setSetting,growthReserve,growthDay,siteIsPrivate,fetchExact}=d, c=d.config||config(), net=d.net||fetch, client=d.client||makeClient(c,net);
 let running=false;
 async function sweep(verifiedStage=false){
  if(running||await siteIsPrivate())return;running=true;
  try{
   await require('./growth-instagram-correction').run(d,client,c,net).catch(()=>{});
   const controls=await getSetting('growthControl:distributionEnabled')||{};
   const day=growthDay(), job=await getSetting('growthControl:propertyVideo:'+day), previous=await getSetting(CONTROL)||{}, health={checkedAt:new Date().toISOString(),day,channels:{}};
   if(!verifiedStage&&previous.day===day&&Date.now()-Date.parse(previous.checkedAt)<55*60000)return;
   const channels=await client.channels().catch(()=>[]);
   for(const channel of [...Object.keys(SERVICES),'instagram']){
    const id=channel==='instagram'?await client.igOK().catch(()=>false):c.channels[channel],key='growthDispatch:distribution:'+channel+':'+day;
    if(!validId(id)){health.channels[channel]={state:channel==='instagram'?'connection-not-verified':'not-configured'};continue}
    const ok=channel==='instagram'?true:channels.some(x=>x.id===id&&x.service===SERVICES[channel]&&!x.isDisconnected&&!x.isLocked&&!x.isQueuePaused);
    if(!ok){health.channels[channel]={state:'connection-not-verified'};continue}
    if(channel==='pinterest'&&!await client.boardOK().catch(()=>false)){health.channels[channel]={state:'board-not-verified'};continue}
    if(!c.enabled&&controls[channel]!==true){health.channels[channel]={state:'verified-read-only'};continue}
    if(channel==='instagram')health.instagramBioLinkVerified=await client.igBioOK().catch(()=>false);
    const old=await getSetting(key);
    if(old){if(old.id&&channel!=='instagram'&&old.state==='accepted'){try{const result=await client.status(old.id);if(result?.id===old.id&&result.channelId===id&&['sent','error'].includes(result.status)){old.state=result.status==='sent'?'published':'provider-error';if(typeof result.externalLink==='string'&&/^https:\/\//.test(result.externalLink))old.permalink=result.externalLink;await setSetting(key,old)}}catch{}}
     health.channels[channel]={state:old.state,at:old.at};continue}
    if(channel==='instagram'&&!health.instagramBioLinkVerified){health.channels[channel]={state:'waiting-verified-profile-link'};continue}
    let selected=job;
    const photoOnly=channel!=='tiktok';
    if(photoOnly){try{selected=await approvedPhotoJob(d,job,day,channel,d.fetchPhotoNet||net)}catch{selected=null}
     if(!selected){health.channels[channel]={state:'waiting-approved-property'};continue}}
    else if(!job||job.day!==day||job.state!=='staged'||!job.listing||!Array.isArray(job.photos)||job.photos.length!==10){health.channels[channel]={state:'waiting-current-verified-property'};continue}
    const listing=await fetchExact(selected.listing.key);if(!listing||p.fingerprint(listing)!==p.fingerprint(selected.listing)){health.channels[channel]={state:'listing-changed'};continue}
    const market=channel==='google-business'?null:await relocation.plan(day,channel,getSetting,setSetting);
    const v=content(listing,channel,day,d.accuracy,c.board,market);
    if(v.copy.length>(channel==='pinterest'?500:channel==='google-business'?1500:2200)){health.channels[channel]={state:'caption-too-long'};continue}
    try{
     const page=await net(v.link,{redirect:'error',signal:AbortSignal.timeout(15000)});if(!page.ok||!(await page.text()).includes('See all '))throw Error('Destination unavailable');
     const count=channel==='instagram'?3:1,photos=[];
     let video=null;
     if(channel==='tiktok'){
      if(job.purpose==='tiktok-only'){const allow=await getSetting(IG_APPROVED);if(!Array.isArray(allow)||!allow.some(a=>a?.rights==='brokerage-owned-approved'&&a.key===listing.key&&a.office===listing.office))throw Error('TikTok property not approved');}
      if(!d.storage||!d.bucket||job.format!=='cinematic-property-v2'||!/^property-[a-f0-9]{24}$/.test(job.id||'')||job.path!=='property/'+job.id+'.mp4'||!job.proof||job.proof.width!==720||job.proof.height!==1280||job.proof.qrVerified!==true||job.proof.factsChecked!==true)throw Error('Video not verified');
      const bucket=await d.storage.getBucket(d.bucket);if(bucket.error||bucket.data?.public!==false)throw Error('Private storage unavailable');
      const saved=await d.storage.from(d.bucket).download(job.path);if(saved.error||!saved.data)throw Error('Video unavailable');
      const bytes=Buffer.from(await saved.data.arrayBuffer());if(bytes.length<1024||bytes.length>8*1024*1024||bytes.toString('ascii',4,8)!=='ftyp'||p.hash(bytes)!==job.sha||job.proof.sha256!==job.sha)throw Error('Video changed');
      video={type:'video/mp4',bytes};
     }
     for(const source of selected.photos.slice(0,count)){const photo=await p.fetchPhoto(source.url,d.fetchPhotoNet||net);if(photo.sha!==source.sha||photos.some(x=>x.sha===photo.sha)||(photoOnly&&photo.type!=='image/jpeg'))throw Error('Photo changed');photos.push(photo)}
     // Confirm current facts immediately before claim and external write.
     const check=await fetchExact(listing.key);if(!check||p.fingerprint(check)!==p.fingerprint(listing)||await siteIsPrivate()||growthDay()!==day)throw Error('Listing changed');
     if(!c.enabled&&(await getSetting('growthControl:distributionEnabled'))?.[channel]!==true)continue;
     if(photoOnly||job?.purpose==='tiktok-only'){const allow=await getSetting(IG_APPROVED);if(!Array.isArray(allow)||!allow.some(a=>a?.rights==='brokerage-owned-approved'&&a.key===listing.key&&a.office===listing.office))continue}
     if(!await growthReserve(key,{listingKey:listing.key,collection:v.link,channel,...(photoOnly?{photoHashes:photos.map(x=>x.sha)}:{})}))continue;
     let result;
     if(channel==='instagram')result=await client.instagram(photos.map(x=>x.url),v.copy);
     else{let assets;if(video){assets=[{video:{id:await client.asset(video),metadata:{thumbnailOffset:2000}}}]}else{const ids=[];for(const photo of photos)ids.push(await client.asset(photo));assets=ids.map(asset=>({image:{id:asset}}))}result=await client.post({channelId:id,text:v.copy,schedulingType:'automatic',mode:'shareNow',needsApproval:false,saveToDraft:false,aiAssisted:true,assets,metadata:v.metadata})}
     const val={state:result.status==='sent'?'published':'accepted',id:result.id,channel,listingKey:listing.key,collection:v.link,at:new Date().toISOString(),...(photoOnly?{photoHashes:photos.map(x=>x.sha)}:{}),...(result.permalink?{permalink:result.permalink,providerTimestamp:result.providerTimestamp}:{})};
     await setSetting(key,val);health.channels[channel]={state:val.state,at:val.at};
    }catch{const reservation=await getSetting(key);if(reservation?.state==='claimed')await setSetting(key,{...reservation,state:'needsReview'});health.channels[channel]={state:'held-or-unconfirmed'};}
   }
   await setSetting(CONTROL,health);
  }finally{running=false}
 }
 return {sweep};
}
module.exports={config,makeClient,content,install,CONTROL};


