'use strict';
// Shared pure logic, usable in both the browser and the server. A scheduled
// occurrence is not proof of payment. Only explicit confirmation writes a row.
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.RecurringExpenses=api;})(typeof globalThis!=='undefined'?globalThis:this,()=>{
const months={monthly:1,quarterly:3,semiannual:6,annual:12};
const validDate=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
function dateAt(anchor,frequency,i){
 if(!validDate(anchor)||!Number.isInteger(i)||i<1||!Object.hasOwn(months,frequency))return '';
 const [y,m,d]=anchor.split('-').map(Number),first=new Date(Date.UTC(y,m-1+months[frequency]*i,1));
 const last=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
 first.setUTCDate(Math.min(d,last));return first.toISOString().slice(0,10);
}
function centralToday(){const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());const o=Object.fromEntries(p.map(x=>[x.type,x.value]));return o.year+'-'+o.month+'-'+o.day;}
function scheduleDates(row,year,today){
 if(!row?.repeat||!validDate(row.date)||!Object.hasOwn(months,row.repeat.frequency)||!validDate(today))return [];
 const start=Number(row.date.slice(0,4)),stop=row.repeat.endBefore;
 if(!Number.isInteger(year)||year<start||year>Number(today.slice(0,4)))return [];
 const a=[];const interval=months[row.repeat.frequency];
 const offset=Math.max(1,Math.floor((year-start)*12/interval)-12);
 for(let i=offset;i<=offset+30;i++){
  const due=dateAt(row.date,row.repeat.frequency,i);
  if(!due||due>today||(stop&&due>=stop)||Number(due.slice(0,4))>year)break;
  if(Number(due.slice(0,4))===year)a.push(due);
 }
 return a;
}
function pending(rows,year,today,agentId){
 const result=[];
 const handled=new Set(rows.filter(r=>r?.repeatSource&&r.repeatDue).map(r=>r.repeatSource+'|'+r.repeatDue));
 for(const row of rows){
  if(agentId&&row.agentId!==agentId)continue;
  for(const due of scheduleDates(row,year,today)){
   if(handled.has(row.id+'|'+due)||(row.repeat.skipped||[]).includes(due))continue;
   result.push({date:due,amount:row.amount,description:row.description,category:row.category,payee:row.payee,method:row.method,ref:'',notes:'',...(row.repeat.overrides?.[due]||{}),source:row.id,due,agentId:row.agentId,agentName:row.agentName});
  }
 }
 return result.sort((a,b)=>a.due.localeCompare(b.due));
}
function paidAmount(v){const s=String(v??'');return /^\d+(?:\.\d{1,2})?$/.test(s)&&Number(s)>0&&Number(s)<=100000000?Number(s):null;}
const okText=(v,max=250)=>typeof v==='string'?v.trim().slice(0,max):'';
const locked=(years,date)=>(years||[]).some(x=>Number(x.year)===Number(date.slice(0,4)));
const editFields=['date','amount','category','description','payee','method','ref','notes'];
function editVersion(row){return JSON.stringify([...editFields.map(k=>row[k]??''),row.repeat??null,row.repeatSource??null,row.repeatDue??null,row.firstChargeStatus??null]);}
function editValues(b,today){
 const amount=paidAmount(b.amount);
 if(!validDate(b.date)||b.date>today||amount===null)return null;
 return {date:b.date,amount,category:okText(b.category),description:okText(b.description),payee:okText(b.payee),method:okText(b.method),ref:okText(b.ref),notes:okText(b.notes,1000)};
}
function defaultStart(year,today){return Number.isInteger(year)&&validDate(today)&&year>=1900&&year<=Number(today.slice(0,4))?String(year)+'-01-01':today;}

function mutate(rows,years,sess,staff,b,today){
 const fail=(status,error)=>({status,error});
 if(!Array.isArray(rows)||!Array.isArray(years)||!sess?.agentId)return fail(503,'Expense records unavailable.');
 if(!validDate(today))return fail(503,'Expense date unavailable.');
 const id=okText(b.id,80),find=rows.filter(r=>r.id===id),base=find.length===1?find[0]:null;
 const owned=r=>r&&(staff||r.agentId===sess.agentId);
 if(b.action==='add'){
  if(!/^exp_[a-f0-9]{32}$/.test(id))return fail(400,'Refresh before adding an expense.');
  if(base)return owned(base)?{status:200,id,rows,unchanged:true}:fail(403,'Not your expense.');
  const amount=paidAmount(b.amount);
  if(!validDate(b.date)||b.date>today||amount===null)return fail(400,'Enter the expense date and amount (not a future date).');
  if(locked(years,b.date))return fail(409,'This expense year is locked.');
  if(b.frequency&&!Object.hasOwn(months,b.frequency))return fail(400,'Choose a valid recurrence.');
  if(b.frequency&&years.some(y=>Number(y.year)>=Number(b.date.slice(0,4))&&Number(y.year)<=Number(today.slice(0,4))))return fail(409,'This schedule would affect a locked year.');
  const row={id,date:b.date,amount,category:okText(b.category),description:okText(b.description),payee:okText(b.payee),method:okText(b.method),ref:okText(b.ref),notes:okText(b.notes,1000),agentId:sess.agentId,agentName:okText(sess.name)};
  if(b.frequency){row.repeat={frequency:b.frequency,skipped:[]};row.firstChargeStatus='scheduled';}
  return {status:200,id,rows:[...rows,row]};
 }
 if(!owned(base))return fail(404,'Expense not found.');
 if(b.action==='edit'){
  if(b.expected!==editVersion(base))return fail(409,'Expense changed. Close the editor and reopen it.');
  const values=editValues(b,today);if(!values)return fail(400,'Enter a valid expense date and amount.');
  if(locked(years,base.date)||locked(years,values.date)||base.repeatDue&&locked(years,base.repeatDue))return fail(409,'This expense year is locked.');
  const frequency=b.frequency||'';
  if(frequency&&!Object.hasOwn(months,frequency))return fail(400,'Choose a valid recurrence.');
  if(base.repeatSource&&frequency)return fail(400,'This is an individual occurrence, not a new schedule.');
  const before=base.repeat?.frequency||'',structural=before!==frequency||base.date!==values.date;
  if(frequency&&!base.repeat&&years.some(y=>Number(y.year)>=Number(values.date.slice(0,4))&&Number(y.year)<=Number(today.slice(0,4))))return fail(409,'This schedule would affect a locked year.');
  if(base.repeat){
   const start=Math.min(Number(base.date.slice(0,4)),Number(values.date.slice(0,4))),end=Number((base.repeat.endBefore||today).slice(0,4));
   if(years.some(y=>Number(y.year)>=start&&Number(y.year)<=end))return fail(409,'This schedule includes a locked year. Edit only an individual open-year occurrence.');
   if(structural&&(rows.some(r=>r.repeatSource===base.id)||(base.repeat.skipped||[]).length||Object.keys(base.repeat.overrides||{}).length||base.repeat.endBefore))return fail(409,'This schedule has retained history. Keep its start date and repeat frequency; edit individual occurrences or stop the schedule.');
  }
  const next={...base,...values};
  // A schedule anchor is not an attestation that the first charge was paid.
  // Converted one-time expense records retain their original recorded status;
  // older recurring anchors with no explicit status remain review-only.
  if(b.firstChargeStatus!==undefined){
   if(!base.repeat&&!base.firstChargeStatus||!['recorded','scheduled','review'].includes(b.firstChargeStatus))return fail(400,'Choose a valid first charge status.');
   next.firstChargeStatus=b.firstChargeStatus;
  }else if(base.repeat&&!base.firstChargeStatus)next.firstChargeStatus='review';
  else if(frequency&&!base.repeat&&!base.firstChargeStatus)next.firstChargeStatus='recorded';
  if(frequency)next.repeat={...(base.repeat||{skipped:[]}),frequency};else delete next.repeat;
  return {status:200,id,rows:rows.map(r=>r===base?next:r)};
 }
 if(b.action==='edit-scheduled'){
  if(!base.repeat||!validDate(b.due)||!scheduleDates(base,Number(b.due.slice(0,4)),today).includes(b.due))return fail(400,'This recurring entry is no longer due.');
  if(b.expected!==editVersion(base))return fail(409,'Schedule changed. Reopen the editor.');
  if((base.repeat.skipped||[]).includes(b.due)||rows.some(r=>r.repeatSource===base.id&&r.repeatDue===b.due))return fail(409,'This entry was already skipped or recorded. Refresh first.');
  const values=editValues(b,today);if(!values||values.date.slice(0,4)!==b.due.slice(0,4))return fail(400,'Use a valid date within the scheduled calendar year and an amount.');
  if(locked(years,b.due)||locked(years,values.date))return fail(409,'This expense year is locked.');
  const next={...base,repeat:{...base.repeat,overrides:{...(base.repeat.overrides||{}),[b.due]:values}}};
  return {status:200,id,rows:rows.map(r=>r===base?next:r)};
 }
 if(b.action==='remove'){
  if(b.expected!==undefined&&b.expected!==editVersion(base))return fail(409,'Expense changed. Refresh and review before deleting.');
  if(locked(years,base.date))return fail(409,'This expense year is locked.');
  if(base.receipt)return fail(409,'This expense has an attached receipt. Remove the receipt separately, or keep the expense and stop repeating.');
  if(base.repeatSource&&locked(years,base.repeatDue))return fail(409,'The recurring due year is locked.');
  if(base.repeat){
   if(b.deleteSchedule!==true)return fail(409,'Confirm removal of the recurring schedule and its original expense.');
   const y0=Number(base.date.slice(0,4)),y1=Number((base.repeat.endBefore||today).slice(0,4));
   if(years.some(y=>Number(y.year)>=y0&&Number(y.year)<=y1))return fail(409,'This schedule affects a locked year. Stop future repeats instead.');
   // Retain any separately recorded payments; the derived occurrences disappear.
   return {status:200,id,rows:rows.filter(r=>r.id!==id)};
  }
  if(base.repeatSource){
   // Deleting a recorded occurrence must not make its estimated charge reappear.
   return {status:200,id,rows:rows.filter(r=>r.id!==id).map(r=>r.id===base.repeatSource&&r.repeat?{...r,repeat:{...r.repeat,skipped:[...new Set([...(r.repeat.skipped||[]),base.repeatDue])]}}:r)};
  }
  return {status:200,id,rows:rows.filter(r=>r.id!==id)};
 }
 if(!base.repeat)return fail(400,'No recurring schedule on this expense.');
 if(b.action==='stop'){
  if(base.repeat.endBefore)return {status:200,id,rows,unchanged:true};
  return {status:200,id,rows:rows.map(r=>r===base?{...r,repeat:{...r.repeat,endBefore:today}}:r)};
 }
 if(!['paid','skip'].includes(b.action)||!validDate(b.due)||!scheduleDates(base,Number(b.due.slice(0,4)),today).includes(b.due))return fail(400,'That payment is not due on this schedule.');
 if(locked(years,b.due))return fail(409,'The scheduled expense year is locked.');
 const existing=rows.find(r=>r.repeatSource===base.id&&r.repeatDue===b.due);
 if(existing)return b.action==='paid'?{status:200,id:existing.id,rows,unchanged:true}:fail(409,'This expense has already been recorded.');
 if((base.repeat.skipped||[]).includes(b.due))return fail(409,'This occurrence was skipped.');
 if(b.action==='skip')return {status:200,id,rows:rows.map(r=>r===base?{...r,repeat:{...r.repeat,skipped:[...(r.repeat.skipped||[]),b.due]}}:r)};
 const amount=paidAmount(b.amount);
 if(b.confirmPaid!==true||!validDate(b.date)||b.date>today||locked(years,b.date)||amount===null)return fail(400,'Confirm the actual payment date and amount in an open year.');
 const row={category:base.category,description:base.description,payee:base.payee,method:base.method,ref:'',notes:'',...(base.repeat.overrides?.[b.due]||{}),id:'repeat_'+base.id.slice(4)+'_'+b.due.replace(/-/g,''),repeatSource:base.id,repeatDue:b.due,date:b.date,amount,agentId:base.agentId,agentName:base.agentName};
 if(rows.some(r=>r.id===row.id))return fail(409,'An expense with this identifier already exists.');
 return {status:200,id:row.id,rows:[...rows,row]};
}
function reviewStatus(row){
 if(row.scheduled)return 'scheduled';
 if(['recorded','scheduled','review'].includes(row.firstChargeStatus))return row.firstChargeStatus;
 if(row.repeat)return 'review';
 if(['recorded','scheduled','review'].includes(row.expenseReviewStatus))return row.expenseReviewStatus;
 return 'recorded';
}
function reviewLabel(row){const status=reviewStatus(row);return status==='scheduled'?'Scheduled; reconcile before filing':status==='review'?'First charge; verify before filing':'Recorded';}
function reportRows(rows,year,today,agentId){
 const existing=rows.filter(r=>r&&(!agentId||r.agentId===agentId)&&validDate(r.date)&&Number(r.date.slice(0,4))===year);
 const virtual=pending(rows,year,today,agentId).map(r=>({id:'scheduled_'+r.source+'_'+r.due,agentId:r.agentId,agentName:r.agentName,date:r.date,category:r.category,description:r.description,payee:r.payee,method:r.method,ref:r.ref,notes:r.notes,amount:r.amount,scheduled:true,repeatSource:r.source,repeatDue:r.due}));
 const known=new Set(existing.map(r=>r.id));
 return [...existing,...virtual.filter(r=>!known.has(r.id))].map(r=>({...r,expenseReviewStatus:reviewStatus(r)})).sort((a,b)=>b.date.localeCompare(a.date));
}
// Annual reporting is independent of billing cadence. An annual budget entered
// as a monthly cost is stored as a monthly expense, not an invented yearly charge.
function inputFrequency(value){return value==='annual-monthly'?'monthly':Object.hasOwn(months,value)?value:'';}
function yearTotals(rows,year,today,agentId){
 const sum=entries=>entries.reduce((n,r)=>n+Math.round(Number(r.amount||0)*100),0)/100;
 const actual=reportRows(rows,year,today,agentId),full=reportRows(rows,year,String(year)+'-12-31',agentId);
 return {total:sum(actual),projected:sum(full),scheduled:sum(actual.filter(r=>reviewStatus(r)==='scheduled')),review:sum(actual.filter(r=>reviewStatus(r)==='review')),count:actual.length};
}
function draftTotals(rows,year,today,agentId,date,amount,choice,ownerId){
 const n=paidAmount(amount),frequency=inputFrequency(choice);
 if(n===null||!validDate(date)||date>today||Number(date.slice(0,4))!==year)return null;
 const draft={id:'__expense_preview__',date,amount:n,agentId:ownerId};
 if(frequency){draft.repeat={frequency,skipped:[]};draft.firstChargeStatus='scheduled';}
 const added=yearTotals([draft],year,today,agentId),combined=yearTotals([...rows,draft],year,today,agentId);
 return {frequency,added,combined};
}
// UI grouping only. The accounting report and underlying occurrence identities
// are unchanged; only exact schedule ID + owner can combine rows.
function groupRows(rows,rootRows){
 const roots=new Map(rootRows.filter(r=>r?.repeat).map(r=>[r.id,r])),groups=[],index=new Map();
 for(const row of rows){
  const root=roots.get(row.repeatSource||row.id);
  if(!root||root.agentId!==row.agentId){groups.push({root:null,entries:[row],total:Number(row.amount)||0});continue;}
  let group=index.get(root.id);
  if(!group){group={root,entries:[],total:0};index.set(root.id,group);groups.push(group);}
  group.entries.push(row);group.total+=Math.round(Number(row.amount||0)*100);
 }
 for(const group of groups)if(group.root)group.total/=100;
 return groups;
}
return {dateAt,centralToday,pending,mutate,scheduleDates,reportRows,editVersion,defaultStart,inputFrequency,yearTotals,draftTotals,groupRows,reviewStatus,reviewLabel};
});
