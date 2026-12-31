'use strict';
const crypto=require('node:crypto'),{duplicates}=require('./closed-deal-import');
function canonical(v){if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));return v;}
const version=d=>crypto.createHash('sha256').update(JSON.stringify(canonical(d))).digest('hex');
const date=v=>{if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v))return '';const t=new Date(v+'T00:00:00Z');return Number.isFinite(+t)&&t.toISOString().slice(0,10)===v?v:'';};
const year=v=>Number(String(v||'').slice(0,4));
const locked=(years,v)=>(years||[]).some(y=>Number(y.year)===year(v));
const textFields=['address','side','coAgent','coBrokerage','loanOfficer','lender','titleCompany','financing','referralTo','referralType','referralDirection','referralEin','referralNotes','notes'];
const amountFields=['price','gci','listSideAmount','buySideAmount','referralPct','referralAmount'];
function updateDeal(old,input,staff){
 if(!input||typeof input!=='object')throw Error('Enter closing details.');
 const d={...old};
 for(const k of textFields)if(Object.hasOwn(input,k)){
  if(typeof input[k]!=='string'||input[k].length>4000)throw Error('Enter valid text for '+k+'.');d[k]=input[k].trim();
 }
 for(const k of amountFields)if(Object.hasOwn(input,k)){
  const v=input[k];
  if(v===''&&!['price','gci'].includes(k)){d[k]='';continue;}
  if(!/^[0-9]+(?:\.[0-9]{1,2})?$/.test(String(v))||!Number.isFinite(Number(v))||Number(v)>Number.MAX_SAFE_INTEGER/100)throw Error('Enter a valid nonnegative amount for '+k+'.');
  d[k]=Number(v);
 }
 if(Object.hasOwn(input,'closeDate'))d.closeDate=date(input.closeDate);
 if(!String(d.address||'').trim()||!date(d.closeDate)||!(Number(d.price)>0)||d.gci===''||d.gci==null||!Number.isFinite(Number(d.gci))||Number(d.gci)<0)throw Error('Enter the address, sale price, closing date and actual gross commission.');
 if(!['','buy','list','both'].includes(d.side||''))throw Error('Select a valid transaction side.');
 if(!['','out','in'].includes(d.referralDirection||''))throw Error('Select a valid referral direction.');
 if(!['','pct','flat'].includes(d.referralType||''))throw Error('Select a valid referral type.');
 if(Object.hasOwn(input,'referralDate')){d.referralDate=input.referralDate===''?'':date(input.referralDate);if(input.referralDate!==''&&!d.referralDate)throw Error('Enter a valid referral date.');}
 if(Object.hasOwn(input,'referralPaymentYear')){
  const y=String(input.referralPaymentYear??'').trim();if(y&&(!/^\d{4}$/.test(y)||Number(y)<1900||Number(y)>new Date().getFullYear()))throw Error('Enter a valid actual payment year.');
  d.referralPaymentYear=y;
 }
 if((Object.hasOwn(input,'referralDate')||Object.hasOwn(input,'referralPaymentYear'))&&d.referralDate&&d.referralPaymentYear&&String(d.referralDate).slice(0,4)!==String(d.referralPaymentYear))throw Error('The referral payment date and year disagree.');
 if(Object.hasOwn(input,'referralW9')){if(typeof input.referralW9!=='boolean')throw Error('Invalid W-9 status.');d.referralW9=input.referralW9;}
 const changesAmounts=['gci','listSideAmount','buySideAmount','side'].some(k=>String(old[k]??'')!==String(d[k]??''));
 if(d.side==='both'&&changesAmounts&&(d.listSideAmount!==''||d.buySideAmount!=='')){
  if(d.listSideAmount===''||d.buySideAmount===''||d.listSideAmount==null||d.buySideAmount==null||Math.round((Number(d.listSideAmount)+Number(d.buySideAmount))*100)!==Math.round(Number(d.gci)*100))throw Error('For both sides, enter the actual two amounts totaling gross commission.');
 }
 d.commission=d.gci;
 // Existing deal's primary key, ownership, source and imported MLS facts
 // are not client-editable; fields outside the allowlist are untouched.
 d.lastEditedAt=new Date().toISOString();d.lastEditedBy=String(staff.agentId||'');
 return d;
}
function findDeal(list,id){
 if(!Array.isArray(list))throw Error('Ledger unavailable.');
 const found=list.filter(d=>d.id===id);if(found.length!==1)return null;return found[0];
}
async function save({readLedger,readYears,compareAndSwap,id,expected,input,staff}){
 if(typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))return {status:400,error:'Open the deal again before editing.'};
 for(let attempt=0;attempt<3;attempt++){
  const ledger=await readLedger(),original=findDeal(ledger.value,id);
  if(!original)return {status:404,error:'Deal not found or ambiguous.'};
  if(version(original)!==expected)return {status:409,error:'This deal changed. Reopen it to review the latest figures.'};
  let d;try{d=updateDeal(original,input,staff);}catch(e){return {status:400,error:e.message};}
  const years=await readYears();
  if(years!==null&&!Array.isArray(years))throw Error('Closed-year records unavailable.');
  if(locked(years,original.closeDate)||locked(years,d.closeDate))return {status:409,error:'A closing year is locked. Reopen that year before editing.'};
  const identityChanged=['address','closeDate','side'].some(k=>String(original[k]??'')!==String(d[k]??''));
  if(identityChanged&&duplicates(ledger.value.filter(x=>x.id!==id),d))return {status:409,error:'Those changes match another closing and transaction side. Review the existing ledger.'};
  if(await compareAndSwap(ledger.token,ledger.value.map(x=>x.id===id?d:x)))return {status:200,ok:true,deal:d};
 }
 return {status:409,error:'The ledger changed while saving. Reopen the deal and retry.'};
}
// Full-array legacy writes may append only. They cannot modify a previously read
// row, omit a row, or erase a durable document reservation.
async function appendOnly({readLedger,readYears,insertLedger,compareAndSwap,next}){
 if(!Array.isArray(next)||next.some(d=>!d||typeof d.id!=='string'||!d.id)||new Set(next.map(d=>d.id)).size!==next.length)return {status:400,error:'Invalid official ledger.'};
 const current=await readLedger(),old=current.value||[],byId=new Map(next.map(d=>[d.id,d]));
 if(!Array.isArray(old))throw Error('Ledger unavailable');
 if(old.some(d=>!byId.has(d.id)||version(byId.get(d.id))!==version(d)))return {status:409,error:'The ledger changed, or a saved deal was modified. Refresh or use Edit/Remove on that deal.'};
 const oldIds=new Set(old.map(d=>d.id)),added=next.filter(d=>!oldIds.has(d.id));
 if(!added.length)return {status:200,ok:true};
 if(added.some(d=>Object.hasOwn(d,'auditArchiveLocked')||Object.hasOwn(d,'auditArchiveLockedAt')||Object.hasOwn(d,'mlsSource')))return {status:400,error:'Verified MLS and audit metadata require their dedicated endpoints.'};
 if(added.some(d=>!String(d.address||'').trim()||!(Number(d.price)>0)||!Number.isFinite(Number(d.price))||d.gci==null||d.gci===''||!Number.isFinite(Number(d.gci))||Number(d.gci)<0))return {status:400,error:'Enter actual closing price and gross commission.'};
 for(const d of added){const y=String(d.referralPaymentYear??'').trim();if(y&&(!/^\d{4}$/.test(y)||Number(y)<1900||Number(y)>new Date().getFullYear()||d.referralDate&&(!date(d.referralDate)||date(d.referralDate).slice(0,4)!==y)))return {status:400,error:'Enter a valid referral payment year matching the date if supplied.'};}
 const prior=old.slice();
 for(const d of added){if(duplicates(prior,d))return {status:409,error:'That closing and transaction side are already in the ledger.'};prior.push(d);}

 const years=await readYears();if(years!==null&&!Array.isArray(years))throw Error('Closed-year records unavailable.');
 if(added.some(d=>!date(d.closeDate)||locked(years,d.closeDate)))return {status:409,error:'A new closing date is invalid or its year is locked.'};
 const ok=current.token==null?await insertLedger([...old,...added]):await compareAndSwap(current.token,[...old,...added]);
 return ok?{status:200,ok:true,...(added.length===1?{id:added[0].id}:{})}:{status:409,error:'The ledger changed. Refresh before adding a deal.'};
}
async function reserveAudit({readLedger,compareAndSwap,id}){
 for(let attempt=0;attempt<3;attempt++){
  const ledger=await readLedger(),d=findDeal(ledger.value,id);
  if(!d)return false;
  if(d.auditArchiveLocked===true)return true;
  const next={...d,auditArchiveLocked:true,auditArchiveLockedAt:new Date().toISOString()};
  if(await compareAndSwap(ledger.token,ledger.value.map(x=>x.id===id?next:x)))return true;
 }
 return false;
}
async function removeDeal({readLedger,readYears,compareAndSwap,hasAuditFiles,id,expected}){
 for(let attempt=0;attempt<3;attempt++){
  const ledger=await readLedger(),d=findDeal(ledger.value,id);
  if(!d)return {status:404,error:'Deal not found.'};
  if(version(d)!==expected)return {status:409,error:'This deal changed. Refresh before removing it.'};
  const years=await readYears();if(years!==null&&!Array.isArray(years))throw Error('Closed years unavailable');
  if(locked(years,d.closeDate))return {status:409,error:'This closing year is locked.'};
  if(d.auditArchiveLocked===true||await hasAuditFiles(id))return {status:409,error:'This deal has retained audit paperwork or an upload reservation. It cannot be removed.'};
  if(await compareAndSwap(ledger.token,ledger.value.filter(x=>x.id!==id)))return {status:200,ok:true};
 }
 return {status:409,error:'The ledger changed. Refresh before removing.'};
}
async function resetLedger({readLedger,deleteCAS,hasAnyAuditFiles}){
 // Validate before any reset group is changed. A concurrent upload reserves in
 // the same row, so either this CAS deletion wins or the reservation wins.
 const ledger=await readLedger();
 if(ledger.value?.some(d=>d.auditArchiveLocked===true)||await hasAnyAuditFiles())return {status:409,error:'Retained audit paperwork or an upload reservation protects the deals reset.'};
 if(ledger.token==null)return {status:200,ok:true,deleted:0};
 if(!await deleteCAS(ledger.token))return {status:409,error:'The ledger changed. No reset was started. Review and retry.'};
 return {status:200,ok:true,deleted:1};
}
function install({app,requireSession,isStaff,requireSupabase,readLedger,readYears,compareAndSwap,hasAuditFiles}){
 const auth=async(req,res)=>{const s=await requireSession(req,res);if(!s)return null;if(!isStaff(s)){res.status(403).json({error:'Broker or admin only.'});return null;}if(!requireSupabase(res))return null;return s;};
 // A save receipt must remain readable even if the year was just locked;
 // document upload is permitted on retained closed deals without changing numbers.
 app.get('/api/crm/closed-deal/:id/receipt',async(req,res)=>{
  const staff=await auth(req,res);if(!staff)return;res.set('Cache-Control','private, no-store');
  try{
   const l=await readLedger(),d=findDeal(l.value,req.params.id);
   if(!d)return res.status(404).json({error:'No saved closing found for this reference.'});
   res.json({ok:true,deal:{id:d.id,agentId:d.agentId,address:d.address,closeDate:d.closeDate,price:d.price,gci:d.gci,side:d.side||'',referralDirection:d.referralDirection||'',referralDate:d.referralDate||'',referralPaymentYear:d.referralPaymentYear||'',referralAmount:d.referralAmount??'',mlsSource:d.mlsSource?{key:d.mlsSource.key,source:d.mlsSource.source}:null}});
  }catch{res.status(503).json({error:'Could not verify the saved closing.'});}
 });
 app.get('/api/crm/closed-deal/:id/edit',async(req,res)=>{
  const staff=await auth(req,res);if(!staff)return;res.set('Cache-Control','no-store');
  try{const l=await readLedger(),d=findDeal(l.value,req.params.id);if(!d)return res.status(404).json({error:'Deal not found or ambiguous.'});const years=await readYears();if(years!==null&&!Array.isArray(years))throw Error('Closed years unavailable');if(locked(years,d.closeDate))return res.status(409).json({error:'That closing year is locked.'});res.json({ok:true,deal:d,version:version(d)});}
  catch{res.status(503).json({error:'Could not load the official deal. Nothing was changed.'});}
 });
 app.post('/api/crm/closed-deal/:id/remove',async(req,res)=>{
  const staff=await auth(req,res);if(!staff)return;res.set('Cache-Control','no-store');
  try{const r=await removeDeal({readLedger,readYears,compareAndSwap,hasAuditFiles,id:req.params.id,expected:req.body?.version});res.status(r.status).json(r.ok?{ok:true}:{error:r.error});}
  catch{res.status(503).json({error:'Could not verify safe removal. Deal was not removed.'});}
 });
 app.post('/api/crm/closed-deal/:id/edit',async(req,res)=>{
  const staff=await auth(req,res);if(!staff)return;res.set('Cache-Control','no-store');
  try{const r=await save({readLedger,readYears,compareAndSwap,id:req.params.id,expected:req.body?.version,input:req.body?.changes,staff});res.status(r.status).json(r.ok?{ok:true,deal:r.deal}:{error:r.error});}
  catch{res.status(503).json({error:'Could not confirm the ledger update. Reopen the deal to verify before retrying.'});}
 });
}
module.exports={version,updateDeal,save,install,appendOnly,reserveAudit,removeDeal,resetLedger};
