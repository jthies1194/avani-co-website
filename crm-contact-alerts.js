'use strict';
const MAX_NOTE=20000;
const FIELDS=['city','cities','type','minPrice','maxPrice','beds','baths','waterfront','view','pool','noHoa','newConstruction','garage','stories','acres','sqft','maxSqft','yearBuilt','maxHoa'];
const validKey=k=>typeof k==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(k);
const dateString=s=>typeof s==='string'&&Number.isFinite(Date.parse(s))?s:null;
const email=s=>String(s||'').trim().toLowerCase();
function mayAccess(sess, lead){
 return !!(sess&&lead&&(sess.role==='broker'||(sess.role==='agent'&&sess.agentId===lead.assignedAgentId)));
}
function sameContact(lead, rec){
 return !!(rec&&(String(rec.leadId||'')===String(lead.id)||!!email(lead.email)&&email(lead.email)===email(rec.email)));
}
function visibleSearch(sess,row,lead){
 return !!(row&&typeof row.key==='string'&&row.key.startsWith('savedSearch:')&&sameContact(lead,row.value)&&
  (sess.role==='broker'||(row.key.startsWith('savedSearch:'+sess.agentId+':')&&row.value.agentId===sess.agentId)));
}
function criteria(raw){
 const c={};for(const key of FIELDS){const v=raw?.[key];if(key==='cities'&&Array.isArray(v))c[key]=v.filter(x=>typeof x==='string').slice(0,30).map(x=>x.slice(0,100));else if(typeof v==='string')c[key]=v.slice(0,150);else if(typeof v==='number'&&Number.isFinite(v)||typeof v==='boolean')c[key]=v;}
 return c;
}
function shapeSearch(rec){
 const keys=[...new Set((Array.isArray(rec.sentKeys)?rec.sentKeys:[]).filter(validKey))].slice(-400).reverse();
 const drops=[];for(const mark of (Array.isArray(rec.sentDrops)?rec.sentDrops:[]).slice(-400).reverse()){
  if(typeof mark!=='string')continue;
  const i=mark.lastIndexOf(':'),key=mark.slice(0,i),price=Number(mark.slice(i+1));
  if(i>0&&validKey(key)&&Number.isFinite(price)&&price>0&&!drops.some(x=>x.key===key&&x.price===price))drops.push({key,price});
 }
 const recommendedKeys=[...new Set((Array.isArray(rec.sentRecommendedKeys)?rec.sentRecommendedKeys:[]).filter(validKey))].slice(-400).reverse();
 const historical=Array.isArray(rec.recommendationsHistory)?rec.recommendationsHistory:[];
 const recommendations=recommendedKeys.map(key=>{
  const h=historical.slice().reverse().find(x=>x&&x.key===key)||{};
  return {key,price:Number(h.price)>0?Number(h.price):null,score:Number.isFinite(Number(h.score))?Number(h.score):null,misses:Array.isArray(h.misses)?h.misses.map(m=>typeof m==='string'?m.slice(0,160):String(m?.label||m?.reason||m?.field||'Preference differs').slice(0,160)).slice(0,6):[],at:dateString(h.at)};
 });
 return {id:String(rec.id||'').slice(0,150),pace:['instant','daily','weekly','paused'].includes(rec.pace)?rec.pace:'unknown',
  criteria:criteria(rec.criteria),createdAt:dateString(rec.createdAt),lastCheckedAt:dateString(rec.lastCheckedAt),
  dropCheckedAt:dateString(rec.dropCheckedAt),initialInventoryDoneAt:dateString(rec.initialInventoryDoneAt),closeMatches:rec.closeMatches===true&&!!dateString(rec.closeMatchesConsentAt),newListings:keys.map(key=>({key})),priceReductions:drops,recommendations};
}
function deliveryState(rec,leads,receipt,now=Date.now()){
 const matches=(leads||[]).filter(l=>String(l.id||'')===String(rec.leadId||'')&&!!rec.leadId||!!email(rec.email)&&email(l.email)===email(rec.email));
 if(matches.some(l=>l.unsubscribed||l.doNotContact))return 'suppressed';
 if(rec.pace==='paused')return 'paused';
 if(!dateString(rec.consentAt)||Date.parse(rec.consentAt)>now)return 'permission-required';
 if(!['instant','daily','weekly'].includes(rec.pace))return 'unknown';
 if(receipt&&['claimed','needsReview','accepted'].includes(receipt.state))return 'needs-review';
 return 'active';
}
function notePatch(old,notes,expected){
 if(typeof notes!=='string'||notes.length>MAX_NOTE||typeof expected!=='string'||expected.length>MAX_NOTE)throw Object.assign(Error('Use a note of up to '+MAX_NOTE+' characters.'),{status:400});
 const current=String(old.notes||'');
 if(current!==expected&&current!==notes)throw Object.assign(Error('This note changed since you opened it. Your draft is still here; reload the contact before overwriting.'),{status:409});
 return {...old,notes}; // No touch, stage, follow-up, or other record changes.
}
module.exports={mayAccess,visibleSearch,shapeSearch,notePatch,validKey,criteria,deliveryState};
