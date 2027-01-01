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

// Listing contacts must depend on an explicit verified current agent link,
// never on a stale browser referral or the campaign's historic sender label.
const brandingStart=homepage.indexOf('/* Public contact branding is contextual');
const brandingEnd=homepage.indexOf('function showReferralBar(){',brandingStart);
assert(brandingStart>=0&&brandingEnd>brandingStart);
const branding=homepage.slice(brandingStart,brandingEnd);
function referralFixture(query,answer,boot=null){
 const nodes=Object.fromEntries(['u-call','u-call-txt','detail-call','detail-contact-btn'].map(id=>[id,{}]));
 const stale=JSON.stringify({id:'former',name:'Former Agent',slug:'formeragent',phone:'251-555-0000'});
 const local=new Map([['agentReferral',stale]]),session=new Map([['agentReferral',stale]]);
 const storage=m=>({getItem:k=>m.get(k)||null,removeItem:k=>m.delete(k),setItem:(k,v)=>m.set(k,v)});
 let calls=0;
 const ctx=vm.createContext({window:{__OPEN_LISTING:boot},location:{search:query},document:{readyState:'complete',getElementById:id=>nodes[id]},URLSearchParams,AbortSignal,localStorage:storage(local),sessionStorage:storage(session),fetch:async(url,o)=>{calls++;assert.equal(o.cache,'no-store');return typeof answer==='function'?answer(url):{ok:!!answer,json:async()=>({ok:!!answer,agent:answer})}}});
 vm.runInContext(branding,ctx);
 return {nodes,local,session,ctx,calls:()=>calls,resolve:()=>vm.runInContext('resolveAgentFromQuery()',ctx)};
}
(async()=>{
 const active={id:'active',name:'Active Agent',slug:'activeagent',phone:'251-555-0123'};
 const normal=referralFixture('',active);
 assert.equal(normal.nodes['detail-call'].textContent,'Call an agent · 251-229-3216');
 assert.equal(normal.nodes['detail-contact-btn'].textContent,'Contact an agent about this home');
 assert.equal(normal.nodes['detail-call'].href,'tel:2512293216');
 assert.equal(normal.local.has('agentReferral'),false);assert.equal(normal.session.has('agentReferral'),false);
 await normal.resolve();assert.equal(normal.calls(),0);
 const expired=referralFixture('?agent=formeragent',null);await expired.resolve();
 assert.equal(expired.nodes['detail-contact-btn'].textContent,'Contact an agent about this home');
 assert.equal(vm.runInContext('getAgentReferral()',expired.ctx),null);
 const branded=referralFixture('?agent=activeagent',active);assert.match(branded.nodes['detail-call'].textContent,/Call an agent/);
 await branded.resolve();assert.equal(branded.nodes['detail-call'].textContent,'Call Active · 251-555-0123');
 assert.equal(branded.nodes['detail-contact-btn'].textContent,'Message Active about this home');
 assert.equal(branded.nodes['detail-call'].href,'tel:2515550123');
 assert.equal(branded.nodes['u-call'].href,'tel:2512293216');
 assert.equal(branded.local.has('agentReferral'),false);
 await branded.resolve();assert.equal(branded.calls(),1);
 const growth=referralFixture('?agent=activeagent&utm_campaign=bamacoast_growth_relocation_2027-01-01',active);
 await growth.resolve();assert.equal(growth.calls(),0);assert.match(growth.nodes['detail-call'].textContent,/Call an agent/);
 const boot=referralFixture('',active,{agent:'activeagent'});await boot.resolve();assert.match(boot.nodes['detail-call'].textContent,/Call Active/);
 const bad=referralFixture('?agent=activeagent',{...active,active:false});await bad.resolve();assert.match(bad.nodes['detail-call'].textContent,/Call an agent/);
 let finish;const race=referralFixture('?agent=activeagent',()=>new Promise(r=>finish=r));const pending=race.resolve();vm.runInContext('clearAgentReferral()',race.ctx);finish({ok:true,json:async()=>({ok:true,agent:active})});await pending;assert.match(race.nodes['detail-call'].textContent,/Call an agent/);
 const generic=land.page({City:'Fairhope',ListingKey:'fixture'},{key:'fixture',agent:'formeragent',phone:'251-229-3216',credit:'Listed by: Fixture office',brokerage:'Broker'});
 assert.match(generic,/Call an agent · 251-229-3216/);assert.match(generic,/Contact an agent/);assert.match(generic,/Listed by: Fixture office/);assert.doesNotMatch(generic,/formeragent|Call Jimmy|Ask Jimmy/);
 const named=land.page({City:'Fairhope',ListingKey:'fixture'},{key:'fixture',agent:'activeagent',sharedBy:active,phone:'251-229-3216',credit:'Listed by: Fixture office',brokerage:'Broker'});
 assert.match(named,/Call Active · 251-555-0123/);assert.match(named,/Message Active/);assert.match(named,/name="agent" value="activeagent"/);
 const lookup=backend.slice(backend.indexOf('async function agentBySlugFull('),backend.indexOf("app.post('/api/listing-inquiry'"));
 const agents=[{id:'active',name:'Active Agent',active:true},{id:'former',name:'Former Agent',active:false},{id:'hidden',name:'Hidden Agent',active:true}];
 const srv=vm.createContext({supabase:{from:()=>({select:async()=>({data:agents})})},slugify:v=>String(v).toLowerCase().replace(/[^a-z0-9]/g,''),agentPublicMap:async()=>({hidden:false}),agentIsPublic:(m,i)=>m[i]!==false,getSetting:async()=>({}),BROKERAGE_PHONE:'251-229-3216',console});
 vm.runInContext(lookup,srv);
 assert.equal((await vm.runInContext("agentBySlugFull('activeagent')",srv)).id,'active');
 assert.equal(await vm.runInContext("agentBySlugFull('formeragent')",srv),null);
 assert.equal(await vm.runInContext("agentBySlugFull('hiddenagent')",srv),null);
 assert.match(backend,/const senderName = sender\?\.name \|\| ''/);
 assert.match(backend,/const senderSlug = sender\?\.slug \|\| ''/);
 console.log('PASS: stale local/session identity discarded, public and expired links neutral, explicit active agent links preserve contact, public campaigns neutral, verification race handled, server listing and list branding preserve MLS credit.');
})().catch(e=>{console.error(e);process.exitCode=1});

require('./community-spotlight-test.cjs');

require('./community-spotlight-feature-test.cjs');

require('./lead-routing-test.cjs');
require('./account-signup-capture-test.cjs');

require('./area-landing-test.cjs');
require('./builder-directory-test.cjs');
require('./buyer-loans-test.cjs');
