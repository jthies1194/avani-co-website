'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs');
const j=require('./mobile-jobs-schedule');
const G={state:'approved',approval:j.APPROVAL,sha:j.SHA,bytes:j.SIZE,approvedAt:j.AT,scheduleAt:j.WHEN,expiresAt:new Date(j.END).toISOString(),channels:j.CHANNELS};
test('job is exact, bounded, and excludes TikTok and photos',()=>{
 assert.equal(j.valid(G,j.TARGET),true);
 for(const g of [{...G,sha:'wrong'},{...G,channels:[...j.CHANNELS,'tiktok']},{...G,scheduleAt:j.AT},{...G,expiresAt:j.WHEN},{...G,approval:'other'}])assert.equal(j.valid(g,j.TARGET),false);
 assert.equal(j.valid(G,j.END),false);
 assert.equal(j.valid(G,Date.parse(j.AT)-1),false);
 assert.ok(j.PIN.length<=500);
 assert.match(j.CAP,/not a recruiter/);
 assert.match(j.CAP,/does not imply or constitute DoW endorsement/);
});
test('no provider call for unavailable gate or corrupted asset',async()=>{
 const d={getSetting:async k=>k===j.ROOT?G:k===j.receipt('instagram')?{state:'queued'}:'!!!',siteIsPrivate:async()=>false,now:()=>j.IG_START,fetch:()=>assert.fail('provider hit'),growthReserve:()=>assert.fail('claimed invalid data'),setSetting:()=>assert.fail('wrote invalid data')};
 await j.install(d).run();
 await j.install({...d,getSetting:async()=>null}).run();
});
test('approved original is scheduled only, then Instagram releases at target, no duplicates', {skip:!process.env.VERIFIED_JOBS_TEST_MEDIA}, async()=>{
 const media=fs.readFileSync(process.env.VERIFIED_JOBS_TEST_MEDIA);
 const rows=new Map([[j.ROOT,G]]),writes=[];
 for(let i=0;i<j.COUNT;i++)rows.set(j.chunk(i),media.subarray(i*120000,(i+1)*120000).toString('base64'));
 let n=Date.parse(j.AT)+60000;
 const fbActions=[],igActions=[],pinActions=[],youtubeActions=[];
 const env={META_PAGE_ID:'110122064839150',META_PAGE_ACCESS_TOKEN:'fb',BC_INSTAGRAM_ACCOUNT_ID:'900',META_INSTAGRAM_ACCESS_TOKEN:'ig'};
 const fetch=async(raw,opts)=>{
  const u=new URL(raw), path=u.pathname.split('/').slice(2).join('/');
  let data;
  if(u.hostname==='rupload.facebook.com'){assert.deepEqual(opts.body,media);data={success:true};}
  else if(path==='me')data={id:env.META_PAGE_ID};
  else if(path===env.META_PAGE_ID+'/video_reels'){
   const p=Object.fromEntries(opts.body);fbActions.push(p);
   data=p.upload_phase==='start'?{video_id:'990',upload_url:'https://rupload.facebook.com/video-upload/v27.0/990'}:{success:true,post_id:'110122064839150_991'};
  }else if(path==='110122064839150_991')data={id:path,from:{id:env.META_PAGE_ID},is_published:false,scheduled_publish_time:j.TARGET/1000};
  else if(path==='900')data={id:'900',username:'make.alabama.home'};
  else if(path==='900/media'){
   if(opts.method==='POST'){igActions.push('create');data={id:'902'};}else data={data:[]};
  }else if(path==='902')data={id:'902',status_code:'FINISHED'};
  else if(path==='900/media_publish'){igActions.push('publish');data={id:'903'};}
  else if(path==='903')data={id:'903',caption:j.CAP,media_product_type:'REELS',username:'make.alabama.home',permalink:'https://www.instagram.com/reel/reel903/'};
  else assert.fail('Unexpected provider route '+path);
  return {ok:true,json:async()=>data};
 };
 const pin={
  channels:async()=>[{id:'pin',service:'pinterest'}],boardOK:async()=>true,
  asset:async v=>{assert.deepEqual(v.bytes,media);return 'videoid';},
  post:async v=>{pinActions.push(v);return {id:'p1',status:'buffer'};},
  status:async()=>({id:'p1',channelId:'pin',status:'buffer',dueAt:j.WHEN,isCustomScheduled:true,schedulingType:'automatic',text:j.PIN})
 };
 const d={now:()=>n,env,fetch,distribution:{config:()=>({buffer:'yes',channels:{pinterest:'pin'},board:'board'}),makeClient:()=>pin},siteIsPrivate:async()=>false,
  getSetting:async k=>rows.get(k),setSetting:async(k,v)=>{rows.set(k,v);writes.push(k);return true;},delSetting:async k=>{rows.delete(k);return true;},growthReserve:async(k,v)=>{if(rows.has(k))return false;rows.set(k,v);return true;},
  youtube:{approvedJobsUpload:async v=>{assert.deepEqual(Buffer.from(v.media,'base64'),media);youtubeActions.push(v);return {id:'abcdefghijk'};},
   approvedJobsStatus:async id=>({id,state:'scheduled',verifiedAt:j.AT})}};
 const runner=j.install(d);
 await runner.run();
 assert.equal(rows.get(j.receipt('instagram')).state,'queued');
 assert.equal(fbActions.length,2);assert.equal(fbActions[1].video_state,'SCHEDULED');assert.equal(+fbActions[1].scheduled_publish_time,j.TARGET/1000);
 assert.equal(pinActions[0].mode,'customScheduled');assert.equal(pinActions[0].dueAt,j.WHEN);assert.deepEqual(Object.keys(pinActions[0].assets[0]),['video']);
 assert.equal(youtubeActions[0].privacy,'private');assert.equal(youtubeActions[0].publishAt,j.WHEN);
 n+=60000;await runner.run();
 for(const channel of ['youtube','pinterest','facebook'])assert.equal(rows.get(j.receipt(channel)).state,'scheduled');
 n=j.IG_START;await runner.run();assert.deepEqual(igActions,['create']);
 n=j.TARGET-60000;await runner.run();assert.deepEqual(igActions,['create']);assert.equal(rows.get(j.receipt('instagram')).state,'ready');
 n=j.TARGET;await runner.run();assert.deepEqual(igActions,['create','publish']);
 n+=60000;await runner.run();assert.equal(rows.get(j.receipt('instagram')).state,'published');
 n=j.END;await runner.run();assert.equal(rows.has(j.chunk(0)),false);
 assert.equal(fbActions.length,2);assert.equal(pinActions.length,1);assert.equal(youtubeActions.length,1);
 assert.ok(writes.every(k=>j.CHANNELS.map(j.receipt).includes(k)));
});

