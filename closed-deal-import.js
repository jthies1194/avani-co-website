'use strict';
const crypto = require('node:crypto');
const esc = s => String(s).replace(/'/g, "''");
const clean = s => String(s ?? '').trim().replace(/\s+/g, ' ');
const fold = s => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const suffix = {street:'st',road:'rd',lane:'ln',drive:'dr',avenue:'ave',boulevard:'blvd',circle:'cir',court:'ct',highway:'hwy',parkway:'pkwy',place:'pl',terrace:'ter',north:'n',south:'s',east:'e',west:'w'};
function addrParts(value) {
  const street = clean(String(value ?? '').split(',')[0]);
  const unitMatch = street.match(/\s*(?:#|\b(?:unit|apt|suite|ste)\.?\s*)\s*([a-z0-9-]+)$/i);
  const base = unitMatch ? street.slice(0, unitMatch.index).trim() : street;
  const words = fold(base).split(' ').map(w=>suffix[w]||w);
  return { base, words, unit: unitMatch ? fold(unitMatch[1]) : '' };
}
function addressLocation(value){
 const parts=String(value||'').split(',').slice(1).map(clean).filter(Boolean);
 if(!parts.length)return {};
 const location=parts.join(' '),zip=location.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1]||'';
 const rest=location.replace(/\s*\d{5}(?:-\d{4})?\s*$/,'').trim();
 const stateMatch=rest.match(/(?:^|\s)(AL|FL|MS|GA|Alabama|Florida|Mississippi|Georgia)$/i);
 const states={alabama:'al',florida:'fl',mississippi:'ms',georgia:'ga'};
 const city=fold(stateMatch?rest.slice(0,stateMatch.index):rest);
 const st=fold(stateMatch?.[1]);return {city,zip,state:states[st]||st};
}
function addressLocationMatches(row,parsed){
 if(!parsed.location)return true;
 const l=addressLocation(row.UnparsedAddress);
 const city=fold(row.City)||l.city||'',zip=(String(row.PostalCode||'').match(/^\d{5}/)||[])[0]||l.zip||'';
 const st=fold(row.StateOrProvince)||l.state||'',state=({alabama:'al',florida:'fl',mississippi:'ms',georgia:'ga'})[st]||st;
 return !(parsed.location.city&&city&&parsed.location.city!==city||parsed.location.zip&&zip&&parsed.location.zip!==zip||parsed.location.state&&state&&parsed.location.state!==state);
}
function queryFilter(q) {
  const input=clean(q);
  // Baldwin ListingId is a string, even when the displayed MLS number is all digits.
  // Require exact equality; never treat the public MLS number as a ListingKey.
  const id=input.match(/^(?:MLS(?:\s*(?:number|no\.?))?\s*[:#-]?\s*|#\s*)?(\d{1,18})$/i);
  if(id)return {mode:'mls',listingId:id[1],filter:"StandardStatus eq 'Closed' and ListingId eq '"+esc(id[1])+"'"};
  const a = addrParts(q);
  if (String(q || '').length > 200 || a.words.length < 2 || !/^\d+[a-z]?$/.test(a.words[0]) || !/[a-z]/.test(a.words[1])) return null;
  // Exact number and first street token, allowing suffix abbreviation variants.
  const prefix = a.base.split(/\s+/).slice(0,2).join(' ');
  const variants=[...new Set([prefix,prefix.toLowerCase(),prefix.toUpperCase(),prefix.toLowerCase().replace(/\b[a-z]/g,c=>c.toUpperCase())])];
  return { mode:'address', ...a, location:addressLocation(q), filter: "StandardStatus eq 'Closed' and ("+variants.map(v=>"contains(UnparsedAddress,'"+esc(v)+"')").join(' or ')+")" };
}
function closeDate(v) {
  const s = String(v || '').slice(0,10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const dt = new Date(s+'T00:00:00Z');
  return Number.isFinite(+dt) && dt.toISOString().slice(0,10)===s ? s : '';
}
function candidate(row) {
  if (!row || row.StandardStatus !== 'Closed' || row.IDXParticipationYN === false || row.InternetEntireListingDisplayYN === false || row.InternetAddressDisplayYN === false || row._addressWithheld) return null;
  const price=Number(row.ClosePrice), date=closeDate(row.CloseDate), key=clean(row.ListingKey), source=clean(row._src);
  let address=clean(row.UnparsedAddress);
  if (!address) address=clean([row.StreetNumber,row.StreetDirPrefix,row.StreetName,row.StreetSuffix,row.StreetDirSuffix].filter(Boolean).join(' '));
  const inlineUnit=addrParts(address).unit, feedUnit=fold(row.UnitNumber);
  if(inlineUnit && feedUnit && inlineUnit!==feedUnit)return null;
  const unit=clean(row.UnitNumber) || inlineUnit;
  if (unit && !addrParts(address).unit) {
    const parts=address.split(','); parts[0]+=' #'+unit; address=parts.join(',');
  }
  if (!key || !source || !address || !(price>0 && Number.isFinite(price)) || !date) return null;
  if (row.City && !fold(address).includes(fold(row.City))) address += ', '+clean(row.City)+', '+clean(row.StateOrProvince)+' '+clean(row.PostalCode);
  return { key, source, sourceLabel:clean(row._srcLabel)||source, listingId:clean(row.ListingId)||key, address:clean(address), unit:fold(unit), price, closeDate:date };
}
function matchingCandidates(rows, parsed) {
  const seen=new Set();
  return (rows||[]).filter(row=>parsed.mode==='mls'?clean(row.ListingId)===parsed.listingId:addressLocationMatches(row,parsed)).map(candidate).filter(Boolean).filter(c=>{
    if(parsed.mode!=='mls'){
      const a=addrParts(c.address);
      if (parsed.words.some((v,i)=>a.words[i]!==v) || (parsed.unit && c.unit!==parsed.unit)) return false;
    }
    const id=c.source+'|'+c.key;
    if(seen.has(id))return false; seen.add(id);return true;
  }).sort((a,b)=>b.closeDate.localeCompare(a.closeDate));
}
function sameAddress(a,b) {
  const x=addrParts(a), y=addrParts(b);
  if (x.words.join(' ')!==y.words.join(' ') || x.unit!==y.unit) return false;
  // Do not merge similarly named streets in separate cities when both cities are present.
  const city=s=>fold(String(s||'').split(',')[1]||'');
  return !(city(a)&&city(b)&&city(a)!==city(b));
}
function duplicates(deals,d) {
  return deals.some(x=>x.agentId===d.agentId &&
    (!x.side||!d.side||x.side==='both'||d.side==='both'||x.side===d.side) &&
    ((x.mlsSource && d.mlsSource && x.mlsSource.source===d.mlsSource.source && x.mlsSource.key===d.mlsSource.key) ||
    (sameAddress(x.address,d.address) && closeDate(x.closeDate)===d.closeDate)));
}
const textFields=['referralTo','referralDate','referralPaymentYear','side','coAgent','coBrokerage','loanOfficer','lender','titleCompany','financing','referralType','referralDirection','referralEin','referralNotes','notes'];
const numberFields=['referralAmount','listSideAmount','buySideAmount','referralPct'];
function makeDeal(input, src, agent, requestedId) {
  if(requestedId!=null&&!/^deal_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestedId))throw Error('Invalid closing save reference.');
  const address=clean(input.address), price=Number(input.price), date=closeDate(input.closeDate), gci=Number(input.gci);
  if (!sameAddress(address,src.address)) throw Error('Address differs from the selected closing. Search/select again or use manual entry.');
  if (!(price>0 && Number.isFinite(price)) || !date || !/^[0-9]+(?:\.[0-9]+)?$/.test(String(input.gci)) || !Number.isFinite(gci) || gci<0) throw Error('Enter the sale price, closing date and actual gross commission.');
  if (!['buy','list','both'].includes(input.side)) throw Error('Choose your transaction side.');
  const d={id:requestedId||'deal_'+crypto.randomUUID(),address,price,closeDate:date,gci,commission:gci,agentId:agent.id,agentName:agent.name,source:'broker',mlsSource:src,referralW9:input.referralW9===true};
  for (const k of textFields)d[k]=String(input[k]??'').trim().slice(0,2000);
  if(d.referralPaymentYear&&(!/^\d{4}$/.test(d.referralPaymentYear)||Number(d.referralPaymentYear)<1900||Number(d.referralPaymentYear)>new Date().getFullYear()||d.referralDate&&(!closeDate(d.referralDate)||closeDate(d.referralDate).slice(0,4)!==d.referralPaymentYear)))throw Error('Enter a valid referral payment year matching the date if supplied.');
  for (const k of numberFields) {const v=input[k];if(v===''||v==null){d[k]='';continue;}const n=Number(v);if(!Number.isFinite(n)||n<0)throw Error('Enter valid nonnegative amounts.');d[k]=n;}
  return d;
}
async function appendVerifiedDeal({read,insert,compareAndSwap,deal}) {
  for(let attempt=0;attempt<3;attempt++){
    const years=await read('settings:closedYears');
    if(years!==null && !Array.isArray(years))throw Error('Closed-year records are unavailable.');
    if((years||[]).some(y=>Number(y.year)===Number(deal.closeDate.slice(0,4))))return {status:409,error:'That year is closed. Reopen it before adding a deal.'};
    const list=await read('settings:closedDeals');
    if(list!==null&&!Array.isArray(list))throw Error('Ledger is unavailable.');
    if((list||[]).some(x=>x.id===deal.id))return {status:409,error:'This save reference is already in the ledger. Verify the saved closing.'};
    if(duplicates(list||[],deal))return {status:409,error:'This closing and transaction side are already in this agent’s ledger.'};
    const next=[...(list||[]),deal];
    if(list===null?await insert('settings:closedDeals',next):await compareAndSwap('settings:closedDeals',list,next))return {status:200,ok:true};
  }
  return {status:409,error:'The ledger changed while saving. Please try again.'};
}
module.exports={queryFilter,candidate,matchingCandidates,makeDeal,duplicates,appendVerifiedDeal,esc};
