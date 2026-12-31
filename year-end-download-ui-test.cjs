'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const js=fs.readFileSync('public/year-end-package.js','utf8');
(async()=>{
 const blob=new Blob(['%PDF-1.7\nSynthetic fixture\n%%EOF']);
 const manifest={ok:true,year:2026,version:'v1',docCount:1,receiptCount:1,docs:[],reportInputs:{deals:[{id:'s'}],agents:[{id:'a',name:'Demo'}],plans:{},planHistory:{},expenses:[],closedYears:[]}};
 const calls=[],toasts=[],downloads=[],reports=[],revoked=[],confirms=[];let corrupt=false,authorized=true,approve=true,sendFail=false;
 const body={style:{overflow:'auto'},append(){}};
 const ctx={document:{body,getElementById:()=>null,createElement:tag=>tag==='a'?{click(){downloads.push(this.download)},remove(){}}:{style:{},setAttribute(){},querySelector:()=>({textContent:''}),remove(){}}},window:{__captureReport:null},isOwner:()=>authorized,brokerIdentity:null,currentAgent:{id:'broker'},crmSection:'sec-commissions',taxCpaEmail:'stale-agent@example.invalid',cdData:{deals:[{id:'original'}],agents:[]},cdYear:2025,cdTab:'agent:original',exData:[{id:'original-expense'}],exYear:2025,exTab:'agent:original',CLOSED_YEARS:[],Blob,DataView,AbortController,Number,Date,Set,console,escapeHtml:x=>String(x),taxCalendarYear:()=>null,referralRecordedYear:()=>null,showToast:x=>toasts.push(x),URL:{createObjectURL:()=> 'blob:test',revokeObjectURL:u=>revoked.push(u)},setTimeout:f=>f(),storeGet:async k=>{assert.equal(k,'settings:cpaEmail');return 'actual-cpa@example.invalid';},confirm:msg=>{confirms.push(msg);return approve;},prompt:()=>{throw Error('Saved CPA exists');},
 fetch:async(url,opts)=>{calls.push({url,opts});if(url.includes('/manifest?year=2026'))return {ok:true,json:async()=>manifest};assert.equal(url,'/api/crm/year-end-package/pdf');const b=JSON.parse(opts.body);assert.equal(b.year,2026);assert.equal(b.version,'v1');assert.deepEqual(b.reports.map(x=>x.kind),['yearend','1099','commissions','expenses']);
 if(b.mode==='email'){assert.equal(b.to,'actual-cpa@example.invalid');assert.equal(b.confirmRecipient,b.to);return sendFail?{ok:false,json:async()=>({error:'Email acceptance could not be confirmed. Check before retrying.'})}:{ok:true,json:async()=>({ok:true,status:'accepted'})};}
 assert.equal(b.mode,'download');assert.equal(b.to,undefined);
 return {ok:true,headers:{get:k=>k==='X-Package-Page-Count'?'10':'2'},blob:async()=>corrupt?new Blob(['bad']):blob};},
 buildTaxDoc:async(kind,y)=>{assert.equal(y,2026);assert.equal(ctx.cdYear,2026);assert.equal(ctx.cdTab,'all');assert.equal(ctx.exYear,2026);assert.equal(ctx.exTab,'all');assert.equal(ctx.cdData.deals[0].id,'s');reports.push(kind);return {b64:'synthetic'};}
 };
 vm.createContext(ctx);vm.runInContext(js,ctx);
 await Promise.all([ctx.downloadCompleteYearEndPackage(2026),ctx.downloadCompleteYearEndPackage(2026)]);
 assert.equal(calls.length,2);assert.equal(downloads.length,1);assert.equal(downloads[0],'BamaCoast-year-end-2026.pdf');assert.equal(ctx.cdYear,2025);assert.equal(ctx.cdData.deals[0].id,'original');assert.equal(ctx.exData[0].id,'original-expense');assert.equal(body.style.overflow,'auto');
 corrupt=true;await ctx.downloadCompleteYearEndPackage(2026);assert.equal(downloads.length,1);assert.match(toasts.at(-1),/incomplete/);
 approve=false;await ctx.downloadCompleteYearEndPackage(2026,'email');assert.equal(calls.length,4);assert.match(confirms.at(-1),/actual-cpa@example.invalid/);assert.doesNotMatch(confirms.at(-1),/stale-agent/);
 approve=true;await ctx.downloadCompleteYearEndPackage(2026,'email');assert.equal(calls.length,6);assert.equal(downloads.length,1);assert.match(toasts.at(-1),/accepted/);
 sendFail=true;await ctx.downloadCompleteYearEndPackage(2026,'email');assert.equal(calls.length,8);assert.match(toasts.at(-1),/Check before retrying/i);assert.equal(downloads.length,1);
 authorized=false;await ctx.downloadCompleteYearEndPackage(2026);assert.equal(calls.length,8);assert.equal(revoked.length,1);
 assert.ok(!sourceHasZipButton(ctx.yearEndDownloadControls('year')));function sourceHasZipButton(markup){assert.match(markup,/Download year-end PDF/);assert.match(markup,/Email complete PDF to CPA/);return /ZIP/.test(markup);}
 console.log('PASS chosen-year PDF and direct saved-CPA confirmation, no stale agent recipient, incomplete file refusal, duplicate-click guard, broker-only scope, canceled recipient and uncertain send, original UI restored.');
})().catch(e=>{console.error(e);process.exitCode=1});
