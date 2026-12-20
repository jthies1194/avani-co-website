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
(async()=>{const db=new Map(),read=async k=>db.get(k),write=async(k,v)=>{db.set(k,v);return true};const a=await r.plan(d,'facebook',read,write,true);db.set('growthControl:reachIntelligence',{checkedAt:new Date().toISOString(),relocation:data});assert.deepEqual(await r.plan(d,'facebook',read,write,true),a);await assert.rejects(()=>r.plan(d,'facebook',async()=>null,async()=>false,true));console.log('PASS: 39-market rotation, stable per-day plan, campaign validation, real listing destination, signup tracking, tagged traffic/conversion aggregation, minimum-sample exploration/exploitation and local content preserved.')})().catch(e=>{console.error(e);process.exitCode=1});
