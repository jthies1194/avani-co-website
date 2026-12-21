'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const real=require('./facebook-two-approved');
const original=real.SANDPIPER, media=Buffer.alloc(4100);media.write('ftyp',4);
const sha=crypto.createHash('sha256').update(media).digest('hex');
const input=fs.readFileSync(require.resolve('./facebook-two-approved'),'utf8').replace(original.sha,sha).replace('size:'+original.size,'size:'+media.length);
const m={exports:{}};vm.runInNewContext(input,{module:m,require,Date,URL,URLSearchParams,Buffer,AbortSignal,fetch:()=>{throw Error('unexpected network')}});
const {install,control,receipt,originalReceipt,part,PAGE,SAND_APPROVAL,SANDPIPER:a}=m.exports;
const now=Date.parse('2026-12-21T22:05:00Z'), published={uploading_phase:{status:'complete'},processing_phase:{status:'complete'},publishing_phase:{status:'complete',publish_status:'published'}};
function mock(o={}){
 const old={id:a.priorId,phase:o.phase||'start',state:'needsReview',page:PAGE,assetSha:a.sha,listingKey:a.key};
 const kv=new Map([[originalReceipt(a),old],[control(a),{state:'approved',sha:a.sha,bytes:a.size,listingKey:a.key,release:SAND_APPROVAL,page:PAGE,channel:'facebook',approvedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+3600000).toISOString()}],[part(a,0),media.toString('base64')],['growthControl:instagramApprovedListings',o.noRights?[]:[{key:a.key,office:'Avani & Co RE Southern Sands',rights:'brokerage-owned-approved'}]]]);
 let writes=0, priorReads=0;
 const deps={now:()=>now,getSetting:async k=>kv.get(k)||null,setSetting:async(k,v)=>{kv.set(k,v);return true},delSetting:async k=>{kv.delete(k);return true},growthReserve:async(k,v)=>{if(kv.has(k))return false;kv.set(k,{...v,state:'claimed'});return true},siteIsPrivate:async()=>false,fetchExact:async()=>({...a,city:'Gulf Shores',office:'Avani & Co RE Southern Sands'}),config:()=>({page:PAGE,token:'mock-only'}),
 fetch:async(url,init)=>{
  const u=new URL(url), b=init.body, id=u.pathname.split('/').pop();let j;
  if(init.method==='POST')writes++;
  if(id==='me')j={id:PAGE};
  else if(id===a.priorId&&u.searchParams.get('fields')==='id,status'){priorReads++;j={id,status:o.prior===undefined?{uploading_phase:{status:'not_started'},processing_phase:{status:'not_started'},publishing_phase:{status:'not_started'}}:o.prior}}
  else if(id==='video_reels'&&b.get('upload_phase')==='start'){assert.equal(priorReads,1);j={video_id:'2001',upload_url:'https://rupload.facebook.com/video-upload/v27.0/2001'}}
  else if(u.hostname==='rupload.facebook.com'){assert.ok(b.equals(media));j={success:true}}
  else if(id==='video_reels'&&b.get('upload_phase')==='finish'){assert.equal(b.get('video_id'),'2001');assert.ok(b.get('description').includes('Sandpiper Lane'));if(o.uncertain)throw Error('uncertain');j={success:true}}
  else if(id==='2001'&&u.searchParams.get('fields')==='id,status')j={id,status:published};
  else if([a.priorId,'2001'].includes(id)&&u.searchParams.get('fields')==='id,permalink_url')j={id,permalink_url:'/reel/'+id+'/'};
  else throw Error('unexpected');
  return {ok:true,json:async()=>j};
 }};
 return {x:install(deps),kv,writes:()=>writes,old};
}
(async()=>{
 for(const o of [{phase:'upload'},{noRights:true},{prior:null},{prior:{uploading_phase:{status:'complete'},processing_phase:{status:'in_progress'},publishing_phase:{status:'not_started'}}}]){
  const h=mock(o);await h.x.run();await h.x.run();assert.equal(h.writes(),0);assert.equal(h.kv.get(originalReceipt(a)),h.old);
 }
 let h=mock({prior:published});await h.x.run();await h.x.run();assert.equal(h.writes(),0);assert.equal(h.kv.get(receipt(a)).state,'published');assert.equal(h.kv.get(receipt(a)).id,a.priorId);
 h=mock();await h.x.run();await h.x.run();assert.equal(h.writes(),3);assert.equal(h.kv.get(receipt(a)).state,'published');assert.equal(h.kv.get(receipt(a)).id,'2001');assert.equal(h.kv.get(originalReceipt(a)),h.old);assert.ok(!h.kv.has(part(a,0)));
 h=mock({uncertain:true});await h.x.run();await h.x.run();assert.equal(h.writes(),3);assert.equal(h.kv.get(receipt(a)).state,'needsReview');
 console.log('Sandpiper recovery guards, prior verification, safe exact upload, and no ambiguous retries passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
