'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),M=require('./client-browsing');
const id='client_1234567890123',e='fictional@example.invalid',h=M.accountHash(id,e),leadId='synthetic-lead',broker={role:'broker',agentId:'broker'};
let now=Date.now(),record={value:{id:leadId,clientId:id,email:e}},account={id,email:e,favorites:['favorite','invalid / key'],saved_searches:[{label:'Foley · 3+ bd',city:'Foley',beds:'3',price:'350000',priceMin:'200000',savedAt:new Date(now).toISOString()}]},mem=new Map(),resolved=[];
const clone=x=>x==null?x:structuredClone(x);
const deps={now:()=>now,read:async k=>clone(mem.get(k)||null),cas:async(k,b,a)=>{if(JSON.stringify(mem.get(k))!==JSON.stringify(b))return false;mem.set(k,clone(a));return true;},insert:async(k,v)=>{if(mem.has(k))return false;mem.set(k,clone(v));return true;},account:async i=>i===id?clone(account):null,contact:async(s,l)=>s.role==='broker'&&l===leadId?clone(record):null,resolve:async keys=>{resolved=keys;return {listings:Object.fromEntries(keys.map(k=>[k,{address:'Synthetic '+k,currentPrice:300000}])),lookupState:'ready'};}};
(async()=>{
 const m=M.make(deps);
 for(const v of [undefined,null,'','123','555abcdef','+1-123-456'])assert.equal(M.intake({phone:v}),null);
 assert.deepEqual(M.intake({phone:'(251) 555-0123',callback:'no'}),{phone:'(251) 555-0123',choice:'no',share:false});
 assert.equal(M.intake({phone:'2515550123',callback:'yes',shareViewed:true}).share,true);
 assert.equal(M.intake({phone:'2515550123',callback:'no',historyNotice:'signed-in-property-history-v1'}).share,true);
 assert.equal(M.intake({phone:'2515550123',historyNotice:'unknown'}).share,false);
 const key=M.detailKey(id),signal=M.signalKey(id);
 mem.set(signal,{accountHash:h,views:{hashed1:{at:now-9000},hashed2:{at:now-2000},old:{at:now-15*86400000}},lastAt:now-2000});
 mem.set(M.intakeKey(id),{accountHash:h,phone:'2515550123',callbackChoice:'no'});
 assert.deepEqual(await m.preference(id,e),{enabled:false});assert.equal(await m.recordView(id,e,'before-consent'),false);assert(!mem.has(key));
 let s=await m.snapshot(broker,leadId);assert.equal(s.linked,true);assert.equal(s.shared,false);assert.equal(s.recentViewCount,2);assert.deepEqual(s.views,[]);assert.deepEqual(resolved,['favorite']);assert.equal(s.phoneProvided,'2515550123');assert.equal(s.searches[0].maxPrice,350000);assert.equal(s.searches[0].minPrice,200000);assert(!JSON.stringify(s).includes('hashed1'));
 for(const role of ['admin','agent','client',undefined])assert.equal((await m.snapshot({role},leadId)).status,403);
 assert.equal((await m.snapshot(broker,'different')).status,404);
 record.value.email='different@example.invalid';assert.equal((await m.snapshot(broker,leadId)).linked,false);record.value.email=e;
 delete record.value.clientId;assert.equal((await m.snapshot(broker,leadId)).linked,false);record.value.clientId=id;
 await m.preference(id,e,true,'signed-in-property-history-v1');assert.equal(mem.get(key).noticeVersion,'signed-in-property-history-v1');assert.equal(await m.recordView(id,e,'abc'),true);assert.equal(await m.recordView(id,e,'abc'),false);assert.equal(await m.recordView(id,'other@example.invalid','wrong'),false);assert.equal(await m.recordView(id,e,'../bad'),false);
 for(let i=0;i<23;i++){now+=1000;await m.recordView(id,e,'home'+i);}
 s=await m.snapshot(broker,leadId);assert.equal(s.shared,true);assert.equal(s.views.length,20);assert.equal(s.views[0].key,'home22');assert(!s.views.some(v=>v.key==='before-consent'));assert.equal(s.favorites[0],'favorite');assert.equal(resolved.length,21);
 const race=M.make({...deps,resolve:async keys=>{await m.preference(id,e,false);return deps.resolve(keys);}});
 s=await race.snapshot(broker,leadId);assert.equal(s.shared,false);assert.deepEqual(s.views,[]);assert.deepEqual(Object.keys(s.listings),['favorite']);assert.deepEqual(mem.get(key).views,[]);
 assert.equal(await m.recordView(id,e,'after-optout'),false);assert.equal(mem.get(key).enabled,false);assert.equal(mem.get(key).noticeVersion,'signed-in-property-history-v1');
 await m.preference(id,e,true);await m.recordView(id,e,'expires');now+=15*86400000;assert.deepEqual((await m.snapshot(broker,leadId)).views,[]);assert.equal(await m.expire(key,clone(mem.get(key))),true);assert.deepEqual(mem.get(key).views,[]);
 const server=fs.readFileSync('server.js','utf8'),html=fs.readFileSync('public/index.html','utf8');
 assert.match(server,/if\(!registration\)return res.status\(400\)/);assert.match(server,/sess.clientId!==req.params.id/);assert.match(server,/clientBrowsing\.recordView\(sess.clientId,client.email,key\)/);assert.match(server,/\/api\/crm\/lead\/:id\/browsing/);assert.match(server,/growthControl\|growthGuide/);
 assert.match(html,/crmLoadBrowsing\(host.querySelector\("\.ca-browsing"\),String\(l.id\)\)/);assert.doesNotMatch(html,/syncActivityToLead/);assert.match(html,/Providing your number does not authorize calls or texts/);
 console.log('PASS required registration phone, no default view consent, broker-only authorized exact linked account, no historical identity reconstruction, capped/expired/revoked views, no unauthorized listing fetch, saved searches, favorites, and no note overwrite. Synthetic only.');
})().catch(e=>{console.error(e);process.exitCode=1});

