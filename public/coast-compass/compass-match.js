(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.CompassMatch=api})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const norm=x=>String(x??'').trim().toLowerCase().replace(/\s+/g,' ');
const list=x=>Array.isArray(x)?x.filter(v=>v&&v!=='any'):x&&x!=='any'?[x]:[];
const positive=x=>{let n=Number(x);return Number.isFinite(n)&&n>0?n:null};
function pickCriteria(raw,areas){
 const requested=list(raw.locations||raw.region);const lookup=new Map(areas.map(a=>[norm(a.name),a.id]));for(const a of areas)lookup.set(a.id,a.id);
 const invalid=requested.filter(v=>!lookup.has(norm(v)));if(invalid.length)throw Error('Choose a supported community.');
 const ids=[...new Set(requested.map(v=>lookup.get(norm(v))))];const allowed=ids.length?ids:areas.map(a=>a.id);
 const types=list(raw.propertyTypes||raw.type);if(types.some(t=>!['house','condo','townhouse','manufactured'].includes(t)))throw Error('Choose a supported property type.');
 const vibe=raw.lifestyle||raw.vibe||'any';return {areas:allowed,explicitRegions:ids.length>0,types,budget:positive(raw.budgetMax??raw.budget),beds:positive(raw.minimumBedrooms??raw.beds),baths:positive(raw.minimumBathrooms??raw.baths),garage:positive(raw.minimumGarage??raw.garage),lot:positive(raw.minimumAcres??raw.lot),hoa:raw.hoaPreference||raw.hoa||'any',vibe,priority:raw.priority||'',timeline:raw.timeline||'',amenities:list(raw.amenities)};
}
function evaluate(h,c){
 if(!h||!h.key||typeof h.price!=='number'||!Number.isFinite(h.price)||h.price<=0)return null;
 // Location and maximum budget must NEVER broaden. Basic requested home characteristics also stay firm.
 if(!c.areas.includes(h.area)||c.budget&&h.price>c.budget||c.types.length&&!c.types.includes(h.type)||c.beds&&!(h.beds>=c.beds)||c.baths&&!(h.baths>=c.baths))return null;
 let met=0,total=0,missing=[];
 const check=(name,condition,known=true)=>{total++;if(condition&&known)met++;else missing.push(known?'Does not meet '+name:'Verify '+name)};
 if(c.explicitRegions)check('location',true);if(c.budget)check('budget',true);if(c.types.length)check('home type',true);if(c.beds)check('bedrooms',true);if(c.baths)check('bathrooms',true);
 if(c.garage)check('garage',h.garage>=c.garage,h.garage!=null);if(c.lot)check('lot size',h.lot>=c.lot,h.lot!=null);if(c.hoa==='no')check('no HOA',h.hoa==='no',h.hoa!=='unknown');if(c.vibe&&c.vibe!=='any')check('lifestyle',h.vibe===c.vibe,h.vibe&&h.vibe!=='unknown'&&h.vibe!=='any');
 const score=total?Math.round(met/total*100):100;return {...h,score,missing,exact:missing.length===0};
}
function match(homes,c,limit=12){
 const candidates=homes.map(h=>evaluate(h,c)).filter(Boolean).sort((a,b)=>b.score-a.score||a.price-b.price||a.key.localeCompare(b.key));
 return {exact:candidates.filter(h=>h.exact).slice(0,limit),near:candidates.filter(h=>!h.exact&&h.score>=80).slice(0,limit),totalEligible:candidates.length,discardedLow:candidates.filter(h=>h.score<80).length};
}
function fromListing(row,areas){
 if(!row||row.StandardStatus!=='Active'||row.PropertyType!=='Residential'||row.InternetEntireListingDisplayYN===false||row.IDXParticipationYN===false||!row.ListingKey)return null;
 const city=String(row.City||'');let area=areas.find(a=>norm(a.name)===norm(city));
 // For non-city areas use exact MLS subdivision/city labels, never a broad county fallback.
 if(!area)return null;
 const held=row.InternetAddressDisplayYN===false||row._addressWithheld===true;
 const sub=norm(row.PropertySubType),remarks=norm(row.PublicRemarks);
 let type=/detached|single family/.test(sub)?'house':/condo/.test(sub)?'condo':/town(house|home)/.test(sub)?'townhouse':/manufactured|mobile home/.test(sub)?'manufactured':'unknown';
 // Attached is not necessarily condo; use only explicit feed subtype.
 const wf=norm(Array.isArray(row.WaterfrontFeatures)?row.WaterfrontFeatures.join(' '):row.WaterfrontFeatures);
 let vibe=/lagoon/.test(wf)?'lagoon':/gulf[- ]?front|beach[- ]?front/.test(wf)?'beach':/\bbay[- ]?front\b/.test(wf)?'bay':'unknown';
 if(vibe==='unknown'&&Number(row.LotSizeAcres)>=.25)vibe='space';
 const num=v=>v!==null&&v!==''&&v!==undefined&&Number.isFinite(Number(v))?Number(v):null;
 const lat=held?null:num(row.Latitude),lon=held?null:num(row.Longitude);
 const pin=lat!==null&&lon!==null&&lat>=30.1&&lat<=31.25&&lon>=-88.3&&lon<=-87.25;
 let p={n:held?city:(row.UnparsedAddress||city),town:city,area:area.id,type,vibe,price:num(row.ListPrice),beds:num(row.BedroomsTotal),baths:num(row.BathroomsTotalInteger)||num(row.BathroomsTotalDecimal),garage:num(row.GarageSpaces),lot:num(row.LotSizeAcres),hoa:row.AssociationYN===true?'yes':row.AssociationYN===false?'no':'unknown',key:String(row.ListingKey),office:String(row.ListOfficeName||'Listing brokerage shown on BamaCoast'),lat:pin?lat:null,lon:pin?lon:null};
 return p;
}
return {pickCriteria,evaluate,match,fromListing};
});
