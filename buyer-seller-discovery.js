'use strict';
const crypto=require('crypto'),relationships=require('./client-relationships');
const PREFIX='growthControl:discoverySignup:',CAMPAIGN='relationship:discovery',NOTICE='buyer-seller-email-v1';
const norm=v=>String(v||'').trim().toLowerCase(),hash=v=>crypto.createHash('sha256').update(String(v)).digest('hex'),key=id=>PREFIX+hash(id);
const validId=id=>/^client_\d{10,16}$/.test(String(id||''));
const validEmail=e=>typeof e==='string'&&e.length<=120&&/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
function create(d){
 const now=d.now||Date.now,iso=()=>new Date(now()).toISOString();
 let day='',count=0;
 async function request(id,email,notice){
  email=norm(email);
  if(notice!==NOTICE||!validId(id)||!validEmail(email)||!d.ready())return false;
  const today=iso().slice(0,10);if(today!==day){day=today;count=0;}if(count>=25)return false;count++;
  const token=crypto.randomBytes(32).toString('hex'),k=key(id);
  const rec={clientId:id,emailHash:hash(email),notice:NOTICE,state:'pending',at:iso(),tokenHash:hash(token),expires:now()+7*86400000};
  if(!await d.insert(k,rec))return false;
  await d.send({to:email,subject:'Confirm your BamaCoast buyer and seller updates',text:'You asked to receive recurring buyer and seller marketing emails from BamaCoast. Confirm only if you want these updates: '+d.origin+'/growth-discovery/confirm/'+encodeURIComponent(id)+'/'+token+'\nIf you did not request them, ignore this message; no campaign will start.\n'+d.signature});
  return true;
 }
 async function load(id,token){
  if(!validId(id)||!/^[a-f0-9]{64}$/.test(String(token||'')))return null;
  const rec=await d.read(key(id));
  if(rec?.state!=='pending'||rec.notice!==NOTICE||rec.clientId!==id||rec.expires<now()||rec.tokenHash!==hash(token))return null;
  const email=norm(await d.accountEmail(id));return validEmail(email)&&rec.emailHash===hash(email)?rec:null;
 }
 async function confirm(id,token){
  const rec=await load(id,token);if(!rec)return false;
  const {tokenHash,expires,...safe}=rec;return d.cas(key(id),rec,{...safe,state:'confirmed',confirmedAt:iso()});
 }
 // Consent never derives from a browsing or listing registration. Match the actual account
 // ID AND mailbox; duplicate, represented and restricted records are held for review.
 async function enroll(rec,leads,built){
  if(rec?.state!=='confirmed'||rec.notice!==NOTICE||!validId(rec.clientId)||!rec.confirmedAt)return false;
  if(!d.ready())return false;
  const email=norm(await d.accountEmail(rec.clientId));if(!validEmail(email)||rec.emailHash!==hash(email))return false;
  const matched=leads.filter(row=>norm(row.value?.email)===email);
  if(matched.length!==1)return false;
  const row=matched[0],l=row.value;
  if(l.clientId!==rec.clientId||!['account-signup','saved-list'].includes(l.source)||!l.assignedAgentId||l.relationship?.type||l.drip?.campaignId||relationships.discoveryBlocked(l))return false;
  const selected=relationships.assigned(l,'discovery',true,{agentId:l.assignedAgentId,name:l.assignedAgentName||'Brokerage'},leads.map(x=>x.value),built,iso(),{continuous:true});
  if(!selected.lead||selected.lead.drip?.campaignId!==CAMPAIGN)return false;
  const next=selected.lead;
  // Persist explicit opt-in evidence separately, then CAS the lead. No stale lead overwrite.
  const proof={campaignId:CAMPAIGN,verifiedAt:next.relationship.verifiedAt,emailHash:next.relationship.emailHash,startedAt:next.drip.startedAt,continuous:true,source:'confirmed-signup',confirmedAt:rec.confirmedAt,notice:NOTICE};
  if(!await d.saveConsent(relationships.consentKey(next),proof))return false;
  if(!await d.cas(row.key,l,next))return false;
  await d.cas(key(rec.clientId),rec,{...rec,state:'enrolled',enrolledAt:iso(),leadId:next.id});return true;
 }
 function page(message,button){return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><main style="max-width:35rem;margin:4rem auto;padding:1rem;font:18px system-ui;color:#173451"><h1>BamaCoast buyer &amp; seller updates</h1><p>'+message+'</p>'+(button?'<form method="post"><button type="submit" style="font:inherit;padding:12px">Confirm email updates</button></form>':'')+'</main>';}
 function install(app){
  app.get('/growth-discovery/confirm/:id/:token',async(req,res)=>{res.set('Cache-Control','no-store').set('Referrer-Policy','no-referrer');try{const r=await load(req.params.id,req.params.token);return res.type('html').send(page(r?'Confirm recurring buyer and seller marketing emails. You may unsubscribe at any time.':'This confirmation has expired or is no longer pending.',!!r));}catch{return res.status(503).type('html').send(page('Confirmation is temporarily unavailable.',false));}});
  app.post('/growth-discovery/confirm/:id/:token',async(req,res)=>{res.set('Cache-Control','no-store').set('Referrer-Policy','no-referrer');try{const ok=await confirm(req.params.id,req.params.token);return res.status(ok?200:400).type('html').send(page(ok?'Confirmed. We will send updates while you are exploring, if your contact is eligible.':'This confirmation has expired or is no longer pending.',false));}catch{return res.status(503).type('html').send(page('Confirmation is temporarily unavailable.',false));}});
 }
 return {request,confirm,load,enroll,install};
}
module.exports={create,NOTICE,PREFIX,key};
