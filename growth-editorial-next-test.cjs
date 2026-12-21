'use strict';
const assert=require('node:assert/strict'), m=require('./growth-editorial-next');
const prefix='growthDispatch:editorial:'+m.BATCH+':';
const db=new Map([['growthControl:settings',{facebook:true}],['growthControl:distributionEnabled',{instagram:true,pinterest:true,'google-business':true}],['growthControl:instagramApprovedListings',[{key:'c4a810dfda0bb772e7b3694fdb9e4e3f',office:'Avani & Co RE Southern Sands',rights:'brokerage-owned-approved'}]]]);
const rows=[
 ['d4211e184844f878aa2c33dd5ca4e441','33349 River Road','Blue Heron Realty',3600000,{BedroomsTotal:4,BathroomsTotalDecimal:4.5,LivingArea:3302}],
 ['f0aea8d6bba58315e4010d4ae4037216','214 Tensaw Avenue','Bellator Real Estate, LLC Beckham Partners',1095000,{BedroomsTotal:3,BathroomsTotalDecimal:3,LivingArea:2003,BALDWIN_ConstructionStatus:'NewConstruction'}],
 ['726b4d1739b42958d3e729d4ce1b373b','18294 Treasure Oaks Road',"Crescent Sotheby's Intl Rty-Gulf Shores",1999999,{BedroomsTotal:4,BathroomsTotalDecimal:3.5,LivingArea:3811,OriginalListPrice:2189900}],
 ['c4a810dfda0bb772e7b3694fdb9e4e3f','1516 Sandpiper Lane','Avani & Co RE Southern Sands',500000,{BedroomsTotal:3,BathroomsTotalDecimal:2,LivingArea:1248}]
];
let now=Date.parse('2026-12-21T05:00:00Z'),priv=true,badAsset=false,badFacts=false,fbCount=0,igCount=0,bufferCount=0;
const res=j=>new Response(JSON.stringify(j),{status:200,headers:{'Content-Type':'application/json'}});
const net=async(url,opt={})=>{
 const u=new URL(url);
 if(u.hostname==='bamacoast.com'){
  if(u.pathname.startsWith('/campaign-creative/'))return new Response(badAsset?'wrong':m.creative(m.plan.find(([k])=>m.pathFor(k)===u.pathname)?.[0]));
  if(u.pathname==='/api/search'){let r=rows.find(x=>x[1]===u.searchParams.get('city'));assert(r);return res({value:[{ListingKey:r[0],StandardStatus:'Active',ListOfficeName:r[2],ListPrice:badFacts?r[3]+1:r[3],...r[4]}]})}
  const r=rows.find(x=>u.pathname==='/listing/'+x[0]);assert(r,u.pathname);return new Response(u.pathname+' Interested in this home? class="status">Active</div> '+r[1]+' class="price">$'+r[3].toLocaleString('en-US')+'</p>');
 }
 assert.equal(u.hostname,'graph.facebook.com');
 if(u.pathname.endsWith('/me'))return res({id:'123'});
 if(u.pathname.endsWith('/photos')){fbCount++;return res({id:'1001',post_id:'123_1001'})}
 if(u.pathname.endsWith('/media'))return res({id:'2001'});
 if(u.pathname.endsWith('/media_publish')){igCount++;return res({id:'3001'})}
 if(u.pathname.endsWith('/2001'))return res({status_code:'FINISHED'});
 if(u.pathname.endsWith('/3001'))return res({id:'3001',permalink:'https://www.instagram.com/p/test/'});
 if(u.pathname.endsWith('/123_1001'))return res({id:'123_1001',permalink_url:'https://www.facebook.com/test'});
 throw Error('unexpected network '+u.pathname)
};
const cfg={page:'123',meta:'fake',ig:'456',igToken:'fake',channels:{pinterest:'pin123','google-business':'gb123'},board:'board123'};
const client={igOK:async()=>true,igBioOK:async()=>true,channels:async()=>[{id:'pin123',service:'pinterest'},{id:'gb123',service:'googlebusiness'}],boardOK:async()=>true,asset:async x=>{assert(x.bytes.length>8000);return 'asset1'},post:async p=>{assert(['pin123','gb123'].includes(p.channelId));bufferCount++;return {id:'buffer'+bufferCount,status:'accepted'}},status:async id=>({id,status:'sent',channelId:Number(id.replace('buffer',''))%2===1?'pin123':'gb123'})};
let handler;const d={app:{get(paths,fn){handler=fn}},editorialTest:true,editorialConfig:cfg,editorialNet:net,editorialClient:client,editorialNow:()=>now,siteIsPrivate:async()=>priv,getSetting:async k=>db.get(k),setSetting:async(k,v)=>{db.set(k,v);return true},growthReserve:async(k,v)=>{if(db.has(k))return false;db.set(k,{...v,state:'claimed',at:new Date(now).toISOString()});return true},growthDay:()=>new Date(now).toISOString().slice(0,10)};
(async()=>{
 const w=m.install(d);
 for(const k of ['newbuild','reductions','relocation','newlistings'])assert(m.creative(k));
 await w.sweep();assert(!db.has(prefix+'start'));
 priv=false;badAsset=true;await w.sweep();assert(!db.has(prefix+'start'));
 badAsset=false;await w.sweep();assert(db.has(prefix+'start'));assert.equal(fbCount,0);
 const start=now;const at=h=>{now=start+h*3600000};
 const consentKey='growthControl:externalListingConsents',channelSet=['facebook','instagram','pinterest','google-business'];
 const consents=rows.slice(0,3).map((r,i)=>({listingKey:r[0],office:r[2],assetSha:require('node:crypto').createHash('sha256').update(m.creative(['newlistings','newbuild','reductions'][i])).digest('hex'),listingBrokerConsent:true,photoReuse:true,websiteCreative:true,consentReference:'Synthetic broker permission fixture',confirmedAt:new Date(start).toISOString(),channels:channelSet}));
 async function served(k){let code=200;const response={set(){return this},sendStatus(n){code=n;return this},type(){return this},send(){return this}};await handler({path:m.pathFor(k)},response);return code}
 assert.equal(await served('newlistings'),404);assert.equal(await served('newbuild'),404);assert.equal(await served('reductions'),404);assert.equal(await served('relocation'),200);
 at(36);await w.sweep();assert.equal(fbCount,0);assert(!db.has(prefix+'newlistings:facebook'));
 db.set(consentKey,[{...consents[0],office:'Wrong Realty'}, {...consents[0],photoReuse:false}, {...consents[0],assetSha:'wrong'}, {...consents[0],validThrough:new Date(start).toISOString()}]);await w.sweep();assert.equal(fbCount,0);assert.equal(await served('newlistings'),404);
 db.set(consentKey,[{...consents[0],channels:['instagram']}]);await w.sweep();assert.equal(fbCount,0);assert(!db.has(prefix+'newlistings:facebook'));
 db.set(consentKey,consents);assert.equal(await served('newlistings'),200);
 at(35);await w.sweep();assert.equal(fbCount,0);
 let count=0;
 for(const [k,ch,h] of m.plan){
  at(h);if(k==='relocation')db.delete(consentKey);const before=fbCount+igCount+bufferCount;
  badFacts=true;await w.sweep();assert.equal(fbCount+igCount+bufferCount,before);
  badFacts=false;await w.sweep();
  if(true){count++;assert.equal(fbCount+igCount+bufferCount,count);assert(db.has(prefix+k+':'+ch));}
  else{assert(!db.has(prefix+k+':'+ch));assert.equal(fbCount+igCount+bufferCount,count);}
  await w.sweep();assert.equal(fbCount+igCount+bufferCount,count)
 }
 assert.equal(count,16);
 at(169);await w.sweep();assert.equal(fbCount+igCount+bufferCount,count);
 for(const [k,ch] of m.plan){const x=m.content(k,ch,'2026-12-23','board123');assert(x.link.includes('utm_source='+ch));assert(x.link.includes('/listing/'));assert(x.copy.includes('Equal Housing Opportunity.'));if(ch==='instagram'){assert(x.copy.includes('Tap the link in our bio'));assert(!x.copy.includes('https://'));assert(!x.copy.includes('utm_'));assert(x.copy.includes(({newbuild:'214 Tensaw Avenue',reductions:'18294 Treasure Oaks Road',relocation:'1516 Sandpiper Lane Unit 209',newlistings:'33349 River Road'})[k]));}if(ch==='pinterest')assert(x.copy.length<=500);}
 console.log('PASS: exact listing broker and photo permission, public creative hold, current facts, channel and stagger gates; no real provider calls or writes.');
})().catch(e=>{console.error(e);process.exitCode=1});