// Exercise the actual signup route with synthetic account storage and mocked mail.
(async()=>{
 const vm=require('node:vm'),source=fs.readFileSync('server.js','utf8');
 const routes={},emails=[],writes=[],registered=[],preferences=[];
 const ctx={app:{post:(p,f)=>routes[p]=f},clientBrowsingModule:M,requireSupabase:()=>true,
  supabase:{from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:null})})}),insert:async v=>{writes.push(v);return {error:null};}})},
  hashPassword:()=> 'synthetic-hash',createClientSession:async()=> 'fixture-token',setSetting:async(k,v)=>{registered.push([k,v]);return true;},
  clientBrowsing:{preference:async(id,email,enabled,notice)=>{preferences.push({id,email,enabled,notice});return {enabled};}},
  cleanCampaign:()=>null,mailer:{sendMail:async m=>{emails.push(m);return {id:'fixture'};}},BROKERAGE_NAME:'Fixture brokerage',BROKERAGE_PHONE:'2515550100',console:{log(){},warn(){},error(){}}};
 vm.createContext(ctx);
 vm.runInContext(source.slice(source.indexOf("app.post('/api/client/signup'"),source.indexOf("app.post('/api/client/login'")),ctx);
 async function signup(body){const result={status:200};await routes['/api/client/signup']({body},{status(n){result.status=n;return this;},json(x){result.body=x;return this;}});return result;}
 const base={name:'Synthetic',email:'fixture@example.invalid',password:'not-real'};
 assert.equal((await signup(base)).status,400);assert.equal(writes.length,0);assert.equal(emails.length,0);
 assert.equal((await signup({...base,phone:'abcd'})).status,400);assert.equal(writes.length,0);
 let r=await signup({...base,phone:'2515550123',callback:'no'});assert.equal(r.status,200);assert.equal(writes.length,1);assert.equal(registered[0][1].phone,'2515550123');assert.equal(registered[0][1].callbackChoice,'no');assert.equal(preferences.length,0);assert.equal(emails.length,1);assert.equal(emails[0].communication.kind,'account-welcome');assert.equal(r.body.client.shareViewed,false);
 r=await signup({...base,phone:'2515550124',callback:'yes',shareViewed:true});assert.equal(r.body.client.shareViewed,true);assert.equal(preferences.length,1);assert.equal(registered[1][1].callbackChoice,'yes');assert.equal(emails.length,2);
 r=await signup({...base,phone:'2515550125',callback:'no',historyNotice:'signed-in-property-history-v1'});assert.equal(r.body.client.shareViewed,true);assert.equal(preferences.length,2);assert.equal(preferences[1].notice,'signed-in-property-history-v1');assert.equal(registered[2][1].historyNotice,'signed-in-property-history-v1');assert.equal(registered[2][1].callbackChoice,'no');assert.equal(emails.length,3);
 r=await signup({...base,phone:'2515550126',callback:'no',historyNotice:'wrong-version'});assert.equal(r.body.client.shareViewed,false);assert.equal(preferences.length,2);
 console.log('PASS actual signup route: missing/invalid phone rejected before writes or sends; valid phone preserved separately; optional callback, sharing and welcome mail unchanged. Mocked only.');
})().catch(e=>{console.error(e);process.exitCode=1;});

