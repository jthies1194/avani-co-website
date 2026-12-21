'use strict';
const assert=require('node:assert/strict'), m=require('./growth-editorial');
const prefix='growthDispatch:editorial:'+m.BATCH+':';
const db=new Map([['growthControl:settings',{facebook:true}],['growthControl:distributionEnabled',{instagram:true,pinterest:true,'google-business':true}]]);
let bioOK=true;let now=Date.parse('2026-12-21T05:00:00Z'),priv=true,badAsset=false,fbCount=0,igCount=0,bufferCount=0,failOnce=false;
const res=(j)=>new Response(JSON.stringify(j),{status:200,headers:{'Content-Type':'application/json'}});
const net=async(url,opt={})=>{
 const u=new URL(url);
 if(u.hostname==='bamacoast.com'){
  if(u.pathname.startsWith('/campaign-creative/'))return new Response(badAsset?'wrong':m.creative(u.pathname.endsWith('buyer.jpg')?'buyer':'seller'));
  return new Response(u.pathname+' Alert me to 5+ bedroom homes up to $400K Request my free home valuation <article class="listing">');
 }
 assert.equal(u.hostname,'graph.facebook.com');
 if(u.pathname.endsWith('/me'))return res({id:'123'});
 if(u.pathname.endsWith('/photos')){fbCount++;if(failOnce){failOnce=false;throw Error('ambiguous provider');}return res({id:'1001',post_id:'123_1001'})}
 if(u.pathname.endsWith('/media'))return res({id:'2001'});
 if(u.pathname.endsWith('/media_publish')){igCount++;return res({id:'3001'});}
 if(u.pathname.endsWith('/2001'))return res({status_code:'FINISHED'});
 if(u.pathname.endsWith('/3001'))return res({id:'3001',permalink:'https://www.instagram.com/p/test/'});
 if(u.pathname.endsWith('/123_1001'))return res({id:'123_1001',permalink_url:'https://www.facebook.com/test'});
 throw Error('unexpected network '+u.pathname)
};
const app={get(){}};
const cfg={page:'123',meta:'test-not-a-real-token',ig:'456',igToken:'test-not-a-real-token',channels:{pinterest:'pin123','google-business':'gb123'},board:'board123'};
const client={igOK:async()=>true,igBioOK:async()=>bioOK,channels:async()=>[{id:'pin123',service:'pinterest'},{id:'gb123',service:'googlebusiness'}],boardOK:async()=>true,asset:async x=>{assert(x.bytes.length>8000);return 'asset1'},post:async p=>{assert(p.channelId==='pin123'||p.channelId==='gb123');bufferCount++;return {id:'buffer'+bufferCount,status:'accepted'}},status:async id=>({id,status:'sent',channelId:id==='buffer1'||id==='buffer3'?'pin123':'gb123',externalLink:id==='buffer1'||id==='buffer3'?'https://www.pinterest.com/pin/123/':'https://local.google.com/place?id=123'})};
const d={app,editorialTest:true,editorialConfig:cfg,editorialNet:net,editorialClient:client,editorialNow:()=>now,siteIsPrivate:async()=>priv,getSetting:async k=>db.get(k),setSetting:async(k,v)=>{db.set(k,v);return true},growthReserve:async(k,v)=>{if(db.has(k))return false;db.set(k,{...v,state:'claimed',at:new Date(now).toISOString()});return true},growthDay:()=>new Date(now).toISOString().slice(0,10)};
(async()=>{
 assert(m.creative('buyer'));assert(m.creative('seller'));assert(!m.creative('unknown'));
 const w=m.install(d);
 await w.sweep();assert(!db.has(prefix+'start'));
 priv=false;badAsset=true;await w.sweep();assert(!db.has(prefix+'start'));
 badAsset=false;await w.sweep();assert.equal(fbCount,1);assert.equal(db.get(prefix+'buyer:facebook').state,'published');
 await w.sweep();assert.equal(fbCount,1);assert.equal(igCount,0);
 now+=8*3600000;bioOK=false;await w.sweep();assert.equal(igCount,0);assert(!db.has(prefix+'buyer:instagram'));bioOK=true;await w.sweep();assert.equal(igCount,1);assert(m.content('buyer','instagram','2026-12-21').copy.includes('Tap the link in our bio'));
 now+=2*3600000;await w.sweep();assert.equal(bufferCount,1);
 now+=2*3600000;await w.sweep();assert.equal(bufferCount,2);assert.equal(db.get(prefix+'buyer:pinterest').state,'published');
 now+=14*3600000;failOnce=true;await w.sweep();assert.equal(fbCount,2);assert.equal(db.get(prefix+'seller:facebook').state,'needsReview');
 await w.sweep();assert.equal(fbCount,2);
 now+=2*3600000;await w.sweep();assert.equal(igCount,2);
 now+=2*3600000;await w.sweep();assert.equal(bufferCount,3);
 now+=2*3600000;await w.sweep();assert.equal(bufferCount,4);
 await w.sweep();assert.equal(db.get(prefix+'seller:google-business').state,'published');
 now+=8*86400000;await w.sweep();assert.equal(fbCount+igCount+bufferCount,8);
 console.log('PASS: fixed 8 approved posts, live byte guard, stagger, exact accounts, current destination, provider confirmation, no retry after ambiguity; mocked providers only.');
})().catch(e=>{console.error(e);process.exitCode=1});
