'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const c=require('./public/community-spotlight'),spot=require('./spotlights'),d=require('./discovery');
const day='2027-01-03',broker='Avani & Co Real Estate | Southern Sands',phone='251-229-3216';
assert.equal(c.week('2027-01-02'),'2026-12-27');assert.equal(c.week(day),day);
assert.equal(c.centralDay(new Date('2027-01-03T05:59:00Z')),'2027-01-02');
assert.equal(c.centralDay(new Date('2027-01-03T06:00:00Z')),day);
assert.equal(c.week('2027-02-30'),null);assert.equal(c.get('not-real'),null);
const seen=new Set();
for(let i=0;i<c.rows.length;i++){
 const date=new Date(Date.parse(day+'T00:00:00Z')+i*7*86400000).toISOString().slice(0,10),w=c.weekly(date);seen.add(w.id);
 for(let j=0;j<7;j++)assert.equal(c.weekly(new Date(Date.parse(date+'T00:00:00Z')+j*86400000).toISOString().slice(0,10)).id,w.id);
 assert.equal(c.get(w.id).path,w.path);
 assert.equal(new URL(w.source).protocol,'https:');assert.equal(new URL(w.amenitySource).protocol,'https:');
 const s=spot.plan(date,[],[]);assert.equal(s.community.id,w.id);assert.equal(s.path,w.path);assert.equal(spot.describe(s,'Accuracy fixture','Credit fixture').week,w.week);
 for(const ch of ['facebook','instagram','tiktok','youtube','pinterest','google-business']){
  const post=c.social(w,date,broker,phone)[ch];assert.equal(new URL(post.link).pathname,w.path);assert.equal(new URL(post.link).searchParams.get('utm_source'),ch);assert.match(post.caption,/Equal Housing Opportunity/);assert(post.caption.includes(w.feature)&&post.caption.includes(w.amenity));
  assert(!/sought.after|exclusive neighborhood|great schools|safe neighborhood|ideal for (?:families|seniors)|perfect for/i.test(post.caption));
 }
}
assert.equal(seen.size,c.rows.length);
for(let i=1;i<7;i++){const date=new Date(Date.parse(day+'T00:00:00Z')+i*86400000).toISOString().slice(0,10);assert.notEqual(spot.plan(date,[],[])?.kind,'community')}
const browser={};vm.createContext(browser);vm.runInContext(fs.readFileSync('public/community-spotlight.js','utf8'),browser);assert.equal(browser.bcCommunitySpotlight.weekly(day).id,c.weekly(day).id);
const html=fs.readFileSync('public/index.html','utf8');assert(html.includes('id="bc-weekly-community"'));assert(html.includes('bcCommunitySpotlight?.weekly()'));assert(html.includes('if(v.reviewRequired&&v.channels)'));
const routes={},reads=0;
d.install({app:{get(k,f){for(const route of Array.isArray(k)?k:[k])routes[route]=f}},siteIsPrivate:async()=>false,requireSession:async()=>({role:'broker'}),getSetting:async()=>null,setSetting:async()=>{throw Error('Unexpected write')},articlesPublic:async()=>[],articleSlugify:s=>s,growthReserve:async()=>{throw Error('Unexpected claim')},growthDay:()=>day,fetchListings:async()=>{throw Error('No MLS lookup needed')},accuracy:'Accuracy fixture',credit:'Credit fixture',analytics:async()=>({}),checkTemplate:()=>true,editorialTest:true});
async function publicPage(slug){let code=200,body='';const res={status(n){code=n;return this},set(){return this},type(){return this},send(x){body=x;return this},sendStatus(n){code=n;return this}};await routes['/discover/:slug']({params:{slug}},res);return {code,body}}
const src=fs.readFileSync('server.js','utf8'),start=src.indexOf('async function growthPrepareLink('),end=src.indexOf("app.post('/api/crm/growth-link'",start);
const ctx=vm.createContext({growthDay:()=>day,weeklyCommunities:c,BROKERAGE_NAME:broker,BROKERAGE_PHONE:phone,GROWTH_SOCIAL_ACCURACY:'Data deemed reliable, not guaranteed. Verify independently. Equal Housing Opportunity.',growthValidatePublic:(copy,link,listing)=>{assert(copy.includes(broker)&&copy.includes(phone)&&copy.includes('Data deemed reliable'));assert(!listing);assert.equal(new URL(link).pathname,c.weekly(day).path)}});
vm.runInContext(src.slice(start,end),ctx);
(async()=>{
 const x=c.weekly(day),active=await publicPage('community-spotlight');assert.equal(active.code,200);assert(active.body.includes(x.name)&&active.body.includes(x.source)&&active.body.includes(x.amenitySource));assert(active.body.includes('/homes')&&!active.body.includes('&amp;city=Fairhope'));assert.equal((await publicPage('community-does-not-exist')).code,404);
 const former=await publicPage('community-north-hills-at-fairhope');assert.equal(former.code,200);assert(former.body.includes('North Hills at Fairhope'));assert(former.body.includes('Official amenity resource'));
 const preview=await vm.runInContext("growthPrepareLink({day:growthDay()},{id:'local',state:'ready'},{name:'Broker'})",ctx);assert.equal(preview.community.id,x.id);assert.equal(preview.reviewRequired,true);assert.equal(preview.expectedCount,0);assert.equal(Object.keys(preview.channels).length,6);
 console.log('PASS weekly Central-time rotation, all 8 communities before repeat, permanent public pages and official references, neutral copy, six channel drafts with no MLS/lead/media sends, existing Sunday video planner, missing route rejection.');
})().catch(e=>{console.error(e);process.exitCode=1});
