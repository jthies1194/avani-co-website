'use strict';
const assert=require('node:assert/strict'),m=require('./approved-relocation-tag-edit'),v=require('./facebook-two-approved');
const a=v.ASSETS[0],id='1186320417464483',link='https://www.facebook.com/reel/'+id+'/',now=Date.parse('2026-12-21T23:34:00Z');
function mock(o={}){
 const x=new Map();let writes=0,message=o.wrong?'Unrelated caption':o.missing?null:'Callaway property: 2400 Callaway Road. See https://bamacoast.com/listing/'+a.key+' #GulfShoresAL';
 const base=message;
 x.set(m.VIDEO_CONTROL,{state:o.noApproval?'held':'approved',release:m.VIDEO_RELEASE,page:m.PAGE,channel:'facebook',approvedAt:new Date(now-2500).toISOString(),expiresAt:new Date(now+100000).toISOString()});
 x.set(m.SUMMARY+':'+id,{state:o.oldUpdate?'updated':'held-conflict'});
 x.set('growthDispatch:verifiedReelTags20261221:'+id,{state:'held',match:{id:true,body:true,published:true,link:false}});
 x.set('growthDispatch:facebookReel:manual:'+a.sha,{state:'published',id,page:m.PAGE,assetSha:a.sha,listingKey:a.key,permalink:link});
 const d={getSetting:async k=>x.get(k),setSetting:async(k,v)=>{x.set(k,v);return true},growthReserve:async(k,v)=>{if(x.has(k))return false;x.set(k,{...v,state:'claimed'});return true},siteIsPrivate:async()=>o.isPrivate,now:()=>now,config:()=>({page:m.PAGE,token:'mock'}),fetch:async(u,r)=>{
 const path=new URL(u).pathname;assert.equal(r.redirect,'error');if(path.endsWith('/me'))return {ok:true,json:async()=>({id:m.PAGE})};
 assert.equal(path,'/v24.0/'+id);
 if(r.method==='POST'){writes++;assert.deepEqual(Array.from(r.body.keys()),['description']);message=r.body.get('description');assert(message.startsWith(base));if(o.unknown)throw Error('lost response');return {ok:true,json:async()=>({success:true})}}
 return {ok:true,json:async()=>({id,description:message,permalink_url:o.badLink?'//example.test/reel/'+id+'/':'/reel/'+id+'/',status:{publishing_phase:{publish_status:o.notPublished?'processing':'published'}}})};
 }};return {p:m.install(d),x,writes:()=>writes,message:()=>message};
}
(async()=>{
 for(const o of [{wrong:true},{missing:true},{badLink:true},{notPublished:true},{noApproval:true},{oldUpdate:true},{isPrivate:true}]){
  const a=mock(o);await a.p.run();await a.p.run();assert.equal(a.writes(),0);
 }
 for(const o of [{},{unknown:true}]){
  const a=mock(o);await Promise.all([a.p.run(),a.p.run()]);await a.p.run();
  assert.equal(a.writes(),1);assert.match(a.message(),/#Relocation #MovingToAlabama #AlabamaGulfCoast$/);assert.equal(a.x.get(m.VIDEO_SUMMARY).updates[0].state,'updated')
 }
 console.log('Reel compatibility verifier: strict listing and video match, appends to actual text, no repeated write.');
})().catch(e=>{console.error(e);process.exitCode=1});