// Render the real broker contact browsing panel against a synthetic response.
(async()=>{
 const vm=require('node:vm'),html=fs.readFileSync('public/index.html','utf8');
 function node(tag,text=''){return {tag,textContent:text,children:[],isConnected:true,append(...xs){this.children.push(...xs);},replaceChildren(...xs){this.children=xs;}};}
 const host=node('section'),fixture={ok:true,linked:true,shared:true,phoneProvided:'2515550123',recentViewCount:1,lastViewAt:Date.now(),lastLogin:'2026-12-31T00:00:00Z',views:[{key:'home1',at:Date.now()}],favorites:['home2'],searches:[{label:'Foley',city:'Foley',beds:3,maxPrice:350000}],listings:{home1:{address:'Synthetic first home',currentPrice:299000},home2:{address:'Synthetic favorite',currentPrice:325000}},lookupState:'ready'};
 let requests=0;
 const ctx={currentAgent:{role:'broker'},nciWho:()=> 'broker:broker',nciEpoch:1,previewing:()=>false,nciText:(tag,text)=>node(tag,text),document:{createElement:tag=>node(tag),createTextNode:text=>node('#text',text)},crmAlertDate:s=>s,fetch:async path=>{requests++;assert.equal(path,'/api/crm/lead/fixture/browsing');return {ok:true,json:async()=>fixture};}};
 vm.createContext(ctx);vm.runInContext(html.slice(html.indexOf('async function crmLoadBrowsing('),html.indexOf('async function crmLoadCommunications(')),ctx);
 const flatten=n=>[n,...n.children.flatMap(flatten)],read=()=>flatten(host).map(x=>x.textContent).join(' ');
 await ctx.crmLoadBrowsing(host,'fixture');assert.match(read(),/Website browsing activity/);assert.match(read(),/2515550123/);assert.match(read(),/Synthetic first home/);assert.match(read(),/Synthetic favorite/);assert.match(read(),/Up to \$350,000/);assert(flatten(host).some(n=>n.href==='/listing/home1'));
 fixture.shared=false;fixture.views=[];await ctx.crmLoadBrowsing(host,'fixture');assert.match(read(),/Individual home history is not enabled/);assert.doesNotMatch(read(),/Synthetic first home/);
 ctx.currentAgent.role='agent';await ctx.crmLoadBrowsing(host,'fixture');assert.equal(requests,2);
 console.log('PASS real contact UI: phone, active listing links, saved criteria, opt-out empty state and broker-only access. Synthetic DOM.');
})().catch(e=>{console.error(e);process.exitCode=1;});

// Feed only reveals verified, currently shared account history, never aggregate hashes.
(async()=>{
 const now=Date.now(),a='client_1111111111111',b='client_2222222222222',c='client_3333333333333',d='client_4444444444444';
 const rows=[{id:'lead-a',clientId:a,email:'a@example.invalid'},{id:'lead-b',clientId:b,email:'b@example.invalid'},{id:'lead-c',clientId:c,email:'wrong@example.invalid'},{id:'lead-d',clientId:d,email:'d@example.invalid'},{id:'duplicate-d',clientId:d,email:'d@example.invalid'}];
 const accts=[{id:a,email:'a@example.invalid'},{id:b,email:'b@example.invalid'},{id:c,email:'c@example.invalid'},{id:d,email:'d@example.invalid'}];
 const data=new Map(accts.map(x=>[M.detailKey(x.id),{accountHash:M.accountHash(x.id,x.email),enabled:x.id!==b,consentAt:now-10000,views:[{key:x.id===a?'real-home':'private-home',at:now-5000},{key:'old-home',at:now-15*86400000}]}]));
 let reads=0,lookups=[],revoked=false;
 const deps={now:()=>now,leadRows:async()=>rows,accounts:async ids=>accts.filter(x=>ids.includes(x.id)),readMany:async keys=>{reads++;return new Map(keys.map(k=>[k,structuredClone(data.get(k))]));},resolve:async keys=>{lookups.push(...keys);if(revoked)data.get(M.detailKey(a)).enabled=false;return{listings:Object.fromEntries(keys.map(k=>[k,{address:'Synthetic listing',photo:'https://example.invalid/photo.jpg',office:'Fixture brokerage'}])),lookupState:'ready'};}};
 const m=M.make(deps);
 assert.equal((await m.recentShared({role:'agent'},7)).status,403);assert.equal(reads,0);
 let r=await m.recentShared({role:'broker'},30);assert.deepEqual(r.events,[{leadId:'lead-a',key:'real-home',at:now-5000}]);assert.deepEqual(lookups,['real-home']);assert.deepEqual(Object.keys(r.listings),['real-home']);assert(!JSON.stringify(r).includes('client_'));
 revoked=true;r=await m.recentShared({role:'broker'},7);assert.deepEqual(r.events,[]);assert.deepEqual(r.listings,{});
 console.log('PASS dashboard feed: exact linked unique accounts, current broker-only sharing, no aggregate hash inference, date cap, and opt-out race.');
})().catch(e=>{console.error(e);process.exitCode=1});
