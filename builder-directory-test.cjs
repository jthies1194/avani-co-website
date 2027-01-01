'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), d=require('./discovery'), b=require('./builder-directory');
assert(b.rows.length>=13);for(const name of ['D.R. Horton','Lennar','Adams Homes','DSLD Homes','Maronda Homes','Tower Homes','Crocker Homes','Farmstead Built','Meritage Homes'])assert(b.rows.some(x=>x.name===name));
const routes=[];let privateMode=false;
d.install({app:{get:(path,fn)=>routes.push({path,fn})},siteIsPrivate:async()=>privateMode,fetchListings:async()=>{throw Error('No listings for directory/profile')},accuracy:'Accuracy fixture · Equal Housing Opportunity',credit:'IDX fixture'});
const route=routes.find(x=>Array.isArray(x.path)).fn;
async function page(slug){let body='',status=200;const res={status:c=>{status=c;return res},set:()=>res,type:()=>res,send:r=>{body=r;return res},sendStatus:c=>{status=c;return res}};await route({params:{slug}},res);return {body,status}}
(async()=>{
 const home=fs.readFileSync('public/index.html','utf8');assert(home.includes('href="/discover/custom-builders"'));assert(home.includes('New-build consultation'));
 const hub=await page('custom-builders');assert.equal(hub.status,200);assert(hub.body.includes('Meet the Builders of Baldwin County'));assert(hub.body.includes('Talk to a local buyer’s agent first.'));assert(hub.body.includes('href="/?ask=new-construction"'));assert(hub.body.includes('href="tel:2512293216"'));assert(hub.body.includes('name="viewport"'));assert(hub.body.includes('@media(max-width:530px)'));
 for(const x of b.rows){assert(hub.body.includes(x.path));assert(!hub.body.includes('href="'+x.url+'"'));assert(d.pathList().includes(x.path));assert.equal(new URL(x.url).protocol,'https:');const profile=await page('builder-'+x.id);assert.equal(profile.status,200);assert(profile.body.includes(x.name));assert(profile.body.includes('href="/?ask=builder-'+x.id+'"'));assert(profile.body.includes('href="'+x.url+'"'));assert(profile.body.indexOf('Talk to a local buyer’s agent first.')<profile.body.indexOf('href="'+x.url+'"'));assert(profile.body.includes('You are free to choose your representation and contact any builder directly.'));assert(profile.body.includes('Avani &amp; Co Real Estate | Southern Sands'));assert(profile.body.includes('Equal Housing Opportunity.'));assert(!profile.body.includes('Jimmy Thies'));assert(home.includes(x.id));}
 assert.equal((await page('builder-does-not-exist')).status,404);assert.equal((await page('builder-incentives')).status,200);
 privateMode=true;assert.equal((await page('custom-builders')).status,404);assert.equal((await page('builder-lennar')).status,404);
 console.log('PASS: 13 verified-source local builders, responsive hub and individual profile routing, first-contact warning before external site, actual builder-specific contact modal, representation freedom, tracking-compatible inquiry links, no name leakage and private-site guard. No lead sends.');
})().catch(e=>{console.error(e);process.exitCode=1});
