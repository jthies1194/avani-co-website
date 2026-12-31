'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{parseReports}=require('./year-end-package');
const html=fs.readFileSync('public/index.html','utf8'),slice=(a,b)=>{const start=html.indexOf(a),end=html.indexOf(b,start);assert(start>=0&&end>start,a);return html.slice(start,end)};
const year=2026,agent={id:'a',name:'Synthetic Agent'},deal={id:'d',agentId:'a',agentName:'Synthetic Agent',address:'100 Sample Road',closeDate:'2026-08-14',price:450000,gci:15750.25,referralAmount:3937.5,referralDirection:'out',referralTo:'Synthetic Payee',referralPaymentYear:'2026',referralEin:'6789',referralW9:true,side:'buy'};
const inv={docs:[{dealId:'d',address:deal.address,closed:deal.closeDate,scope:'closing year',referralApplicable:true,referralW9:true,files:[{category:'w9',archivePath:'Transactions/Sample/W-9-01.pdf'},{category:'closing',archivePath:'Transactions/Sample/Closing-01.pdf'}]}],receiptCount:1,reportInputs:{deals:[deal]}};
const ctx={window:{},cdData:{deals:[deal],agents:[agent],plans:{a:{splitPct:100}},planHistory:{}},cdYear:year,cdTab:'all',exTab:'all',exYear:year,exData:[{id:'e',agentId:'a',agentName:'Synthetic Agent',date:'2026-12-01',category:'Office',amount:12.34,payee:'Vendor',receipt:{id:'receipt'}}],currentAgent:{role:'broker',id:'a'},isAdminOrOwner:()=>true,isOwner:()=>true,closedYearRecord:()=>null,showToast(){},Date,console,btoa:x=>Buffer.from(x,'latin1').toString('base64'),unescape,encodeURIComponent,escapeHtml:v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'),fmtMoney:n=>'$'+Math.round(Number(n)||0),fetch:async()=>({ok:true,json:async()=>({ok:true,rows:[{agentId:'a',legalName:'Synthetic Agent',tinLast4:'6789',w9OnFile:true,missing:[]}],payer:{tradeName:'Brokerage'}})})};
vm.createContext(ctx);
const code=slice('function capContribution(calc, plan){','</script>')+slice('function normalizePlan(p){','async function loadClosedDeals(){')+slice('function expensesFor(agentId, year){','function exYearSelector(){')+slice('function printReport(title, bodyHtml){','let rvTitle')+slice('function printExpenses(){','</script>')+slice('function referralConfirmedYear(value){','function reviewReferralBeforeSave(d,notify){')+slice('function hasReferralActivity(d){','</script>')+slice('async function print1099Worksheet(){','</script>')+slice('function inlineForEmail(html){','/* Builds the email body')+slice('async function buildTaxDoc(which, year){','</script>')+fs.readFileSync('public/year-end-package.js','utf8');
vm.runInContext(code,ctx);ctx.inv=inv;vm.runInContext('yearEndArchiveInventory=inv;',ctx);
(async()=>{
 const reports=[];
 for(const kind of ['yearend','1099','commissions','expenses']){
  const r=await ctx.buildTaxDoc(kind,year);assert.ok(r?.b64,kind);reports.push({kind,dataBase64:r.b64});
 }
 const parsed=parseReports(reports,year).map(([n,b])=>[n,b.toString()]);
 const ye=parsed.find(([n])=>n.includes('yearend'))[1],w9=parsed.find(([n])=>n.includes('1099'))[1],expenses=parsed.find(([n])=>n.includes('expenses'))[1];
 assert.match(ye,/W-9-01\.pdf/);assert.match(ye,/Closing-01\.pdf/);assert.match(ye,/\$15,750\.25/);assert.match(w9,/W-9-01\.pdf/);assert.match(w9,/\$3,937\.50/);assert.match(w9,/NOT FILING-READY/);assert.match(expenses,/\$12\.34/);assert.doesNotMatch(ye,/123456789/);
 const {reportBlocks}=require('./year-end-pdf');const blockText=parsed.map(([n,b])=>JSON.stringify(reportBlocks(Buffer.from(b)))).join(' ');
 assert.match(blockText,/W-9-01\.pdf/);assert.match(blockText,/\$3,937\.50/);assert.match(blockText,/\$12\.34/);assert.match(blockText,/NOT FILING-READY/);
 console.log('PASS: all four actual CRM print functions and capture code generated PDF-ready accounting reports with exact cents, recorded referral payment year and automatically populated document index.');
})().catch(e=>{console.error(e);process.exitCode=1});
