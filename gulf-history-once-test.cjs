'use strict';
const {test}=require('node:test'), A=require('node:assert/strict'), fs=require('node:fs'), path=require('node:path');
const w=require('./gulf-history-once'),at=Date.parse('2026-12-23T23:41:45Z');
const ok={source:w.APPROVAL,state:'approved',sha:w.ASSETS.v[1],approvedAt:new Date(at).toISOString(),expiresAt:'2026-12-24T06:00:00Z'};
test('exact approval, hash, attribution and closed time window',()=>{
 A.equal(w.isApproved(ok,at),true);A.equal(w.isApproved(ok,at-1),false);A.equal(w.isApproved(ok,Date.parse(ok.expiresAt)),false);A.equal(w.isApproved({...ok,source:'different'},at),false);A.equal(w.isApproved({...ok,sha:'0'.repeat(64)},at),false);
 A.match(w.CAP,/https:\/\/bamacoast\.com\//);A.match(w.CAP,/does not imply or constitute DoW endorsement/);A.match(w.CAP,/CC BY-SA 3.0/);A.match(w.PHOTOS,/#GulfShoresAL/);A.ok(Buffer.byteLength(w.CAP)<2200);
});
test('rejects token-forwarding hosts, mismatched IDs and unexpected paths',()=>{
 A.equal(w.uploadURL('https://rupload.facebook.com/video-upload/v24.0/452','452'),'https://rupload.facebook.com/video-upload/v24.0/452');A.equal(w.uploadURL('https://example.com/video-upload/452','452'),null);A.equal(w.uploadURL('https://rupload.facebook.com/video-upload/453','452'),null);A.equal(w.uploadURL('https://rupload.facebook.com/video-upload/452?q=a','452'),null);
});
test('missing bytes or private site does not reserve or hit any provider',async()=>{
 for(const priv of [true,false]) {
 const runner=w.install({getSetting:async k=>k===w.ROOT?ok:null,setSetting:async()=>{throw Error('write')},delSetting:async()=>{throw Error('delete')},growthReserve:async()=>{throw Error('reserve')},siteIsPrivate:async()=>priv,fetch:async()=>{throw Error('net')},now:()=>at,distribution:{}});
 await runner.run();
 }
});
test('exact staged video and all three photos are verified before any real upload; no duplicate writes', {skip:!process.env.GULF_MEDIA_DIR},async()=>{
 const names={v:'Gulf_Shores_Then_and_Now_Cleared_Review.mp4',p1:'Gulf_Shores_Shrimp_Fest_Origins_Cleared.jpg',p2:'Gulf_State_Park_Pier_Then_and_Now_Cleared.jpg',p3:'Gulf_Shores_Beach_Music_Cleared.jpg'};
 const data=new Map([[w.ROOT,ok]]);for(const [k,n] of Object.entries(names)){const b=fs.readFileSync(path.join(process.env.GULF_MEDIA_DIR,n));for(let j=0;j*120000<b.length;j++)data.set(w.chunk(k,j),b.subarray(j*120000,(j+1)*120000).toString('base64'));A.deepEqual(await w.media(async k=>data.get(k),k),b);}
 let t=at,calls=0;const be={getSetting:async k=>data.get(k),setSetting:async(k,v)=>{data.set(k,v);return true},delSetting:async k=>data.delete(k),growthReserve:async(k,v)=>{if(data.has(k))return false;data.set(k,v);return true},siteIsPrivate:async()=>false,distribution:{config:()=>({channels:{}})},now:()=>t,env:{},youtube:{approvedGulfUpload:async v=>{calls++;A.equal(Buffer.from(v.media,'base64').length,w.ASSETS.v[0]);return {id:'AsDlPqQ34Xy'}},approvedGulfStatus:async id=>({id,state:'published',permalink:'https://www.youtube.com/watch?v='+id})}};
 const runner=w.install(be);await runner.run();A.equal(data.get(w.receipt('youtube')).state,'accepted');A.equal(data.get(w.receipt('facebook')).state,'held-account');A.equal(data.get(w.chunk('p1',0)),undefined);t+=46000;await runner.run();A.equal(calls,1);A.equal(data.get(w.receipt('youtube')).state,'published');
});
