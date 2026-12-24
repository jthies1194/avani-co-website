'use strict';
const {test}=require('node:test'), a=require('node:assert/strict'), w=require('./gulf-instagram-once'), history=require('./gulf-history-once');
const now=Date.parse('2026-12-24T00:20:00Z');
const ok={state:'approved',scope:'only-gulf-shores-instagram-reel',sha:history.ASSETS.v[1],confirmation:'Sentinel_330c2b8674c88191913f84e65a1722be',approvedAt:'2026-12-24T00:00:00Z',expiresAt:'2026-12-24T01:00:00Z'};
test('only correct asset, destination scope, and unexpired authorization',()=>{a.equal(w.isApproval(ok,now),true);a.equal(w.isApproval({...ok,sha:'other'},now),false);a.equal(w.isApproval({...ok,scope:'all-channels'},now),false);a.equal(w.isApproval(ok,Date.parse(ok.expiresAt)),false);a.equal(w.permalink('https://evil.example/reel/test/'),null);});
test('verified existing media is recorded without duplicate publish',async()=>{
const saved=new Map([[w.ROOT,ok]]),calls=[];
const post={id:'456',username:'make.alabama.home',media_type:'VIDEO',caption:history.CAP,permalink:'https://www.instagram.com/reel/abc/'};
const r=w.install({getSetting:async k=>saved.get(k),setSetting:async(k,v)=>{saved.set(k,v);return true;},growthReserve:async()=>{throw Error('duplicate')},siteIsPrivate:async()=>false,now:()=>now,env:{BC_INSTAGRAM_ACCOUNT_ID:'123',META_INSTAGRAM_ACCESS_TOKEN:'test'},fetch:async(u,o)=>{calls.push(o.method||'GET');const p=new URL(u).pathname;return new Response(JSON.stringify(p.endsWith('/456')?post:p.endsWith('/media')?{data:[post]}:{id:'123',username:'make.alabama.home'}));}});
await r.run();a.deepEqual(calls,['GET','GET','GET']);a.equal(saved.get(w.KEY).permalink,post.permalink);
});
test('wrong Instagram account cannot upload',async()=>{const saved=new Map([[w.ROOT,ok]]);let calls=0;const r=w.install({getSetting:async k=>saved.get(k),setSetting:async(k,v)=>{saved.set(k,v);return true;},growthReserve:async()=>{throw Error('must not run');},siteIsPrivate:async()=>false,now:()=>now,env:{BC_INSTAGRAM_ACCOUNT_ID:'123',META_INSTAGRAM_ACCESS_TOKEN:'test'},fetch:async()=>{calls++;return new Response(JSON.stringify({id:'123',username:'wrong'}));}});await r.run();a.equal(calls,1);a.equal(saved.get(w.KEY).state,'held-account');});
