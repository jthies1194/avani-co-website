'use strict';
const crypto=require('node:crypto'),messageBody=require('./contact-message-body');
const sha=x=>crypto.createHash('sha256').update(String(x)).digest('hex');
const mail=x=>String(x||'').trim().toLowerCase();
const validMail=x=>/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(mail(x));
const validId=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,150}$/.test(x);
const providerId=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x)&&x!=='00000000-0000-0000-0000-000000000000';
const date=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))?new Date(x).toISOString():null;
const keyOf=x=>sha(mail(x));
const bodyKey=(recipientHash,id)=>'contactMailBody:'+recipientHash+':'+id;
const kinds={
 'listing-alert':'Listing alerts','manual-listings':'Selected homes','follow-up':'Follow-up email','broadcast':'Article or marketing email',
 'welcome':'Welcome email','market-letter':'Market update','newsletter':'Weekly newsletter','newsletter-confirm':'Newsletter permission confirmation',
 'open-house-feedback':'Open house follow-up','transaction-update':'Transaction progress update','review-request':'Review request','document-email':'Documents or direct email','account-welcome':'Website account welcome'
};
function safeText(v,max=180){
 let s=String(v||'').replace(/[\x00-\x1f]/g,' ').replace(/<[^>]*>/g,' ').replace(/https?:\/\/\S+/gi,'[link omitted]').replace(/(?:\/|[?&])(?:unsub|reset|claim|feed|track|creset|token)(?:[=/]|\b)\S*/gi,'[private link omitted]').replace(/[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/g,'[email omitted]').replace(/\b(?:\d{3}-\d{2}-\d{4}|\d[\d -]{7,}\d)\b/g,'[number omitted]').replace(/\b[a-f0-9]{24,}\b/gi,'[identifier omitted]').trim();
 // Auth credentials, tax and account identifiers must not be stored even in a subject.
 if(/\b(?:password|passcode|verification code|security code|reset token|secret|social security|ssn|routing number|account number|taxpayer id)\b/i.test(s))return '[sensitive details omitted]';
 return s.slice(0,max);
}
function items(v){return (Array.isArray(v)?v:[]).slice(0,8).filter(x=>validId(x?.key)).map(x=>({key:x.key,price:Number(x.price)>0?Number(x.price):null,kind:x.kind==='close'?'close':'exact',drop:x.drop===true,misses:(Array.isArray(x.misses)?x.misses:[]).slice(0,5).map(y=>safeText(y,120))}));}
function makeEvent(meta,to,subject,now=new Date().toISOString()){
 if(!Object.hasOwn(kinds,meta?.kind)||!validMail(to))return null;
 const rid=keyOf(to),ref=typeof meta.dispatchRef==='string'&&meta.dispatchRef.length<=300?sha(meta.dispatchRef):null;
 const id=ref?sha(ref+':'+rid):crypto.randomBytes(16).toString('hex');
 const leadId=validId(meta.leadId)?meta.leadId:null;
 return {key:'contactMail:'+rid+':'+id,value:{id,recipientHash:rid,leadId,kind:meta.kind,subject:safeText(subject),summary:safeText(meta.summary,250),templateId:validId(meta.templateId)?meta.templateId:null,dispatchRef:ref,at:now,state:'attempted',items:items(meta.items)}};
}
// Capture before provider request. If the ledger cannot be reserved, do not send
// an untracked customer communication. Never retry a provider call here.
async function begin(meta,to,subject,db,message){
 if(!meta)return [];
 const targets=[...new Set((Array.isArray(to)?to:[to]).map(mail))],records=[];
 // Multi-recipient mail may contain another person's details. Leave its body unrecorded.
 const preview=targets.length===1?messageBody.snapshot(meta.kind,message):null;
 if(!targets.length||targets.some(t=>!validMail(t)))throw Error('Contact email tracking could not verify recipient.');
 try{
  for(const t of targets){const r=makeEvent(meta,t,subject);if(!r||!await db.insert(r.key,r.value))throw Error('Contact email ledger reservation failed.');records.push({...r,preview});}
  return records;
 }catch(e){for(const r of records)try{await db.write(r.key,{...r.value,state:'not-sent',at:new Date().toISOString()});}catch{}throw e;}
}
async function finish(records,response,outcome,db){
 const id=providerId(response?.id)&&!response?.error?response.id:null;
 const state=outcome==='success'?(id?'accepted':'needs-review'):outcome==='rejected'?'rejected':'needs-review';
 for(const r of records||[]){
 let bodySaved=false;
 // Write the private, redacted copy only when acceptance was confirmed.
 // A recording failure must never resend a message or change its provider outcome.
 if(state==='accepted'&&r.preview){try{
  bodySaved=!!await db.write(bodyKey(r.value.recipientHash,r.value.id),{id:r.value.id,recipientHash:r.value.recipientHash,leadId:r.value.leadId,kind:r.value.kind,providerEmailId:id,body:r.preview});
 }catch{}}
 try{if(!await db.write(r.key,{...r.value,state,at:new Date().toISOString(),providerEmailId:id,bodySaved}))console.warn('[contact communications] receipt pending verification');}catch{console.warn('[contact communications] receipt pending verification');}
 }
}
function visible(record,lead,unique){
 const r=record?.value||record;
 return !!r&&r.recipientHash===keyOf(lead.email)&&(r.leadId?r.leadId===lead.id:unique);
}
function shape(r){
 return {id:r.id,kind:r.kind,subject:safeText(r.subject),summary:safeText(r.summary,250),at:date(r.at),state:['accepted','attempted','rejected','not-sent','needs-review'].includes(r.state)?r.state:'needs-review',providerEmailId:providerId(r.providerEmailId)?r.providerEmailId:null,dispatchRef:r.dispatchRef||null,templateId:r.templateId||null,items:items(r.items),bodySaved:r.state==='accepted'&&r.bodySaved===true,linkedLead:!!r.leadId,source:'ledger'};
}
function build(lead,ledger,searches,claims,newsletter=[],unique=true){
 const events=[],ids=new Set(),provider=new Set(),refs=new Set(),itemSeen=new Set(),dropSeen=new Set(),nearSeen=new Set();
 function add(e){if(!e||ids.has(e.id)||(e.providerEmailId&&provider.has(e.providerEmailId))||(e.dispatchRef&&refs.has(e.dispatchRef)))return;
  ids.add(e.id);if(e.providerEmailId)provider.add(e.providerEmailId);if(e.dispatchRef)refs.add(e.dispatchRef);for(const item of e.items||[])if(['accepted','recorded'].includes(e.state)){if(item.drop)dropSeen.add(item.key+':'+item.price);else if(item.kind==='close')nearSeen.add(item.key+':'+item.price);else itemSeen.add(item.key);}events.push(e);}
 const provenClaims=new Set((claims||[]).filter(c=>c.value?.state==='accepted'&&providerId(c.value.providerEmailId)).map(c=>sha(c.key)));
 const newer=(ledger||[]).filter(r=>visible(r,lead,unique)&&((r.value||r).state==='accepted'||!provenClaims.has((r.value||r).dispatchRef))).map(x=>shape(x.value||x)).sort((a,b)=>String(b.at).localeCompare(String(a.at)));
 newer.forEach(add);
 function prior(x){return newer.some(e=>e.kind===x.kind&&e.state==='accepted'&&(x.at&&e.at&&Math.abs(Date.parse(x.at)-Date.parse(e.at))<120000&&((x.templateId&&e.templateId===x.templateId)||(!x.subject||x.subject===e.subject))));}
 for(const c of claims||[]){const r=c.value;if(!r||!Array.isArray(r.items)||!['claimed','needsReview','accepted'].includes(r.state))continue;
  add({id:'claim-'+sha(c.key),kind:r.manual?'manual-listings':'listing-alert',subject:r.manual?'Selected homes':'Listing alert batch',summary:r.state==='accepted'?'Provider acceptance was recorded; inbox delivery is not confirmed.':'Attempt reserved or outcome unverified. Do not resend until reconciled.',at:date(r.at),state:r.state==='accepted'?(providerId(r.providerEmailId)?'accepted':'recorded'):'needs-review',providerEmailId:providerId(r.providerEmailId)?r.providerEmailId:null,dispatchRef:sha(c.key),items:items(r.items),source:'claim'});
 }
 for(const c of newsletter||[]){const r=c.value;if(!['claimed','needsReview','accepted'].includes(r?.state))continue;const x={id:'newsletter-'+sha(c.key),kind:'newsletter',subject:'Your weekly BamaCoast update',summary:'Historical weekly newsletter dispatch; inbox delivery was not verified.',at:date(r.at),state:r.state==='accepted'?'recorded':'needs-review',dispatchRef:sha(c.key),source:'claim'};add(x);}
 for(const s of searches||[]){const r=s.value||s;
  for(const h of Array.isArray(r.manualHistory)?r.manualHistory:[]){const x={id:'manual-'+sha(JSON.stringify([r.id,h.at,h.keys])),kind:'manual-listings',subject:'Selected homes',at:date(h.at),state:providerId(h.providerEmailId)?'accepted':'recorded',providerEmailId:providerId(h.providerEmailId)?h.providerEmailId:null,items:items((h.keys||[]).map(key=>{const near=(Array.isArray(r.recommendationsHistory)?r.recommendationsHistory:[]).find(x=>x.key===key&&x.at===h.at);return near?{key,kind:'close',price:near.price,misses:near.misses}:{key};})),source:'historical'};add(x);}
  for(const h of Array.isArray(r.recommendationsHistory)?r.recommendationsHistory:[]){if(!validId(h.key)||nearSeen.has(h.key+':'+Number(h.price)))continue;add({id:'near-'+sha(JSON.stringify([r.id,h.key,h.at])),kind:'listing-alert',subject:'Recorded close-match reference',at:date(h.at),state:'recorded',summary:'Listing recorded in saved-search history; individual email contents and provider receipt may be unavailable.',items:items([{key:h.key,price:h.price,kind:'close',misses:h.misses}]),source:'historical'});}
  const older=new Map();for(const k of Array.isArray(r.sentKeys)?r.sentKeys:[])if(validId(k)&&!itemSeen.has(k))older.set(k,{key:k});
  for(const mark of Array.isArray(r.sentDrops)?r.sentDrops:[]){const i=String(mark).lastIndexOf(':'),k=String(mark).slice(0,i),price=Number(String(mark).slice(i+1));if(validId(k)&&!dropSeen.has(k+':'+price))older.set(k+':'+price,{key:k,price,drop:true});}
  const ref=[...older.values()];for(let i=0;i<ref.length;i+=8)add({id:'refs-'+sha(r.id+':'+i),kind:'listing-alert',subject:'Earlier saved-search listing references',at:null,state:'recorded',summary:'Individual send dates and original message not retained.',items:items(ref.slice(i,i+8)),source:'historical'});
 }
 for(const h of Array.isArray(lead.broadcasts)?lead.broadcasts:[]){const x={id:'broadcast-'+sha(String(h.id)+String(h.at)),kind:'broadcast',subject:safeText(h.subject)||'Marketing email',at:date(h.at),templateId:validId(h.id)?h.id:null,state:'recorded',source:'historical'};if(!prior(x))add(x);}
 const campaigns=[lead.drip,...(Array.isArray(lead.relationship?.archivedCampaigns)?lead.relationship.archivedCampaigns:[])].filter(Boolean);
 for(const campaign of campaigns)for(const h of Array.isArray(campaign.history)?campaign.history:[]){if(h.type!=='email')continue;const x={id:'follow-'+sha(JSON.stringify([campaign.campaignId,h.id,h.at])),kind:'follow-up',subject:'Follow-up email',summary:'Campaign email step recorded; original subject and receipt may be unavailable.',at:date(h.at),templateId:validId(h.id)?h.id:null,state:'recorded',source:'historical'};if(!prior({...x,subject:null}))add(x);}
 for(const h of Array.isArray(lead.events)?lead.events:[]){if(h.interactionId){add({id:'interaction-'+sha(h.interactionId),kind:'interaction',subject:safeText(h.k)+' · '+safeText(h.outcome),summary:safeText(h.note,240),at:date(h.at),state:'manual-log',source:'interaction'});continue;}
  const k={welcomed:'welcome',letter_sent:'market-letter',email_sent:'document-email',listings_sent:'manual-listings',call_connected:'interaction',call_voicemail:'interaction',call_no_answer:'interaction'}[h.k];
  if(!k)continue;const x={id:'event-'+sha(JSON.stringify([h.k,h.at,h.note])),kind:k,subject:k==='interaction'?safeText(h.k):kinds[k],summary:'Legacy CRM event; exact message or provider receipt not retained.',at:date(h.at),state:k==='interaction'?'manual-log':'recorded',source:'historical'};if(!prior({...x,subject:null}))add(x);
 }
 if(lead.welcomedAt&&!events.some(e=>e.kind==='welcome'))add({id:'welcome-'+sha(lead.id),kind:'welcome',subject:'Welcome email',at:date(lead.welcomedAt),state:'recorded',source:'historical'});
 return events.map(e=>({...e,canViewBody:e.state==='accepted'&&messageBody.eligible(e.kind)&&!!(e.bodySaved||e.providerEmailId)})).sort((a,b)=>String(b.at||'').localeCompare(String(a.at||''))||String(a.id).localeCompare(String(b.id)));
}
module.exports={kinds,keyOf,bodyKey,sha,safeText,items,validId,providerId,makeEvent,begin,finish,visible,build};
