'use strict';
const {test}=require('node:test');const a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const real=require('./facebook-foley-schedule');
const bytes=Buffer.alloc(real.PART*2+65,7);bytes.write('ftyp',4);
const sha=crypto.createHash('sha256').update(bytes).digest('hex');
const approvalSource='mock-approval-only',caption='Foley preview #FoleyAL #Relocation';
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
const m={exports:{}};
const fixture=fs.readFileSync(require.resolve('./facebook-foley-schedule'),'utf8').replace(real.SHA,sha).replace('SIZE='+real.SIZE,'SIZE='+bytes.length).replace(real.SOURCE_HASH,digest(approvalSource)).replace(real.CAPTION_HASH,digest(caption));
vm.runInNewContext(fixture,{module:m,require,Buffer,URL,URLSearchParams,Date,AbortSignal,process:{env:{}},fetch:()=>{throw Error('Network disabled')}});
const S=m.exports,T=Date.parse(S.WHEN),PAGE=real.PAGE,VP='92173',POST=PAGE+'_91171';
const response=(o,ok=true)=>({ok,json:async()=>o});
const fact=()=>S.LISTINGS.map(([id,price])=>({id,price,status:'Active',city:'Foley'}));
function mock(o={}){
 const state=new Map(),calls=[],meta={now:T-7200000,fetchCount:0,posts:0},valid={state:'approved',sha,bytes:bytes.length,page:PAGE,channel:'facebook',sourceMessage:approvalSource,caption,scheduleAt:S.WHEN,rightsVerified:true,approvedAt:new Date(meta.now-60000).toISOString(),expiresAt:new Date(meta.now+600000).toISOString()};
 state.set(S.JOB,{...valid,...o.approval});
 for(let i=0;i<Math.ceil(bytes.length/S.PART);i++)state.set(S.chunk(i),{base64:bytes.subarray(i*S.PART,(i+1)*S.PART).toString('base64')});
 const deps={getSetting:async k=>state.get(k),setSetting:async(k,v)=>{state.set(k,v);return true;},delSetting:async k=>state.delete(k),growthReserve:async(k,v)=>{if(state.has(k)||o.loseClaim)return false;state.set(k,v);return true;},siteIsPrivate:async()=>o.private===true,fetchFacts:async()=>{meta.fetchCount++;return (o.facts||fact)(meta.fetchCount)},now:()=>meta.now,config:()=>({page:o.page||PAGE,token:'mock-only'}),fetch:async(url,init)=>{
  const u=new URL(url),post=init.method==='POST',data=Object.fromEntries(post&&init.body instanceof URLSearchParams?init.body:[]);calls.push({url:u,post,data,init});if(post)meta.posts++;
  a.equal(init.redirect,'error');
  if(u.hostname==='rupload.facebook.com'){
   a.equal(init.headers.Authorization,'OAuth mock-only');a.ok(bytes.equals(init.body));
   return response({success:!o.badUpload});
  }
  a.equal(u.hostname,'graph.facebook.com');a.equal(init.headers.Authorization,'Bearer mock-only');a.equal(u.searchParams.has('access_token'),false);
  if(u.pathname.endsWith('/me'))return response({id:o.identity||PAGE});
  if(post&&data.upload_phase==='start')return response({video_id:VP,upload_url:o.uploadUrl||'https://rupload.facebook.com/video-upload/v27.0/'+VP});
  if(post&&data.upload_phase==='finish'){
   a.equal(data.video_state,'SCHEDULED');a.equal(data.scheduled_publish_time,String(T/1000));a.equal(data.video_id,VP);
   a.ok(data.description.includes('#FoleyAL'));a.ok(data.description.includes('#Relocation'));
   if(o.ambiguous)throw Error('Unknown network result');
   return response({success:true,...(o.noPostId?{}:{post_id:POST})});
  }
  if(u.pathname.endsWith('/'+POST))return response({id:POST,from:{id:o.proofPage||PAGE},is_published:o.earlyPublic===true||meta.now>=T,scheduled_publish_time:o.wrongProofDate?T/1000+1800:T/1000,permalink_url:'https://www.facebook.com/reel/'+VP});
  throw Error('Unexpected mock route');
 }};
 return {state,calls,meta,deps,run:S.install(deps).run};
}
test('exact job yields a provider-verified scheduled receipt, never immediate publish',async()=>{const t=mock();await t.run();a.equal(t.meta.posts,3);a.equal(t.state.get(S.RECEIPT).state,'scheduled');a.equal(t.state.has(S.chunk(0)),false);a.equal(t.state.has(S.chunk(2)),false)});
test('scheduled is distinct from published; later verification is GET-only',async()=>{const t=mock();await t.run();t.meta.now=T+30000;await t.run();a.equal(t.state.get(S.RECEIPT).state,'published');a.equal(t.meta.posts,3)});
test('wrong provider date or Page remains accepted, not scheduled',async()=>{for(const o of [{wrongProofDate:true},{proofPage:'9'}]){const t=mock(o);await t.run();a.equal(t.state.get(S.RECEIPT).state,'accepted');await t.run();a.equal(t.meta.posts,3)}});
test('explicit early public state is flagged without another POST',async()=>{const t=mock({earlyPublic:true});await t.run();a.equal(t.state.get(S.RECEIPT).reason,'published-before-requested-time');a.equal(t.meta.posts,3)});
test('missing post ID is not proof of scheduling',async()=>{const t=mock({noPostId:true});await t.run();a.equal(t.state.get(S.RECEIPT).state,'accepted');await t.run();a.equal(t.meta.posts,3)});
test('ambiguous finish leaves an operator hold and prohibits all retries',async()=>{const t=mock({ambiguous:true});await t.run();a.equal(t.state.get(S.RECEIPT).state,'needsReview');await t.run();a.equal(t.meta.posts,3)});
test('no approval, wrong Page, wrong asset, rights missing, expired, wrong schedule',async()=>{
 for(const approval of [null,{page:'99'},{sha:'0'},{rightsVerified:false},{bytes:1},{expiresAt:'2025-01-01'},{scheduleAt:'2026-12-24T01:00:00.000Z'},{channel:'instagram'},{sourceMessage:'other'},{caption:'not approved'}]){const t=mock({approval});if(!approval)t.state.delete(S.JOB);await t.run();a.equal(t.calls.length,0);}
});
test('private site, disabled Facebook, no viable timing, wrong configured Page stop before provider',async()=>{
 const cases=[mock({private:true}),mock({page:'123'}),mock(),mock()];cases[2].state.set('growthControl:settings',{facebook:false});cases[3].meta.now=T-60000;
 for(const t of cases){await t.run();a.equal(t.calls.length,0)}
});
test('a missing or changed active listing blocks before any network call',async()=>{
 for(const f of [()=>fact().slice(0,2),()=>fact().map((x,i)=>i?x:{...x,price:x.price+1}),()=>fact().map((x,i)=>i?x:{...x,status:'Closed'})]){const t=mock({facts:f});await t.run();a.equal(t.calls.length,0)}
});
test('facts are checked again after upload; a change prevents finish',async()=>{const t=mock({facts:n=>n===1?fact():[]});await t.run();a.equal(t.meta.posts,2);a.equal(t.state.get(S.RECEIPT).state,'held')});
test('wrong token Page identity blocks all POSTs',async()=>{const t=mock({identity:'13'});await t.run();a.equal(t.meta.posts,0)});
test('untrusted upload URLs or mismatched IDs never receive video or token',async()=>{
 for(const uploadUrl of ['https://evil.test/video-upload/'+VP,'https://rupload.facebook.com.evil.test/video-upload/'+VP,'https://rupload.facebook.com/video-upload/666','https://rupload.facebook.com/video-upload/'+VP+'?redirect=1']){const t=mock({uploadUrl});await t.run();a.equal(t.meta.posts,1);}
});
test('missing or altered media fails closed before provider',async()=>{
 let t=mock();t.state.delete(S.chunk(1));await t.run();a.equal(t.calls.length,0);
 t=mock();const altered=Buffer.from(bytes.subarray(0,S.PART));altered[13]^=1;t.state.set(S.chunk(0),{base64:altered.toString('base64')});await t.run();a.equal(t.calls.length,0);
});
test('durable claim and concurrent invocation prevent duplicate uploads',async()=>{
 let t=mock({loseClaim:true});await t.run();a.equal(t.meta.posts,0);
 t=mock();await Promise.all([t.run(),t.run(),S.install(t.deps).run()]);a.equal(t.meta.posts,3);
});
test('unconfirmed transfer never reaches schedule request',async()=>{const t=mock({badUpload:true});await t.run();a.equal(t.meta.posts,2);a.equal(t.state.get(S.RECEIPT).state,'needsReview')});

require('./facebook-colorado-text-test.cjs');
