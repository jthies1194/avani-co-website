'use strict';
const crypto=require('node:crypto');
const normalize=v=>String(v||'').trim().toLowerCase();
function validEmail(v){return typeof v==='string'&&normalize(v).length<=160&&/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalize(v));}
function plan(rows,existing,owner){
 const seen=new Set(existing.filter(x=>String(x.assignedAgentId||'')===owner).map(x=>normalize(x.email)).filter(Boolean));
 return rows.map((r,index)=>{
  if(!r||!validEmail(r.email))return {index,status:'invalid'};
  const email=normalize(r.email);if(seen.has(email))return {index,status:'duplicate'};
  seen.add(email);
  const now=new Date().toISOString(),id='lead_dotloop_'+crypto.createHash('sha256').update(JSON.stringify([owner,email])).digest('hex');
  return {index,status:'ready',lead:{id,name:String(r.name||'').trim().slice(0,120),email,phone:String(r.phone||'').trim().slice(0,40),source:r.trade===true?'dotloop-trade':'dotloop',message:r.trade===true?'Imported from Dotloop. Looks like an agent, lender or title contact.':'Imported from Dotloop contacts.',stage:'New',notes:'',lane:'steady',createdAt:now,assignedAgentId:owner}};
 });
}
function install({app,requireSession,bboAuthorized,read,insert}){
 const handle=commit=>async(req,res)=>{
  const session=await requireSession(req,res);if(!session)return;
  if(!bboAuthorized(session)||!session.agentId)return res.status(403).json({error:'Broker or agent only.'});
  const rows=req.body?.rows;
  if(!Array.isArray(rows)||rows.length>500)return res.status(400).json({error:'Import up to 500 contacts at once.'});
  try{
    // A new read every preview and save. Only this owner's records count,
    // so an agent cannot detect a different agent's contact from this response.
    const candidates=plan(rows,await read(session),String(session.agentId));
    const results=[];
    for(const candidate of candidates){
      let status=candidate.status;
      if(commit&&status==='ready'){
        try{status=await insert(candidate.lead)?'added':'duplicate';}
        catch{status='failed';}
      }
      results.push({index:candidate.index,status});
    }
    res.json({ok:true,results});
  }catch{res.status(503).json({error:'Could not verify existing contacts. No import was started.'});}
 };
 app.post('/api/crm/dotloop-import/preview',handle(false));
 app.post('/api/crm/dotloop-import/commit',handle(true));
}
// An old bulk import generated new IDs on each pass. Collapse only byte-equivalent
// same-owner Dotloop copies (ignoring ID and original creation timestamp). Do not
// hide a different name, contact method, notes, activity, consent, or assignment.
function distinctImportedContacts(rows){
 const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
 const groups=new Map(),other=[];
 for(const row of rows||[]){
  if(!row||!row.id||row.source!=='dotloop'||!row.assignedAgentId||!validEmail(row.email)||row.relationship?.mergeInto){other.push(row);continue;}
  const {id,createdAt,...data}=row;
  const key=JSON.stringify(canonical(data)),prior=groups.get(key);
  if(!prior||String(row.id)<String(prior.id))groups.set(key,row);
 }
 const chosen=new Set([...groups.values(),...other]);
 return (rows||[]).filter(r=>chosen.has(r));
}
module.exports={plan,install,distinctImportedContacts};
