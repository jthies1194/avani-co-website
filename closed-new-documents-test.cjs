'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto'),importMod=require('./closed-deal-import'),editMod=require('./closed-deal-edit');
const html=fs.readFileSync('public/index.html','utf8'),slice=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
const script=slice('function referralConfirmedYear(value){','function referralField(pfx,k){')+slice('function taxCalendarYear(v){','/* Walks an agent')+slice('let cdImportedClosing=','let cdEditRequest=')+slice('async function addClosedDeal(agentId){','async function submitAgentDeal()');
const actor={role:'broker',id:'staff'},agent={id:'a',name:'Synthetic Agent'},nodes=new Map(),log=[],rows=[],docs=new Map();let saveFailure='',docFailure='',docListFailure=false,posts=0,uploads=0,confirm=true;
class Node{constructor(){this.value='';this.checked=false;this.children=[];this.style={};this.dataset={};this.textContent='';this.isConnected=true;}replaceChildren(){this.children=[];}append(...x){this.children.push(...x)}appendChild(x){this.children.push(x)}setAttribute(){}scrollIntoView(){}focus(){}}
const el=id=>{if(!nodes.has(id))nodes.set(id,new Node());return nodes.get(id);};
el('cd-new-doc-queue').dataset.agentId='a';for(const id of ['cd-new-fields','cd-new-state','cd-save-new'])el(id);
const file=(name,data)=>{const b=Buffer.from(data);return {name,size:b.length,type:'application/pdf',arrayBuffer:async()=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),data:'data:application/pdf;base64,'+b.toString('base64')}};
const resp=(status,payload)=>({status,ok:status>=200&&status<300,json:async()=>payload});
const fetch=async(url,opts)=>{
 const method=opts?.method||'GET',b=opts?.body?JSON.parse(opts.body):null;log.push({url,method,body:b});
 if(url.startsWith('/api/kv/'))return resp(200,{value:rows.slice()});
 if(url==='/api/kv'||url==='/api/crm/closed-deal-import'){
  posts++;const d=url==='/api/kv'?b.value.at(-1):{...b.deal,id:b.requestId,mlsSource:b.selected};
  if(saveFailure==='definite')return resp(409,{error:'Ledger conflict'});
  if(saveFailure==='network-before')throw Error('offline');
  if(!rows.some(x=>x.id===d.id))rows.push(d);
  if(saveFailure==='network-after')throw Error('lost response');
  return resp(200,{ok:true,id:d.id});
 }
 const m=url.match(/closed-deal\/([^/]+)\/(receipt|documents)$/);
 if(m){
  const [,id,action]=m,deal=rows.find(x=>x.id===id);
  if(action==='receipt')return deal?resp(200,{ok:true,deal}):resp(404,{error:'Not saved'});
  assert.ok(deal,'file request only on saved exact ID');
  const list=docs.get(id)||[];
  if(method==='GET')return docListFailure?resp(503,{}):resp(200,{ok:true,files:list});
  uploads++;assert.deepEqual(Object.keys(b).sort(),['category','dataBase64']);
  const checksum=crypto.createHash('sha256').update(Buffer.from(b.dataBase64.split(',')[1],'base64')).digest('hex');
  const descriptor={checksum,id:b.category+'-'+checksum+'-staff.pdf'};
  if(docFailure==='quota'){docFailure='';return resp(409,{error:'Budget full'});}
  if(docFailure==='network-before'){docFailure='';throw Error('lost before upload');}
  if(!list.some(x=>x.checksum===checksum))docs.set(id,[...list,descriptor]);
  if(docFailure==='network'){docFailure='';throw Error('lost upload response');}
  return resp(200,{ok:true,id:descriptor.id});
 }
 throw Error('Unexpected '+url);
};
const ctx={document:{getElementById:id=>nodes.get(id)||null,createElement:()=>new Node()},currentAgent:actor,isAdminOrOwner:()=>actor.role==='broker',crypto:crypto.webcrypto,escapeHtml:s=>s,
 cdTab:'agent:a',cdYear:2026,cdData:{agents:[agent],deals:rows},gciEditedManually:{},fetch,isYearClosed:()=>false,confirm:()=>confirm,showToast:()=>{},resetDealForm:()=>{},loadClosedDeals:async()=>{},FileReader:class{readAsDataURL(f){this.result=f.data;this.onload();}},fmtMoney:n=>'$'+n};
