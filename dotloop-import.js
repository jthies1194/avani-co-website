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
module.exports={plan,install};
