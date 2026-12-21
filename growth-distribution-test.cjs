'use strict';
const assert=require('node:assert/strict'),p=require('./social-property'),m=require('./growth-distribution');
const day='2026-12-20',urls=Array.from({length:10},(_,i)=>'https://media.perchwell.com/property_images/pictures/1/'+(100+i)+'/watermark/PI-fixture'+i+'.jpg');
const r=p.normalize({ListingKey:'fixture',StandardStatus:'Active',PropertyType:'Residential',ListPrice:900000,BedroomsTotal:4,BathroomsTotalDecimal:3.5,LivingArea:3000,City:'Fairhope',UnparsedAddress:'123 Fixture',ListOfficeName:'Fixture Realty'},urls);
assert.equal(m.config({}).enabled,false);const pin=m.content(r,'pinterest',day,'accuracy','board');assert.equal(pin.metadata.pinterest.url,pin.link);assert(pin.copy.includes('Fixture Realty'));assert(pin.copy.includes('Equal Housing Opportunity'));const google=m.content(r,'google-business',day);assert.equal(google.metadata.google.detailsWhatsNew.link,google.link);assert(!google.copy.includes('251-229-3216'));assert(m.content(r,'tiktok',day).metadata.tiktok.isBrandOrganic);
(async()=>{
 const igCfg=m.config({META_INSTAGRAM_ACCESS_TOKEN:'restricted-fixture',BC_INSTAGRAM_ACCESS_TOKEN:'legacy-token',BC_INSTAGRAM_ACCOUNT_ID:'1234',META_PAGE_ACCESS_TOKEN:'other-token'});
 assert.equal(igCfg.meta,'other-token');assert.equal(m.config({BC_INSTAGRAM_ACCESS_TOKEN:'legacy-token'}).igToken,'legacy-token');
 let username='make.alabama.home',quota=true;
 const igClient=m.makeClient(igCfg,async(url,opt)=>{assert.equal(opt.headers.Authorization,'Bearer restricted-fixture');const u=new URL(url);assert(u.pathname.startsWith('/v24.0/1234'));return new Response(JSON.stringify(u.pathname.endsWith('/content_publishing_limit')?{data:quota?[{quota_usage:0}]:[]}:{id:'1234',username}))});
 assert.equal(await igClient.igOK(),'1234');username='wrong';assert.equal(await igClient.igOK(),false);username='make.alabama.home';quota=false;assert.equal(await igClient.igOK(),false);
 const board={id:'internal',serviceId:'platform',name:'Alabama Gulf Coast Homes & Coastal Living',isShared:false};
 const boardCfg={board:'internal',channels:{pinterest:'pin'},buffer:'test'};
 const boardClient=m.makeClient(boardCfg,async()=>new Response(JSON.stringify({data:{channel:{metadata:{boards:[board]}}}})));
 assert(await boardClient.boardOK());assert.equal(boardCfg.board,'platform');assert(await boardClient.boardOK());
 board.isShared=true;assert.equal(await boardClient.boardOK(),false);
 board.isShared=false;board.name='Wrong board';assert.equal(await boardClient.boardOK(),false);
 
 const jpg=i=>{const b=Buffer.alloc(12000,i+1);b[0]=255;b[1]=216;b[2]=255;return b};
 const photos=urls.map((url,i)=>({url,sha:p.hash(jpg(i))}));
 const bytes=Buffer.alloc(12000);bytes.write('ftyp',4);const sha=p.hash(bytes),id='property-'+'a'.repeat(24),job={day,state:'staged',listing:r,photos,format:'cinematic-property-v2',id,path:'property/'+id+'.mp4',sha,proof:{sha256:sha,width:720,height:1280,qrVerified:true,factsChecked:true}};
 const db=new Map([['growthControl:propertyVideo:'+day,job]]), posted=[],cfg={enabled:true,org:'org',buffer:'test',channels:{tiktok:'tt',pinterest:'pi','google-business':'gb'},board:'board',ig:''};
 let current=r,priv=false,uploads=0;
 const client={channels:async()=>[{id:'tt',service:'tiktok'},{id:'pi',service:'pinterest'},{id:'gb',service:'googlebusiness'}],boardOK:async()=>true,asset:async()=>{uploads++;return 'asset'+uploads},post:async x=>{posted.push(x);return{id:'post'+posted.length,status:'sent'}},status:async()=>{},igOK:async()=>false};
 const net=async url=>url.startsWith('https://bamacoast.com')?new Response('See all 10 photos'):new Response(jpg(urls.indexOf(url)),{headers:{'content-type':'image/jpeg'}});
 const d={bucket:'private',storage:{getBucket:async()=>({data:{public:false}}),from:()=>({download:async()=>({data:new Blob([bytes])})})},config:cfg,client,net,getSetting:async k=>db.get(k),setSetting:async(k,v)=>{db.set(k,v);return true},growthReserve:async(k,v)=>{if(db.has(k))return false;db.set(k,{...v,state:'claimed'});return true},growthDay:()=>day,siteIsPrivate:async()=>priv,fetchExact:async()=>current};
 const app=m.install(d);priv=true;await app.sweep();assert.equal(posted.length,0);priv=false;current={...r,price:800000};await app.sweep();assert.equal(posted.length,0);db.delete(m.CONTROL);current=r;db.set('growthControl:instagramApprovedListings',[{key:r.key,office:r.office,rights:'brokerage-owned-approved'}]);await app.sweep();assert.equal(posted.length,3);assert.equal(posted[0].assets.length,1);assert(posted[0].assets[0].video);assert.equal(posted[1].assets.length,1);assert.equal(posted[2].assets.length,1);assert(posted.every(x=>x.schedulingType==='automatic'&&x.mode==='shareNow'));db.delete(m.CONTROL);await app.sweep();assert.equal(posted.length,3);assert.equal(db.get('growthDispatch:distribution:tiktok:'+day).state,'published');// Instagram photo-only worker: no video job, no rights without explicit opt-in.
 const igDb=new Map([['growthControl:distributionEnabled',{instagram:true}]]), igSent=[];
 const igWorker=m.install({...d,config:{...cfg,enabled:false,ig:'1234'},client:{...client,igOK:async()=> '1234',instagram:async(images,copy)=>{igSent.push({images,copy});return{id:'123456',status:'sent',permalink:'https://www.instagram.com/p/ABC123/',providerTimestamp:'2026-12-20T23:00:00Z'}}},getSetting:async k=>igDb.get(k),setSetting:async(k,v)=>{igDb.set(k,v);return true},growthReserve:async(k,v)=>{if(igDb.has(k))return false;igDb.set(k,{...v,state:'claimed'});return true}});
 const allowKey='growthControl:instagramApprovedListings',dispatchKey='growthDispatch:distribution:instagram:'+day;
 await igWorker.sweep();assert.equal(igSent.length,0);assert.equal(igDb.get(m.CONTROL).channels.instagram.state,'waiting-approved-property');
 igDb.set(allowKey,[{key:r.key,office:'Wrong Realty',rights:'brokerage-owned-approved'}]);igDb.delete(m.CONTROL);await igWorker.sweep();assert.equal(igSent.length,0);
 igDb.set(allowKey,[{key:r.key,office:r.office,rights:'brokerage-owned-approved'}]);igDb.delete(m.CONTROL);priv=true;await igWorker.sweep();assert.equal(igSent.length,0);
 priv=false;igDb.set('growthDispatch:distribution:instagram:2026-12-19',{listingKey:r.key,photoHashes:[photos[0].sha,photos[1].sha]});await igWorker.sweep();assert.equal(igSent.length,1);assert.equal(igSent[0].images.length,3);assert(!igSent[0].images.includes(urls[0]));assert(!igSent[0].images.includes(urls[1]));assert(igSent[0].copy.includes('Fixture Realty'));assert(igSent[0].copy.includes('123 Fixture'));assert(igSent[0].copy.includes('BamaCoast.com'));assert(igSent[0].copy.includes('251-229-3216'));assert(!igSent[0].copy.includes('https://'));assert(!igSent[0].copy.includes('utm_'));assert(igDb.get(dispatchKey).collection.includes('utm_source=instagram'));assert.equal(igDb.get(dispatchKey).state,'published');assert.equal(igDb.get(dispatchKey).permalink,'https://www.instagram.com/p/ABC123/');assert.equal(igDb.get(dispatchKey).photoHashes.length,3);
 igDb.delete(m.CONTROL);await igWorker.sweep();assert.equal(igSent.length,1);
 // Google Business and Pinterest are photo-only: verify no staged video needed,
 // exact approved office, opt-ins, unique hashes and no duplicate posting.
 const photoDb=new Map([['growthControl:distributionEnabled',{'google-business':true,pinterest:true,tiktok:true}], [allowKey,[{key:r.key,office:r.office,rights:'brokerage-owned-approved'}]]]), photoSent=[];
 const photoWorker=m.install({...d,config:{...cfg,enabled:false},client:{...client,post:async x=>{photoSent.push(x);return{id:'photo'+photoSent.length,status:'buffer'}},status:async id=>({id,status:'sent',channelId:id==='photo1'?'pi':'gb',externalLink:'https://example.com/'+id})},getSetting:async k=>photoDb.get(k),setSetting:async(k,v)=>{photoDb.set(k,v);return true},growthReserve:async(k,v)=>{if(photoDb.has(k))return false;photoDb.set(k,{...v,state:'claimed'});return true}});
 photoDb.set('growthDispatch:distribution:pinterest:2026-12-19',{listingKey:r.key,photoHashes:[photos[0].sha]});
 await photoWorker.sweep();assert.equal(photoSent.length,2);assert.equal(photoDb.get(m.CONTROL).channels.tiktok.state,'waiting-current-verified-property');
 assert.equal(photoSent[0].channelId,'pi');assert.equal(photoSent[1].channelId,'gb');assert(photoSent.every(x=>x.assets.length===1&&x.assets[0].image));assert(photoSent[0].metadata.pinterest.url.includes('utm_source=pinterest'));assert(photoSent[1].metadata.google.detailsWhatsNew.link.includes('utm_source=google-business'));assert(!photoSent[1].text.includes('251-229-3216'));
 assert.notEqual(photoDb.get('growthDispatch:distribution:pinterest:'+day).photoHashes[0],photos[0].sha);
 photoDb.delete(m.CONTROL);await photoWorker.sweep();assert.equal(photoSent.length,2);assert.equal(photoDb.get('growthDispatch:distribution:pinterest:'+day).state,'published');assert.equal(photoDb.get('growthDispatch:distribution:pinterest:'+day).permalink,'https://example.com/photo1');
  // Exercise the actual official API client end to end with mocked responses.
 const calls=[];let child=0;
 const api=m.makeClient(igCfg,async(url,opt)=>{const u=new URL(url),path=u.pathname.replace('/v24.0/','');calls.push({path,method:opt.method,body:opt.body});assert.equal(opt.headers.Authorization,'Bearer restricted-fixture');let out;
 if(path==='1234')out={id:'1234',username:'make.alabama.home'};else if(path==='1234/content_publishing_limit')out={data:[{quota_usage:0}]};else if(path==='1234/media'&&opt.body.get('is_carousel_item')==='true')out={id:String(++child+200)};else if(path==='1234/media'&&opt.body.get('media_type')==='CAROUSEL'){assert.equal(opt.body.get('children'),'201,202,203');assert.equal(opt.body.get('caption'),'Fixture caption');out={id:'300'}}else if(path==='300')out={status_code:'FINISHED'};else if(path==='1234/media_publish'){assert.equal(opt.body.get('creation_id'),'300');out={id:'400'}}else if(path==='400')out={id:'400',permalink:'https://www.instagram.com/p/ABC123/',timestamp:'2026-12-20T23:00:00Z'};else throw Error('Unexpected request');return new Response(JSON.stringify(out))});
 assert.equal(await api.igOK(),'1234');assert.deepEqual(await api.instagram(urls.slice(0,3),'Fixture caption'),{id:'400',status:'sent',permalink:'https://www.instagram.com/p/ABC123/',providerTimestamp:'2026-12-20T23:00:00Z'});assert.equal(calls.filter(x=>x.path==='1234/media_publish').length,1);
 console.log('PASS: opt-in, exact destination and facts, verified unique images, official platform-specific metadata, no duplicate dispatch, private-site hold. All providers mocked.')
})().catch(e=>{console.error(e);process.exitCode=1})


