'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ledgerMod=require('./closed-deal-edit'),docs=require('./closed-deal-documents');
const base={id:'deal_a',agentId:'agent',address:'100 Example Road',price:'100000',gci:'3000',closeDate:'2026-01-04',side:'buy'};
const newDeal={...base,id:'deal_b',address:'101 Example Road'};
let records=[base],version=1,mutations=0;
const readLedger=async()=>({value:structuredClone(records),token:version});
const compareAndSwap=async(token,next)=>{if(token!==version)return false;records=next;version++;mutations++;return true;};
const readYears=async()=>[],insertLedger=async()=>{throw Error('unexpected insert')},args={readLedger,compareAndSwap,readYears,insertLedger};
(async()=>{
 // Existing manual creates still append; stale whole-array and direct modifications cannot overwrite.
 let r=await ledgerMod.appendOnly({...args,next:[base,newDeal]});assert.equal(r.ok,true);assert.equal(records.length,2);
 r=await ledgerMod.appendOnly({...args,next:[base]});assert.equal(r.status,409);assert.equal(records.length,2);
 r=await ledgerMod.appendOnly({...args,next:[{...base,gci:'6000'},newDeal]});assert.equal(r.status,409);assert.equal(records[0].gci,'3000');
 r=await ledgerMod.appendOnly({...args,next:[base,newDeal,{...base,id:'duplicate'}]});assert.equal(r.status,409);
 r=await ledgerMod.appendOnly({...args,next:[base,newDeal,{...base,id:'buy-and-list',side:'list'}]});assert.equal(r.ok,true);assert.equal(records.length,3);
 // Reservation blocks stale generic writes, even if storage hasn't acknowledged upload.
 const stale=structuredClone(records);
 assert.equal(await ledgerMod.reserveAudit({...args,id:base.id}),true);assert.equal(records[0].auditArchiveLocked,true);
 r=await ledgerMod.appendOnly({...args,next:[...stale,{...base,id:'new',address:'different'}]});assert.equal(r.status,409);
 r=await ledgerMod.removeDeal({...args,id:base.id,expected:ledgerMod.version(records[0]),hasAuditFiles:async()=>false});assert.equal(r.status,409);
 // Actual dedicated removal still works for an unattached, unreserved deal.
 let unattached=records.find(d=>d.id==='deal_b');
 r=await ledgerMod.removeDeal({...args,id:'deal_b',expected:ledgerMod.version(unattached),hasAuditFiles:async()=>false});assert.equal(r.ok,true);assert.equal(records.some(d=>d.id==='deal_b'),false);
 // Removal reads first, then upload reserves before removal's CAS.
 records=[base];version++;
 r=await ledgerMod.removeDeal({...args,id:base.id,expected:ledgerMod.version(base),hasAuditFiles:async()=>false,compareAndSwap:async(token,next)=>{
   if(!records[0].auditArchiveLocked)await ledgerMod.reserveAudit({...args,id:base.id});
   return compareAndSwap(token,next);
 }});
 assert.equal(r.status,409);assert.equal(records[0].auditArchiveLocked,true);
 // Upload reads first, removal wins before reserve; reserve must reject.
 records=[base];version++;
 const reserve=await ledgerMod.reserveAudit({...args,id:base.id,compareAndSwap:async(token,next)=>{
   if(records.length){const removed=await ledgerMod.removeDeal({...args,id:base.id,expected:ledgerMod.version(base),hasAuditFiles:async()=>false});assert.equal(removed.ok,true);}
   return compareAndSwap(token,next);
 }});
 assert.equal(reserve,false);assert.equal(records.length,0);
 // Reset cannot remove a protected deal or a root containing documents.
 records=[{...base,auditArchiveLocked:true}];version++;
 let resetWrites=0,deleteCAS=async token=>{if(token!==version)return false;resetWrites++;records=[];version++;return true;};
 r=await ledgerMod.resetLedger({readLedger,deleteCAS,hasAnyAuditFiles:async()=>false});assert.equal(r.status,409);assert.equal(resetWrites,0);
 records=[base];version++;
 r=await ledgerMod.resetLedger({readLedger,deleteCAS,hasAnyAuditFiles:async()=>true});assert.equal(r.status,409);assert.equal(resetWrites,0);
 r=await ledgerMod.resetLedger({readLedger,deleteCAS,hasAnyAuditFiles:async()=>{await ledgerMod.reserveAudit({...args,id:base.id});return false;}});assert.equal(r.status,409);assert.equal(resetWrites,0);
 records=[base];version++;
 r=await ledgerMod.resetLedger({readLedger,deleteCAS,hasAnyAuditFiles:async()=>false});assert.equal(r.ok,true);assert.equal(resetWrites,1);
 // Test actual server helpers and HTTP DELETE/RESET handlers, no storage calls
 // allowed when a forged ordinary record points into the protected namespace.
 const source=fs.readFileSync('server.js','utf8'),slice=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
 let storageCalls=0;const fakeStore={upload:async()=>{storageCalls++;return{};},download:async()=>{storageCalls++;return {data:new Blob(['x'])};},remove:async()=>{storageCalls++;return{};}};
 const fileCtx={supabase:{storage:{from:()=>fakeStore}},FILE_BUCKET:'fake',fileStore:{ready:true,puts:0,gets:0,deletes:0,bytesPut:0},Buffer,console:{error(){}}};
 vm.runInNewContext(slice('function ordinaryFilePath','/* ⚠ This is called') .split('async function fileStash')[0],fileCtx);
 const bad=['tax-documents/hash/w9.pdf','docs/../tax-documents/hash/w9.pdf','docs/%2e%2e/tax-documents/hash/w9.pdf','/tax-documents/hash/w9.pdf','docs\\../tax-documents/x','tax-documents%2fhash%2fw9.pdf'];
 for(const p of bad){assert.equal((await fileCtx.filePut(p,Buffer.from('x'),'text/plain')).ok,false);assert.equal(await fileCtx.fileGet(p),null);assert.equal(await fileCtx.fileDel(p),false);}
 assert.equal(storageCalls,0);assert.equal((await fileCtx.filePut('docs/doc_1.pdf',Buffer.from('x'),'application/pdf')).ok,true);assert.equal((await fileCtx.fileGet('cma/cma_2.pdf')).length,1);assert.equal(await fileCtx.fileDel('receipts/receipt_3.jpg'),true);assert.equal(storageCalls,3);
 let deleteHandler,resetHandler,rawDeletes=0,postHandler;
 const app={delete:(p,h)=>deleteHandler=h,post:(p,h)=>p==='/api/kv'?postHandler=h:resetHandler=h};
 const fakeSupabase={from:()=>({delete(){rawDeletes++;return{in:async()=>({}),eq(){return {eq(){return {select:async()=>({data:[]})}}}}}}})};
 const ctx={app,requireSupabase:()=>true,requireSession:async()=>({role:'broker',agentId:'broker'}),protectedKvKey:()=>false,isStaff:()=>true,adminBlocked:()=>false,keyAllowedForAgent:()=>true,supabase:fakeSupabase,KV_TABLE:'kv_store',console:{warn(){},error(){}},RESET_GROUPS:{deals:{},leads:{}},resetScan:async()=>({rows:['settings:closedDeals','lead:test']}),readOfficialLedger:async()=>({value:[{...base,auditArchiveLocked:true}],token:'one'}),hasTaxObjects:async()=>false,getSession:async()=>({role:'broker',agentId:'broker'}),readOfficialYears:readYears,insertOfficialLedger:insertLedger,compareOfficialLedger:compareAndSwap,require};
 vm.runInNewContext(slice("app.post('/api/kv'","// DELETE a key"),ctx);
 vm.runInNewContext(slice("app.delete('/api/kv/:key'","// ---------- MLS listings proxy"),ctx);
 vm.runInNewContext(slice("app.post('/api/reset'","/* ==================== THE MONTHLY MARKET LETTER"),ctx);
 const invoke=async(h,req)=>{let status=200,data;const res={status:n=>(status=n,res),json:d=>data=d};await h(req,res);return {status,data}};
 r=await invoke(postHandler,{body:{key:['settings:closedDeals'],value:[]}});assert.equal(r.status,400);assert.equal(rawDeletes,0);
 r=await invoke(postHandler,{body:{key:'settings:closedDeals',value:[]}});assert.equal(r.status,409);assert.equal(rawDeletes,0);
 r=await invoke(deleteHandler,{params:{key:'settings:closedDeals'}});assert.equal(r.status,409);assert.equal(rawDeletes,0);
 r=await invoke(resetHandler,{body:{confirm:'DELETE',groups:['deals','leads']}});assert.equal(r.status,409);assert.equal(rawDeletes,0);
 // Actual approval UI retries a booking if status save failed without appending a second deal.
 const html=fs.readFileSync('public/index.html','utf8'),approval=html.slice(html.indexOf('async function approveSubmission(id){'),html.indexOf('async function rejectSubmission',html.indexOf('async function approveSubmission(id){')));
 records=[];version++;const sub={id:'submission_x',agentId:'agent',agentName:'Agent',address:'103 Example Road',price:'300000',gci:'7000',closeDate:'2026-01-04',status:'pending'};
 let failStatus=true,submissions=[sub],toasts=[],statusWrites=0;
 const ui={storeGet:async k=>structuredClone(k==='settings:closedDeals'?records:submissions),storeSet:async(k,value)=>{
  if(k==='settings:closedDeals')return (await ledgerMod.appendOnly({...args,next:value})).ok===true;
  statusWrites++;if(failStatus)return false;submissions=value;return true;
 },showToast:x=>toasts.push(x),loadClosedDeals:()=>{}};
 vm.runInNewContext(approval,ui);await ui.approveSubmission(sub.id);assert.equal(records.length,1);assert.equal(records[0].approvedSubmissionId,sub.id);assert.equal(submissions[0].status,'pending');assert.match(toasts.at(-1),/status|submission approval/);
 failStatus=false;await ui.approveSubmission(sub.id);assert.equal(records.length,1);assert.equal(submissions[0].status,'approved');assert.equal(statusWrites,2);
 console.log('PASS: legacy manual append and agent approval retry; immutable old rows; stale append rejected; durable audit reservation interleavings; actual generic DELETE/reset guards; ordinary file helpers block forged paths; no live storage or ledger writes.');
})().catch(e=>{console.error(e);process.exitCode=1});
