'use strict';
const C=require('./contact-communications'),S=require('./search-recommendations');
const mail=v=>String(v||'').trim().toLowerCase();
function build(leads,ledger,searches,now=Date.now()){
 const byId=new Map(leads.filter(l=>l?.id&&!l.relationship?.mergeInto&&mail(l.email)).map(l=>[String(l.id),l])),out=new Map();
 const stamp=(l,kind,at)=>{const n=Date.parse(at),created=Date.parse(l.createdAt);if(!Number.isFinite(n)||n>now+60000||!Number.isFinite(created)||n<created)return;const prior=out.get(String(l.id));if(!prior||Date.parse(prior.at)<n)out.set(String(l.id),{id:String(l.id),kind,at:new Date(n).toISOString()});};
 // Only exact, provider-accepted, lead-linked messages. Generic account welcomes,
 // newsletters and broadcast messages do not clear a personal new-contact alert.
 const relevant=new Set(['manual-listings','listing-alert','welcome','market-letter','document-email','follow-up']);
 for(const row of ledger||[]){const r=row.value||row,l=byId.get(String(r?.leadId||''));if(l&&relevant.has(r.kind)&&r.state==='accepted'&&C.providerId(r.providerEmailId)&&r.recipientHash===C.keyOf(l.email))stamp(l,'email-accepted',r.at);}
 for(const row of searches||[]){const r=row.value||row,l=byId.get(String(r?.leadId||''));if(!l||mail(r.email)!==mail(l.email)||!['instant','daily','weekly'].includes(r.pace)||!S.hasConsent(r,now)||!r.criteriaEditedBy)continue;stamp(l,'alert-configured',r.criteriaEditedAt);}
 return [...out.values()];
}
module.exports={build};
