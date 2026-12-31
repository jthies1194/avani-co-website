'use strict';
const assert=require('node:assert/strict'),M=require('./crm-contact-actions'),fs=require('node:fs');
const consentAt=new Date(Date.now()-3600000).toISOString(),lid='fixture',searchId='fixture-search',key='savedSearch:agent:'+searchId;
const lead={id:lid,assignedAgentId:'agent',name:'Synthetic',email:'buyer@example.invalid',consentAt,stage:'New',source:'quiz-buyer',message:'Wants listing alerts. Fixture',quiz:{path:'buy',representation:'not-working',timeline:'now'},notes:'Keep notes',drip:{campaignId:'old'}};
const criteria={cities:['Gulf Shores'],type:'Residential',beds:2,maxPrice:400000,waterfront:true,noHoa:false,unknownCustomField:'Keep'};
const search={id:searchId,agentId:'agent',leadId:lid,email:lead.email,name:lead.name,source:'quiz',pace:'daily',consentAt,criteria,closeMatches:true,closeMatchesConsentAt:consentAt,lastSent:consentAt,createdAt:consentAt,sentKeys:[]};
const listing=(k,extra={})=>({ListingKey:k,StandardStatus:'Active',City:'Gulf Shores',CountyOrParish:'Baldwin',PropertyType:'Residential',PropertySubType:'Single Family Residence',ListPrice:350000,BedroomsTotal:2,WaterfrontYN:true,WaterfrontFeatures:['Lagoon Front'],UnparsedAddress:'Fixture '+k,...extra});
const exact=listing('exact'),close=listing('close',{WaterfrontYN:false});
const receiptId='49a3999c-0ce1-4ea6-ab68-af2d76f518ac';
const clone=x=>x==null?x:structuredClone(x);
function env(opt={}){
 const records=new Map([['lead:'+lid,clone({...lead,...opt.lead})]]),sent=[],routes={},sess=opt.sess||{role:'broker',agentId:'broker'},fixture=clone({...search,...opt.search});
 if(!opt.noAlert)records.set(key,fixture);if(opt.prior)records.set(M.slot(key,fixture),clone(opt.prior));if(opt.duplicate)records.set('savedSearch:agent:duplicate',{...fixture,id:'duplicate',leadId:'different'});
 let inventory=clone(opt.inventory||[exact,close]),reads=0;
 M.install({app:{post:(path,fn)=>routes[path]=fn},requireSession:async()=>sess,
 contact:async(s,id)=>{const l=records.get('lead:'+id);return l&&(s.role==='broker'||s.agentId===l.assignedAgentId)?{key:'lead:'+id,value:clone(l)}:null;},
 searches:async(s,l)=>[...records].filter(([k,v])=>k.startsWith('savedSearch:')&&(s.role==='broker'||v.agentId===s.agentId)&&(v.leadId===l.id||v.email===l.email)).map(([key,value])=>({key,value:clone(value)})),
 read:async k=>clone(records.get(k)),cas:async(k,b,a)=>{if(opt.failCAS||JSON.stringify(records.get(k))!==JSON.stringify(b))return false;records.set(k,clone(a));return true;},
 reserve:async(k,meta)=>{if(records.has(k))return false;records.set(k,{...clone(meta),state:'claimed'});return true;},write:async(k,v)=>{records.set(k,clone(v));return true;},
 fingerprint:r=>JSON.stringify([r.id,r.leadId,r.agentId,r.email,r.pace,r.criteria||{},r.consentAt||null,r.closeMatches===true,r.closeMatchesConsentAt||null]),
 suppressed:async()=>!!opt.suppressed,
 rows:async(r,keys)=>{reads++;if(opt.changeAt&&reads===opt.changeAt)inventory=inventory.map(x=>({...x,ListPrice:399999}));return clone(inventory.filter(x=>keys.includes(x.ListingKey)));},
 renderMail:(rec,items)=>({subject:'Synthetic',text:items.map(x=>x.match.kind).join(',')}),
 sendMail:async m=>{sent.push(clone(m));if(opt.throwSend)throw Error('transport');return opt.badReceipt?{}:{id:receiptId};},
 createAlert:async(owner,id,record)=>{const k='savedSearch:'+owner+':'+id;if(records.has(k))return false;records.set(k,clone(record));return true;}
 });
 async function request(path,body){let status=200,response;await routes['/api/crm/lead/:id/'+path]({params:{id:lid},body},{status(n){status=n;return this;},json(x){response=x;return this;},set(){return this;}});return {status,response};}
 return {records,sent,request,fixture};
}
const sel={searchId,keys:['exact','close']};
const pref={searchId,expected:M.digest(criteria),criteria:{cities:['Foley'],maxPrice:420000,acres:'0.50',baths:2},confirmed:true};
(async()=>{
 let e=env(),x=await e.request('selected-homes',{...sel,mode:'preview'});assert.equal(x.status,200);assert.equal(e.sent.length,0);assert.equal(x.response.selected.find(x=>x.key==='close').kind,'close');
 const send={...sel,mode:'send',confirmed:true,signature:x.response.signature};x=await e.request('selected-homes',send);assert.equal(x.status,200);assert.equal(x.response.accepted,true);assert.equal(e.sent.length,1);assert.equal(e.sent[0].idempotencyKey,M.slot(key,e.fixture));assert.equal(e.records.get(M.slot(key,e.fixture)).providerEmailId,receiptId);assert.deepEqual(e.records.get(key).sentKeys,['exact']);assert.deepEqual(e.records.get(key).sentRecommendedKeys,['close']);assert.equal((await e.request('selected-homes',send)).status,409);assert.equal(e.sent.length,1);
 console.log('PASS actual installed preview/send routes, exact/close labels, provider receipt, historical duplicate refusal');
 for(const opt of [{lead:{unsubscribed:true}},{lead:{doNotContact:true}},{lead:{quiz:{representation:'working'}}},{search:{consentAt:null}},{search:{pace:'paused'}},{search:{closeMatches:false}},{search:{email:'wrong@example.invalid'}},{suppressed:true},{duplicate:true},{prior:{state:'needsReview'}},{search:{sentKeys:['exact']}}]){
  e=env(opt);x=await e.request('selected-homes',{...sel,mode:'preview'});assert(x.status>=400,JSON.stringify(opt));assert.equal(e.sent.length,0);
 }
 for(const role of [{role:'admin',agentId:'agent'},{role:'agent',agentId:'unassigned'}]){e=env({sess:role});assert((await e.request('selected-homes',{...sel,mode:'preview'})).status>=400);}
 e=env({sess:{role:'agent',agentId:'agent'}});assert.equal((await e.request('selected-homes',{...sel,mode:'preview'})).status,200);
 console.log('PASS suppression, representation, wrong recipient, permission, ambiguous and duplicate protection, role isolation');
 for(const opt of [{changeAt:2},{changeAt:3},{badReceipt:true},{throwSend:true},{failCAS:true}]){
  e=env(opt);x=await e.request('selected-homes',{...sel,mode:'preview'});assert.equal(x.status,200);
  const b={...sel,mode:'send',confirmed:true,signature:x.response.signature};x=await e.request('selected-homes',b);const count=e.sent.length;
  if(opt.failCAS){assert.equal(x.response.checkpointPending,true);assert.equal(count,1);}else{assert(x.status>=400);if(opt.changeAt)assert.equal(count,0);}
  assert((await e.request('selected-homes',b)).status>=400);assert.equal(e.sent.length,count);
 }
 console.log('PASS stale selection, preflight recheck, rejected/ambiguous response and failed checkpoint cannot resend');
 e=env();x=await e.request('alert-preferences',{...pref,activate:true});assert.equal(x.status,200);assert.equal(e.records.get(key).criteria.acres,0.5);assert.equal(e.records.get(key).criteria.unknownCustomField,'Keep');assert.equal(e.records.get(key).consentAt,consentAt);assert.equal(e.records.get(key).pace,'daily');assert.equal(e.sent.length,0);
 assert.equal((await e.request('alert-preferences',{...pref,activate:true})).status,409);
 e=env({prior:{state:'needsReview'}});assert.equal((await e.request('alert-preferences',{...pref,activate:true})).status,409);assert.equal((await e.request('alert-preferences',{...pref,activate:false})).status,200);assert.equal(e.records.get(key).criteria.maxPrice,400000);assert.equal(e.records.get('lead:'+lid).searchPreferences.criteria.maxPrice,420000);
 e=env({noAlert:true});x=await e.request('alert-preferences',{...pref,searchId:'',expected:M.digest({}),activate:true});assert.equal(x.status,200);assert.equal([...e.records.values()].find(x=>x.id?.startsWith('ss_crm_')).closeMatches,false);
 e=env({noAlert:true,lead:{consentAt:null}});assert.equal((await e.request('alert-preferences',{...pref,searchId:'',expected:M.digest({}),activate:true})).status,409);assert.equal((await e.request('alert-preferences',{...pref,searchId:'',expected:M.digest({}),activate:false})).status,200);
 console.log('PASS explicit criteria edit, unknown field preservation, cadence/consent preservation, unresolved hold, new verified vs unverified request');
 e=env();const interaction={id:'a'.repeat(32),method:'call',outcome:'no-answer',note:'Fixture call attempt',at:new Date().toISOString(),markContacted:true};
 x=await e.request('interaction',interaction);assert.equal(x.status,200);assert.equal(x.response.firstTouchAt,null);assert.equal(x.response.stage,'New');assert.equal((await e.request('interaction',interaction)).status,200);assert.equal(e.records.get('lead:'+lid).events.length,1);
 x=await e.request('interaction',{...interaction,id:'b'.repeat(32),outcome:'connected'});assert.equal(x.status,200);assert.equal(x.response.stage,'Contacted');assert.equal(x.response.firstTouchAt,interaction.at);assert.equal(e.records.get('lead:'+lid).notes,'Keep notes');assert.deepEqual(e.records.get('lead:'+lid).drip,lead.drip);assert.equal(e.sent.length,0);
 console.log('PASS explicit interaction log, attempt vs actual contact, idempotent retry, intentional stage, no nurture or send');
 const ui=fs.readFileSync('public/index.html','utf8');assert.match(ui,/Preview selected email/);assert.match(ui,/Send selected/);assert.match(ui,/Save as alert/);assert.match(ui,/Log an interaction/);assert.match(ui,/Copy phone/);assert.match(ui,/Open email app/);
 console.log('All operations synthetic and mocked; no network or production writes.');
})().catch(e=>{console.error(e);process.exitCode=1});