test('verified Pinterest schedule makes no pre-release calls; post-time read is paced and performs no write to Buffer', async()=>{
 const k=j.receipt('pinterest');
 let stamp=Date.parse(j.AT)+90000;
 const rows=new Map([[j.ROOT,G],[k,{state:'scheduled',id:'pin-test',at:j.AT}]]);
 const calls=[];
 const pin={
  channels:async()=>[{id:'pin-profile',service:'pinterest'}],
  boardOK:async()=>true,
  status:async id=>{calls.push(stamp);return calls.length===1?{id,channelId:'pin-profile',status:'buffer',dueAt:j.WHEN,isCustomScheduled:true,schedulingType:'automatic',text:j.PIN}:{id,channelId:'pin-profile',status:'sent',externalLink:'https://www.pinterest.com/pin/123/',text:j.PIN};},
  asset:async()=>assert.fail('attempted to stage another video'),
  post:async()=>assert.fail('attempted another post')
 };
 for(const c of j.CHANNELS.filter(x=>x!=='pinterest'))rows.set(j.receipt(c),{state:'held'});
 const run=j.install({now:()=>stamp,distribution:{config:()=>({buffer:'test',channels:{pinterest:'pin-profile'},board:'board'}),makeClient:()=>pin},siteIsPrivate:async()=>false,getSetting:async key=>rows.get(key),setSetting:async(key,v)=>{rows.set(key,v);return true;},
  growthReserve:()=>assert.fail('attempted another publish claim')}).run;
 await run();
 stamp=j.TARGET-60000;await run();
 stamp=j.TARGET;await run();
 stamp=j.TARGET+120000;await run();
 assert.deepEqual(calls,[]);
 stamp=j.TARGET+180000;await run();
 stamp=j.TARGET+1000000;await run();
 assert.deepEqual(calls,[j.TARGET+180000]);
 stamp=j.TARGET+1080000;await run();
 assert.deepEqual(calls,[j.TARGET+180000,j.TARGET+1080000]);
 assert.equal(rows.get(k).state,'published');
});
