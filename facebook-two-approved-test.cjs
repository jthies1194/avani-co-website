'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const real=require('./facebook-two-approved');
assert.equal(real.ASSETS.length,2);
assert.deepEqual(real.ASSETS.map(a=>a.size),[7834582,5719863]);
const oldSha=real.ASSETS.map(a=>a.sha);
assert.deepEqual(oldSha,['80ccbdee55e9c0e435d794321b4f25508385a99a4881b4db7e3ae99da11bc98e','f194bea259744f2301672a70cbbe382e514249e79d3490b16e477f21db79256e']);
const fixtures=real.ASSETS.map((_,i)=>{let b=Buffer.alloc((i+1)*1200,i);b.write('ftyp',4);return b});
let source=fs.readFileSync(require.resolve('./facebook-two-approved'),'utf8');
real.ASSETS.forEach((a,i)=>{source=source.replace(a.sha,crypto.createHash('sha256').update(fixtures[i]).digest('hex')).replace('size:'+a.size,'size:'+fixtures[i].length)});
const m={exports:{}};vm.runInNewContext(source,{module:m,require,Date,URL,URLSearchParams,Buffer,AbortSignal,fetch:()=>{throw Error('unexpected network')}});
const u=m.exports,{ASSETS,PAGE,APPROVAL,control,receipt,part,metaUploadURL,caption}=u;
const t=Date.parse('2026-12-21T21:45:30Z');
function mock(opts={}){
 const kv=new Map(), calls=[], phase=new Map();
 let counter=0, tNow=t;
 let ready=opts.delayed!==true;
 for(const [i,a] of ASSETS.entries()){
  if(opts.gate!==false)kv.set(control(a),{state:'approved',sha:a.sha,bytes:a.size,listingKey:a.key,release:APPROVAL,page:opts.approvalPage||PAGE,channel:opts.channel||'facebook',approvedAt:new Date(t-1000).toISOString(),expiresAt:new Date(t+(opts.expired?-1:3600000)).toISOString()});
  if(!opts.partial||i!==0)kv.set(part(a,0),opts.corrupt&&i===0?fixtures[1].toString('base64'):fixtures[i].toString('base64'));
 }
 const d={now:()=>tNow,getSetting:async k=>kv.get(k)||null,setSetting:async(k,v)=>{kv.set(k,v);return true},delSetting:async k=>{kv.delete(k);return true},growthReserve:async(k,v)=>{if(kv.has(k))return false;kv.set(k,{...v,state:'claimed'});return true},siteIsPrivate:async()=>opts.private===true,
  fetchExact:async k=>{const a=ASSETS.find(x=>x.key===k);return {...a,city:'Gulf Shores',office:opts.wrongOffice?'Other':'Avani & Co RE Southern Sands',price:opts.badFacts?a.price+1:a.price}},
  config:()=>({page:opts.configPage||PAGE,token:'test-only'}),fetch:async(url,o)=>{
   const p=new URL(url), path=p.pathname, body=o.body;
   calls.push([p.host,path,o.method||'GET']);
   let j;if(path.endsWith('/me'))j={id:opts.credentialPage||PAGE};
   else if(path.endsWith('/video_reels')&&body.get('upload_phase')==='start'){
    assert.equal(path,'/v24.0/'+PAGE+'/video_reels');
    const id=String(1000+counter++);phase.set(id,'start');
    j={video_id:id,upload_url:opts.wrongUrl?'https://example.test/video-upload/v29.0/'+id:'https://rupload.facebook.com/video-upload/v27.0/'+id};
   }else if(p.host==='rupload.facebook.com'){
    const id=path.split('/').pop();assert.equal(phase.get(id),'start');assert.equal(o.headers.Authorization,'OAuth test-only');assert.ok(o.body.equals(fixtures[+id-1000]));assert.equal(+o.headers.file_size,o.body.length);assert.equal(o.redirect,'error');phase.set(id,'upload');j={success:true};
   }else if(path.endsWith('/video_reels')&&body.get('upload_phase')==='finish'){
    const id=body.get('video_id');assert.equal(phase.get(id),'upload');assert.equal(body.get('video_state'),'PUBLISHED');assert.equal(body.get('description'),caption(ASSETS[+id-1000]));assert.equal(body.get('is_ai_generated'),'true');phase.set(id,'finish');if(opts.ambiguousFinish)throw Error('uncertain');j={success:true};
   }else if(p.searchParams.get('fields')==='id,status'){
    const id=path.split('/').pop();assert.equal(phase.get(id),'finish');j={id,status:{video_status:'ready',publishing_phase:{status:ready?'complete':'in_progress',publish_status:ready?'published':null}}};
   }else if(p.searchParams.get('fields')==='id,permalink_url'){const id=path.split('/').pop();j={id,permalink_url:'/reel/'+id}}
   else throw Error('Unexpected provider path');
   return {ok:true,json:async()=>j};
  }};
 return {x:u.install(d),d,kv,calls,posts:()=>calls.filter(x=>x[2]==='POST').length,ready(){ready=true},sunset(){tNow=real.SUNSET}};
}
(async()=>{
 assert.equal(metaUploadURL('https://rupload.facebook.com/video-upload/v27.0/123','123'),'https://rupload.facebook.com/video-upload/v27.0/123');
 for(const bad of ['https://rupload.facebook.com.evil.test/video-upload/v27.0/123','https://rupload.facebook.com/video-upload/v27.0/124','https://rupload.facebook.com/video-upload/v27.0/123?q=1','https://u@rupload.facebook.com/video-upload/123','https://rupload.facebook.com:443/video-upload/123','https://rupload.facebook.com/video-upload/123\n','https://rupload.facebook.com/other/123'])assert.equal(metaUploadURL(bad,'123'),null);
 for(const o of [{gate:false},{expired:true},{private:true},{channel:'youtube'},{approvalPage:'222'},{configPage:'222'},{credentialPage:'222'},{badFacts:true},{wrongOffice:true}]){
  const a=mock(o);await a.x.run();assert.equal(a.posts(),0,JSON.stringify(o));
 }
 let a=mock({partial:true});await a.x.run();assert.ok(!a.kv.has(receipt(ASSETS[0])));assert.notEqual(a.kv.get(receipt(ASSETS[1]))?.phase,'preflight');
 a=mock({corrupt:true});await a.x.run();assert.ok(!a.kv.has(receipt(ASSETS[0])));
 a=mock({wrongUrl:true});await a.x.run();await a.x.run();assert.equal(a.posts(),2);for(const x of ASSETS){assert.equal(a.kv.get(receipt(x)).reason,'upload-url-outside-documented-endpoint');assert.ok(!a.kv.has(part(x,0)))}
 a=mock({ambiguousFinish:true});await a.x.run();await a.x.run();assert.equal(a.posts(),6);for(const x of ASSETS)assert.equal(a.kv.get(receipt(x)).state,'needsReview');
 a=mock({delayed:true});await Promise.all([a.x.run(),a.x.run()]);assert.equal(a.posts(),6);await a.x.run();assert.equal(a.kv.get(receipt(ASSETS[0])).state,'accepted');a.ready();await a.x.run();
 for(const x of ASSETS){const r=a.kv.get(receipt(x));assert.equal(r.state,'published');assert.equal(r.permalink,'https://www.facebook.com/reel/'+r.id);assert.equal(a.kv.get(control(x)).cleanup,true);assert.ok(!a.kv.has(part(x,0)))}
 assert.equal(a.posts(),6);
 a=mock();a.sunset();await a.x.run();assert.equal(a.calls.length,0);
 console.log('Exact Facebook pair: authorization, Page, active listings, media, upload allowlist, no retries, provider verification, and cleanup passed (no live calls).');
})().catch(e=>{console.error(e);process.exitCode=1});
