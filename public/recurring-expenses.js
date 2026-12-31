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
   result.push({source:row.id,due,amount:row.amount,description:row.description,category:row.category,payee:row.payee,agentId:row.agentId,agentName:row.agentName});
  }
 }
 return result.sort((a,b)=>a.due.localeCompare(b.due));
}
function paidAmount(v){const s=String(v??'');return /^\d+(?:\.\d{1,2})?$/.test(s)&&Number(s)>0&&Number(s)<=100000000?Number(s):null;}
const okText=(v,max=250)=>typeof v==='string'?v.trim().slice(0,max):'';
const locked=(years,date)=>(years||[]).some(x=>Number(x.year)===Number(date.slice(0,4)));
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
  const row={id,date:b.date,amount,category:okText(b.category),description:okText(b.description),payee:okText(b.payee),method:okText(b.method),ref:okText(b.ref),notes:okText(b.notes,1000),agentId:sess.agentId,agentName:okText(sess.name)};
  if(b.frequency)row.repeat={frequency:b.frequency,skipped:[]};
  return {status:200,id,rows:[...rows,row]};
 }
 if(!owned(base))return fail(404,'Expense not found.');
 if(b.action==='remove'){
  if(locked(years,base.date))return fail(409,'This expense year is locked.');
  if(base.repeat||base.repeatSource)return fail(409,'Recurring expense history is retained. Stop its schedule or ask the broker to reconcile a mistaken payment.');
  if(base.receipt)return fail(409,'Remove the receipt separately before removing this expense.');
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
 const row={id:'repeat_'+base.id.slice(4)+'_'+b.due.replace(/-/g,''),repeatSource:base.id,repeatDue:b.due,date:b.date,amount,agentId:base.agentId,agentName:base.agentName,category:base.category,description:base.description,payee:base.payee,method:base.method,ref:'',notes:''};
 if(rows.some(r=>r.id===row.id))return fail(409,'An expense with this identifier already exists.');
 return {status:200,id:row.id,rows:[...rows,row]};
}
function reportRows(rows,year,today,agentId){
 const existing=rows.filter(r=>r&&(!agentId||r.agentId===agentId)&&validDate(r.date)&&Number(r.date.slice(0,4))===year);
 const virtual=pending(rows,year,today,agentId).map(r=>({id:'scheduled_'+r.source+'_'+r.due,agentId:r.agentId,agentName:r.agentName,date:r.due,category:r.category,description:r.description,payee:r.payee,amount:r.amount,scheduled:true,repeatSource:r.source,repeatDue:r.due}));
 const known=new Set(existing.map(r=>r.id));
 return [...existing,...virtual.filter(r=>!known.has(r.id))].sort((a,b)=>b.date.localeCompare(a.date));
}
return {dateAt,centralToday,pending,mutate,scheduleDates,reportRows};
});
