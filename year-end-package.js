'use strict';
/* On-demand private year-end export. No public links, storage writes or
   email delivery. ZIP32 STORE entries stream one verified file at a time. */
const crypto=require('node:crypto'),{prefix,metadata}=require('./closed-deal-documents'),recurringExpenses=require('./public/recurring-expenses');
const MAX_FILE=9*1024*1024,MAX_TOTAL=1000*1024*1024,MAX_ENTRIES=8000;
const CATEGORY={w9:'W-9',closing:'Closing-statement',contract:'Contract',addenda:'Addenda',disclosure:'Disclosure',other:'Other'};
const MIME_EXT={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'};
const REPORTS=['yearend','1099','commissions','expenses'];
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const dateYear=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return null;const d=new Date(v+'T00:00:00Z');return Number.isFinite(+d)&&d.toISOString().slice(0,10)===v?Number(v.slice(0,4)):null;};
const yearValue=v=>/^\d{4}$/.test(String(v??''))&&Number(v)>=1900&&Number(v)<=new Date().getFullYear()?Number(v):null;
function hasReferral(d){return ['referralAmount','referralPct'].some(k=>String(d[k]??'').trim()!==''&&(!Number.isFinite(Number(d[k]))||Number(d[k])!==0))||['referralDirection','referralTo','referralEin'].some(k=>String(d[k]??'').trim());}
function referralYear(d){const a=dateYear(d.referralDate),b=yearValue(d.referralPaymentYear);if(d.referralDate&&a===null||d.referralPaymentYear&&b===null||a!==null&&b!==null&&a!==b)return null;return a??b;}
function safeName(v){return String(v??'').normalize('NFKD').replace(/[^A-Za-z0-9._ -]/g,'').replace(/\.{2,}/g,'.').replace(/^\.+|\.+$/g,'').trim().slice(0,92)||'Unnamed';}
const maskTin=v=>String(v??'').replace(/\D/g,'').slice(-4);
const dealFields=['id','agentId','agentName','address','closeDate','price','gci','side','referralTo','referralAmount','referralPct','referralType','referralDate','referralPaymentYear','referralDirection','referralW9','referralNotes'];
const expenseFields=['id','agentId','agentName','date','category','description','payee','method','ref','amount','scheduled','repeatSource','repeatDue','expenseReviewStatus'];
function project(row,fields){return Object.fromEntries(fields.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));}
function projectDeal(d){const r=project(d,dealFields);if(r.referralNotes)r.referralNotes=String(r.referralNotes).replace(/\b(?:\d{3}-?\d{2}-?\d{4}|\d{2}-?\d{7})\b/g,m=>'[TIN ending '+maskTin(m)+']');return {...r,referralEin:maskTin(d.referralEin)};}
function projectExpense(e){return {...project(e,expenseFields),receipt:e.receipt?.id?{id:e.receipt.id}:null};}
function csvCell(v){let s=String(v??'');if(/^[\s]*[=+\-@]/.test(s)&&!(typeof v==='number'&&Number.isFinite(v)))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
const csv=(rows)=>Buffer.from('\ufeff'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n');
function canonical(v){if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));return v;}
const stable=v=>JSON.stringify(canonical(v));
async function mapLimit(rows,limit,fn){const result=new Array(rows.length);let i=0;await Promise.all(Array.from({length:Math.min(limit,rows.length)},async()=>{while(i<rows.length){const at=i++;result[at]=await fn(rows[at],at);}}));return result;}
async function inventory({year,readLedger,readSetting,readAgents,privateBucket,list}){
 if(!yearValue(year))throw Error('Invalid reporting year');
 const [ledger,expenses,plans,planHistory,closedYears,agents]=await Promise.all([readLedger(),readSetting('settings:expenses'),readSetting('settings:agentPlans'),readSetting('settings:agentPlanHistory'),readSetting('settings:closedYears'),readAgents()]);
 if(!Array.isArray(ledger.value)||!Array.isArray(expenses.value??[])||!Array.isArray(closedYears.value??[])||!Array.isArray(agents)||[plans.value,planHistory.value].some(v=>v!=null&&(typeof v!=='object'||Array.isArray(v))))throw Error('Financial snapshot unavailable');
 if(!await privateBucket())throw Error('Private document bucket unavailable');
 const deals=ledger.value.filter(d=>d&&typeof d.id==='string'&&(dateYear(d.closeDate)===year||hasReferral(d)&&referralYear(d)===year)).sort((a,b)=>String(a.closeDate).localeCompare(String(b.closeDate))||a.id.localeCompare(b.id));
 if(new Set(deals.map(d=>d.id)).size!==deals.length)throw Error('Ambiguous transaction ID');
 const docs=await mapLimit(deals,4,async d=>{
  const rows=await list(prefix(d.id)),files=metadata(rows);
  if(!Array.isArray(rows)||rows.length!==files.length||files.some(f=>!Number.isInteger(f.size)||f.size<=0||f.size>MAX_FILE))throw Error('Unrecognized or unavailable transaction file');
  files.sort((a,b)=>a.id.localeCompare(b.id));
  const folder='Transactions/'+safeName(d.closeDate)+' - '+safeName(d.address)+' - '+hash(d.id).slice(0,10);
  const categoryCounts={};
  return {dealId:d.id,address:String(d.address||''),closed:String(d.closeDate||''),scope:dateYear(d.closeDate)===year?'closing year':'referral payment year',folder,referralApplicable:!!hasReferral(d),referralW9:d.referralW9===true,files:files.map(f=>{
   const n=(categoryCounts[f.category]||0)+1;categoryCounts[f.category]=n;
   return {id:f.id,category:f.category,checksum:f.checksum,size:f.size,uploadedAt:f.uploadedAt,archivePath:folder+'/'+CATEGORY[f.category]+'-'+String(n).padStart(2,'0')+'.'+f.id.split('.').at(-1)};
  })};
 });
 const exp=recurringExpenses.reportRows(expenses.value||[],year,recurringExpenses.centralToday()).sort((a,b)=>String(a.date).localeCompare(String(b.date))||String(a.id).localeCompare(String(b.id)));
 const receipts=exp.filter(e=>e.receipt?.id).map(e=>{
  const r=e.receipt,id=String(r.id),ext=MIME_EXT[r.mime]||String(r.filename||'').split('.').at(-1)?.toLowerCase();
  if(!/^rcp_[A-Za-z0-9_-]{1,75}$/.test(id)||!['pdf','jpg','jpeg','png','webp','gif'].includes(ext)||!Number.isSafeInteger(Number(r.bytes))||Number(r.bytes)<=0||Number(r.bytes)>MAX_FILE)throw Error('An expense receipt has invalid metadata');
  return {id,expenseId:e.id,date:e.date,description:e.description||'',size:Number(r.bytes),archivePath:'Expense receipts/'+safeName(e.date)+' - '+safeName(e.payee||e.description||e.category)+' - '+hash(String(e.id)).slice(0,10)+'.'+(ext==='jpeg'?'jpg':ext)};
 });
 const payloadBytes=docs.reduce((n,d)=>n+d.files.reduce((s,f)=>s+f.size,0),0)+receipts.reduce((n,r)=>n+r.size,0);
 const docCount=docs.reduce((n,d)=>n+d.files.length,0);
 if(docCount+receipts.length+20>MAX_ENTRIES||payloadBytes>MAX_TOTAL)throw Error('Package exceeds the safe ZIP download limit');
 // Every included ledger/doc/receipt/plan/agent change invalidates the report
 // snapshot. Snapshot hash contains metadata only, exposed solely to broker.
 const version=hash(stable({year,tokens:[ledger.token,expenses.token,plans.token,planHistory.token,closedYears.token],agents,docs,receipts,scheduled:exp.filter(e=>recurringExpenses.reviewStatus(e)!=='recorded')}));
 const allAgents=agents.map(a=>project(a,['id','name','role']));
 for(const d of deals)if(d.agentId&&!allAgents.some(a=>a.id===d.agentId))allAgents.push({id:d.agentId,name:d.agentName||'Former agent',role:'agent'});
 const reportDeals=ledger.value.filter(d=>d&&(dateYear(d.closeDate)===year||hasReferral(d)&&(referralYear(d)===year||referralYear(d)===null)));
 const reportInputs={deals:reportDeals.map(projectDeal),expenses:exp.map(projectExpense),plans:plans.value||{},planHistory:planHistory.value||{},closedYears:(closedYears.value||[]).map(r=>project(r,['year','closedAt','closedBy'])),agents:allAgents};
 const unassignedClosings=ledger.value.filter(d=>d&&dateYear(d.closeDate)===null).length,unassignedExpenses=(expenses.value||[]).filter(e=>e&&dateYear(e.date)===null).length;
 return {version,year,docs,receipts,payloadBytes,docCount,unassignedClosings,unassignedExpenses,reportInputs};
}
function publicInventory(s){return {version:s.version,year:s.year,docCount:s.docCount,receiptCount:s.receipts.length,bytes:s.payloadBytes,unassignedClosings:s.unassignedClosings,unassignedExpenses:s.unassignedExpenses,docs:s.docs.map(d=>({...d,files:d.files.map(f=>project(f,['category','archivePath','size','uploadedAt','checksum']))})),receipts:s.receipts.map(r=>project(r,['date','description','archivePath','size'])),reportInputs:s.reportInputs};}
const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc32(buf){let c=0xffffffff;for(const b of buf)c=crcTable[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
class ZipWriter{
 constructor(write){this.write=write;this.entries=[];this.offset=0;}
 async chunk(b){if(this.offset+b.length>0xffffffff)throw Error('ZIP too large');await this.write(b);this.offset+=b.length;}
 async add(path,bytes){
  const name=Buffer.from(path,'utf8');if(!name.length||name.length>512||path.startsWith('/')||path.split('/').some(x=>x==='..'||x==='')||path.includes('\\')||this.entries.some(e=>e.name.equals(name)))throw Error('Unsafe or duplicate archive path');
  if(!Buffer.isBuffer(bytes)||bytes.length>MAX_TOTAL||this.entries.length>=MAX_ENTRIES)throw Error('Invalid ZIP entry');
  const checksum=crc32(bytes),offset=this.offset,header=Buffer.alloc(30);header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt16LE(0x800,6);header.writeUInt16LE(0x21,12);header.writeUInt32LE(checksum,14);header.writeUInt32LE(bytes.length,18);header.writeUInt32LE(bytes.length,22);header.writeUInt16LE(name.length,26);
  await this.chunk(header);await this.chunk(name);await this.chunk(bytes);this.entries.push({name,checksum,size:bytes.length,offset});
 }
 async finish(){
  const start=this.offset;
  for(const e of this.entries){const h=Buffer.alloc(46);h.writeUInt32LE(0x02014b50);h.writeUInt16LE(20,4);h.writeUInt16LE(20,6);h.writeUInt16LE(0x800,8);h.writeUInt16LE(0x21,14);h.writeUInt32LE(e.checksum,16);h.writeUInt32LE(e.size,20);h.writeUInt32LE(e.size,24);h.writeUInt16LE(e.name.length,28);h.writeUInt32LE(e.offset,42);await this.chunk(h);await this.chunk(e.name);}
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(this.entries.length,8);end.writeUInt16LE(this.entries.length,10);end.writeUInt32LE(this.offset-start,12);end.writeUInt32LE(start,16);await this.chunk(end);
 }
}
function reviewCsvs(snapshot){
 const rows=snapshot.reportInputs.deals,agents=new Map(snapshot.reportInputs.agents.map(a=>[a.id,a.name]));
 const closingRows=rows.filter(d=>dateYear(d.closeDate)===snapshot.year);
 const count=new Map(snapshot.docs.map(d=>[d.dealId,d]));
 return [
 ['Transaction-ledger.csv',csv([['Property','Closing date','Agent','Sale price','Gross commission','Side','Referral amount','Direction','Referral payment year','Exact payment date','Payee / sender','TIN last four','W-9 confirmed','Retained documents'],...closingRows.map(d=>[d.address,d.closeDate,agents.get(d.agentId)||d.agentName,d.price,d.gci,d.side,d.referralAmount,d.referralDirection,hasReferral(d)?referralYear(d)??'Review':'',d.referralDate,d.referralTo,maskTin(d.referralEin),hasReferral(d)?(d.referralW9===true?'Yes':'No / not confirmed'):'Not applicable — no referral',count.get(d.id)?.files.length??0])])],
 ['Referral-payment-review.csv',csv([['Property','Closing date','Recorded payment year','Exact payment date','Direction','Recorded amount','Payee / sender','TIN last four','W-9 confirmed','W-9 files attached','Review status'],...rows.filter(d=>hasReferral(d)&&(referralYear(d)===snapshot.year||referralYear(d)===null)).map(d=>[d.address,d.closeDate,referralYear(d)??'Unassigned',d.referralDate,d.referralDirection,d.referralAmount,d.referralTo,maskTin(d.referralEin),d.referralW9===true?'Yes':'No / not confirmed',count.has(d.id)?count.get(d.id).files.filter(f=>f.category==='w9').length:'Not within selected archive scope','Recorded data only; reconcile actual payment and tax treatment'])])],
 ['Expense-ledger.csv',csv([['Date','Category','Description','Payee','Agent','Method','Reference','Amount','Receipt attached','Entry status'],...snapshot.reportInputs.expenses.map(e=>[e.date,e.category,e.description,e.payee,agents.get(e.agentId)||e.agentName,e.method,e.ref,e.amount,e.receipt?'Yes':'No',recurringExpenses.reviewLabel(e)])])]
 ];
}
function parseReports(input,year){
 if(!Array.isArray(input)||input.length!==REPORTS.length||new Set(input.map(r=>r.kind)).size!==REPORTS.length)throw Error('All four reports are required');
 let total=0;
 return REPORTS.map(kind=>{
  const raw=input.find(r=>r.kind===kind)?.dataBase64;if(typeof raw!=='string'||raw.length>4*1024*1024||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)||raw.length%4!==0)throw Error('Invalid report encoding');
  const data=Buffer.from(raw,'base64'),html=data.toString('utf8');total+=data.length;
  if(total>6*1024*1024||!/<html\b/i.test(html)||!/<head\b[^>]*>/i.test(html)||!html.includes(String(year))||/<(?:script|iframe|object|embed|form|base)\b|\son[a-z]+\s*=|javascript:/i.test(html))throw Error('Unsafe or invalid printable report');
  const safe=html.replace(/<head\b[^>]*>/i,m=>m+'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\';">');
  return ['Reports/'+kind+'-'+year+'.html',Buffer.from(safe)];
 });
}
function readme(s){return Buffer.from('PRIVATE & CONFIDENTIAL — '+s.year+' YEAR-END PACKAGE\n\nFour printable HTML reports automatically populated from the CRM ledger, a CSV transaction, referral and expense review, and all retained transaction documents and expense receipts within the selected scope. Open the HTML in a browser and print to PDF if needed.\n\nTransaction documents are organized by address and closing date. Cross-year deals are included when a recorded referral payment year matches the selected year. Closing-year estimates and recorded referral data are not reconciled actual payments, filing-ready tax forms, or a guarantee of completeness outside documents already uploaded. The document index lists closings with no files and whether a W-9 was recorded or uploaded; actual document content, identity, signatures, entity classification, withholding, and payments must be verified by the broker/CPA before filing. No taxpayer ID was inferred from an image or PDF; the review uses recorded last four digits only. Full identifiers may appear in retained source W-9 PDFs. Keep this ZIP private and share only with your authorized attorney/CPA using a secure method.\n\nUnassigned closing dates: '+s.unassignedClosings+'; unassigned expense dates: '+s.unassignedExpenses+'. Such records require a date correction and are not silently assigned to this year (a confirmed referral payment year can still include a closing).\n\nTransactions in archive scope: '+s.docs.length+'; transaction files: '+s.docCount+'; expense receipts: '+s.receipts.length+'.\n');}
function archiveHome(s){
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const link=(path,label)=>'<a href="'+esc(path.split('/').map(encodeURIComponent).join('/'))+'">'+esc(label)+'</a>';
 return Buffer.from('<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\';"><title>Private '+s.year+' year-end package</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:850px;margin:36px auto;padding:0 22px;color:#173d48}h1,h2{color:#163b4b}a{color:#155d85}article{border:1px solid #ccd9df;border-radius:9px;padding:12px 18px;margin:10px 0}.p{font-size:13px;background:#faf4dc;padding:12px;border-radius:8px}</style></head><body><h1>Avani &amp; Co Real Estate | Southern Sands</h1><h2>'+s.year+' complete year-end package</h2><p class="p">Private and confidential. These are populated accounting review reports, not completed tax filings. Reconcile actual payments and retained originals before filing. Extract the whole ZIP, then use the links below.</p><h2>Financial reports</h2><ul>'+
 REPORTS.map(k=>'<li>'+link('Reports/'+k+'-'+s.year+'.html',{'yearend':'Year-end summary','1099':'1099 review worksheet','commissions':'Commission statement','expenses':'Expense report'}[k])+'</li>').join('')+
 '</ul><h2>Spreadsheet-ready records</h2><ul>'+['Transaction-ledger.csv','Referral-payment-review.csv','Expense-ledger.csv','Document-index.csv'].map(n=>'<li>'+link(n,n)+'</li>').join('')+'</ul><h2>Transaction documents</h2>'+
 s.docs.map(d=>'<article><strong>'+esc(d.address)+'</strong><br>'+esc(d.closed)+' · '+esc(d.scope)+'<ul>'+(d.files.length?d.files.map(f=>'<li>'+link(f.archivePath,f.archivePath.split('/').at(-1))+'</li>').join(''):'<li>No retained documents uploaded.</li>')+'</ul></article>').join('')+
 '<h2>Expense receipts</h2><ul>'+(s.receipts.length?s.receipts.map(r=>'<li>'+link(r.archivePath,r.date+' · '+(r.description||'Receipt'))+'</li>').join(''):'<li>No retained expense receipts.</li>')+'</ul><p>'+link('START-HERE.txt','Completeness and tax-review notes')+'</p></body></html>');
}
function receiptTypeMatches(b,ext){
 return ext==='pdf'?b.subarray(0,5).toString()==='%PDF-':ext==='jpg'?b.subarray(0,3).equals(Buffer.from([255,216,255])):ext==='png'?b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):ext==='webp'?b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP':ext==='gif'?/^GIF8[79]a$/.test(b.subarray(0,6).toString()):false;
}
async function streamPackage({snapshot,reports,verifySnapshot,download,readReceipt,write}){
 const zip=new ZipWriter(write),csvs=reviewCsvs(snapshot);
 await zip.add('START-HERE.txt',readme(snapshot));
 await zip.add('START-HERE.html',archiveHome(snapshot));
 for(const [n,b] of [...reports,...csvs])await zip.add(n,b);
 // The final document manifest is generated from authoritative file metadata.
 const index={year:snapshot.year,scope:'Closing year or recorded referral payment year; expenses by date',transactions:snapshot.docs.map(d=>({...project(d,['address','closed','scope','folder','referralApplicable','referralW9']),files:d.files.map(f=>project(f,['category','archivePath','size','checksum','uploadedAt']))})),expenseReceipts:snapshot.receipts.map(r=>project(r,['date','description','archivePath','size']))};
 const indexRows=[['Property','Closing date','Scope','W-9 confirmed','Document category','ZIP file path','Bytes','SHA-256']];
 for(const d of snapshot.docs){if(!d.files.length)indexRows.push([d.address,d.closed,d.scope,d.referralApplicable?(d.referralW9?'Yes':'Not confirmed'):'Not applicable — no referral','No retained documents','','','']);else for(const f of d.files)indexRows.push([d.address,d.closed,d.scope,d.referralApplicable?(d.referralW9?'Yes':'Not confirmed'):'Not applicable — no referral',CATEGORY[f.category],f.archivePath,f.size,f.checksum]);}
 for(const d of snapshot.docs)for(const f of d.files){const b=await download(prefix(d.dealId)+'/'+f.id);if(!Buffer.isBuffer(b)||b.length!==f.size||hash(b)!==f.checksum)throw Error('A retained transaction document could not be verified');await zip.add(f.archivePath,b);}
 for(const r of snapshot.receipts){
  const b=await readReceipt(r.id);if(!Buffer.isBuffer(b)||b.length!==r.size||!receiptTypeMatches(b,r.archivePath.split('.').at(-1)))throw Error('A retained expense receipt could not be verified');
  const checksum=hash(b);await zip.add(r.archivePath,b);
  indexRows.push([r.description||'Expense',r.date,'Expense receipt','Not applicable','Receipt',r.archivePath,r.size,checksum]);
  const entry=index.expenseReceipts.find(x=>x.archivePath===r.archivePath);entry.checksum=checksum;
 }
 await zip.add('Document-index.csv',csv(indexRows));
 await zip.add('Document-index.json',Buffer.from(JSON.stringify(index,null,2)));
 if(await verifySnapshot()!==snapshot.version)throw Error('The ledger or retained document list changed during export');
 await zip.finish();return zip.entries.length;
}
function install({app,requireSession,requireSupabase,readLedger,readSetting,readAgents,privateBucket,list,download,readReceipt,allowZip=true}){
 const opts={readLedger,readSetting,readAgents,privateBucket,list};
 const auth=async(req,res)=>{res.set('Cache-Control','private, no-store, max-age=0');res.set('X-Content-Type-Options','nosniff');res.set('X-Robots-Tag','noindex,nofollow');const sess=await requireSession(req,res);if(!sess)return false;if(sess.role!=='broker'){res.status(403).json({error:'Only the broker can download the complete private year-end package.'});return false;}return requireSupabase(res);};
 app.get('/api/crm/year-end-package/manifest',async(req,res)=>{
  try{if(!await auth(req,res))return;const year=yearValue(req.query.year);if(!year)return res.status(400).json({error:'Select a reporting year.'});res.json({ok:true,...publicInventory(await inventory({...opts,year}))});}
  catch{res.status(503).json({error:'Could not verify all retained documents or financial records. Nothing was downloaded.'});}
 });
 // Export is read-only. Serialize downloads per server to protect the free host
 // from concurrent full-ledger ZIP streams; no archive is stored on the server.
 let busy=false;
 app.post('/api/crm/year-end-package',async(req,res)=>{
  let acquired=false;
  try{
   if(!await auth(req,res))return;
   if(!allowZip)return res.status(410).json({error:'The year-end package now downloads as one PDF. Refresh the CRM and use Download year-end PDF.'});
   const year=yearValue(req.body?.year);if(!year)return res.status(400).json({error:'Select a reporting year.'});
   if(busy)return res.status(409).json({error:'A year-end export is already underway. Try again shortly.'});
   busy=acquired=true;
   const snapshot=await inventory({...opts,year});
   if(snapshot.version!==req.body?.version)return res.status(409).json({error:'The records changed. Rebuild the package to include the latest documents.'});
   let reports;try{reports=parseReports(req.body?.reports,year);}catch{return res.status(400).json({error:'All four printable reports must be successfully generated before download.'});}
   const count=2+reports.length+3+2+snapshot.docCount+snapshot.receipts.length;
   res.set('Content-Disposition','attachment; filename="BamaCoast-year-end-'+year+'.zip"');
   res.set('X-Package-Entry-Count',String(count));res.type('application/zip');
   const write=async b=>{if(res.destroyed)throw Error('Download closed');if(!res.write(b))await new Promise((resolve,reject)=>{const cleanup=()=>{res.off('drain',ok);res.off('close',fail);res.off('error',fail);};const ok=()=>{cleanup();resolve();},fail=()=>{cleanup();reject(Error('Download closed'));};res.once('drain',ok);res.once('close',fail);res.once('error',fail);});};
   const actual=await streamPackage({snapshot,reports,download,readReceipt,write,verifySnapshot:async()=> (await inventory({...opts,year})).version});
   if(actual!==count)throw Error('Archive file count mismatch');
   res.end();
  }catch{if(res.headersSent){res.destroy();}else res.status(503).json({error:'The complete year-end package could not be verified. No partial download was provided.'});}
  finally{if(acquired)busy=false;}
 });
}
module.exports={install,inventory,publicInventory,ZipWriter,crc32,parseReports,streamPackage,reviewCsvs,referralYear,dateYear,receiptTypeMatches};
