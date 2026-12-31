'use strict';
const crypto=require('node:crypto');
const MINUTES=[0,30,120,1440,10080],MAX=2000;
const keyOf=sess=>'contactSnooze:'+crypto.createHash('sha256').update(String(sess.agentId)).digest('hex');
const isNew=l=>!!l&&(!l.stage||l.stage==='New')&&!l.firstTouchAt&&!l.relationship?.mergeInto;
function active(record,now=Date.now()){
 return (Array.isArray(record?.entries)?record.entries:[]).filter(e=>typeof e?.id==='string'&&e.id.length<=150&&Date.parse(e.until)>now&&Date.parse(e.until)<=now+10080*60000+60000).slice(0,MAX);
}
function retained(record,now=Date.now()){
 const day=24*60*60000;
 return (Array.isArray(record?.entries)?record.entries:[]).filter(e=>typeof e?.id==='string'&&e.id.length<=150&&Date.parse(e.until)>now-day&&Date.parse(e.until)<=now+10080*60000+60000).slice(0,MAX);
}
function scoped(record,leads,now=Date.now()){
 const ids=new Set(leads.filter(isNew).map(l=>String(l.id)));
 return retained(record,now).filter(e=>ids.has(e.id)).map(e=>({id:e.id,until:e.until}));
}
function install({app,requireSession,contact,read,insert,cas,now=Date.now}){
 app.post('/api/crm/lead/:id/inbox-snooze',async(req,res)=>{
  const sess=await requireSession(req,res);if(!sess)return;
  if(!['broker','agent'].includes(sess.role)||!sess.agentId)return res.status(403).json({error:'Not permitted.'});
  const minutes=req.body?.minutes;if(!MINUTES.includes(minutes))return res.status(400).json({error:'Choose an available snooze period.'});
  try{
   const id=req.params.id,lead=await contact(sess,id);
   if(!lead||(!isNew(lead.value)&&minutes!==0))return res.status(409).json({error:'This contact is no longer awaiting first contact.'});
   const key=keyOf(sess),until=minutes?new Date(now()+minutes*60000).toISOString():null;
   for(let i=0;i<3;i++){
    const before=await read(key),entries=retained(before,now()).filter(e=>e.id!==id);
    if(until||isNew(lead.value)){if(entries.length>=MAX)return res.status(409).json({error:'Too many snoozed alerts. Resume an alert first.'});entries.push({id,until:until||new Date(now()).toISOString()});}
    if(!await contact(sess,id))return res.status(404).json({error:'Contact not available.'});
    const after={entries,version:crypto.randomUUID()};
    if(await (before===null?insert(key,after):cas(key,before,after))){res.set('Cache-Control','no-store');return res.json({ok:true,until});}
   }
   res.status(409).json({error:'Snoozed alerts changed. Please retry.'});
  }catch(e){res.status(503).json({error:'Could not save the snooze. The lead is unchanged.'});}
 });
}
module.exports={active,scoped,keyOf,isNew,install,MINUTES};
