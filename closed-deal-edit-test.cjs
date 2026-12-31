'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),mod=require('./closed-deal-edit'),w9=require('./closed-deal-documents');
const original={id:'deal_a',agentId:'agent_a',agentName:'Test',source:'broker',address:'123 Example Road',price:500000,closeDate:'2026-12-01',gci:12500,commission:12500,side:'buy',notes:'Original',mlsSource:{key:'MLS-a',source:'baldwin',listingId:'123',address:'123 Example Road',closeDate:'2026-12-01',price:500000},extra:{keep:true}};
const other={id:'deal_b',agentId:'agent_a',source:'broker',address:'124 Example Road',price:400000,closeDate:'2026-11-02',gci:8000,side:'buy'};
let ledger=[original,other],locked=[],token=1,writes=0,readFail=false,saveFail=false,stale=false;
const readLedger=async()=>{if(readFail)throw Error('failed');return {value:structuredClone(ledger),token}};
const readYears=async()=>locked;
const compareAndSwap=async(old,next)=>{if(saveFail)throw Error('failed');if(stale){stale=false;ledger[1]={...ledger[1],notes:'Concurrent unrelated'};token++;return false;}if(old!==token)return false;ledger=next;token++;writes++;return true;};
const roles={broker:{role:'broker',agentId:'broker'},admin:{role:'admin',agentId:'admin'},agent:{role:'agent',agentId:'agent_a'}};
const routes={};const app={get:(p,h)=>routes['GET '+p]=h,post:(p,h)=>routes['POST '+p]=h};
const auth={app,requireSession:async(req,res)=>{if(!req.s){res.status(401).json({});return null;}return req.s;},isStaff:s=>['broker','admin'].includes(s.role),requireSupabase:()=>true,readLedger};
mod.install({...auth,readYears,compareAndSwap,hasAuditFiles:async id=>[...files.keys()].some(k=>k.startsWith(w9.prefix(id)+'/'))});
const path='/api/crm/closed-deal/:id/edit',wp='/api/crm/closed-deal/:id/documents';let files=new Map(),privateReady=true,uploads=0,downloadFail=false;
let storageUsed=1000,storageLimit=1000000;w9.install({...auth,reserveAudit:id=>mod.reserveAudit({readLedger,compareAndSwap,id}),storageUsage:async()=>storageUsed,storageLimit,privateBucket:async()=>privateReady,list:async prefix=>[...files.keys()].filter(k=>k.startsWith(prefix+'/')).map(k=>({name:k.split('/').at(-1),created_at:'2026-12-01',metadata:{size:files.get(k).length}})),upload:async(p,b)=>{files.set(p,b);uploads++},download:async p=>downloadFail?null:files.get(p)});
async function call(method,path,id,s=roles.broker,body={},file){
 let status=200,data,headers={};const res={set:(k,v)=>(headers[k]=v,res),status:n=>(status=n,res),json:d=>data=d,type:t=>(headers['Content-Type']=t,res),send:d=>data=d};
 await routes[method+' '+path]({params:{id,file},s,body},res);return {status,data,headers};
}
(async()=>{
 assert.equal((await call('GET',path,'deal_a',roles.agent)).status,403);
 assert.equal((await call('GET',path,'deal_a',null)).status,401);
 let r=await call('GET',path,'deal_a');assert.equal(r.status,200);assert.equal(r.headers['Cache-Control'],'no-store');const opened=r.data.version;
 assert.equal(writes,0);
 stale=true;r=await call('POST',path,'deal_a',roles.broker,{version:opened,changes:{gci:'12345.67',notes:'Corrected statement',price:'501000',id:'evil',agentId:'evil',source:'evil',mlsSource:{key:'evil'}}});
 assert.equal(r.status,200);assert.equal(writes,1);assert.equal(ledger.length,2);assert.equal(ledger[0].id,original.id);assert.equal(ledger[0].gci,12345.67);assert.equal(ledger[0].commission,12345.67);assert.equal(ledger[0].notes,'Corrected statement');assert.equal(ledger[0].agentId,original.agentId);assert.deepEqual(ledger[0].mlsSource,original.mlsSource);assert.deepEqual(ledger[0].extra,original.extra);assert.equal(ledger[1].notes,'Concurrent unrelated');
 assert.equal((await call('POST',path,'deal_a',roles.broker,{version:opened,changes:{gci:'1'}})).status,409);assert.equal(writes,1);
 const current=mod.version(ledger[0]);
 locked=[{year:2025}];assert.equal((await call('POST',path,'deal_a',roles.broker,{version:current,changes:{closeDate:'2025-12-01'}})).status,409);
 locked=[{year:2026}];assert.equal((await call('GET',path,'deal_a')).status,409);assert.equal((await call('POST',path,'deal_a',roles.broker,{version:current,changes:{gci:'1'}})).status,409);locked=[];
 assert.equal((await call('POST',path,'deal_a',roles.broker,{version:current,changes:{gci:'-5'}})).status,400);
 assert.equal((await call('POST',path,'deal_a',roles.broker,{version:current,changes:{address:other.address,closeDate:other.closeDate}})).status,409);
 assert.equal((await call('POST',path,'deal_a',roles.broker,{version:current,changes:{side:'both',gci:'100',listSideAmount:'50',buySideAmount:'25'}})).status,400);
 saveFail=true;assert.equal((await call('POST',path,'deal_a',roles.broker,{version:current,changes:{gci:'1'}})).status,503);saveFail=false;assert.equal(writes,1);
 readFail=true;assert.equal((await call('GET',path,'deal_a')).status,503);readFail=false;
 assert.equal((await call('GET',wp,'deal_a',roles.agent)).status,403);
 assert.equal((await call('POST',wp,'deal_a',roles.agent,{dataBase64:'test'})).status,403);
 assert.equal((await call('GET',wp,'missing')).status,404);
 privateReady=false;assert.equal((await call('POST',wp,'deal_a',roles.broker,{dataBase64:'test'})).status,503);privateReady=true;
 assert.equal((await call('POST',wp,'deal_a',roles.broker,{dataBase64:Buffer.from('not a PDF').toString('base64')})).status,400);assert.equal(uploads,0);
 // Synthetic header only, no real tax documents; storage is in memory.
 const synthetic=Buffer.from('%PDF-1.7 synthetic fixture');r=await call('POST',wp,'deal_a',roles.admin,{dataBase64:synthetic.toString('base64'),category:'w9'});assert.equal(r.status,200);assert.equal(uploads,1);const file=r.data.id;
 r=await call('GET',wp,'deal_a');assert.equal(r.data.files.length,1);assert.equal(r.data.files[0].id,file);assert.equal(Object.hasOwn(r.data.files[0],'url'),false);assert.equal(r.data.files[0].uploaderId,'admin');assert.match(r.data.files[0].checksum,/^[a-f0-9]{64}$/);assert.equal(r.data.dealBytes,synthetic.length);assert.equal(r.data.storageBytes,1000);
 assert.equal((await call('GET',wp+'/:file','deal_a',roles.agent,{},file)).status,403);
 assert.equal((await call('GET',wp+'/:file','deal_b',roles.broker,{},file)).status,404);
 r=await call('GET',wp+'/:file','deal_a',roles.broker,{},file);assert.equal(r.status,200);assert.deepEqual(r.data,synthetic);assert.match(r.headers['Content-Disposition'],/^attachment/);assert.match(r.headers['Cache-Control'],/no-store/);
 assert.equal(writes,2);assert.equal(ledger[0].auditArchiveLocked,true);assert.equal(ledger[0].referralW9,undefined);
 r=await call('POST',wp,'deal_a',roles.broker,{dataBase64:synthetic.toString('base64'),category:'contract'});assert.equal(r.data.duplicate,true);assert.equal(uploads,1);
 storageUsed=storageLimit;r=await call('POST',wp,'deal_a',roles.broker,{dataBase64:Buffer.from('%PDF-new').toString('base64'),category:'closing'});assert.equal(r.status,409);assert.equal(uploads,1);storageUsed=1000;
 const savedFile=files.get(w9.prefix('deal_a')+'/'+file);files.set(w9.prefix('deal_a')+'/'+file,Buffer.from('modified'));r=await call('GET',wp+'/:file','deal_a',roles.broker,{},file);assert.equal(r.status,409);files.set(w9.prefix('deal_a')+'/'+file,savedFile);
 assert.equal(await w9.wouldOrphanDocuments(ledger,[ledger[1]],async p=>[...files.keys()].some(k=>k.startsWith(p+'/'))),true);assert.equal(await w9.wouldOrphanDocuments(ledger,ledger,()=>{throw Error('should not check unchanged') }),false);
 const inventory=await w9.bucketUsage(async(path,offset)=>!path?[{name:'nested',id:null,metadata:null},{name:'first',id:'x',metadata:{size:100}}]:[{name:'file',id:'y',metadata:{size:200}}]);assert.deepEqual(inventory,{bytes:300,count:2}); // files don't edit ledger or tick signed checkbox
 // The actual viewAgent rendering and click handlers are used; no browser/network writes.
 const html=fs.readFileSync('public/index.html','utf8'),slice=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
 const calcCtx={cdData:{deals:[original,other]},planFor:()=>({splitPct:80,teamSplitPct:0,capAmount:0,deskFeeMonthly:0,transactionFee:100,eoFee:0,franchisePct:0}),capContribution:c=>c.brokerage,Date};
 vm.createContext(calcCtx);vm.runInContext(slice('function computeDeal(deal, plan, ytdPaid){','async function loadClosedDeals(){'),calcCtx);
 const before=calcCtx.computeAgentYear('agent_a',2026);calcCtx.cdData.deals=ledger;const after=calcCtx.computeAgentYear('agent_a',2026);
 assert.equal(before.rows.length,after.rows.length);assert.equal(after.totals.gci,12345.67+8000);assert.equal(after.totals.volume,901000);assert.equal(after.totals.agentNet,before.totals.agentNet+(12345.67-12500)*0.8);

 const nodes={};let staff=true,yearLocked=false,toast='',rendered=0,posts=0;
 const makeNode=()=>({hidden:false,innerHTML:'',value:'',checked:false,style:{},children:[],scrollIntoView(){},replaceChildren(){this.children=[];},append(...items){this.children.push(...items);},click(){},setAttribute(){}});
 const el=id=>nodes[id]??(nodes[id]=makeNode());
 const ctx={currentAgent:{id:'broker'},document:{getElementById:el,createElement:()=>makeNode(),createTextNode:x=>x,querySelectorAll:()=>[]},escapeHtml:s=>String(s),fmtMoney:n=>'$'+n,isAdminOrOwner:()=>staff,isYearClosed:()=>yearLocked,confirm:()=>true,cdData:{deals:structuredClone(ledger),subs:[],agents:[{id:'agent_a',name:'Test'}]},cdYear:2026,
   computeAgentYear:()=>({rows:[{...ledger[0],calc:{gci:ledger[0].gci,agentNet:ledger[0].gci}}],plan:{splitPct:100},totals:{}}),yearSelector:()=>'',statBox:()=>'',planEditor:()=>'',renderWhatIf:()=>'<section id="cd-earnings-calculator">What if you closed more?</section>',renderEarningsActual:()=>'<div>What you earned</div>',dealDetailHtml:()=>'',gciEditedManually:{},crypto:require('node:crypto').webcrypto,FileReader:class{readAsDataURL(f){this.result=f.data;this.onload();}},setTimeout:()=>{},renderCdContent:()=>{rendered++},showToast:x=>toast=x,
   fetch:async(url,options)=>{const found=url.match(/closed-deal\/([^/]+)\/(edit|documents)/);if(options?.method==='POST')posts++;const r=await call(options?.method||'GET',found[2]==='edit'?path:wp,found[1],roles.broker,options?.body?JSON.parse(options.body):{});return {status:r.status,ok:r.status===200,json:async()=>r.data};}
 };
 vm.createContext(ctx);vm.runInContext(slice('function taxCalendarYear(v){','function taxNECThreshold(paymentYear){')+slice('function newClosedDocQueueHtml(agentId){','function renderNewClosedDocQueue(agentId){')+slice('async function newClosedFilesList(j){','async function uploadNewClosedDocs(j,retry){')+slice('const referralOverrides=','</script>')+slice('let cdEditRequest=','function viewPending(){'),ctx);
 const rowHtml=ctx.viewAgent('agent_a');assert.match(rowHtml,/Edit deal/);assert.match(rowHtml,/Transaction docs \/ W-9/);assert.match(rowHtml,/Optional transaction documents \/ W-9/);assert.ok(rowHtml.indexOf('id="cd-log-deal"')<rowHtml.indexOf('id="cd-saved-deals"'));assert.ok(rowHtml.indexOf('id="cd-log-deal"')<rowHtml.indexOf('id="cd-earnings-calculator"'));assert.ok(rowHtml.indexOf('id="cd-earnings-calculator"')<rowHtml.indexOf('id="cd-saved-deals"'));assert.match(rowHtml,/<section id="cd-earnings-calculator"/);assert.match(rowHtml,/What you earned/);staff=false;assert.doesNotMatch(ctx.viewAgent('agent_a'),/Edit deal|Transaction docs/);staff=true;yearLocked=true;assert.doesNotMatch(ctx.viewAgent('agent_a'),/Edit deal/);yearLocked=false;
 await ctx.openClosedDealEditor('deal_a');assert.match(el('cd-edit-panel').innerHTML,/Save changes/);assert.match(el('cd-edit-panel').innerHTML,/Original imported MLS facts/);
 const populate=()=>vm.runInContext("for(const [k,,t] of cdEditFields){const e=document.getElementById('cde-'+k);if(t==='checkbox')e.checked=cdEditState.initial[k];else e.value=cdEditState.initial[k]}",ctx);
 populate();el('cde-gci').value='13000';ctx.closeClosedDealEditor();assert.equal(posts,0);
 await ctx.openClosedDealEditor('deal_a');populate();el('cde-gci').value='13000';
 const cancelBytes=Buffer.from('%PDF-not-uploaded'),cancelFile={name:'cancel.pdf',type:'application/pdf',size:cancelBytes.length,arrayBuffer:async()=>cancelBytes.buffer.slice(cancelBytes.byteOffset,cancelBytes.byteOffset+cancelBytes.byteLength)};
 const beforeCancel=posts;await ctx.openClosedDealW9FromEdit();assert.equal(el('cd-edit-panel').hidden,true);assert.match(el('cd-w9-panel').innerHTML,/Close \/ return to deal/);ctx.dropSavedClosedDealFiles({preventDefault(){},dataTransfer:{files:[cancelFile]}});assert.equal(posts,beforeCancel);
 ctx.cancelSavedClosedDocSelection();assert.equal(posts,beforeCancel);ctx.closeClosedDealW9();assert.equal(el('cd-edit-panel').hidden,false);assert.equal(el('cde-gci').value,'13000');
 await ctx.openClosedDealW9FromEdit();ctx.dropSavedClosedDealFiles({preventDefault(){},dataTransfer:{files:[cancelFile]}});ctx.closeClosedDealW9();assert.equal(posts,beforeCancel);assert.equal(el('cde-gci').value,'13000');
 saveFail=true;await ctx.saveClosedDealEdit();assert.match(el('cde-status').textContent,/Could not confirm/);assert.equal(rendered,0);saveFail=false;await ctx.saveClosedDealEdit();assert.equal(rendered,1);assert.match(toast,/Saved changes/);assert.equal(ctx.cdData.deals.length,2);assert.equal(ctx.cdData.deals[0].gci,13000);assert.equal(ledger[0].gci,13000);
 await ctx.openClosedDealEditor('deal_a');populate();el('cde-referralAmount').value='3937.50';el('cde-referralDirection').value='out';el('cde-referralDate').value='';el('cde-referralPaymentYear').value='2026';el('cde-referralW9').checked=true;
 await ctx.saveClosedDealEdit();assert.equal(ledger[0].referralAmount,3937.50);assert.equal(ledger[0].referralDirection,'out');assert.equal(ledger[0].referralDate??'','');assert.equal(ledger[0].referralPaymentYear,'2026');assert.equal(ledger[0].referralW9,true);
 await ctx.openClosedDealW9('deal_a');assert.match(el('cd-w9-panel').innerHTML,/Upload selected documents/);assert.match(el('cd-w9-panel').innerHTML,/Settlement \/ closing statement/);
 const bytes=Buffer.from('%PDF-UI fixture'),uiFile={name:'closing.pdf',type:'application/pdf',size:bytes.length,data:bytes.toString('base64'),arrayBuffer:async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)};
 el('cdw9-category').value='closing';let prevented=false;const beforeDrop=posts;ctx.dropSavedClosedDealFiles({preventDefault(){prevented=true},dataTransfer:{files:[uiFile]}});assert.equal(prevented,true);assert.equal(posts,beforeDrop);
 await ctx.uploadClosedDealW9();assert.match(toast,/Document uploaded privately/);assert.equal((await call('GET',wp,'deal_a')).data.files.find(x=>x.category==='closing').uploaderId,'broker');
 const multi=['%PDF-multi1','%PDF-multi2'].map((v,i)=>{const b=Buffer.from(v);return {name:'multi'+i+'.pdf',type:'application/pdf',size:b.length,data:b.toString('base64'),arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength)};});
 const beforeMulti=posts;el('cdw9-category').value='contract';ctx.dropSavedClosedDealFiles({preventDefault(){},dataTransfer:{files:multi}});assert.equal(posts,beforeMulti);
 await ctx.uploadClosedDealW9();assert.equal(posts,beforeMulti+2);assert.equal((await call('GET',wp,'deal_a')).data.files.filter(x=>x.category==='contract').length,2);
 const count=(await call('GET',wp,'deal_a')).data.files.length;ctx.closeClosedDealW9();assert.match(ctx.savedDealDocButtonLabel('deal_a'),new RegExp('\\('+count+'\\)'));await ctx.refreshSavedDealDocSummary('deal_a',el('cd-retained-deal_a'));
 const summary=el('cd-retained-deal_a').children;assert.equal(summary[0].textContent,'Saved documents ('+count+')');assert.ok(summary.some(row=>row.children?.some(x=>x?.textContent==='Download Contract')));
 const beforeReopen=posts;await ctx.openClosedDealW9('deal_a');assert.equal(posts,beforeReopen);assert.equal((await call('GET',wp,'deal_a')).data.files.length,count);assert.ok(el('cdw9-list').children.some(row=>row.children?.some(x=>x?.textContent?.includes('Download Contract'))));



 console.log('PASS: real ledger entry view and edit handlers, canceled unchanged, exact CAS/version, concurrent unrelated change preserved, denied agent, locked original/destination years, duplicates, financial validation, verified success/failure, immutable source, private categorized document routes, checksums, duplicate and quota, fake storage only.');
})().catch(e=>{console.error(e);process.exitCode=1});
