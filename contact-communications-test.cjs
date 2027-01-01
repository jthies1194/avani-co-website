'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),C=require('./contact-communications'),B=require('./contact-message-body');
const src=fs.readFileSync('server.js','utf8'),ui=fs.readFileSync('public/index.html','utf8');
const providerId='49a3999c-0ce1-4ea6-ab68-af2d76f518ac',stamp='2026-12-31T01:05:00Z',lead={id:'fixture',email:'fixture@example.invalid',assignedAgentId:'agent',events:[{interactionId:'a'.repeat(32),k:'call',outcome:'connected',note:'Synthetic call, password reset token secret',at:stamp}],broadcasts:[{id:'old-broadcast',subject:'A prior market email',at:'2026-12-30T12:00:00Z'}],drip:{campaignId:'campaign',history:[{id:'old-email',type:'email',at:'2026-12-30T13:00:00Z'},{id:'reminder',type:'task',at:stamp}]}};
const rows=new Map(),db={insert:async(k,v)=>{if(rows.has(k))return false;rows.set(k,structuredClone(v));return true;},write:async(k,v)=>{rows.set(k,structuredClone(v));return true;}};
(async()=>{
 const event=await C.begin({kind:'manual-listings',leadId:lead.id,dispatchRef:'growthDispatch:search-v2:test',items:[{key:'home',price:350000,kind:'close',misses:['Not waterfront']}]},lead.email,'Selected homes',db);
 await C.finish(event,{id:providerId,raw:'forbidden'},'success',db);
 const r=[...rows.values()][0];assert.equal(r.state,'accepted');assert.equal(r.providerEmailId,providerId);assert(!JSON.stringify(r).includes('raw'));assert(!JSON.stringify(r).includes(lead.email));
 await assert.rejects(C.begin({kind:'manual-listings',leadId:lead.id,dispatchRef:'growthDispatch:search-v2:test'},lead.email,'same',db)); // reservation held, not retried
 const unlinked=await C.begin({kind:'document-email',summary:'Password reset secret 123456789',body:'forbidden'},[lead.email,'other@example.invalid'],'Subject https://example.invalid/token/secret',db);
 await C.finish(unlinked,{},'success',db);assert.equal(rows.get(unlinked[0].key).state,'needs-review');assert.equal(unlinked.length,2);assert(!JSON.stringify([...rows.values()]).includes('token/secret'));
 assert.equal(C.visible(rows.get(unlinked[0].key),lead,false),false);assert.equal(C.visible(rows.get(unlinked[0].key),lead,true),true);assert.equal(C.visible(rows.get(unlinked[1].key),lead,true),false);assert.equal(C.visible(r,{...lead,id:'other'},true),false);
 console.log('PASS ledger reservation, per-recipient receipt, ambiguity, duplicate refusal, redacted metadata and linked/unique email scope');
 const claim={key:'growthDispatch:search-v2:historical',value:{state:'needsReview',at:stamp,items:Array.from({length:8},(_,i)=>({key:'intended'+i,price:365000+i,kind:'exact'}))}};
 const oldSearch={id:'s',manualHistory:[{at:stamp,providerEmailId:providerId,keys:['home']}],sentRecommendedKeys:['home'],recommendationsHistory:[{key:'home',at:stamp,price:350000,misses:['Not waterfront']}],sentKeys:['old-exact'],sentDrops:['old-exact:325000','old-exact:300000']};
 const historical=C.build(lead,[r], [{value:oldSearch}],[claim]);
 assert.equal(historical.filter(x=>x.providerEmailId===providerId).length,1);
 const manualOnly=C.build(lead,[],[{value:oldSearch}],[]);assert.equal(manualOnly.find(x=>x.providerEmailId===providerId).items[0].kind,'close');assert.deepEqual(manualOnly.find(x=>x.providerEmailId===providerId).items[0].misses,['Not waterfront']);
 const pending=historical.find(x=>x.state==='needs-review');assert.equal(pending.items.length,8);assert.equal(pending.providerEmailId,null);
 assert(historical.some(x=>x.kind==='interaction'&&x.state==='manual-log'));assert(!JSON.stringify(historical).includes('password reset token secret'));
 assert(historical.some(x=>x.kind==='broadcast'&&x.state==='recorded'));assert(historical.some(x=>x.kind==='follow-up'&&x.state==='recorded'));assert(!JSON.stringify(historical).includes('reminder'));
 assert.equal(historical.flatMap(x=>x.items||[]).filter(x=>x.drop&&x.key==='old-exact').length,2);
 const attempted={...r,state:'attempted',providerEmailId:null,dispatchRef:C.sha('claim-key')};
 const proof={key:'claim-key',value:{state:'accepted',at:stamp,providerEmailId:providerId,items:[{key:'home',price:1}]}};
 const recovered=C.build(lead,[attempted],[],[proof]);assert.equal(recovered.filter(x=>x.providerEmailId===providerId).length,1);assert(!recovered.some(x=>x.state==='attempted'));
 console.log('PASS historical accepted versus unverified claims (8 intended homes), multiple price reductions, dedup of manual/ledger receipts and interaction history');
 // Execute actual HTTP adapter code, not a reimplemented simulation.
 const adapter=src.slice(src.indexOf('const RESEND_API_KEY ='),src.indexOf('// ---------- Client accounts'));
 let wire=[],mode='ok',saved=new Map(),metaCalls=0;
 const adb={insert:async(k,v)=>{saved.set(k,v);return true;},write:async(k,v)=>{if(mode==='write-fail')return false;saved.set(k,v);return true;}};
 const ctx=vm.createContext({process:{env:{RESEND_API_KEY:'fixture-no-secret'}},BROKERAGE_NAME:'Fixture Brokerage',console,contactMailBegin:async(meta,to,subject,message)=>{metaCalls++;return C.begin(meta,to,subject,adb,message)},contactMailFinish:(...args)=>C.finish(...args,adb),fetch:async(url,req)=>{wire.push(JSON.parse(req.body));if(mode==='network')throw Error('fixture timeout');return {ok:mode!=='reject',status:mode==='reject'?422:200,text:async()=> 'fixture refused',json:async()=>({id:providerId})}}});
 vm.runInContext(adapter,ctx);const run=s=>vm.runInContext(s,ctx);
 let info=await run("mailer.sendMail({to:'fixture@example.invalid',subject:'Selected homes',text:'Actual message\\nhttps://bamacoast.com/listing/home\\nhttps://bamacoast.com/?feed=PRIVATE-TOKEN',communication:{kind:'manual-listings',leadId:'fixture'}})");assert.equal(info.id,providerId);assert.equal(metaCalls,1);assert.equal(wire[0].text,'Actual message\nhttps://bamacoast.com/listing/home\nhttps://bamacoast.com/?feed=PRIVATE-TOKEN');assert.equal(wire[0].communication,undefined);const bodyRow=[...saved].find(([k])=>k.startsWith('contactMailBody:'));assert(bodyRow);assert.match(bodyRow[1].body.text,/Actual message/);assert.match(bodyRow[1].body.text,/https:\/\/bamacoast\.com\/listing\/home/);assert(!JSON.stringify([...saved.values()]).includes('PRIVATE-TOKEN'));assert([...saved].filter(([k])=>k.startsWith('contactMail:')).every(([,v])=>!v.body));
 mode='write-fail';info=await run("mailer.sendMail({to:'fixture@example.invalid',subject:'Welcome',text:'x',communication:{kind:'welcome',leadId:'fixture'}})");assert.equal(info.id,providerId);assert([...saved.values()].some(x=>x.state==='attempted')); // successful provider send still success
 mode='reject';await assert.rejects(run("mailer.sendMail({to:'fixture@example.invalid',subject:'Rejected',text:'x',communication:{kind:'welcome',leadId:'fixture'}})"));assert([...saved.values()].some(x=>x.state==='rejected'));
 mode='network';await assert.rejects(run("mailer.sendMail({to:'fixture@example.invalid',subject:'Unknown',text:'x',communication:{kind:'welcome',leadId:'fixture'}})"));assert([...saved.values()].some(x=>x.state==='needs-review'));
 mode='ok';await run("mailer.sendMail({to:'fixture@example.invalid',subject:'Password reset',text:'SECRET TOKEN'})");assert.equal(metaCalls,4);assert(!JSON.stringify([...saved.values()]).includes('SECRET TOKEN'));
 console.log('PASS actual HTTP adapter returns same provider result, private accepted message copy separate from summary ledger, no raw token/meta, no post-send retry on ledger write failure, provider refusal/uncertainty and auth exclusion');
 const routeSrc=src.slice(src.indexOf('async function crmCommunicationHistory('),src.indexOf('/* Daily growth drafts: approved Baldwin public IDX only'));
 const routes={},broker={role:'broker',agentId:'broker'},agent={role:'agent',agentId:'agent'},outsider={role:'agent',agentId:'outsider'},admin={role:'admin',agentId:'admin'};
 let same=true,providerReads=0,bodyState='ready';const ledgerRows=[{value:r},{value:{...r,id:'unlinked',leadId:null,providerEmailId:null,dispatchRef:null}}];const rc=vm.createContext({app:{get:(p,f)=>routes[p]=f},requireSession:async req=>req.session,crmContactRecord:async(s,id)=>id===lead.id&&(s.role==='broker'||s.agentId===lead.assignedAgentId)?{value:lead}:null,crmLeadRows:async()=>same?[lead]:[lead,{...lead,id:'duplicate'}],contactCommunications:C,contactMessageBody:{...B,retrieve:async(e,recipient,opts)=>{providerReads++;assert.equal(recipient,lead.email);assert.equal(e.providerEmailId,providerId);return bodyState==='ready'?{state:'ready',source:'provider',body:{format:'text',text:'Provider original fixture',links:[]}}:{state:bodyState};}},getSetting:async k=>rows.get(k)||null,RESEND_API_KEY:'fixture-only',crmActionSearches:async()=>[{key:'search',value:{...oldSearch,leadId:lead.id,email:lead.email}}],crmContactActions:{matching:()=>true,slot:()=>claim.key},searchRecRead:async()=>claim.value,supabase:{from:()=>({select(){return this},like(k,p){this.p=p;return this},order(){return this},range(){return Promise.resolve({data:this.p.startsWith('contactMail:')?ledgerRows:[]})}})},KV_TABLE:'kv_store'});
 vm.runInContext(routeSrc,rc);async function request(session){let status=200,data;await routes['/api/crm/lead/:id/communications']({session,params:{id:lead.id}},{status(n){status=n;return this},json(v){data=v;return this},set(){return this}});return {status,data};}
 assert.equal((await request(admin)).status,403);assert.equal((await request(outsider)).status,404);assert.equal((await request(agent)).status,200);assert.equal((await request(broker)).status,200);same=false;const shared=await request(broker);assert.equal(shared.data.sharedEmail,true);assert(!shared.data.events.some(x=>x.id==='unlinked'));assert(shared.data.events.some(x=>x.id===r.id));
 assert.match(src,/growthGuide\|contactMail/);assert.match(src,/'agentAlerts:', 'contactMail:', 'contactMailBody:'\]/);
 assert.match(ui,/NOT CONFIRMED — DO NOT RESEND/);assert.match(ui,/Communication timeline/);assert.match(ui,/View email/);
 async function requestBody(session,eventId){let status=200,data;await routes['/api/crm/lead/:id/communications/:eventId/body']({session,params:{id:lead.id,eventId}},{status(n){status=n;return this},json(v){data=v;return this},set(){return this}});return {status,data};}
 assert.equal((await requestBody(admin,r.id)).status,403);assert.equal((await requestBody(outsider,r.id)).status,404);
 assert.equal((await requestBody(broker,'not-an-event')).status,404);assert.equal(providerReads,0);
 assert.equal((await requestBody(broker,r.id)).data.body.text,'Provider original fixture');assert.equal(providerReads,1); // linked event still visible with shared inbox
 bodyState='provider-restricted';assert.equal((await requestBody(agent,r.id)).data.state,'provider-restricted');
 // Unverified claim and manually logged event cannot retrieve provider content.
 const pendingEvent=shared.data.events.find(x=>x.state==='needs-review');assert.equal((await requestBody(broker,pendingEvent.id)).status,404);assert.equal(providerReads,2);
 const secondId='49a3999c-0ce1-4ea6-ab68-af2d76f518ad';const actual=await C.begin({kind:'follow-up',leadId:lead.id},lead.email,'Actual subject',db,{text:`Hi Fixture, this is the actual text.
Manage: https://bamacoast.com/?feed=hidden-secret`});
 await C.finish(actual,{id:secondId},'success',db);
 const stored=rows.get(C.bodyKey(C.keyOf(lead.email),actual[0].value.id));assert(stored);assert.equal(stored.providerEmailId,secondId);assert.match(stored.body.text,/actual text/);assert.doesNotMatch(JSON.stringify(stored),/hidden-secret/);ledgerRows.push({value:rows.get(actual[0].key)});const restored=await requestBody(broker,actual[0].value.id);assert.equal(restored.status,200);assert.equal(restored.data.source,'captured');assert.match(restored.data.body.text,/actual text/);assert.equal(providerReads,2);
 const snap=B.snapshot('follow-up',{text:`Hello Fixture
https://bamacoast.com/listing/home
https://bamacoast.com/unsub/client.secret
Password: hunter2
SSN: 123-45-6789`});
 assert.match(snap.text,/Hello Fixture/);assert.equal(snap.links.length,1);assert.doesNotMatch(snap.text,/client.secret|hunter2|123-45-6789/);assert.equal(B.snapshot('newsletter-confirm',{text:'private'}),null);
 // Use the pinned existing HTML parser in CI. The preview must never return
 // HTML markup or execute remote images; test the parser with actual HTML.
 try{require.resolve('htmlparser2');const h=B.snapshot('broadcast',{html:'<html><head><style>HIDDEN</style></head><body><p>Exact <b>message</b></p><a href="https://bamacoast.com/listing/home">Property</a><a href="https://bamacoast.com/?feed=PRIVATE">Unsubscribe</a><img src="https://tracker.invalid/pixel"><script>DO NOT DISPLAY</script></body></html>'});assert(h);assert.equal(h.format,'html-text');assert.match(h.text,/Exact message/);assert.match(h.text,/Property/);assert.doesNotMatch(h.text,/PRIVATE|tracker.invalid|DO NOT DISPLAY|HIDDEN/);assert.equal(h.links.length,1);}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
 const netCalls=[];const net=async(url,o)=>{netCalls.push([url,o.method]);return {ok:true,status:200,json:async()=>({object:'email',id:providerId,to:[lead.email],cc:[],bcc:[],text:'Exact provider message'})}};
 assert.equal((await B.retrieve({...r,kind:'follow-up'},lead.email,{key:'fixture',fetcher:net})).body.text,'Exact provider message');assert.deepEqual(netCalls,[[ 'https://api.resend.com/emails/'+providerId, 'GET' ]]);
 assert.equal((await B.retrieve({...r,kind:'follow-up'},'other@example.invalid',{key:'fixture',fetcher:net})).state,'unverified');
 assert.equal((await B.retrieve({...r,kind:'follow-up'},lead.email,{key:'fixture',fetcher:async()=>({status:401})})).state,'provider-restricted');
 assert.equal((await B.retrieve({...r,state:'needs-review'},lead.email,{key:'fixture',fetcher:async()=>{throw Error('must not fetch')}})).state,'unavailable');
 console.log('PASS exact-event body viewing, provider recipient/id matching, read-only GET, preserved restriction state, sensitive links excluded, no unauthorised requests.');
 console.log('PASS actual authorized history route, shared email withholding, protected storage key, prominent uncertainty text. All synthetic, no network.');
})().catch(e=>{console.error(e);process.exitCode=1});
