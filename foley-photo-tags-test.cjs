'use strict';
const assert=require('node:assert/strict'), m=require('./foley-local-photo-once');
const now=Date.parse('2026-12-21T23:26:00Z');
const url='https://www.facebook.com/1193560969841860/posts/1194348043096486';
function mock(o={}){
 const p={state:'approved',release:m.EDIT_RELEASE,id:m.EDIT_ID,page:m.PAGE,channel:'facebook',approvedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+(o.expired?-1:3600000)).toISOString()};
 const k=new Map([[m.RECEIPT,{state:'published',id:m.EDIT_ID,page:m.PAGE,permalink:url}]]);
 if(!o.unapproved)k.set(m.EDIT_CONTROL,p);
 let text=o.changed?'different owner edit':o.already?m.TAGGED:m.MESSAGE, calls=[];
 const d={now:()=>now,getSetting:async x=>k.get(x)||null,setSetting:async(x,y)=>{k.set(x,y);return true},delSetting:async()=>true,growthReserve:async(x,y)=>{if(k.has(x))return false;k.set(x,{...y,state:'claimed'});return true},siteIsPrivate:async()=>o.private,config:()=>({page:m.PAGE,token:'mock'}),fetch:async(u,o2)=>{
  const a=new URL(u);calls.push([o2.method,a.pathname]);assert.equal(a.hostname,'graph.facebook.com');assert.equal(o2.redirect,'error');
  let x;
  if(a.pathname.endsWith('/me'))x={id:o.wrong?'866':m.PAGE};
  else if(a.pathname.endsWith('/'+m.EDIT_ID)&&o2.method==='GET')x={id:m.EDIT_ID,message:text,is_published:true,permalink_url:url};
  else if(a.pathname.endsWith('/'+m.EDIT_ID)&&o2.method==='POST'){assert.deepEqual(Array.from(o2.body.keys()),['message']);text=o2.body.get('message');assert.equal(text,m.TAGGED);if(o.uncertain)throw Error('confirmation lost');x={success:true};}
  else throw Error('invalid graph route');
  return {ok:true,json:async()=>x};
 }};
 return {h:m.install(d),k,calls,writes:()=>calls.filter(x=>x[0]==='POST').length};
}
(async()=>{
 assert.equal(m.TAGGED,m.MESSAGE+'\n\n#FoleyAL #BaldwinCounty #AlabamaGulfCoast');
 for(const o of [{unapproved:true},{expired:true},{private:true},{wrong:true},{changed:true},{already:true}]){
  const h=mock(o);await h.h.run();assert.equal(h.writes(),0);if(o.changed)assert.equal(h.k.get(m.EDIT_RECEIPT).state,'held-conflict');if(o.already)assert.equal(h.k.get(m.EDIT_RECEIPT).state,'updated');
 }
 for(const o of [{},{uncertain:true}]){const h=mock(o);await Promise.all([h.h.run(),h.h.run()]);await h.h.run();assert.equal(h.k.get(m.EDIT_RECEIPT).state,'updated');assert.equal(h.writes(),1);assert.equal(h.k.get(m.RECEIPT).id,m.EDIT_ID);}
 console.log('Foley tags: exact in-place edit, no repost, preserves existing caption, verified before and after.');
})().catch(e=>{console.error(e);process.exitCode=1});
