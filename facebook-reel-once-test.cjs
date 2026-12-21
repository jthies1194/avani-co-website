'use strict';
// Test through public module functions; substitute only digest/length constants
// in an isolated VM for fixture bytes. Production source retains exact SHA.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const production=require('./facebook-reel-once');
const media=Buffer.concat([Buffer.from([0,0,0,32]), Buffer.from('ftyp'), Buffer.alloc(4096)]);
const digest=createHash('sha256').update(media).digest('hex');
assert.equal(production.SHA,'0b302e86d621b719e0389e033ba46c04937c1a4ed7b71d5abfe9c46464854f32');assert.equal(production.SIZE,8312777);
const input=fs.readFileSync(require.resolve('./facebook-reel-once'),'utf8').replace(production.SHA,digest).replace('SIZE=8312777','SIZE='+media.length);
const m={exports:{}};vm.runInNewContext(input,{require,module:m,Buffer,fetch:()=>{throw Error('unexpected live request')},URL,URLSearchParams,AbortSignal,Date});const {install,KEY,LINK,CAPTION}=m.exports;
const listing={key:'c4a810dfda0bb772e7b3694fdb9e4e3f',office:'Avani & Co RE Southern Sands',price:500000,beds:3,baths:2,sqft:1248,urls:Array(44).fill('photo')};
function mock(opts={}){const kv=new Map([['growthControl:instagramApprovedListings',[{key:listing.key,office:listing.office,rights:'brokerage-owned-approved'}]]]);const calls=[];let reserve=0;
 const state={processing:opts.processing===true};
 const deps={getSetting:async k=>kv.get(k)||null,setSetting:async(k,v)=>{if(opts.failPersist&&v.phase===opts.failPersist)return false;kv.set(k,v);return true},growthReserve:async(k,v)=>{reserve++;if(kv.has(k))return false;kv.set(k,{...v,state:'claimed'});return true},siteIsPrivate:async()=>opts.private===true,fetchExact:async()=>opts.changed?{...listing,price:510000}:listing,config:()=>({page:'1234',token:'test-token'}),fetch:async(url,o)=>{calls.push([url,o]);const u=new URL(url),path=u.pathname,body=o.body;let j;
  if(path.endsWith('/me')){assert.equal(o.headers.Authorization,'Bearer test-token');j={id:opts.wrongPage?'2222':'1234'}}
  else if(path.endsWith('/video_reels')&&body.get('upload_phase')==='start'){j={video_id:'5678',upload_url:opts.badUpload?'https://example.com/video-upload/5678':'https://rupload.facebook.com/video-upload/v24.0/5678'}}
  else if(u.hostname==='rupload.facebook.com'){assert.equal(o.headers.Authorization,'OAuth test-token');assert.equal(o.headers.offset,'0');assert.equal(o.headers.file_size,String(media.length));assert.equal(o.body,media);j={success:!opts.uploadFails}}
  else if(path.endsWith('/video_reels')&&body.get('upload_phase')==='finish'){assert.equal(body.get('video_state'),'PUBLISHED');assert.equal(body.get('video_id'),'5678');assert.equal(body.get('description'),CAPTION);assert.equal(body.get('is_ai_generated'),'true');assert.ok(CAPTION.includes(LINK));if(opts.finishFails)throw Error('uncertain');j={success:true}}
  else if(path.endsWith('/5678')&&u.searchParams.get('fields')==='status'){j={id:'5678',status:{video_status:'ready',publishing_phase:{status:state.processing?'in_progress':'complete',publish_status:state.processing?undefined:'published'}}}}
  else if(path.endsWith('/5678'))j={id:'5678',permalink_url:'/reel/5678'};
  else throw Error('unexpected route');return {ok:true,json:async()=>j};}};
 return {p:install(deps),kv,calls,state,claims:()=>reserve,posts:()=>calls.filter(x=>x[1].method==='POST').length};}
(async()=>{
 let x=mock();assert.equal((await production.install({}).publish(media)).state,'held-media');assert.equal((await x.p.publish(Buffer.from('wrong'))).state,'held-media');assert.equal(x.calls.length,0);
 x=mock({private:true});assert.equal((await x.p.publish(media)).state,'held-facts-or-rights');assert.equal(x.calls.length,0);
 x=mock({changed:true});assert.equal((await x.p.publish(media)).state,'held-facts-or-rights');assert.equal(x.calls.length,0);
 x=mock({wrongPage:true});assert.equal((await x.p.publish(media)).state,'held-page');assert.equal(x.posts(),0);
 x=mock();const a=await x.p.publish(media);assert.equal(a.state,'published');assert.equal(a.permalink,'https://www.facebook.com/reel/5678');assert.equal(x.posts(),3);assert.equal(x.claims(),1);assert.equal((await x.p.publish(media)).state,'already-attempted');assert.equal(x.posts(),3);const before=x.posts();assert.equal((await x.p.status()).state,'published');assert.equal(x.posts(),before);
 x=mock({processing:true});assert.equal((await x.p.publish(media)).state,'accepted');assert.equal((await x.p.status()).state,'accepted');x.state.processing=false;assert.equal((await x.p.status()).state,'published');assert.equal(x.posts(),3);
 x=mock({badUpload:true});assert.equal((await x.p.publish(media)).state,'needsReview');assert.equal(x.posts(),1);assert.equal((await x.p.publish(media)).state,'already-attempted');assert.equal(x.posts(),1);
 x=mock({uploadFails:true,processing:true});assert.equal((await x.p.publish(media)).state,'needsReview');assert.equal(x.posts(),2);assert.equal((await x.p.status()).state,'needsReview');assert.equal(x.posts(),2);
 x=mock({finishFails:true,processing:true});assert.equal((await x.p.publish(media)).state,'needsReview');assert.equal(x.posts(),3);assert.equal((await x.p.publish(media)).state,'already-attempted');assert.equal(x.posts(),3);
 x=mock({failPersist:'finish'});assert.equal((await x.p.publish(media)).state,'needsReview');assert.equal(x.posts(),2);assert.equal((await x.p.publish(media)).state,'already-attempted');assert.equal(x.posts(),2);
 console.log('Facebook one-time Reels helper: passed 10 mocked cases, no live calls.');
})().catch(e=>{console.error(e);process.exitCode=1});
