'use strict';
const crypto=require('node:crypto');
const S=require('./search-recommendations');
const err=(status,message)=>Object.assign(Error(message),{status});
const email=v=>String(v||'').trim().toLowerCase();
const validMail=v=>/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(email(v))&&!/[\r\n]/.test(v);
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const slot=(key,r)=>'growthDispatch:search-v2:'+digest([key,r.lastSent||r.createdAt,r.lastCheckedAt||null,r.dropCheckedAt||null]);
const guarded=l=>!!(l?.doNotContact||l?.unsubscribed||l?.relationship?.mergeInto||['working','unsure','prefer-not'].includes(l?.quiz?.representation));
const matching=(lead,row)=>!!row&&(!row.value.leadId||row.value.leadId===lead.id)&&validMail(lead.email)&&email(lead.email)===email(row.value.email);
const seen=r=>new Set([...(Array.isArray(r.sentKeys)?r.sentKeys:[]),...(Array.isArray(r.sentRecommendedKeys)?r.sentRecommendedKeys:[]),...(Array.isArray(r.sentDrops)?r.sentDrops.map(x=>typeof x==='string'?x.slice(0,x.lastIndexOf(':')):''):[])]);
function basePreferences(l){
 if(l?.source==='coast-compass'&&l.coastCompass?.criteria){const c=l.coastCompass.criteria;const areas=require('./coast-compass-areas.json');return {cities:areas.filter(a=>c.areas?.includes(a.id)).map(a=>a.name),type:'Residential',maxPrice:c.budget||'',beds:c.beds||'',baths:c.baths||'',garage:c.garage||'',acres:c.lot||'',noHoa:c.hoa==='no',coastCompassV1:c};}
 if(l?.searchPreferences?.criteria)return l.searchPreferences.criteria;
 if(l?.criteria&&typeof l.criteria==='object')return l.criteria;
 const q=l?.quiz||{},c={};for(const k of ['cities','city','type','minPrice','maxPrice','beds','baths','garage','acres'])if(q[k]!=null)c[k]=q[k];
 for(const k of q.musts||[])if(['waterfront','view','pool','newConstruction','noHoa','garage'].includes(k))c[k]=k==='garage'?1:true;
 return c;
}
function patchCriteria(old,input){
 if(!input||typeof input!=='object'||Array.isArray(input))throw err(400,'Enter search preferences.');
 const c={...(old||{})}, nums={minPrice:[1000,100000000],maxPrice:[1000,100000000],beds:[1,50],baths:[1,50],garage:[1,30],acres:[0.01,100000]};
 for(const [k,v] of Object.entries(input)){
   if(k==='cities'){if(!Array.isArray(v)||v.length>12||v.some(x=>typeof x!=='string'||!x.trim()||x.length>65||!/^[A-Za-z0-9 .'-]+$/.test(x)))throw err(400,'Enter up to 12 valid towns.');c.cities=[...new Set(v.map(x=>x.trim()))];c.city=c.cities[0]||'';}
   else if(k==='type'){if(!['','Residential','Condo','Townhouse','Land','Commercial Sale'].includes(v))throw err(400,'Select a supported property type.');c.type=v;}
   else if(Object.hasOwn(nums,k)){if(v===''||v===null){c[k]='';continue;}const n=Number(v);if(!Number.isFinite(n)||n<nums[k][0]||n>nums[k][1]||(k!=='acres'&&!Number.isInteger(n)))throw err(400,'Invalid '+k+'.');c[k]=n;}
   else if(['waterfront','view','pool','newConstruction','noHoa'].includes(k)){if(typeof v!=='boolean')throw err(400,'Invalid preference.');c[k]=v;}
   else throw err(400,'Unsupported editable preference.');
 }
 if(c.minPrice&&c.maxPrice&&Number(c.minPrice)>Number(c.maxPrice))throw err(400,'Minimum price cannot exceed maximum price.');
 if(!S.cityList(c).length&&!S.bound(c,'maxPrice'))throw err(400,'Choose a town or maximum budget.');
 return c;
}
function interaction(lead,input,sess,now=Date.now()){
 const method=String(input?.method||''),outcome=String(input?.outcome||''),note=input?.note,at=Date.parse(input?.at);
 const rules={call:['connected','voicemail','no-answer'],email:['sent','received','draft-only'],text:['sent','received','no-answer'],meeting:['connected','no-show']};
 if(!rules[method]?.includes(outcome)||typeof note!=='string'||note.length>2000||!Number.isFinite(at)||at>now+60000||at<now-365*86400000||typeof input.id!=='string'||!/^[a-f0-9]{32}$/.test(input.id))throw err(400,'Choose how, outcome, date and a valid note.');
 if(lead.relationship?.mergeInto)throw err(409,'Log on the primary contact.');
 const events=Array.isArray(lead.events)?lead.events:[];
 const previous=events.find(x=>x?.interactionId===input.id);
 if(previous){if(previous.k!==method||previous.outcome!==outcome||previous.note!==note||previous.at!==new Date(at).toISOString())throw err(409,'Interaction already recorded with different details.');return lead;}
 const stamp=new Date(at).toISOString(),actual=['connected','sent','received'].includes(outcome);
 const next={...lead,events:[...events,{interactionId:input.id,k:method,outcome,note,at:stamp,by:String(sess.agentId)}]};
 if(actual){if(!lead.firstTouchAt||Date.parse(lead.firstTouchAt)>at)next.firstTouchAt=stamp;
  if(!lead.lastTouchAt||Date.parse(lead.lastTouchAt)<=at){next.lastTouchAt=stamp;next.lastTouchHow=method+' · '+outcome;}
  if(input.markContacted===true&&(!lead.stage||lead.stage==='New'))next.stage='Contacted';
 }
 return next;
}
function install(d){
 const {app,requireSession,contact,searches,read,cas,reserve,write,rows,sendMail,renderMail,fingerprint}=d;
 const route=(method,path,fn)=>(app[method])('/api/crm/lead/:id/'+path,async(req,res)=>{
  const sess=await requireSession(req,res);if(!sess)return;
  if(!['broker','agent'].includes(sess.role))return res.status(403).json({error:'Not permitted.'});
  try{const leadRow=await contact(sess,req.params.id);if(!leadRow)throw err(404,'Contact not available.');
   const result=await fn(req,sess,leadRow);res.set('Cache-Control','no-store');res.json({ok:true,...result});
  }catch(e){res.status(e.status||503).json({error:e.status?e.message:'Unable to verify or save. Please retry.'});}
 });
 async function inventory(leadRow,sess,searchId,keys){
   const own=await searches(sess,leadRow.value),selected=own.filter(x=>x.value.id===searchId&&matching(leadRow.value,x));
   if(selected.length!==1)throw err(404,'Saved alert is not available.');
   const row=selected[0],rec=row.value;
   if(guarded(leadRow.value)||!S.hasConsent(rec)||!['instant','daily','weekly'].includes(rec.pace)||/(?:lease|rental)$/i.test(String(rec.criteria?.type||''))||!validMail(rec.email))throw err(409,'Email is blocked by contact or alert permission.');
   const all=await searches({role:'broker'},leadRow.value);
   const relevant=all.filter(x=>email(x.value.email)===email(leadRow.value.email));
   if(relevant.length!==1)throw err(409,'Multiple saved alerts use this email. Review duplicate subscriptions before sending.');
   const sameAddress=await d.suppressed(leadRow.value);
   if(sameAddress)throw err(409,'Another record restricts outreach to this email.');
   for(const a of relevant){
     if(await read(slot(a.key,a.value)))throw err(409,'An existing delivery is pending verification. Do not resend.');
     const historical=seen(a.value);if(keys.some(k=>historical.has(k)))throw err(409,'One or more selected homes were already recorded as sent.');
   }
   const list=await rows(rec,keys),items=keys.map(k=>{const row=list.find(x=>x.ListingKey===k);const match=S.classify(rec.criteria||{},rec,row);if(!match)throw err(409,'A selected home no longer meets verified search criteria. Refresh current homes.');
     if(match.kind==='close'&&!S.closeEnabled(rec))throw err(409,'Buyer has not opted in to close-match email.');return {row,match};});
   const legacy='growthDispatch:search:'+digest([row.key,items.map(x=>[String(x.row.ListingKey),Number(x.row.ListPrice)]).sort()]);
   if(await read(legacy))throw err(409,'An earlier exact batch receipt exists. Verify history before sending.');
   const signature=digest([fingerprint(rec),row.key,items.map(x=>[x.row.ListingKey,Number(x.row.ListPrice),S.recommendationLabel(x.match,x.row),String(x.row.UnparsedAddress||''),String(x.row.City||'')])]);
   return {row,rec,items,signature};
 }
 route('post','selected-homes',async(req,sess,l)=>{
   const b=req.body||{},keys=Array.isArray(b.keys)?[...new Set(b.keys)].sort():[];
   if(keys.length<1||keys.length>8||keys.length!==b.keys.length||!keys.every(S.keyOK)||typeof b.searchId!=='string'||b.searchId.length>150)throw err(400,'Select one to eight current homes.');
   const initial=await inventory(l,sess,b.searchId,keys);
   const selected=initial.items.map(({row:r,match})=>({key:r.ListingKey,address:r._addressWithheld?'Address withheld':String(r.UnparsedAddress||'Address on request'),price:Number(r.ListPrice),kind:match.kind,label:S.recommendationLabel(match,r)}));
   if(b.mode==='preview')return {previewOnly:true,signature:initial.signature,recipient:email(initial.rec.email),selected};
   if(b.mode!=='send'||b.confirmed!==true||b.signature!==initial.signature)throw err(409,'Preview again to confirm the current prices and recipient.');
   const {row,rec,signature}=initial,claim=slot(row.key,rec);
   const currentLead=await contact(sess,l.value.id);if(!currentLead||guarded(currentLead.value)||email(currentLead.value.email)!==email(rec.email))throw err(409,'Contact permission changed.');
   // Auto worker and manual send use the same stable slot. Never overwrite an existing claim.
   const meta={cfg:crypto.createHash('sha256').update(fingerprint(rec)).digest('hex'),at:new Date().toISOString(),manual:true,initial:false,firstClose:false,pendingNew:true,pendingDrop:true,items:initial.items.map(({row:r,match:m})=>({key:r.ListingKey,price:Number(r.ListPrice),kind:m.kind,score:m.score,misses:m.misses,source:'manual',new:true,drop:false}))};
   if(!await reserve(claim,meta))throw err(409,'A delivery is already reserved. Do not resend.');
   let attempted=false,providerEmailId;
   try{
    const freshLead=await contact(sess,l.value.id),fresh=await read(row.key);
    if(!freshLead||guarded(freshLead.value)||email(freshLead.value.email)!==email(rec.email)||JSON.stringify(fresh)!==JSON.stringify(rec)||await d.suppressed(freshLead.value))throw err(409,'Contact or alert permission changed.');
    const latest=await rows(rec,keys);
    const latestItems=keys.map(k=>{const r=latest.find(x=>x.ListingKey===k),m=S.classify(rec.criteria||{},rec,r);if(!m||m.kind==='close'&&!S.closeEnabled(rec))throw err(409,'A listing changed.');return {row:r,match:m};});
    const latestSignature=digest([fingerprint(rec),row.key,latestItems.map(x=>[x.row.ListingKey,Number(x.row.ListPrice),S.recommendationLabel(x.match,x.row),String(x.row.UnparsedAddress||''),String(x.row.City||'')])]);
    if(latestSignature!==signature)throw err(409,'A price or listing changed.');
    const mail=renderMail(rec,latestItems);
    const finalLead=await contact(sess,l.value.id),finalRec=await read(row.key);
    if(!finalLead||guarded(finalLead.value)||email(finalLead.value.email)!==email(rec.email)||JSON.stringify(finalRec)!==JSON.stringify(rec)||await d.suppressed(finalLead.value))throw err(409,'Permission changed before sending.');
    attempted=true;const receipt=await sendMail({...mail,communication:{kind:'manual-listings',leadId:rec.leadId||l.value.id,dispatchRef:claim,items:meta.items,summary:'Homes selected by the agent from current recommendations.'},to:rec.email,idempotencyKey:claim});
    if(typeof receipt?.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(receipt.id)||receipt.id==='00000000-0000-0000-0000-000000000000'||receipt.error)throw Error('Provider response unconfirmed.');
    providerEmailId=receipt.id;
   }catch(e){await write(claim,{...meta,state:'needsReview',at:new Date().toISOString(),attempted});throw err(409,attempted?'Delivery needs verification. Do not resend.':'Permission or inventory changed; reserved without sending. Review before retry.');}
   const accepted={...meta,state:'accepted',provider:'resend',providerEmailId,at:new Date().toISOString()};
   if(!await write(claim,accepted))throw err(409,'Provider accepted; receipt could not be saved. Do not resend.');
   const near=meta.items.filter(x=>x.kind==='close'),exact=meta.items.filter(x=>x.kind==='exact');
   const next={...rec,lastCheckedAt:accepted.at,sentKeys:[...new Set([...(rec.sentKeys||[]),...exact.map(x=>x.key)])].slice(-400),sentRecommendedKeys:[...new Set([...(rec.sentRecommendedKeys||[]),...near.map(x=>x.key)])].slice(-1000),recommendationsHistory:[...(rec.recommendationsHistory||[]),...near.map(x=>({key:x.key,price:x.price,score:x.score,misses:x.misses,source:'manual',at:accepted.at}))].slice(-400),manualHistory:[...(rec.manualHistory||[]),{at:accepted.at,providerEmailId,keys:meta.items.map(x=>x.key)}].slice(-100)};
   if(!await cas(row.key,rec,next))return {accepted:true,checkpointPending:true,count:keys.length};
   return {accepted:true,count:keys.length};
 });
 route('post','alert-preferences',async(req,sess,l)=>{
  const b=req.body||{},own=await searches(sess,l.value),selected=own.filter(x=>x.value.id===b.searchId&&matching(l.value,x));
  if(b.searchId&&selected.length!==1)throw err(404,'Saved alert is not available.');
  const row=selected[0],previous=row?.value?.criteria||basePreferences(l.value);
  if(previous.coastCompassV1)throw err(409,'This verified Coast Compass search uses its original quiz filters. Have the buyer update the search through Coast Compass.');
  const next=patchCriteria(previous,b.criteria);
  if(b.expected!==digest(previous))throw err(409,'Search preferences changed; refresh before saving.');
  if(b.activate===true&&row){
    if(b.confirmed!==true||guarded(l.value)||!S.hasConsent(row.value)||!['instant','daily','weekly'].includes(row.value.pace)||await d.suppressed(l.value))throw err(409,'Existing alert permission must remain valid.');
    if(await read(slot(row.key,row.value)))throw err(409,'Delivery verification is pending; save preferences only until resolved.');
    if(!await contact(sess,l.value.id)||!await cas(row.key,row.value,{...row.value,criteria:next,criteriaEditedAt:new Date().toISOString(),criteriaEditedBy:sess.agentId}))throw err(409,'Alert changed. Refresh before updating.');
    return {criteria:next,active:true,pace:row.value.pace};
  }
  // Do not backfill consent from a generic inquiry. New unverified requests remain notes/preferences.
  if(b.activate===true&&!row){
    const lead=l.value,requested=lead.source==='quiz-buyer'&&lead.quiz?.path==='buy'&&/^Wants listing alerts\./i.test(String(lead.message||''))&&S.hasConsent(lead);
    if(b.confirmed!==true||!requested||guarded(lead)||!validMail(lead.email)||await d.suppressed(lead))throw err(409,'No verified buyer listing-alert request. Save preferences without activation.');
    const all=await searches({role:'broker'},lead);if(all.length)throw err(409,'A saved alert already exists; select it rather than creating another.');
    const owner=lead.assignedAgentId||sess.agentId;if(!owner)throw err(409,'Assign this contact before creating an alert.');
    const now=new Date().toISOString(),id='ss_crm_'+digest([lead.id,email(lead.email)]).slice(0,32),pace=lead.quiz.timeline==='now'?'instant':'daily';
    const record={id,agentId:owner,agentName:lead.assignedAgentName||sess.name||'',leadId:lead.id,name:lead.name,email:email(lead.email),source:'quiz',pace,criteria:next,consentAt:lead.consentAt,closeMatches:false,closeMatchesConsentAt:null,lastSent:now,createdAt:now,sentKeys:[],criteriaEditedAt:now,criteriaEditedBy:sess.agentId};
    const fresh=await contact(sess,lead.id);if(!fresh||JSON.stringify(fresh.value)!==JSON.stringify(lead)||await d.suppressed(fresh.value))throw err(409,'Contact changed; refresh.');
    if(!await d.createAlert(owner,id,record))throw err(409,'Alert already exists or could not be saved; refresh before retrying.');
    return {criteria:next,active:true,pace};
  }
  const updated={...l.value,searchPreferences:{criteria:next,updatedAt:new Date().toISOString(),updatedBy:sess.agentId}};
  if(!await cas(l.key,l.value,updated))throw err(409,'Contact changed; refresh before saving.');
  return {criteria:next,active:false,preferencesOnly:true};
 });
 route('post','interaction',async(req,sess,l)=>{
  const next=interaction(l.value,req.body,sess);
  if(next!==l.value&&!await cas(l.key,l.value,next))throw err(409,'Contact changed; retry the same interaction.');
  return {interaction:next.events.find(x=>x.interactionId===req.body.id),firstTouchAt:next.firstTouchAt||null,lastTouchAt:next.lastTouchAt||null,lastTouchHow:next.lastTouchHow||'',stage:next.stage};
 });
}
module.exports={install,patchCriteria,interaction,guarded,digest,slot,matching,seen,basePreferences};
