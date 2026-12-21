'use strict';
const norm=v=>String(v||'').trim().toLowerCase();
const phone=v=>String(v||'').replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
const isEmail=v=>/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(norm(v));
const stage=v=>norm(v).replace(/[ _-]/g,'');
function sameDeal(l,d){return isEmail(l.email)&&[d.clientEmail,d.clientEmail2].some(e=>norm(e)===norm(l.email));}
function suggestion(l,deals=[]){
 const matched=deals.filter(d=>sameDeal(l,d)),closed=matched.filter(d=>['closed','sold','completed'].includes(stage(d.stage))),active=matched.some(d=>['pending','undercontract','active','listed'].includes(stage(d.stage)));
 const buy=closed.some(d=>['buy','buyer'].includes(norm(d.side))),sell=closed.some(d=>['sell','seller','listing','list'].includes(norm(d.side)));
 if(active)return {type:'active-client',confidence:'strong',reason:'Exact email matches an active transaction.'};
 if(buy||sell)return {type:buy&&sell?'past-buyer-seller':buy?'past-buyer':'past-seller',confidence:'strong',reason:'Exact email matches a closed transaction with a recorded side.'};
 const note=String(l.notes||'').slice(0,30000);
 // Only explicit relationship statements, not words such as "buyer" in a message or source.
 const patterns=[['past-buyer-seller',/^(?:client type|relationship):\s*(?:past buyer and seller|past buyer\/seller)\s*$/im],['past-buyer',/^(?:client type|relationship):\s*(?:past buyer|previous buyer)\s*$/im],['past-seller',/^(?:client type|relationship):\s*(?:past seller|previous seller)\s*$/im],['future-seller',/^(?:client type|relationship|intent):\s*(?:future seller|plans to sell)\s*$/im],['future-buyer',/^(?:client type|relationship|intent):\s*(?:future buyer|plans to buy)\s*$/im],['referral-partner',/^(?:client type|relationship):\s*referral partner\s*$/im]];
 const found=patterns.filter(([,re])=>re.test(note)).map(([t])=>t);
 if(found.length===1)return {type:found[0],confidence:'review',reason:'Explicit relationship or intent label in CRM notes; confirm context.'};
 if(found.length>1)return {type:'',confidence:'review',reason:'Conflicting relationship labels in notes; review manually.'};
 return {type:'',confidence:'unknown',reason:'No reliable evidence; imported source or name alone does not identify a former client.'};
}
function suppressed(l){return !!(l.doNotContact||l.unsubscribed||l.newsletterOnly||l.relationship?.mergeInto||['lost','dead','archived'].includes(norm(l.stage)));}
function priority(l,hint,now=Date.now()){
 if(suppressed(l))return {score:0,reason:'Suppressed or consolidated; no outreach.'};
 const due=Date.parse(l.relationship?.reviewFollowup?.due||'');if(Number.isFinite(due)&&due>now)return {score:0,reason:'Follow-up scheduled for later.'};
 if(Number.isFinite(due)&&due<=now)return {score:100,reason:'Scheduled follow-up is due.'};
 const t=l.relationship?.type||hint.type;
 const scores={'active-client':90,'future-seller':80,'future-buyer':75,'past-buyer-seller':65,'past-seller':60,'past-buyer':60,'referral-partner':55};
 if(scores[t])return {score:scores[t],reason:l.relationship?.type?'Confirmed relationship; review personal follow-up.':hint.reason};
 if(['new','new lead','hot','contacted'].includes(norm(l.stage)))return {score:30,reason:'Pipeline contact; verify context and permission before outreach.'};
 return {score:10,reason:'Review contact context.'};
}
function draft(l,hint,agent){
 if(suppressed(l))return '';
 const first=String(l.name||'').trim().split(/\s+/)[0].slice(0,60),hello=first?'Hi '+first+',':'Hello,',t=l.relationship?.type||'';
 // Suggestions do not establish facts for outbound drafts until broker accepts classification.
 const copy={'past-buyer':'I hope things are going well. If a homeownership question or local market update would be useful, I would be glad to help. If you know someone looking for real estate guidance, I would appreciate an introduction only if they welcome it.','past-seller':'I hope things have been going well since your sale. If I can help with a future move or a real estate question, please let me know.','past-buyer-seller':'I hope things are going well. If you ever need help with your home, a future move or a real estate question, I am glad to help.','future-seller':'If selling is still on your horizon, I would be happy to talk through timing and a personalized market review. No pressure.','future-buyer':'If you are still exploring a move, I would be happy to help narrow down your options and answer questions.','active-client':'I wanted to check in and see whether you have any questions about our next steps.','referral-partner':'I hope things are going well. If someone asks you for real estate help, I would be grateful for an introduction if they welcome it.'};
 return hello+'\n\n'+(copy[t]||'I wanted to check in and see whether real estate guidance is still something you would find helpful. If not, no worries at all.')+'\n\n'+String(agent||'Your real estate agent').slice(0,120)+'\nAvani & Co Real Estate | Southern Sands\n251-229-3216';
}
function mergePlan(source,target,all){
 if(!source||!target||source.id===target.id)return {error:'Select two different contacts.'};
 if(source.relationship?.mergeInto||target.relationship?.mergeInto)return {error:'A contact is already linked.'};
 if(String(source.assignedAgentId||'')!==String(target.assignedAgentId||''))return {error:'Different record ownership; resolve assignment first.'};
 const email=isEmail(source.email)&&norm(source.email)===norm(target.email),p=phone(source.phone),support=norm(source.name)&&norm(source.name)===norm(target.name)&&p.length>=10&&p===phone(target.phone);
 if(!email&&!support)return {error:'A name alone is not enough; exact email or matching name and phone required.'};
 if(String(target.id)>=String(source.id))return {error:'Keep the stable primary record shown in the review.'};
 if(all.some(l=>l.relationship?.mergeInto===source.id))return {error:'This contact is already a primary for another duplicate.'};
 if([source,target].some(l=>l.drip?.campaignId&&!l.drip.stopped))return {error:'Pause existing campaigns before consolidating.'};
 return {ok:true};
}
function consolidated(source,target,actor,now=new Date().toISOString()){
 return {...source,doNotContact:true,relationship:{...source.relationship,mergeInto:target.id,mergedAt:now,mergedBy:String(actor),previousDoNotContact:!!source.doNotContact},...(source.drip?{drip:{...source.drip,stopped:true}}:{})};
}
module.exports={suggestion,priority,draft,mergePlan,consolidated,suppressed};
