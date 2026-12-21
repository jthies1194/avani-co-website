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
 const app=m.install(d);priv=true;await app.sweep();assert.equal(posted.length,0);priv=false;current={...r,price:800000};await app.sweep();assert.equal(posted.length,0);db.delete(m.CONTROL);current=r;await app.sweep();assert.equal(posted.length,3);assert.equal(posted[0].assets.length,1);assert(posted[0].assets[0].video);assert.equal(posted[1].assets.length,1);assert.equal(posted[2].assets.length,1);assert(posted.every(x=>x.schedulingType==='automatic'&&x.mode==='shareNow'));db.delete(m.CONTROL);await app.sweep();assert.equal(posted.length,3);assert.equal(db.get('growthDispatch:distribution:tiktok:'+day).state,'published');console.log('PASS: opt-in, exact destination and facts, verified unique images, official platform-specific metadata, no duplicate dispatch, private-site hold. All providers mocked.')
})().catch(e=>{console.error(e);process.exitCode=1})
