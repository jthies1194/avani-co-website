'use strict';
// Read-only broker preview. Never issues client sessions, reads credentials,
// writes client data, or infers account identity from a name / mailbox alone.
const norm=v=>String(v||'').trim().toLowerCase();
const accountId=v=>typeof v==='string'&&/^client_[0-9]{6,30}$/.test(v);
const leadId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(v);
const listingKey=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const text=(v,n=160)=>typeof v==='string'||typeof v==='number'?String(v).slice(0,n):'';
const validPair=(l,a)=>!!l&&!!a&&!l.relationship?.mergeInto&&accountId(l.clientId)&&l.clientId===a.id&&!!norm(l.email)&&norm(l.email)===norm(a.email);
function choices(leads,accounts){
 const ids=new Map(),byId=new Map(accounts.map(a=>[a.id,a]));
 for(const l of leads){const a=byId.get(l?.clientId);if(!leadId(l?.id)||!validPair(l,a)||ids.has(a.id))continue;
  ids.set(a.id,{id:l.id,name:text(a.name||l.name||'Website client',100)});
 }
 return [...ids.values()].sort((a,b)=>a.name.localeCompare(b.name));
}
function project(a){
 const favorites=[...new Set((Array.isArray(a.favorites)?a.favorites:[]).filter(listingKey))].slice(0,100);
 const savedSearches=(Array.isArray(a.saved_searches)?a.saved_searches:[]).slice(-100).map(s=>({
  city:text(s?.city,100),beds:text(s?.beds,10),price:text(s?.price,15),priceMin:text(s?.priceMin,15),label:text(s?.label||'Saved search',160),
  ...(typeof s?.savedAt==='string'&&Number.isFinite(Date.parse(s.savedAt))?{savedAt:s.savedAt}:{})
 }));
 return {name:text(a.name||'Website client',100),favorites,savedSearches};
}
function install({app,requireSession,leads,accounts,contact,account,inventory}){
 const auth=async(req,res)=>{res.set('Cache-Control','no-store');const s=await requireSession(req,res);if(!s)return null;if(s.role!=='broker'){res.status(403).json({error:'Broker only.'});return null;}return s;};
 app.get('/api/crm/client-preview',async(req,res)=>{
  const s=await auth(req,res);if(!s)return;
  try{const ls=await leads(s),ids=[...new Set(ls.filter(l=>l&&!l.relationship?.mergeInto&&accountId(l.clientId)&&norm(l.email)).map(l=>l.clientId))];
   const ac=[];for(let i=0;i<ids.length;i+=100)ac.push(...await accounts(ids.slice(i,i+100)));
   res.json({ok:true,choices:choices(ls,ac)});
  }catch{res.status(503).json({error:'Could not load linked website accounts.'});}
 });
 app.get('/api/crm/client-preview/:id',async(req,res)=>{
  const s=await auth(req,res);if(!s)return;
  try{const id=String(req.params.id||'');if(!leadId(id))return res.status(404).json({error:'Linked website account not found.'});
   const l=await contact(s,id);if(!l||!accountId(l.clientId)||l.relationship?.mergeInto)return res.status(404).json({error:'Linked website account not found.'});
   const a=await account(l.clientId);if(!validPair(l,a))return res.status(404).json({error:'Linked website account not found.'});
   const data=project(a);let listings=[];try{listings=await inventory(data.favorites);}catch{}
   // Re-check account identity and exact CRM linkage before sending any private snapshot.
   const latestLead=await contact(s,id),latest=await account(l.clientId);
   if(!validPair(latestLead,latest)||norm(latest.email)!==norm(a.email))return res.status(404).json({error:'Linked website account changed.'});
   const current=project(latest);
   listings=(Array.isArray(listings)?listings:[]).filter(r=>current.favorites.includes(r?.ListingKey));
   res.json({ok:true,account:current,listings});
  }catch{res.status(503).json({error:'Could not load linked website account.'});}
 });
}
module.exports={validPair,choices,project,install};
