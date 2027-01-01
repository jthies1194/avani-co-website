'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), d=require('./discovery'), b=require('./builder-directory');
assert(b.rows.length>=13);for(const name of ['D.R. Horton','Lennar','Adams Homes','DSLD Homes','Maronda Homes','Tower Homes','Crocker Homes','Farmstead Built','Meritage Homes'])assert(b.rows.some(x=>x.name===name));
const routes=[];let privateMode=false;
d.install({app:{get:(path,fn)=>routes.push({path,fn})},siteIsPrivate:async()=>privateMode,fetchListings:async()=>{throw Error('No listings for directory/profile')},accuracy:'Accuracy fixture · Equal Housing Opportunity',credit:'IDX fixture'});
const route=routes.find(x=>Array.isArray(x.path)).fn;
async function page(slug){let body='',status=200;const res={status:c=>{status=c;return res},set:()=>res,type:()=>res,send:r=>{body=r;return res},sendStatus:c=>{status=c;return res}};await route({params:{slug}},res);return {body,status}}
(async()=>{
 const home=fs.readFileSync('public/index.html','utf8');assert(home.includes('href="/discover/custom-builders"'));assert(home.includes('New-build consultation'));
 const hub=await page('custom-builders');assert.equal(hub.status,200);assert(hub.body.includes('Meet the Builders of Baldwin County'));assert(hub.body.includes('Talk to a local buyer’s agent first.'));assert(hub.body.includes('href="/?ask=new-construction"'));assert(hub.body.includes('href="tel:2512293216"'));assert(hub.body.includes('Contact an agent →'));assert(hub.body.includes('/assets/builder-guide/dr-horton.jpg'));assert(hub.body.includes('Source: D.R. Horton'));assert(hub.body.includes('Source: Farmstead Built'));assert(hub.body.includes('name="viewport"'));assert(hub.body.includes('@media(max-width:530px)'));
 for(const x of b.rows){assert(hub.body.includes(x.path));assert(hub.body.includes('/assets/builder-guide/'+x.id+'.jpg'));assert(fs.existsSync('public/assets/builder-guide/'+x.id+'.jpg'));assert(!hub.body.includes('href="'+x.url+'"'));assert(d.pathList().includes(x.path));assert.equal(new URL(x.url).protocol,'https:');const profile=await page('builder-'+x.id);assert.equal(profile.status,200);assert(profile.body.includes(x.name));assert(profile.body.includes('/assets/builder-guide/'+x.id+'.jpg'));assert(profile.body.includes('href="/?ask=builder-'+x.id+'"'));assert(profile.body.includes('Contact an agent about this builder →'));assert(profile.body.includes('href="'+x.url+'"'));assert(profile.body.indexOf('Talk to a local buyer’s agent first.')<profile.body.indexOf('href="'+x.url+'"'));assert(profile.body.includes('You are free to choose your representation and contact any builder directly.'));assert(profile.body.includes('Avani &amp; Co Real Estate | Southern Sands'));assert(profile.body.includes('Equal Housing Opportunity.'));assert(!profile.body.includes('Jimmy Thies'));assert(home.includes(x.id));}
 assert.equal((await page('builder-does-not-exist')).status,404);assert.equal((await page('builder-incentives')).status,200);
 privateMode=true;assert.equal((await page('custom-builders')).status,404);assert.equal((await page('builder-lennar')).status,404);
 console.log('PASS: 13 verified-source local builders, responsive hub and individual profile routing, first-contact warning before external site, actual builder-specific contact modal, representation freedom, tracking-compatible inquiry links, no name leakage and private-site guard. No lead sends.');
})().catch(e=>{console.error(e);process.exitCode=1});

// The complete directory is the share destination from either the hub or a
// specific builder; filtering is local only and preserves all representation advice.
(async()=>{
 const vm=require('node:vm'),hub=d.render(d.pages.find(x=>x.kind==='builders'),[],'Accuracy','IDX',false,'ready');
 assert.match(hub,/Before you walk into a model home/);
 assert.match(hub,/not an all-inclusive list of Baldwin County builders/);assert.match(hub,/starting point, not a complete list/);assert.match(hub,/Know a builder we missed/);assert.equal((hub.match(/class="tile builder-card"[^>]*><figure class="builder-photo"/g)||[]).length,b.rows.length);assert.match(hub,/No account or contact information needed/);assert.match(hub,/id="builder-suggestion"/);
 assert.match(hub,/Share full builder directory/);
 assert.match(hub,/property="og:image" content="https:\/\/bamacoast.com\/assets\/builders-social-card-photo.jpg"/);
 assert.match(hub,/property="og:image:width" content="1200"/);
 assert(fs.existsSync('public/assets/builders-social-card-photo.jpg'));
 const url='https://bamacoast.com/discover/custom-builders';
 assert(hub.includes('value="'+url+'"'));assert(hub.includes('href="#community-builders"'));assert(hub.includes('href="#custom-builders"'));
 const html=b.render({builder:b.get('lennar'),origin:'https://bamacoast.com',baseCss:'',script:'',campaign:'fixture',disclaimer:'Accuracy',credit:'IDX'});
 assert(html.includes('value="'+url+'"'));assert(html.includes('Talk to a local buyer’s agent first.'));
 const script=hub.match(/<script>([\s\S]+)<\/script>/)[1],input={value:'',addEventListener:(_,fn)=>handlers.search=fn,focus(){}},clear={addEventListener:(_,fn)=>handlers.clear=fn},count={},empty={},status={},field={value:url,dataset:{label:'Builder directory'}},handlers={};
 const cards=b.rows.map(x=>({textContent:x.name+' '+x.area+' '+x.summary,type:x.type,hidden:false}));
 const groups=['community','custom'].map(type=>({hidden:false,querySelectorAll:()=>cards.filter(x=>x.type===type)}));
 const el={'builder-search':input,'builder-clear':clear,'builder-count':count,'builder-no-results':empty,'community-share':{addEventListener:(_,fn)=>handlers.share=fn},'community-copy':{addEventListener:(_,fn)=>handlers.copy=fn},'community-share-status':status,'community-share-link':field};
 let shared,copied;
 vm.runInNewContext(script,{location:{search:'',pathname:'/discover/custom-builders',origin:'https://bamacoast.com'},document:{title:'Meet the Builders',referrer:'',body:{dataset:{campaign:'bamacoast_growth_build-education_2027-01-01'}},getElementById:k=>el[k],querySelectorAll:k=>k==='.builder-group'?groups:[]},URL,URLSearchParams,Blob,navigator:{sendBeacon(){},share:async v=>{shared=v;},clipboard:{writeText:async v=>{copied=v;}}}});
 input.value='lennar';handlers.search();assert.equal(cards.filter(x=>!x.hidden).length,1);assert.equal(count.textContent,'1 featured builder to explore');
 input.value='sample-does-not-exist';handlers.search();assert(!empty.hidden);assert(groups.every(g=>g.hidden));
 handlers.clear();assert.equal(cards.filter(x=>!x.hidden).length,b.rows.length);assert(empty.hidden);
 await handlers.share();assert.equal(shared.url,url);await handlers.copy();assert.equal(copied,url);assert.equal(status.textContent,'Builder directory link copied.');
 console.log('PASS full-directory sharing, custom social preview, path choices, live filtering and reset, no external submissions.');
})().catch(e=>{console.error(e);process.exitCode=1});

for(const entry of JSON.parse(fs.readFileSync('public/assets/builder-guide/sources.json','utf8')).sources){assert(fs.existsSync('public/assets/builder-guide/'+entry.id+'.jpg'));assert.equal(new URL(entry.url).protocol,'https:');}
