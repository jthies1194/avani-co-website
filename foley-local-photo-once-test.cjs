'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const src=require('./foley-local-photo-once');
const pics=[303,405].map((n,i)=>{const b=Buffer.alloc(n,i);b.set([255,216,255]);return b});
let code=fs.readFileSync(require.resolve('./foley-local-photo-once'),'utf8');src.ASSETS.forEach((a,i)=>{code=code.replace(a.sha,crypto.createHash('sha256').update(pics[i]).digest('hex')).replace('size:'+a.size,'size:'+pics[i].length);});
const m={exports:{}};vm.runInNewContext(code,{module:m,require,URL,URLSearchParams,FormData,Blob,AbortSignal,Date,Buffer,fetch:()=>{throw Error('unexpected live call')}});
const {PAGE,ASSETS,part,CONTROL,RECEIPT,RELEASE,MESSAGE,install}=m.exports;
const now=Date.parse('2026-12-21T23:23:00Z'),id=PAGE+'_1234',link='https://www.facebook.com/'+PAGE+'/posts/1234';
function mock(o={}){
 const kv=new Map(),calls=[];
 if(!o.noApproval)kv.set(CONTROL,{state:'approved',channel:'facebook',page:PAGE,release:RELEASE,hashes:ASSETS.map(a=>a.sha),approvedAt:new Date(now-5000).toISOString(),expiresAt:new Date(now+(o.expired?-1:3600000)).toISOString()});
 for(const [i,b] of pics.entries())kv.set(part(i,0),(o.badMedia&&i===0?pics[1]:b).toString('base64'));
 let uploaded=0;
 const c={now:()=>now,getSetting:async k=>kv.get(k)||null,setSetting:async(k,v)=>{kv.set(k,v);return true},delSetting:async k=>{kv.delete(k);return true},growthReserve:async(k,v)=>{if(kv.has(k))return false;kv.set(k,{...v,state:'claimed'});return true},siteIsPrivate:async()=>o.closed,config:()=>({page:PAGE,token:'mock'}),
 fetch:async(url,init)=>{const u=new URL(url),method=init.method,p=u.pathname.split('/').pop(),b=init.body;calls.push([method,p]);assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Bearer mock');let x;
 if(p==='me')x={id:o.wrongPage?'555':PAGE};
 else if(p==='feed'&&method==='GET')x={data:o.duplicate?[{id,message:MESSAGE,permalink_url:link,is_published:true}]:[]};
 else if(p==='photos'){assert.equal(b.get('published'),'false');assert.ok((Buffer.from(await b.get('source').arrayBuffer())).equals(pics[uploaded]));x={id:String(2000+uploaded++)}}
 else if(p==='feed'){assert.equal(b.get('message'),MESSAGE);assert.equal(b.get('published'),'true');assert.equal(b.get('attached_media[0]'),'{"media_fbid":"2000"}');assert.equal(b.get('attached_media[1]'),'{"media_fbid":"2001"}');if(o.ambiguous)throw Error('uncertain');x={id}}
 else if(p===id)x={id,message:MESSAGE,permalink_url:link,is_published:!o.pending};
 else throw Error('unexpected route');
 return {ok:true,json:async()=>x};
 }};return {x:install(c),kv,calls,writes:()=>calls.filter(v=>v[0]==='POST').length};
}
(async()=>{
 for(const o of [{noApproval:true},{expired:true},{badMedia:true},{closed:true},{wrongPage:true},{duplicate:true}]){
  const h=mock(o);await h.x.run();assert.equal(h.writes(),0);if(o.duplicate)assert.equal(h.kv.get(RECEIPT).permalink,link);
 }
 let h=mock();await Promise.all([h.x.run(),h.x.run()]);assert.equal(h.kv.get(RECEIPT).state,'accepted');assert.equal(h.writes(),3);await h.x.run();assert.equal(h.kv.get(RECEIPT).state,'published');assert.equal(h.kv.get(RECEIPT).permalink,link);assert.equal(h.writes(),3);assert.ok(!h.kv.has(part(0,0))&&!h.kv.has(part(1,0)));
 h=mock({pending:true});await h.x.run();await h.x.run();assert.equal(h.kv.get(RECEIPT).state,'accepted');assert.equal(h.writes(),3);
 h=mock({ambiguous:true});await assert.rejects(h.x.run(),/uncertain/);await h.x.run();assert.equal(h.writes(),3);assert.equal(h.kv.get(RECEIPT).state,'needsReview');assert.ok(!h.kv.has(part(1,0)));
 assert.match(MESSAGE,/Share this/);assert.match(MESSAGE,/Follow BamaCoast/);console.log('Foley exact two-photo post: approval, Page, deduplication, ordering, public verification, and cleanup passed with mock providers.');
})().catch(e=>{console.error(e);process.exitCode=1});
