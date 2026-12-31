'use strict';
// A recommendation is an objectively verified, explicitly disclosed trade-off.
// No inferred geography, price, bedrooms, property kind, or recurring-cost relaxation.
const DAY=86400000, STARTER_WINDOW=7*DAY, SOFT=['waterfront','view','pool','newConstruction','garage'];
const positive=v=>typeof v==='number'&&Number.isFinite(v)&&v>0;
function number(v){return v===null||v===undefined||v===''||typeof v==='boolean'?null:Number.isFinite(Number(v))?Number(v):null;}
function bound(c,k){const n=number(c[k]);return n!==null&&n>0?n:null;}
const normalize=v=>String(v||'').trim().toLowerCase().replace(/[^a-z0-9]+/g,'');
const cityList=c=>[...new Set((Array.isArray(c.cities)&&c.cities.length?c.cities:[c.city]).map(v=>String(v||'').trim()).filter(Boolean))];
const keyOK=k=>typeof k==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(k);
function typeQuery(c,rec){
 const t=normalize(c.type);
 if(['condo','condominium','townhouse','townhome'].includes(t))return 'Residential';
 // A clearly selected house in the buyer quiz uses RESO Residential; actual detached
 // subtype is confirmed separately, never inferred from style or remarks.
 if(t==='residential')return 'Residential';
 return c.type||((rec?.source==='quiz'&&bound(c,'beds'))?'Residential':'');
}
function strictType(c,rec,r){
 const t=normalize(c.type),actual=normalize(r.PropertyType),sub=normalize(r.PropertySubType);
 if(!actual||actual.endsWith('lease')||actual.endsWith('rental'))return false;
 if(t==='condo'||t==='condominium')return actual==='residential'&&['condo','condominium'].includes(sub);
 if(t==='townhouse'||t==='townhome')return actual==='residential'&&['townhouse','townhome','townhouseattached'].includes(sub);
 if(t==='residential'&&rec?.source==='quiz')return actual==='residential'&&['residentialdetached','singlefamilyresidence','singlefamily','detached'].includes(sub);
 if(t)return actual===t;
 if(rec?.source==='quiz'&&bound(c,'beds'))return actual==='residential';
 return true;
}
function hasConsent(rec,now=Date.now()){
 const at=Date.parse(rec?.consentAt);return Number.isFinite(at)&&at<=now;
}
function closeEnabled(rec,now=Date.now()){
 const at=Date.parse(rec?.closeMatchesConsentAt);return hasConsent(rec,now)&&!/(?:lease|rental)$/i.test(String(rec?.criteria?.type||''))&&rec.closeMatches===true&&Number.isFinite(at)&&at>=Date.parse(rec.consentAt)&&at<=now;
}
function starterEligible(rec,now=Date.now()){
 const at=Date.parse(rec?.createdAt);
 return hasConsent(rec,now)&&!/(?:lease|rental)$/i.test(String(rec?.criteria?.type||''))&&Number.isFinite(at)&&at<=now&&now-at<=STARTER_WINDOW&&!rec.initialInventoryDoneAt&&
 !(Array.isArray(rec.sentKeys)&&rec.sentKeys.length)&&!(Array.isArray(rec.sentDrops)&&rec.sentDrops.length)&&
 !(Array.isArray(rec.sentRecommendedKeys)&&rec.sentRecommendedKeys.length)&&
 !!(cityList(rec.criteria||{}).length||bound(rec.criteria||{},'maxPrice'));
}
function newStatus(r){
 const x=r.NewConstructionYN;if(typeof x==='boolean')return x;
 const c=Array.isArray(r.PropertyCondition)?r.PropertyCondition:[r.PropertyCondition],f=normalize(r.BALDWIN_ConstructionStatus);
 if(f==='underconstruction'||c.some(v=>['new','newconstruction','underconstruction','tobebuilt'].includes(normalize(v))))return true;
 if(c.some(v=>['resale','existing'].includes(normalize(v))))return false;
 return null;
}
const bool=v=>typeof v==='boolean'?v:null;
function requestedView(r,rec){
 const yn=bool(r.ViewYN);if(yn===false)return false;
 // The quiz says water view, not any view; only actual water-related feature labels
 // are affirmative. No inference from street address or public remarks.
 if(rec?.source==='quiz'){
  const features=Array.isArray(r.View)?r.View:[r.View],known=features.filter(v=>typeof v==='string'&&v.trim());
  if(!known.length)return null;
  if(known.some(v=>!/(?:\b(?:no|not|without)\b)/i.test(v)&&/(?:\b(?:bay|beach|gulf|lagoon|lake|ocean|river|water|canal|pond|sound|bayou)\b)/i.test(v)))return true;
  return yn===true?false:null;
 }
 return yn;
}
function waterfrontFact(r){
 const flag=bool(r.WaterfrontYN);if(flag!==true)return flag;
 const labels=(Array.isArray(r.WaterfrontFeatures)?r.WaterfrontFeatures:[r.WaterfrontFeatures]).filter(v=>typeof v==='string'&&v.trim());
 if(!labels.length)return null; // WaterfrontYN may mean access only.
 if(labels.some(v=>/\b(?:front|frontage|waterfront)\b/i.test(v)&&!/(?:no waterfront|not waterfront|access|indirect)/i.test(v)))return true;
 if(labels.some(v=>/(?:access|no waterfront|not waterfront)/i.test(v)))return false;
 return null;
}
function factFor(k,c,r,rec){
 if(k==='waterfront')return waterfrontFact(r);
 if(k==='view')return requestedView(r,rec);
 if(k==='pool'){
  const flag=bool(r.PoolPrivateYN);if(flag!==null)return flag;
  const features=Array.isArray(r.PoolFeatures)?r.PoolFeatures:[r.PoolFeatures];
  if(features.some(v=>normalize(v)==='private' || normalize(v)==='privatepool'))return true;
  if(features.some(v=>['none','community','communitypool'].includes(normalize(v))))return false;
  return null;
 }
 if(k==='newConstruction')return newStatus(r);
 if(k==='garage'){const n=number(r.GarageSpaces);return n!==null&&n>=0?n>=bound(c,'garage'):r.GarageYN===false?false:null;}
 return null;
}
const mismatchLabel=(k,c,rec)=>({
 waterfront:'Waterfront frontage not listed (access may be available)',view:rec?.source==='quiz'?'Water view not listed; another view may be available':'No view indicated by listing',
 pool:'No private pool indicated by listing',newConstruction:'Not new construction',garage:'Fewer than '+bound(c,'garage')+' requested garage space(s)'
})[k];
function classify(c,rec,r){
 if(c?.coastCompassV1){
  if(!r||!keyOK(r.ListingKey)||r.StandardStatus!=='Active'||r.InternetEntireListingDisplayYN===false||r.IDXParticipationYN===false||!String(r.CountyOrParish||'').trim())return null;
  const M=require('./public/coast-compass/compass-match.js'),areas=require('./coast-compass-areas.json'),h=M.fromListing(r,areas),m=M.evaluate(h,c.coastCompassV1);
  return m&&m.exact?{kind:'exact',score:100,misses:[]}:m&&m.score>=80&&closeEnabled(rec)?{kind:'close',score:m.score,misses:m.missing}:null;
 }
 if(!r||!keyOK(r.ListingKey)||r.StandardStatus!=='Active'||r.InternetEntireListingDisplayYN===false||r.IDXParticipationYN===false)return null;
 // New starter and close matching are restricted to verified coverage, not the
 // existing public fallback for blank counties. Caller also applies MLS guards.
 if(!String(r.CountyOrParish||'').trim())return null;
 const cities=cityList(c);if(cities.length&&(!String(r.City||'').trim()||!cities.some(v=>v.toLowerCase()===String(r.City).trim().toLowerCase())))return null;
 if(!strictType(c,rec,r))return null;
 const price=number(r.ListPrice);if(price===null||price<=0)return null;
 const minimum={minPrice:price,beds:number(r.BedroomsTotal),baths:number(r.BathroomsTotalInteger),stories:number(r.StoriesTotal),acres:number(r.LotSizeAcres),sqft:number(r.LivingArea),yearBuilt:number(r.YearBuilt)};
 const maximum={maxPrice:price,maxSqft:number(r.LivingArea),maxHoa:number(r.AssociationFee)};
 for(const [k,v] of Object.entries(minimum)){const n=bound(c,k);if(n!==null&&(v===null||v<n))return null;}
 for(const [k,v] of Object.entries(maximum)){const n=bound(c,k);if(n!==null&&(v===null||v>n))return null;}
 if(c.noHoa&&r.AssociationYN!==false)return null;
 const desired=SOFT.filter(k=>k==='garage'?bound(c,k)!==null:c[k]===true),misses=[];
 for(const k of desired){const f=factFor(k,c,r,rec);if(f===null)return null;if(!f)misses.push(mismatchLabel(k,c,rec));}
 if(!misses.length)return {kind:'exact',score:100,misses};
 // 80% hard-criteria floor, remaining 20% proportionate to explicitly flexible
 // features. At most one verified mismatch, not a loose catch-all.
 if(misses.length!==1||!cities.length||!bound(c,'maxPrice'))return null;
 return {kind:'close',score:Math.round(80+20*(desired.length-1)/desired.length),misses};
}
function queryCriteria(c,rec,relaxed){
 const out={...c,type:typeQuery(c,rec)};delete out.since;
 // Verify all optional criteria from data in JS; some fields are unavailable to
 // OData on the deployed Baldwin provider (notably construction/view).
 // For unrelaxed queries, retain existing query filters where supported; exact
 // values must still pass classification for recipients in the new flow.
 if(relaxed){for(const k of SOFT)delete out[k];}
 return out;
}
function picked(items,limit=8){
 const unique=new Map();
 for(const x of items){if(!x?.row||!x.match)continue;const prev=unique.get(x.row.ListingKey);if(!prev||Number(x.match.kind==='exact')>Number(prev.match.kind==='exact'))unique.set(x.row.ListingKey,x);}
 const arr=[...unique.values()];
 arr.sort((a,b)=>Number(b.match.kind==='exact')-Number(a.match.kind==='exact')||b.match.score-a.match.score||
  Number(b.source==='drop')-Number(a.source==='drop')||String(b.row.OnMarketDate||'').localeCompare(String(a.row.OnMarketDate||''))||
  Number(a.row.ListPrice)-Number(b.row.ListPrice)||String(a.row.ListingKey).localeCompare(String(b.row.ListingKey)));
 const exact=arr.filter(x=>x.match.kind==='exact'),close=arr.filter(x=>x.match.kind==='close');
 return [...exact.slice(0,limit),...close.slice(0,Math.max(0,Math.min(3,Math.min(4-exact.length,limit-exact.length))))];
}
function recommendationLabel(match,row){
 const labels=Array.isArray(row?.WaterfrontFeatures)?row.WaterfrontFeatures:[];
 const building=labels.some(x=>typeof x==='string'&&/front building|beach side building/i.test(x));
 const qualifier=building?' · Waterfront building per MLS; unit view/location not verified':'';
 return (match?.kind==='close'?'Close match — '+match.misses.join('; '):'Exact match')+qualifier;
}
module.exports={SOFT,hasConsent,closeEnabled,starterEligible,classify,queryCriteria,picked,recommendationLabel,cityList,number,bound,keyOK};