vm.createContext(ctx);vm.runInContext(script,ctx);
const fill=(address='100 Example Road')=>{for(const k of ['address','price','date','gci','side','pct','listpct','listamt','buypct','buyamt','refname','refamt','refdate','reftype','refpct','refdir','refein','w9','notes'])el('cd-'+k);Object.assign(el('cd-address'),{value:address});el('cd-price').value='400000';el('cd-date').value='2026-12-03';el('cd-gci').value='10000';el('cd-side').value='buy';};
let renders=0;ctx.renderCdContent=()=>{renders++;ctx.renderNewClosedDocQueue('a');};
const job=()=>ctx.cdNewDocJob('a'),reset=()=>{ctx.clearNewClosedDocJobs();fill();};
(async()=>{
 let warning='';let prompted=0;ctx.confirm=()=>{prompted++;return false;};
 assert.equal(ctx.reviewReferralBeforeSave({referralDate:'2026-03-13'},msg=>warning=msg),true);
 assert.equal(ctx.reviewReferralBeforeSave({referralAmount:'3937.50',referralPct:'25'},msg=>warning=msg),false);assert.match(warning,/paid or received/);
 assert.equal(ctx.reviewReferralBeforeSave({referralAmount:'3937.50',referralDirection:'out'},msg=>warning=msg),false);assert.equal(prompted,1);
 assert.equal(ctx.reviewReferralBeforeSave({referralAmount:'3937.50',referralDirection:'out',referralDate:'2026-08-14'},msg=>warning=msg),true);assert.equal(prompted,1);
 assert.equal(ctx.reviewReferralBeforeSave({referralAmount:'3937.50',referralDirection:'out',referralPaymentYear:'2026'},msg=>warning=msg),true);assert.equal(prompted,1);
 assert.equal(ctx.reviewReferralBeforeSave({referralAmount:'3937.50',referralDirection:'out',referralDate:'2026-08-14',referralPaymentYear:'2025'},msg=>warning=msg),false);assert.match(warning,/disagree/);
 ctx.confirm=()=>confirm;
 const example={id:'exact',agentId:'a',address:'123 Example Road',closeDate:'2026-08-14',price:450000,gci:15750,side:'buy',referralAmount:'3937.50',referralDirection:'out',referralDate:'2026-08-14',referralPaymentYear:'2026'};
 assert.equal(ctx.cdNewReceiptMatches(example,{deal:example}),true);assert.equal(ctx.cdNewReceiptMatches({...example,referralDate:''},{deal:example}),false);assert.equal(ctx.cdNewReceiptMatches({...example,referralDirection:''},{deal:example}),false);assert.equal(ctx.cdNewReceiptMatches({...example,referralAmount:3937.5},{deal:example}),true);
 assert.match(ctx.newClosedDocQueueHtml('a'),/Optional transaction documents \/ W-9/);
 fill();ctx.renderNewClosedDocQueue('a');
 assert.match(html,/<button id="cd-save-new" type="button"/);assert.match(html,/<fieldset id="cd-new-fields"[^>]*onkeydown="preventClosedDealImplicitSave\(event\)"/);
 assert.equal(el('cd-new-fields').disabled,false);assert.equal(el('cd-save-new').disabled,false);
 for(const type of ['text','number']){let prevented=false,stopped=false;ctx.preventClosedDealImplicitSave({key:'Enter',target:{tagName:'INPUT',type},preventDefault(){prevented=true},stopPropagation(){stopped=true}});assert.ok(prevented&&stopped);}
 assert.equal(posts,0);assert.equal(el('cd-gci').value,'10000');
 const drop=el('cd-new-doc-queue').children.find(x=>typeof x.ondrop==='function');assert.ok(drop);let prevented=false;drop.ondrop({preventDefault(){prevented=true},dataTransfer:{files:[file('w9-sensitive-name.pdf','%PDF-one'),file('close.pdf','%PDF-two')]}});assert.equal(prevented,true);job().files[0].category='w9';job().files[1].category='closing';assert.equal(log.length,0);
 saveFailure='definite';await ctx.addClosedDeal('a');assert.equal(posts,1);assert.equal(uploads,0);assert.equal(job().files.length,2);assert.equal(job().attempt,null);assert.equal(rows.length,0);
 saveFailure='';docFailure='quota';await ctx.addClosedDeal('a');assert.equal(rows.length,1);assert.equal(job().savedId,rows[0].id);assert.equal(job().files.filter(x=>x.status==='saved').length,1);assert.equal(job().files.filter(x=>x.status==='failed').length,1);assert.equal(posts,2);const saved=job().savedId;assert.equal(el('cd-new-fields').disabled,true);assert.equal(el('cd-new-fields').hidden,true);assert.equal(el('cd-save-new').hidden,true);assert.match(el('cd-new-state').children[0].textContent,/Saved: 100 Example Road/);assert.match(el('cd-new-state').children[1].textContent,/start another deal/i);
 await ctx.addClosedDeal('a');assert.equal(posts,2);await ctx.retryNewClosedDocs('a');assert.equal(posts,2);assert.equal(rows.length,1);assert.equal(job().files.filter(x=>x.status==='saved').length,2);assert.ok(docs.has(saved));assert.equal(el('cd-new-state').children[1].textContent,'Start another deal');el('cd-new-state').children[1].onclick();assert.equal(renders,1);assert.equal(job().savedId,null);assert.equal(el('cd-new-fields').hidden,false);assert.equal(el('cd-new-fields').disabled,false);assert.equal(el('cd-save-new').disabled,false);assert.equal(posts,2);
 reset();fill('101 Example Road');ctx.queueNewClosedDealFiles('a',[file('x.pdf','%PDF-third')]);saveFailure='network-before';await ctx.addClosedDeal('a');const pending=job().attempt.deal.id;assert.equal(job().savedId,null);assert.equal(rows.length,1);assert.equal(el('cd-new-fields').disabled,true);assert.equal(el('cd-new-fields').hidden,false);assert.match(el('cd-new-state').children[0].textContent,/pending verification/);const before=uploads;await ctx.addClosedDeal('a');assert.equal(uploads,before);saveFailure='';await ctx.retryNewClosedDeal('a');assert.equal(job().savedId,pending);assert.equal(rows.length,2);
 reset();fill('102 Example Road');ctx.queueNewClosedDealFiles('a',[file('x.pdf','%PDF-fourth')]);saveFailure='network-after';docFailure='network';docListFailure=true;await ctx.addClosedDeal('a');assert.equal(rows.length,3);assert.equal(job().files[0].status,'unknown');const n=uploads;await ctx.retryNewClosedDocs('a');assert.equal(uploads,n);docListFailure=false;await ctx.checkNewClosedDocStatus('a');assert.equal(job().files[0].status,'saved');assert.equal(uploads,n);
 reset();fill('104 Example Road');ctx.queueNewClosedDealFiles('a',[file('x.pdf','%PDF-sixth')]);saveFailure='';docFailure='network-before';await ctx.addClosedDeal('a');assert.equal(job().files[0].status,'unknown');const u=uploads;await ctx.retryNewClosedDocs('a');assert.equal(uploads,u);await ctx.checkNewClosedDocStatus('a');assert.equal(job().files[0].status,'failed');await ctx.retryNewClosedDocs('a');assert.equal(job().files[0].status,'saved');
 reset();fill('103 Example Road');const selected={key:'MLS-103',source:'baldwin',address:'103 Example Road',price:400000,closeDate:'2026-12-03'};ctx.chosen=selected;vm.runInContext('cdImportedClosing=chosen',ctx);ctx.queueNewClosedDealFiles('a',[file('mls.pdf','%PDF-five')]);saveFailure='';await ctx.addClosedDeal('a');assert.equal(job().savedId,rows.at(-1).id);assert.equal(rows.at(-1).mlsSource.key,'MLS-103');assert.equal(job().files[0].status,'saved');
 reset();ctx.queueNewClosedDealFiles('a',[{name:'huge.pdf',size:10*1048576,type:'application/pdf'},{name:'not.exe',size:1,type:'application/octet-stream'},file('okay.pdf','%PDF')]);assert.equal(job().files.length,1);fill('changed address');confirm=false;const oldPosts=posts;await ctx.addClosedDeal('a');assert.equal(posts,oldPosts);
 assert.ok(log.filter(x=>x.url.endsWith('/documents')&&x.method==='POST').every(x=>!JSON.stringify(x.body).includes('sensitive-name')));
 const id='deal_12345678-1234-4abc-8abc-123456789abc',src={address:'123 Example Road',key:'k',source:'s'},d=importMod.makeDeal({address:src.address,price:1,closeDate:'2026-01-02',gci:'1',side:'buy'},src,agent,id);assert.equal(d.id,id);assert.throws(()=>importMod.makeDeal({address:src.address,price:1,closeDate:'2026-01-02',gci:'1',side:'buy'},src,agent,'deal_bad'));
 const handlers={};editMod.install({app:{get:(p,h)=>handlers[p]=h,post:()=>{}},requireSession:async req=>req.session,isStaff:s=>s.role==='broker',requireSupabase:()=>true,readLedger:async()=>({value:rows}),readYears:async()=>[{year:2026}]});
 let status=200,payload;const res={set:()=>res,status:n=>(status=n,res),json:d=>payload=d};await handlers['/api/crm/closed-deal/:id/receipt']({session:{role:'broker'},params:{id:rows[0].id}},res);assert.equal(status,200);assert.equal(payload.deal.id,rows[0].id);
 console.log('PASS: actual creation form queue, manual/MLS, no pre-save upload, definitive failed save retains files, stable-ID retry, partial file retry never repeats deal, unknown upload reconciles checksum, source/receipt identity, limits, category and filename privacy.');
})().catch(e=>{console.error(e);process.exitCode=1;});
