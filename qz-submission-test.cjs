'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const html=fs.readFileSync('public/index.html','utf8'),server=fs.readFileSync('server.js','utf8');
const start=html.indexOf('const QZ_TOWNS'),end=html.indexOf('/* \\u26a0 Rule 1, caught before',start);
assert(start>=0&&end>start);
const src=html.slice(start,end),helper=html.slice(html.indexOf('/* Quiz origin deliberately'),html.indexOf('const UTM_KEYS = '));
const routes={},records=new Map(),agents=[{id:'broker',name:'Test Broker',email:'test@example.invalid',role:'broker',active:true}];
let saves=0,upserts=0,searchSaves=0,notices=0,notifications=0,session=null,failInsert=false,failAlert=false,loseSaveAck=false;
function table(name){
 return {
  insert:async row=>{if(failInsert)return {error:{code:'503'}};if(records.has(row.key))return {error:{code:'23505'}};records.set(row.key,structuredClone(row.value));saves++;return {error:null}},
  upsert:async row=>{upserts++;records.set(row.key,structuredClone(row.value));return {error:null}},
  select:()=>({then:resolve=>resolve({data:agents,error:null}),eq:(_,key)=>({maybeSingle:async()=>({data:records.has(key)?{value:records.get(key)}:null,error:null})}),order:async()=>({data:agents,error:null})})
 };
}
const sctx=vm.createContext({require,app:{post:(path,cb)=>routes[path]=cb},crypto,Buffer,URL,console:{log(){},error(){},warn(){}},Date,requireSupabase:()=>true,getSession:async()=>session,protectedKvKey:()=>false,publicWriteAllowed:k=>String(k).startsWith('lead:'),adminBlocked:()=>false,isStaff:()=>true,keyAllowedForAgent:()=>true,supabase:{from:table},KV_TABLE:'kv_store',quizRateOk:()=>true,slugify:s=>String(s).toLowerCase(),searchLabel:()=> '5+ bedrooms under $400K',searchToken:id=>'token-'+id,mustSet:async(res,key,val)=>{if(failAlert){res.status(500).json({error:'stub error'});return false;}records.set(key,structuredClone(val));if(key.startsWith('savedSearch:'))searchSaves++;return true;},mailer:{sendMail:async()=>{notices++;}},});
vm.runInContext(helper,sctx);
vm.runInContext(server.slice(server.indexOf('async function routeNewWebsiteLead('),server.indexOf("app.post('/api/kv'")),sctx);
for(const [route,next] of [['/api/kv','// DELETE a key'],['/api/alert-signup',"app.get('/api/search/mine'"]]){
 const a=server.indexOf("app.post('"+route+"'"),b=server.indexOf(next,a);
 assert(a>=0&&b>a);vm.runInContext(server.slice(a,b),sctx);
}
async function request(path,body){
 let status=200,out;
 const res={status(n){status=n;return this;},json(v){out=v;return this;}};
 await routes[path]({body,headers:{},socket:{remoteAddress:'127.0.0.1'}},res);
 return {ok:status>=200&&status<300,status,json:async()=>out};
}
const nodes=new Map(),el=id=>{if(!nodes.has(id))nodes.set(id,{style:{},classList:{add(){},remove(){}},innerHTML:'',textContent:'',value:'',checked:false,hidden:false,disabled:false});return nodes.get(id)};
const document={getElementById:el,body:{style:{}}};let calls=[];
const ctx=vm.createContext({document,URL,crypto:crypto.webcrypto,AbortController,setTimeout,clearTimeout,URLSearchParams,escapeHtml:s=>String(s).replace(/[<>&"']/g,'X'),defaultAssigneeId:async()=> 'broker',getAgentReferral:()=>({id:'broker',name:'Test Broker',slug:'test-broker'}),stampLead:lead=>{lead.campaign={first:{referrer:'https://facebook.com/private?token=never',fbclid:'sensitive-click-id',landedOn:'/?fbclid=sensitive-click-id'}};return lead;},sendLeadNotification:()=>{notifications++;},fetch:async(path,opt)=>{const b=JSON.parse(opt.body);calls.push({path,b});const r=await request(path,b);if(path==='/api/kv'&&loseSaveAck){loseSaveAck=false;throw Error('lost response after persistence');}return r;}});
const run=s=>vm.runInContext(s,ctx);run(helper+'\nlet QZ_CFG=null;async function qzLoadConfig(){};'+src);
async function setup(path){
 nodes.clear();records.clear();saves=upserts=searchSaves=notices=notifications=0;session=null;failInsert=failAlert=loseSaveAck=false;calls=[];
 await run("qzOpen("+JSON.stringify(path)+",'',"+JSON.stringify(path==='buy'?'five-bed-400k':'')+")");
 run("qzA.timeline='now';if(qzPath==='buy')qzA.representation='working';qzStep=qzSteps().length;qzRender()");
 el('qz-name').value='Synthetic';el('qz-email').value='fake@example.invalid';el('qz-phone').value='5550100';el('qz-consent').checked=true;
 run("qzSyncSend()");
}
(async()=>{
 await setup('buy');el('qz-call-choice').value='yes';el('qz-phone').value='';run('qzSyncSend()');assert.equal(el('qz-send').disabled,true);await run('qzSend()');assert.equal(saves,0);
 el('qz-phone').value='2515550123';run('qzSyncSend()');assert.equal(el('qz-send').disabled,false);await run('qzSend()');let savedLead=records.get(calls[0].b.key);assert.equal(savedLead.callbackRequest.choice,'yes');assert.ok(savedLead.callbackRequest.at);assert.equal(savedLead.phone,'2515550123');assert.equal(savedLead.quiz.representation,'working');assert.match(savedLead.message,/Agent callback requested/);assert.equal(searchSaves,1);
 await setup('buy');el('qz-call-choice').value='no';el('qz-phone').value='';await run('qzSend()');savedLead=records.get(calls[0].b.key);assert.equal(savedLead.callbackRequest.choice,'no');assert.match(savedLead.message,/No agent callback requested/);assert.equal(searchSaves,1);
 await setup('sell');el('qz-consent').checked=false;await run('qzSend()');assert.equal(calls.length,0);el('qz-consent').checked=true;
 failInsert=true;await run('qzSend()');assert.equal(calls.length,1);assert.equal(notifications,0);assert.equal(saves,0);assert.equal(el('qz-send').disabled,false);assert.equal(el('qz-name').value,'Synthetic');assert(!el('qz-submit-error').hidden);assert(el('qz-submit-error').innerHTML.includes('tel:2512293216'));assert(!el('qz-body').innerHTML.includes('Request received.'));
 const first=calls[0].b;failInsert=false;await run('qzSend()');assert.equal(calls[1].b.key,first.key);assert.equal(calls[1].b.quizSubmission,first.quizSubmission);assert.equal(saves,1);assert.equal(notifications,1);assert.equal(searchSaves,0);assert(el('qz-body').innerHTML.includes('Request received.'));
 await setup('cash');failInsert=true;await run('qzSend()');assert.equal(notifications,0);assert(!el('qz-body').innerHTML.includes('Request received.'));
 await setup('buy');failInsert=true;await run('qzSend()');assert.equal(notifications,0);assert.equal(searchSaves,0);assert.equal(calls.length,1);assert(!el('qz-body').innerHTML.includes('Your alerts are running.'));
 await setup('buy');loseSaveAck=true;await run('qzSend()');assert.equal(saves,1);assert.equal(calls.length,1);assert.equal(notifications,0);assert.equal(searchSaves,0);const pending=calls[0].b;
 const direct=await request('/api/alert-signup',{name:'Synthetic',email:'fake@example.invalid',consent:true,leadId:'lead_qz_'+'0'.repeat(32),quizSubmission:'1'.repeat(32),criteria:{beds:5}});assert.equal(direct.status,409);
 const mismatch=await request('/api/kv',{...pending,quizSubmission:'0'.repeat(32)});assert.equal(mismatch.status,409);assert.equal(saves,1);
 // A real CRM change after commit must survive the visitor's retry.
 records.get(pending.key).stage='Contacted';await run('qzSend()');assert.equal(saves,1);assert.equal(upserts,0);assert.equal(records.get(pending.key).stage,'Contacted');assert.equal(notifications,1);assert.equal(searchSaves,1);assert.equal(notices,1);assert.equal(calls[0].b.key,calls[1].b.key);assert.equal(calls[2].b.leadId,pending.value.id);assert.equal(calls[2].b.criteria.beds,5);assert.equal(calls[2].b.criteria.maxPrice,400000);assert.equal(calls[2].b.consent,true);assert.equal(pending.value.campaign.first.utm_source,'facebook');assert(el('qz-body').innerHTML.includes('Your alerts are running.'));assert.equal(records.get(pending.key).quiz.representation,'working');assert.equal(records.get(pending.key).campaign.first.landedOn,'/');assert.equal(records.get(pending.key).campaign.first.fbclid,undefined);assert.equal(records.get(pending.key).campaign.first.referrer,undefined);await run('qzSend()');assert.equal(notifications,1);assert.equal(searchSaves,1);
 await setup('buy');failAlert=true;await run('qzSend()');assert.equal(saves,1);assert.equal(notifications,1);assert.equal(searchSaves,0);assert(el('qz-body').innerHTML.includes('Your request was saved, but we could not confirm your listing alerts started.'));assert(!el('qz-body').innerHTML.includes('Your alerts are running.'));
 await setup('buy');session={role:'broker',agentId:'broker'};loseSaveAck=true;await run('qzSend()');await run('qzSend()');assert.equal(saves,1);assert.equal(upserts,0);assert.equal(notifications,1);assert.equal(searchSaves,1);
 // Verify server accepts explicit new account callback only with valid phone, stamps its own time, and doesn't assume consent from skipped answers.
 session=null;
 let cb=await request('/api/kv',{key:'lead:signup-a',value:{id:'signup-a',source:'account-signup',phone:'',callbackRequest:{choice:'yes'}}});assert.equal(cb.status,400);
 cb=await request('/api/kv',{key:'lead:signup-b',value:{id:'signup-b',source:'account-signup',phone:'2515550123',callbackRequest:{choice:'yes',at:'1900-01-01'}}});assert.equal(cb.ok,true);assert.equal(records.get('lead:signup-b').callbackRequest.choice,'yes');assert.notEqual(records.get('lead:signup-b').callbackRequest.at,'1900-01-01');
 cb=await request('/api/kv',{key:'lead:signup-c',value:{id:'signup-c',source:'saved-list',phone:'',callbackRequest:{choice:'no'}}});assert.equal(cb.ok,true);assert.equal(records.get('lead:signup-c').callbackRequest.choice,'no');
 cb=await request('/api/kv',{key:'lead:signup-d',value:{id:'signup-d',source:'account-signup',phone:''}});assert.equal(cb.ok,true);assert.deepEqual(Object.keys(records.get('lead:signup-d').callbackRequest),['choice']);assert.equal(records.get('lead:signup-d').callbackRequest.choice,'unanswered');
 session={role:'broker',agentId:'broker'};
 // Unrelated existing authenticated workflows still use ordinary upsert.
 await request('/api/kv',{key:'lead:legacy',value:{id:'legacy',name:'Synthetic'}});assert.equal(upserts,1);
 console.log('PASS: buyer/seller/cash failure, no downstream effects, consent, stable retry and receipt verification, no overwrite, partial alert failure, duplicate click, authenticated quiz, ordinary CRM upsert; all mocked.');
})().catch(e=>{console.error(e);process.exitCode=1});
