'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync('public/index.html','utf8');
function slice(a,b){const i=html.indexOf(a),j=html.indexOf(b,i+1);assert(i>=0&&j>i);return html.slice(i,j);}
const host={innerHTML:''},overlay={classList:{add(){},remove(){}}};
let confirmed=false,prompts=0;
const ctx={document:{getElementById:id=>id==='cq-body'?host:overlay},escapeHtml:s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'),confirm:()=>{prompts++;return confirmed;},cqLocalHour:()=>12,DASH_LEADS:[],cqList:[],cqIdx:0,cqSkipped:{}};
vm.createContext(ctx);
vm.runInContext(slice('function quizRepresentation(lead)','function callbackPhoneValid')+slice('function crmPhoneDecision(l)','function crmProfileSearchName')+slice('function cqCallable(l)','/* Pressing Call records'),ctx);
const phone='2515550123';
const base={id:'synthetic',name:'Synthetic',phone,email:'buyer@example.invalid',source:'coast-compass',callbackRequest:{choice:'yes'},coastCompass:{representation:'not-working',callbackConsent:{phone,registryChecked:false}}};
const clone=x=>structuredClone(x);
function contact(l){return ctx.crmContactButtons(l);}
async function queue(l){ctx.DASH_LEADS=[l];await ctx.cqOpen();return host.innerHTML;}
function noDial(s){assert.doesNotMatch(s,/href="tel:/);}
(async()=>{
 for(const view of [contact(base),await queue(base)]){
  noDial(view);assert.match(view,/DNC check pending/);assert.match(view,/Copy number for DNC check/);assert.match(view,/telemarketing\.donotcall\.gov/);
 }
 assert.doesNotMatch(host.innerHTML,/Reached them/);
 for(const l of [
  {...base,source:'dotloop',coastCompass:{criteria:{}}},
  {...base,coastCompass:{callbackConsent:null}},
  {...base,phone:'2515550133'},
  {...base,callbackRequest:{choice:'no'}},
  {...base,phone:''},
  {...base,phone:'abc2515550123'},
  ...['doNotCall','dnc','phoneOptOut','doNotContact','unsubscribed'].map(k=>({...base,[k]:true})),
  {...base,relationship:{mergeInto:'different'}},
  {...base,quiz:{representation:'working'}},
  {...base,coastCompass:{...base.coastCompass,representation:'unsure'}}
 ]){
  noDial(contact(l));noDial(await queue(l));
 }
 const allowed=clone(base);allowed.coastCompass.callbackConsent.registryChecked=true;
 for(const view of [contact(allowed),await queue(allowed)]){
  assert.match(view,/href="tel:2515550123"/);assert.match(view,/crmPhoneReview/);assert.doesNotMatch(view,/DNC check pending/);
 }
 for(const l of [{...allowed,doNotCall:true},{...allowed,callbackRequest:{choice:'no'}},{...allowed,phone:'2515550199'}]){
  noDial(contact(l));noDial(await queue(l));
 }
 const legacy={id:'legacy',phone,name:'Synthetic imported',consentAt:'2026-12-20T00:00:00Z'};
 for(const view of [contact(legacy),await queue(legacy)]){
  assert.match(view,/href="tel:2515550123"/);assert.match(view,/Manual review required/);assert.match(view,/crmPhoneReview/);assert.doesNotMatch(view,/fine to dial|power dialer/i);
 }
 noDial(contact({...legacy,callbackRequest:{choice:'no'}}));noDial(await queue({...legacy,callbackRequest:{choice:'no'}}));
 ctx.cqLocalHour=()=>23;noDial(await queue(allowed));assert.match(host.innerHTML,/Calling hours/);
 assert.equal(ctx.crmPhoneReview(),false);confirmed=true;assert.equal(ctx.crmPhoneReview(),true);assert.equal(prompts,2);
 assert.match(html,/function cqConsent\(l\)\{\s*const decision=crmPhoneDecision\(l\)/);
 console.log('PASS shared CRM contact and Call list: pending Compass checks, returning contacts without callback, mismatched number, opt-outs, representation, reviewed number, manual-only legacy review and hours. Synthetic only.');
})().catch(e=>{console.error(e);process.exitCode=1;});
