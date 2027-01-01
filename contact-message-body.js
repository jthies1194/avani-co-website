'use strict';
// Readable evidence of the message that actually went to the provider.
// No active email HTML, tracking pixels, attachment bytes, account-access
// secrets or private management links are retained or sent to the browser.
const ALLOWED=new Set(['listing-alert','manual-listings','follow-up','broadcast','welcome','market-letter','newsletter','open-house-feedback','transaction-update','review-request','account-welcome','document-email']);
const PRIVATE_LINK='[private or external link omitted]',PRIVATE_DETAIL='[sensitive detail omitted]';
const MAX_TEXT=36000,MAX_HTML=240000;
const eligible=kind=>ALLOWED.has(kind);
const normMail=x=>String(x||'').trim().toLowerCase();
const privateField=/\b(?:password|passcode|verification code|security code|one[- ]time (?:code|password)|reset token|api key|access token|secret(?: key| token)?|social security|ssn|taxpayer (?:id|identification)|tin|routing number|bank account(?: number)?|account number|credit card number)\b\s*(?:(?:is|code is|number is)\s+|[:=]\s*)\S/i;
function publicLink(raw){
 try{
  const u=new URL(raw);
  if(u.protocol!=='https:'||!['bamacoast.com','www.bamacoast.com'].includes(u.hostname)||u.username||u.password||u.port||u.hash)return '';
  const key=/^[a-zA-Z0-9_-]{1,80}$/;
  const slug=/^[a-z0-9-]{1,80}$/;
  if(u.pathname==='/'&&u.searchParams.has('listing')){
   if(!key.test(u.searchParams.get('listing'))||[...u.searchParams.keys()].some(k=>!['listing','agent'].includes(k))||u.searchParams.getAll('listing').length!==1||u.searchParams.getAll('agent').length>1||u.searchParams.has('agent')&&!slug.test(u.searchParams.get('agent')))return '';
   return u.href;
  }
  if(u.pathname==='/'&&!u.search)return u.href;
  if(/^\/listing\/[a-zA-Z0-9_-]{1,80}$/.test(u.pathname)&&[...u.searchParams.keys()].every(k=>k==='agent')&&u.searchParams.getAll('agent').length<=1&&(!u.searchParams.has('agent')||slug.test(u.searchParams.get('agent'))))return u.href;
  if(/^\/(?:discover|homes|insights)(?:\/[a-z0-9-]{1,100})?\/?$/.test(u.pathname)&&!u.search)return u.href;
  return '';
 }catch{return '';}
}
function redact(raw,links){
 let s=String(raw||'').replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'');
 // Exact public property and guide URLs only. Even otherwise normal-looking
 // external, confirmation, sign-in and signed links may grant authority.
 s=s.replace(/https?:\/\/[^\s<>"']+|www\.[^\s<>"']+/gi,raw=>{
  const match=raw.match(/[.,;!?)\]]+$/),trail=match?match[0]:'',url=trail?raw.slice(0,-trail.length):raw;
  const safe=publicLink(url);if(safe){links.add(safe);return safe+trail;}return PRIVATE_LINK+trail;
 });
 // Relative private link or token may occur in a manually edited campaign.
 s=s.replace(/(?:bamacoast\.com)?\/(?:api\/)?(?:unsub|reset|claim|feed|track|creset|verify|confirm|clientReset|docs?|tracker)(?:[/?=][^\s<>"']*)/gi,PRIVATE_LINK);
 s=s.replace(/(?:bamacoast\.com)?\/\?(?:[^\s<>"']*&)?(?:feed|token|reset|creset|ohf|claim|confirm|verify|unsub|key|code|signature)=[^\s<>"']+/gi,PRIVATE_LINK);
 s=s.split('\n').map(line=>privateField.test(line)?PRIVATE_DETAIL:line.replace(/\b\d{3}-\d{2}-\d{4}\b|\b(?:re_[A-Za-z0-9_-]{15,}|eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{10,})\b/g,PRIVATE_DETAIL)).join('\n');
 return s;
}
function htmlAsText(html,parse){
 const doc=(parse||require('htmlparser2').parseDocument)(html,{decodeEntities:true});
 const chunks=[],blocks=new Set(['p','div','section','article','table','tr','h1','h2','h3','h4','h5','h6','li','blockquote','ul','ol','td','th']),skip=new Set(['head','script','style','svg','iframe','object','embed','noscript','template','img','input','form','button']);
 function visit(n){
  if(!n)return;if(n.type==='text'){chunks.push(String(n.data||'').replace(/\s+/g,' '));return;}
  const tag=String(n.name||'').toLowerCase();if(skip.has(tag)||n.attribs?.hidden!==undefined||/display\s*:\s*none|visibility\s*:\s*hidden/i.test(n.attribs?.style||''))return;
  if(tag==='br'){chunks.push('\n');return;}
  if(blocks.has(tag))chunks.push('\n');
  for(const c of n.children||[])visit(c);
  if(tag==='a'&&n.attribs?.href)chunks.push(' ('+(publicLink(n.attribs.href)||PRIVATE_LINK)+')\n');
  if(blocks.has(tag))chunks.push('\n');
 }
 visit(doc);return chunks.join('').replace(/[ \t]+\n/g,'\n').replace(/\n[ \t]+/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
function snapshot(kind,message,parse){
 if(!eligible(kind)||!message)return null;
 const links=new Set();let text='',format='text',truncated=false;
 if(typeof message.text==='string'&&message.text.trim()){
  truncated=message.text.length>MAX_TEXT;text=redact(message.text.slice(0,MAX_TEXT),links);
 }else if(typeof message.html==='string'&&message.html.trim()){
  if(message.html.length>MAX_HTML)return null;
  try{format='html-text';const extracted=htmlAsText(message.html,parse);truncated=extracted.length>MAX_TEXT;text=redact(extracted.slice(0,MAX_TEXT),links);}catch{return null;}
 }
 if(!text.trim())return null;
 return {version:1,format,text,links:[...links].slice(0,40),truncated,privacyRedacted:text.includes(PRIVATE_LINK)||text.includes(PRIVATE_DETAIL)};
}
// Revalidate a stored projection before returning; it is not active HTML.
function verifySnapshot(v){
 if(!v||v.version!==1||!['text','html-text'].includes(v.format)||typeof v.text!=='string'||v.text.length>MAX_TEXT+2048)return null;
 const links=new Set(),text=redact(v.text,links);if(!text.trim())return null;
 return {format:v.format,text,links:[...links].slice(0,40),truncated:v.truncated===true||text.length>MAX_TEXT,privacyRedacted:v.privacyRedacted===true||text.includes(PRIVATE_LINK)||text.includes(PRIVATE_DETAIL)};
}
function providerMatch(r,event,recipient){
 // Never retrieve an unrelated message just because an ID is supplied.
 return !!r&&r.object==='email'&&String(r.id||'').toLowerCase()===String(event.providerEmailId||'').toLowerCase()&&Array.isArray(r.to)&&r.to.length===1&&normMail(r.to[0])===normMail(recipient)&&(!r.cc||Array.isArray(r.cc)&&!r.cc.length)&&(!r.bcc||Array.isArray(r.bcc)&&!r.bcc.length);
}
async function retrieve(event,recipient,{key,fetcher=fetch,parse}={}){
 if(!eligible(event?.kind)||event.state!=='accepted'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(event.providerEmailId||'')||!key)return {state:'unavailable'};
 try{
  const res=await fetcher('https://api.resend.com/emails/'+encodeURIComponent(event.providerEmailId),{method:'GET',redirect:'error',headers:{Authorization:'Bearer '+key},signal:typeof AbortSignal!=='undefined'&&AbortSignal.timeout?AbortSignal.timeout(7000):undefined});
  if(res.status===401||res.status===403)return {state:'provider-restricted'};
  if(res.status===404)return {state:'not-retained'};
  if(!res.ok)return {state:'unavailable'};
  const r=await res.json();
  if(!providerMatch(r,event,recipient))return {state:'unverified'};
  const body=snapshot(event.kind,r,parse);
  return body?{state:'ready',source:'provider',body:verifySnapshot(body)}:{state:'not-retained'};
 }catch{return {state:'unavailable'};}
}
module.exports={eligible,publicLink,redact,snapshot,verifySnapshot,providerMatch,retrieve};
