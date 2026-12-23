'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), m=require('./facebook-colorado-text');
const timestamp=Date.parse('2026-12-23T18:28:00Z'), id=m.PAGE+'_12345', url='https://www.facebook.com/1193560969841860/posts/12345';
function setup({denied=false,prior,duplicate,timeout=false,wrong=false,disabled=false,unverified=false,existingPage=false}={}){
 let sends=0;const kv=new Map(), truth={id,message:m.MESSAGE,is_published:true,permalink_url:url};
 if(!denied)kv.set(m.CONTROL,{state:'approved',channel:'facebook',page:m.PAGE,release:'colorado-text-v1',approvedAt:'2026-12-23T18:00:00Z',expiresAt:'2026-12-23T20:00:00Z'});
 if(prior)kv.set(m.RECEIPT,prior);
 if(disabled)kv.set('growthControl:settings',{facebook:false});
 const worker=m.install({now:()=>timestamp,siteIsPrivate:async()=>false,config:()=>({page:m.PAGE,token:'test-no-secret'}),getSetting:async k=>kv.get(k),setSetting:async(k,v)=>{kv.set(k,v);return true},growthReserve:async(k,v)=>{if(kv.has(k))return false;kv.set(k,v);return true},
 fetch:async (where,req)=>{const path=new URL(where).pathname;
 if(req.method==='POST'){sends++;assert.equal(path,'/v24.0/'+m.PAGE+'/feed');assert.deepEqual([...req.body.keys()],['message','published']);assert.equal(req.body.get('message'),m.MESSAGE);if(timeout)throw Error('timeout');return Response.json({id});}
 if(path.endsWith('/me'))return Response.json({id:wrong?'99':m.PAGE});
 if(path.endsWith('/feed'))return Response.json({data:duplicate?[truth]:[],...(existingPage?{paging:{next:'more'}}:{})});
 assert.ok(path.endsWith('/'+id));return Response.json({...truth,is_published:!unverified});}});
 return {run:worker.run,sends:()=>sends,result:()=>kv.get(m.RECEIPT)};
}
test('exact caption, tags and keyword',()=>{assert.ok(m.MESSAGE.startsWith('Moving from Colorado?\n'));for(const x of ['Text COLORADO','#Denver','#ColoradoSprings'])assert.ok(m.MESSAGE.includes(x));assert.ok(!m.MESSAGE.includes('**'));});
test('one text-only send with a verified permalink',async()=>{const a=setup();await Promise.all([a.run(),a.run()]);await a.run();assert.equal(a.sends(),1);assert.equal(a.result().permalink,url);assert.equal(a.result().state,'published');});
for(const [k,v] of Object.entries({denied:true,wrong:true,disabled:true,existingPage:true}))test(k+' means no send',async()=>{const a=setup({[k]:v});await a.run();assert.equal(a.sends(),0);});
test('find existing post and never send again',async()=>{const a=setup({duplicate:true});await a.run();assert.equal(a.result().phase,'existing');assert.equal(a.sends(),0);});
test('timeout marks review and never retries',async()=>{const a=setup({timeout:true});await assert.rejects(a.run());await a.run();assert.equal(a.result().state,'needsReview');assert.equal(a.sends(),1);});
test('unverified acceptance only reads back',async()=>{const a=setup({unverified:true});await a.run();await a.run();assert.equal(a.result().state,'accepted');assert.equal(a.sends(),1);});
