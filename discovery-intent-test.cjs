'use strict';
const assert=require('node:assert/strict'),vm=require('node:vm'),d=require('./discovery');
const fixture={key:'synthetic-active-listing',address:'Synthetic address',price:345000,facts:'5 beds · 3 baths',credit:'Synthetic brokerage'};
const p=k=>d.pages.find(x=>x.kind===k);
const seller=d.render(p('seller'),[],'Verify details','Credit',false,'ready');
assert(seller.includes('Request my free home valuation'));
assert(seller.includes('href="/?q=sell"'));
assert(seller.includes('A broker opinion is not an appraisal'));
assert(seller.includes('comparative market analysis'));
const hub=d.render(null,[],'Verify details','Credit',false,'ready');
for(const path of ['/discover/five-bedroom-homes-under-400k','/discover/newly-listed-homes','/discover/sell-your-home','/homes/gulf-shores'])assert(hub.includes('href="'+path+'"'));
assert(d.pathList().includes('/discover/five-bedroom-homes-under-400k'));
assert(d.pathList().includes('/discover/newly-listed-homes'));
assert.equal(new Set(d.pathList()).size,d.pathList().length);
for(const kind of ['family','new','luxury']){
 const h=d.render(p(kind),[fixture],'Verify details','Credit',false,'ready');
 assert(h.includes('Synthetic address'));assert(h.includes('Synthetic brokerage'));
 assert(h.includes('href="/?listing=synthetic-active-listing"'));
 const unavailable=d.render(p(kind),[],'','',false,'unavailable');assert(unavailable.includes('temporarily unavailable'));
}
const script=hub.match(/<script>([\s\S]+)<\/script>/)[1];
const link={href:'https://bamacoast.com/?q=buy'};let sent;
vm.runInNewContext(script,{location:{search:'?utm_source=instagram&utm_campaign=bamacoast_growth_reloc-st-paul-b_2026-12-20',pathname:'/discover'},document:{referrer:'',body:{dataset:{campaign:'bamacoast_growth_buyer_2026-12-20'}},querySelectorAll:()=>[link],getElementById:()=>null},URL,URLSearchParams,Blob,navigator:{sendBeacon:(url,body)=>{sent=body;return true}}});
assert(link.href.includes('utm_source=instagram'));assert(link.href.includes('utm_campaign=bamacoast_growth_reloc-st-paul-b_2026-12-20'));assert(link.href.includes('q=buy'));assert(sent);
const routes=[];let privateMode=false,called=[];
d.install({app:{get:(path,fn)=>routes.push({path,fn})},siteIsPrivate:async()=>privateMode,fetchListings:async kind=>{called.push(kind);return {rows:[fixture],state:'ready'}},accuracy:'Verify details',credit:'Credit'});
const route=routes.find(x=>Array.isArray(x.path)).fn;
async function check(slug){let body,status=200;const res={status:c=>{status=c;return res},set:()=>res,type:()=>res,send:b=>{body=b;return res},sendStatus:c=>{status=c;return res}};await route({params:{slug}},res);return {body,status}}
(async()=>{
 for(const slug of ['five-bedroom-homes-under-400k','newly-listed-homes','luxury-homes']){const r=await check(slug);assert.equal(r.status,200);assert(r.body.includes('Synthetic address'))}
 assert.deepEqual(called,['family','new','luxury']);
 privateMode=true;assert.equal((await check('five-bedroom-homes-under-400k')).status,404);
 assert.equal((await check('missing')).status,404);
 console.log('PASS: targeted landing pages, seller CTA, sitemap, MLS routing, unavailable state, private-site guard, Instagram and relocation tracking. Synthetic records only.');
})().catch(e=>{console.error(e);process.exitCode=1});
