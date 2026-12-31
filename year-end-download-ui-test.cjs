'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {ZipWriter}=require('./year-end-package');
const js=fs.readFileSync('public/year-end-package.js','utf8');
(async()=>{
 const parts=[],zip=new ZipWriter(async b=>parts.push(b));for(let i=0;i<11;i++)await zip.add('test-'+i+'.txt',Buffer.from('fixture'));await zip.finish();
 const blob=new Blob(parts),manifest={ok:true,year:2026,version:'v1',docCount:1,receiptCount:1,docs:[],reportInputs:{deals:[{id:'s'}],agents:[{id:'a',name:'Demo'}],plans:{},planHistory:{},expenses:[],closedYears:[]}};
 const calls=[],toasts=[],downloads=[],reports=[],revoked=[];let corrupt=false,authorized=true;
 const body={style:{overflow:'auto'},append(){}};
 const ctx={document:{body,createElement:tag=>tag==='a'?{click(){downloads.push(this.download)},remove(){}}:{style:{},setAttribute(){},querySelector:()=>({textContent:''}),remove(){}}},window:{__captureReport:null},isOwner:()=>authorized,brokerIdentity:null,currentAgent:{id:'broker'},cdData:{deals:[{id:'original'}],agents:[]},cdYear:2025,cdTab:'agent:original',exData:[{id:'original-expense'}],exYear:2025,exTab:'agent:original',CLOSED_YEARS:[],Blob,DataView,AbortController,Number,Date,Set,console,escapeHtml:x=>String(x),taxCalendarYear:()=>null,referralRecordedYear:()=>null,showToast:x=>toasts.push(x),URL:{createObjectURL:()=> 'blob:test',revokeObjectURL:u=>revoked.push(u)},setTimeout:f=>f(),
 fetch:async(url,opts)=>{calls.push({url,opts});if(url.includes('/manifest?year=2026'))return {ok:true,json:async()=>manifest};assert.equal(url,'/api/crm/year-end-package');const b=JSON.parse(opts.body);assert.equal(b.year,2026);assert.equal(b.version,'v1');assert.deepEqual(b.reports.map(x=>x.kind),['yearend','1099','commissions','expenses']);return {ok:true,headers:{get:()=> '11'},blob:async()=>corrupt?new Blob(['bad']):blob};},
 buildTaxDoc:async(kind,y)=>{assert.equal(y,2026);assert.equal(ctx.cdYear,2026);assert.equal(ctx.cdTab,'all');assert.equal(ctx.exYear,2026);assert.equal(ctx.exTab,'all');assert.equal(ctx.cdData.deals[0].id,'s');reports.push(kind);return {b64:'synthetic'};}
 };
 vm.createContext(ctx);vm.runInContext(js,ctx);
 await Promise.all([ctx.downloadCompleteYearEndPackage(2026),ctx.downloadCompleteYearEndPackage(2026)]);
 assert.equal(calls.length,2);assert.equal(downloads.length,1);assert.equal(downloads[0],'BamaCoast-year-end-2026.zip');assert.equal(ctx.cdYear,2025);assert.equal(ctx.cdData.deals[0].id,'original');assert.equal(ctx.exData[0].id,'original-expense');assert.equal(body.style.overflow,'auto');
 corrupt=true;await ctx.downloadCompleteYearEndPackage(2026);assert.equal(downloads.length,1);assert.match(toasts.at(-1),/incomplete/);
 authorized=false;await ctx.downloadCompleteYearEndPackage(2026);assert.equal(calls.length,4);
 assert.ok(calls.every(x=>!x.url.includes('email')));assert.equal(revoked.length,1);
 console.log('PASS: one-click chosen-year snapshot and all four captured reports, verified ZIP only, incomplete file refused, duplicate-click guard, broker-only, original UI state restored, no email.');
})().catch(e=>{console.error(e);process.exitCode=1});
