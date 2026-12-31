'use strict';
const assert=require('node:assert/strict'),r=require('./growth-relocation'),p=require('./social-property'),g=require('./growth-intelligence');
const d='2026-12-20',m={id:'denver',variant:'a'},listing={key:'fixture',city:'Fairhope',price:1350000,waterfront:true,acres:1,beds:4,baths:3,sqft:2500,urls:['a'],agent:'Example',office:'Broker'};
const k=r.campaign(m,d),url=p.link(listing,'facebook',d,'jimmythies',m);
assert.equal(r.parse(k).name,'Denver, CO');assert.equal(r.parse('bamacoast_growth_reloc-fake-a_'+d),null);assert.equal(r.parse(k+'<script>'),null);
assert.equal(new URL(url).searchParams.get('utm_campaign'),k);
assert.equal(g.campaignIn(url,'facebook'),k);
const text=p.copy(listing,url,d,'Broker','251-229-3216','Accuracy','MLS');
assert(text.includes('Denver, CO')&&text.includes('Fairhope, AL')&&text.includes('#Denver')&&text.includes('#MovingToAlabama'));
assert(!text.includes('perfect for families'));
assert(!p.copy(listing,p.link(listing,'facebook',d),d,'Broker','251-229-3216','Accuracy','MLS').includes('#Denver'));
const keys=[0,1,2].map(i=>'facebook:'+r.campaign(m,'2026-12-'+(20+i)));
const data=r.summarize(Object.fromEntries(keys.map(k=>[k,10])),{[keys[0]]:2},{[keys[1]]:1});
assert.deepEqual(data.markets.denver,{views:30,registrations:2,inquiries:1,campaigns:3});
assert.deepEqual(data.variantsByChannel.facebook.a,data.markets.denver);
let seen=new Set(),variants=new Set(),local=0;
for(let i=0;i<400;i++){const day=new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);const p=r.pick(day,'youtube',null);if(p){seen.add(p.id);variants.add(p.variant)}else local++}
assert.equal(seen.size,r.cities.length);assert.equal(variants.size,3);assert.equal(local,200);
let exploited=false;for(let i=0;i<60;i++){const day=new Date(Date.UTC(2026,0,1+i)).toISOString().slice(0,10);const a=r.pick(day,'facebook',null,true),b=r.pick(day,'facebook',{checkedAt:new Date().toISOString(),relocation:data},true);if(a.id!==b.id){assert.equal(b.id,'denver');exploited=true}}
assert(exploited);
assert(g.dashboard({relocation:data}).includes('Denver, CO'));
const land=require('./listing-landing');
const html=land.page({City:'Fairhope',ListingKey:'fixture',StandardStatus:'Active',ListPrice:1350000},{key:'fixture',photos:[],brokerage:'Broker',phone:'251-229-3216',campaign:k,source:'facebook'});
assert(html.includes('/api/pv'));assert(html.includes('utm_campaign='+k));
// A real Discovery CTA must carry the shared creative label through the
// existing quiz capture. No actual view, signup, lead, or alert is emitted.
const fs=require('node:fs'),vm=require('node:vm'),discovery=require('./discovery');
const page=discovery.render(discovery.pages.find(x=>x.slug==='relocation'),[],'Accuracy','Credit',false,'ready');
const ds=page.match(/<script>([\s\S]+)<\/script>/)[1];
const site='https://bamacoast.com',campaign='bamacoast_growth_relocation_2027-01-01';
function linkThrough(content,tag=campaign){
 const links=[{href:site+'/?q=buy'},{href:site+'/?register=1'},{href:'https://example.com/'}];let beacon;
 const search='?'+new URLSearchParams({utm_source:'facebook',utm_campaign:tag,utm_content:content,fbclid:'synthetic-click-id'});
 vm.runInNewContext(ds,{location:{search,origin:site,pathname:'/discover/relocation'},document:{referrer:'',body:{dataset:{campaign}},querySelectorAll:()=>links,getElementById:()=>null},URL,URLSearchParams,Blob,navigator:{sendBeacon:(u,b)=>{beacon={u,b};return true}}});
 assert.equal(beacon.u,'/api/pv');assert.equal(links[2].href,'https://example.com/');
 return {url:new URL(links[0].href),register:new URL(links[1].href),beacon};
}
const direct=linkThrough('beach_photo_01');
assert.equal(direct.url.searchParams.get('q'),'buy');assert.equal(direct.url.searchParams.get('utm_content'),'beach_photo_01');
assert.equal(direct.url.searchParams.get('utm_campaign'),campaign);assert.equal(direct.url.searchParams.get('utm_source'),'facebook');assert.equal(direct.register.searchParams.get('utm_content'),'beach_photo_01');
assert.equal(direct.url.searchParams.has('fbclid'),false);
for(const bad of ['person@example.com','1234567890','beach_photo_'+ '9'.repeat(12),'beach_photo_01<script>','map_demo','Jane_Doe_1234'])assert.equal(linkThrough(bad).url.searchParams.has('utm_content'),false);
assert.equal(linkThrough('beach_photo_01','unknown_campaign').url.searchParams.has('utm_content'),false);
const homepage=fs.readFileSync('public/index.html','utf8'),start=homepage.indexOf('function quizOriginTouch(o){'),end=homepage.indexOf('captureCampaign();\ncaptureQuizOrigin();',start);
assert(start>=0&&end>start);
const remembered=new Map(),localStorage={getItem:k=>remembered.get(k)||null,setItem:(k,v)=>remembered.set(k,v)};
const context=vm.createContext({URL,URLSearchParams,Date,location:{search:direct.url.search,pathname:'/',hostname:'bamacoast.com'},document:{referrer:site+'/discover/relocation'},localStorage});
vm.runInContext(homepage.slice(start,end)+'\ncaptureCampaign();captureQuizOrigin();globalThis.orig=quizOriginMemory;',context);
assert.equal(context.orig.first.utm_source,'facebook');assert.equal(context.orig.first.utm_campaign,campaign);assert.equal(context.orig.first.utm_content,'beach_photo_01');assert.equal(context.orig.last.utm_content,'beach_photo_01');
assert.equal(context.orig.first.landedOn,'/');assert(!JSON.stringify(context.orig).includes('synthetic-click-id'));
const backend=fs.readFileSync('server.js','utf8'),bs=backend.indexOf('function quizOriginTouch(o){'),be=backend.indexOf('function quizRepresentation(lead){',bs);
assert(bs>=0&&be>bs);const backendContext=vm.createContext({URL,Date,origin:context.orig});
vm.runInContext(backend.slice(bs,be)+'\nglobalThis.cleaned=quizOriginCampaign(origin);',backendContext);
assert.equal(backendContext.cleaned.first.utm_content,'beach_photo_01');
assert.equal(backendContext.cleaned.last.utm_campaign,campaign);
console.log('PASS: Discovery forwards only supported shared campaign creative labels to the existing buyer quiz and signup; actual capture preserves the label with no new tracking or live lead.');
(async()=>{const db=new Map(),read=async k=>db.get(k),write=async(k,v)=>{db.set(k,v);return true};const a=await r.plan(d,'facebook',read,write,true);db.set('growthControl:reachIntelligence',{checkedAt:new Date().toISOString(),relocation:data});assert.deepEqual(await r.plan(d,'facebook',read,write,true),a);await assert.rejects(()=>r.plan(d,'facebook',async()=>null,async()=>false,true));console.log('PASS: 39-market rotation, stable per-day plan, campaign validation, real listing destination, signup tracking, tagged traffic/conversion aggregation, minimum-sample exploration/exploitation and local content preserved.')})().catch(e=>{console.error(e);process.exitCode=1});
