'use strict';
const crypto = require('crypto');
const PREFIX='builderSuggestion:';
const VALID_ID=/^bs_[0-9a-f]{32}$/;
function normalize(v,max,required=false){
 if(typeof v!=='string')return required?null:'';
 const s=v.normalize('NFKC').trim().replace(/\s+/gu,' ');
 if((required&&s.length<2)||s.length>max||/[\p{Cc}<>]/u.test(s))return null;
 return s;
}
function prepare(body,now=new Date().toISOString()){
 const name=normalize(body?.name,100,true),town=normalize(body?.town,80);
 if(name===null||town===null)return null;
 const key=crypto.createHash('sha256').update(name.toLowerCase()+'\n'+town.toLowerCase()).digest('hex').slice(0,32);
 return {id:'bs_'+key,agentName:'Website visitor',area:'Builder directory',text:'Builder: '+name+(town?'\nTown or area: '+town:''),name,town,at:now,read:false,archived:false,source:'builder-suggestion'};
}
function createRate(now=()=>Date.now()){
 let hour=-1,total=0,counts=new Map();
 return ip=>{
  const h=Math.floor(now()/3600000);if(h!==hour){hour=h;total=0;counts=new Map();}
  const k=String(ip||'unknown').slice(0,128),n=counts.get(k)||0;
  if(n>=5||total>=100)return false;
  counts.set(k,n+1);total++;return true;
 };
}
function create({insert,list,read,update,notify=async()=>{},rate=createRate(),now=()=>new Date().toISOString()}){
 return {
  async submit(body,ip){
   const record=prepare(body,now());if(!record)return {status:400,error:'Enter a builder name (2–100 characters) and an optional town (up to 80).'};
   if(body?.websiteConfirm)return {status:400,error:'Please leave the optional anti-spam field blank.'};
   if(!rate(ip))return {status:429,error:'Too many suggestions just now. Please try again later.'};
   const saved=await insert(PREFIX+record.id,record);
   if(saved==='duplicate')return {status:200,ok:true,duplicate:true};
   if(saved!==true)throw Error('Suggestion save failed');
   // Save first; broker notification is best effort. No contact/marketing record.
   Promise.resolve().then(()=>notify(record)).catch(()=>{});
   return {status:200,ok:true};
  },
  async staffList(){return (await list()).filter(x=>x?.source==='builder-suggestion'&&VALID_ID.test(x.id));},
  async setStatus(id,action){
   if(!VALID_ID.test(String(id))||!['read','archive'].includes(action))return {status:400,error:'Invalid suggestion action.'};
   const key=PREFIX+id,prior=await read(key);
   if(!prior||prior.id!==id||prior.source!=='builder-suggestion')return {status:404,error:'Suggestion not found.'};
   const next={...prior,read:true,archived:action==='archive'||prior.archived===true};
   if(!await update(key,next))throw Error('Suggestion status save failed');
   return {status:200,ok:true};
  }
 };
}
module.exports={PREFIX,VALID_ID,prepare,createRate,create};
