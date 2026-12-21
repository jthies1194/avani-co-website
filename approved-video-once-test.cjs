'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');const live=require('./approved-video-once'),realFb=require('./facebook-reel-once');
assert.equal(live.SHA,'0b302e86d621b719e0389e033ba46c04937c1a4ed7b71d5abfe9c46464854f32');
let fixture=Buffer.alloc(live.SIZE);fixture.write('ftyp',4);const sha=crypto.createHash('sha256').update(fixture).digest('hex');
const m={exports:{}};vm.runInNewContext(fs.readFileSync(require.resolve('./approved-video-once'),'utf8'),{module:m,require:n=>n==='./facebook-reel-once'?{...realFb,SHA:sha}:require(n),Buffer,Date,console});const {install,CONTROL,RECEIPT,chunk}=m.exports;
const now=Date.parse('2026-12-21T21:00:00Z'),listing={key:'c4a810dfda0bb772e7b3694fdb9e4e3f',office:'Avani & Co RE Southern Sands',price:500000,beds:3,baths:2,sqft:1248,urls:Array(44).fill('photo')};
function harness(opts={}){let kv=new Map([['growthControl:instagramApprovedListings',[{key:listing.key,office:listing.office,rights:'brokerage-owned-approved'}]]]);let calls=[];let receiptCount=0;
 for(let i=0;i<16;i++)kv.set(chunk(i),fixture.subarray(i*524288,Math.min((i+1)*524288,fixture.length)).toString('base64'));
 if(opts.approved!==false)kv.set(CONTROL,{state:'approved',sha,bytes:fixture.length,listingKey:listing.key,sourceMessage:'Sentinel_a71e297f17d88191b590eb10aaded50e',channels:['facebook','youtube'],approvedAt:new Date(now-10000).toISOString(),expiresAt:new Date(now+(opts.expired?-1:3600000)).toISOString()});
 if(opts.corrupt)kv.set(chunk(15),'bad');let ready=false;
 const d={now:()=>now,getSetting:async k=>kv.get(k)||null,setSetting:async(k,v)=>{kv.set(k,v);return true},delSetting:async k=>{kv.delete(k);return true},growthReserve:async(k,v)=>{if(kv.has(k))return false;kv.set(k,{...v,state:'claimed'});receiptCount++;return true},siteIsPrivate:async()=>opts.private===true,fetchExact:async()=>opts.changed?{...listing,price:499999}:listing,facebook:{publish:async b=>{calls.push('fb');assert.equal(crypto.createHash('sha256').update(b).digest('hex'),sha);if(opts.fbFails)throw Error('uncertain');return {state:'accepted',id:'123'}},status:async()=>({state:ready?'published':'accepted',id:'123',permalink:'https://www.facebook.com/reel/123'})},youtube:{approvedManualUpload:async v=>{calls.push('yt');assert.equal(v.synthetic,true);assert.equal(v.privacy,'public');assert.ok(v.description.includes('https://bamacoast.com/listing/'));assert.equal(crypto.createHash('sha256').update(Buffer.from(v.media,'base64')).digest('hex'),sha);return {state:'accepted',id:'12345678901'}},approvedManualStatus:async()=>({state:ready?'published':'accepted',id:'12345678901',permalink:'https://www.youtube.com/watch?v=12345678901'})}};
 return {p:install(d),kv,calls,ready(){ready=true},claims:()=>receiptCount};}
(async()=>{
 let x=harness({approved:false});await x.p.run();assert.equal(x.calls.length,0);
 x=harness({corrupt:true});await x.p.run();assert.equal(x.calls.length,0);
 x=harness({expired:true});await x.p.run();assert.equal(x.calls.length,0);assert.ok(!x.kv.has(chunk(0)));
 x=harness({changed:true});await x.p.run();assert.equal(x.calls.length,0);assert.equal(x.kv.get(RECEIPT).facebook.state,'held-facts-or-rights');
 x=harness({private:true});await x.p.run();assert.equal(x.calls.length,0);
 x=harness();await Promise.all([x.p.run(),x.p.run()]);assert.deepEqual(x.calls,['fb','yt']);assert.equal(x.claims(),1);assert.equal(x.kv.get(CONTROL).state,'consumed');assert.ok(!x.kv.has(chunk(0)));x.ready();await x.p.run();assert.equal(x.kv.get(RECEIPT).facebook.state,'published');assert.equal(x.kv.get(RECEIPT).youtube.state,'published');assert.deepEqual(x.calls,['fb','yt']);
 x=harness({fbFails:true});await x.p.run();assert.deepEqual(x.calls,['fb','yt']);assert.equal(x.kv.get(RECEIPT).facebook.state,'needsReview');await x.p.run();assert.deepEqual(x.calls,['fb','yt']);
 x=harness();x.kv.set('growthDispatch:youtube:'+sha,{state:'accepted',privacy:'public',id:'12345678901'});await x.p.run();assert.deepEqual(x.calls,['fb']);assert.equal(x.kv.get(RECEIPT).youtube.id,'12345678901');x.ready();await x.p.run();assert.equal(x.kv.get(RECEIPT).youtube.state,'published');assert.deepEqual(x.calls,['fb']);
 console.log('Exact publisher preflight, one-time claim, independent channels, existing exact upload, read-only status, and private cleanup passed 8 mocked scenarios.');
})().catch(e=>{console.error(e);process.exitCode=1});
