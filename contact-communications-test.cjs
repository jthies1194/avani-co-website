'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),C=require('./contact-communications');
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
 const ctx=vm.createContext({process:{env:{RESEND_API_KEY:'fixture-no-secret'}},BROKERAGE_NAME:'Fixture Brokerage',console,contactMailBegin:async(...args)=>{metaCalls++;return C.begin(...args,adb)},contactMailFinish:(...args)=>C.finish(...args,adb),fetch:async(url,req)=>{wire.push(JSON.parse(req.body));if(mode==='network')throw Error('fixture timeout');return {ok:mode!=='reject',status:mode==='reject'?422:200,text:async()=> 'fixture refused',json:async()=>({id:providerId})}}});
 vm.runInContext(adapter,ctx);const run=s=>vm.runInContext(s,ctx);
 let info=await run("mailer.sendMail({to:'fixture@example.invalid',subject:'Selected homes',text:'raw body stays on provider only',communication:{kind:'manual-listings',leadId:'fixture'}})");assert.equal(info.id,providerId);assert.equal(metaCalls,1);assert.equal(wire[0].text,'raw body stays on provider only');assert.equal(wire[0].communication,undefined);assert(!JSON.stringify([...saved.values()]).includes('raw body'));
 mode='write-fail';info=await run("mailer.sendMail({to:'fixture@example.invalid',subject:'Welcome',text:'x',communication:{kind:'welcome',leadId:'fixture'}})");assert.equal(info.id,providerId);assert([...saved.values()].some(x=>x.state==='attempted')); // successful provider send still success
 mode='reject';await assert.rejects(run("mailer.sendMail({to:'fixture@example.invalid',subject:'Rejected',text:'x',communication:{kind:'welcome',leadId:'fixture'}})"));assert([...saved.values()].some(x=>x.state==='rejected'));
 mode='network';await assert.rejects(run("mailer.sendMail({to:'fixture@example.invalid',subject:'Unknown',text:'x',communication:{kind:'welcome',leadId:'fixture'}})"));assert([...saved.values()].some(x=>x.state==='needs-review'));
 mode='ok';await run("mailer.sendMail({to:'fixture@example.invalid',subject:'Password reset',text:'SECRET TOKEN'})");assert.equal(metaCalls,4);assert(!JSON.stringify([...saved.values()]).includes('SECRET TOKEN'));
 console.log('PASS actual HTTP adapter returns same provider result, no raw body/meta in ledger, no post-send retry on ledger write failure, provider refusal/uncertainty and auth exclusion');
 const routeSrc=src.slice(src.indexOf("app.get('/api/crm/lead/:id/communications'"),src.indexOf('/* Daily growth drafts: approved Baldwin public IDX only'));
 const routes={},broker={role:'broker',agentId:'broker'},agent={role:'agent',agentId:'agent'},outsider={role:'agent',agentId:'outsider'},admin={role:'admin',agentId:'admin'};
 let same=true;const rc=vm.createContext({app:{get:(p,f)=>routes[p]=f},requireSession:async req=>req.session,crmContactRecord:async(s,id)=>id===lead.id&&(s.role==='broker'||s.agentId===lead.assignedAgentId)?{value:lead}:null,crmLeadRows:async()=>same?[lead]:[lead,{...lead,id:'duplicate'}],contactCommunications:C,crmActionSearches:async()=>[{key:'search',value:{...oldSearch,leadId:lead.id,email:lead.email}}],crmContactActions:{matching:()=>true,slot:()=>claim.key},searchRecRead:async()=>claim.value,supabase:{from:()=>({select(){return this},like(k,p){this.p=p;return this},order(){return this},range(){return Promise.resolve({data:this.p.startsWith('contactMail:')?[{value:r},{value:{...r,id:'unlinked',leadId:null,providerEmailId:null,dispatchRef:null}}]:[]})}})},KV_TABLE:'kv_store'});
 vm.runInContext(routeSrc,rc);async function request(session){let status=200,data;await routes['/api/crm/lead/:id/communications']({session,params:{id:lead.id}},{status(n){status=n;return this},json(v){data=v;return this},set(){return this}});return {status,data};}
 assert.equal((await request(admin)).status,403);assert.equal((await request(outsider)).status,404);assert.equal((await request(agent)).status,200);assert.equal((await request(broker)).status,200);same=false;const shared=await request(broker);assert.equal(shared.data.sharedEmail,true);assert(!shared.data.events.some(x=>x.id==='unlinked'));assert(shared.data.events.some(x=>x.id===r.id));
 assert.match(src,/growthGuide\|contactMail/);assert.match(src,/'agentAlerts:', 'contactMail:'\]/);
 assert.match(ui,/NOT CONFIRMED — DO NOT RESEND/);assert.match(ui,/Communication timeline/);
 console.log('PASS actual authorized history route, shared email withholding, protected storage key, prominent uncertainty text. All synthetic, no network.');
})().catch(e=>{console.error(e);process.exitCode=1});
