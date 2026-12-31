'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const src=fs.readFileSync('public/index.html','utf8'),start=src.indexOf('/* ---------- browser history ----------'),end=src.indexOf('</script>',start);
let listeners={},calls=[],stack=[{state:{view:'site'},hash:'#other'},{state:{crm:'sec-today'},hash:'#today'}],index=1,requested=0;
let allowed=['sec-today','sec-leads','sec-commissions','sec-pipeline','sec-growth-followups'];
const btn={disabled:false,title:''};
const ctx={Date,Math,Number,currentAgent:{id:'a'},crmSection:'sec-today',crmPendingSection:null,location:{hash:'#today'},allowedSections:()=>allowed.map(id=>({id})),crmHubPage:id=>id,
 document:{getElementById:id=>id==='crm-back'?btn:id==='view-crm'?{classList:{contains:()=>true}}:null},
 history:{get state(){return stack[index].state},replaceState(state,_,hash){stack[index]={state,hash};ctx.location.hash=hash},pushState(state,_,hash){stack=stack.slice(0,index+1);stack.push({state,hash});index++;ctx.location.hash=hash},back(){requested++;}},
 window:{addEventListener:(e,cb)=>{listeners[e]=cb}},setTimeout:()=>0,switchView:v=>calls.push(v),crmRouteFromHash:h=>h==='#crm'?'sec-today':allowed.find(id=>'#'+id.slice(4)===h)};
ctx.showCrmSection=id=>{ctx.crmSection=allowed.includes(id)?id:'sec-today';calls.push(ctx.crmSection);ctx.pushCrmHistory(ctx.crmSection)};
vm.createContext(ctx);vm.runInContext(src.slice(start,end),ctx);
const pop=delta=>{index+=delta;ctx.location.hash=stack[index].hash;listeners.popstate({state:stack[index].state})};
ctx.crmNavReset('sec-today');assert.equal(btn.disabled,true);
ctx.showCrmSection('sec-leads');assert.equal(btn.disabled,false);assert.equal(stack[index].state.crmPrevious,'sec-today');
ctx.showCrmSection('sec-pipeline');assert.equal(stack[index].state.crmDepth,2);const size=stack.length;ctx.showCrmSection('sec-pipeline');assert.equal(stack.length,size);
ctx.crmNavigateBack();ctx.crmNavigateBack();assert.equal(requested,1,'rapid tap must not skip');
pop(-1);assert.equal(ctx.crmSection,'sec-leads');assert.equal(stack.length,size);assert.equal(btn.disabled,false);
ctx.crmNavigateBack();pop(-1);assert.equal(ctx.crmSection,'sec-today');assert.equal(btn.disabled,true);ctx.crmNavigateBack();assert.equal(requested,2);
pop(1);assert.equal(ctx.crmSection,'sec-leads');assert.equal(btn.disabled,false);
ctx.crmNavReset('sec-commissions');ctx.crmSection='sec-commissions';ctx.crmNavigateBack();assert.equal(ctx.crmSection,'sec-today');assert.equal(requested,2,'deep links return inside CRM without history traversal');
ctx.showCrmSection('sec-leads');ctx.showCrmSection('sec-pipeline');allowed=allowed.filter(x=>x!=='sec-leads');ctx.crmNavigateBack();assert.equal(ctx.crmSection,'sec-today');assert.equal(requested,2,'never traverse to a revoked section');
assert.match(src,/id="crm-back" type="button" onclick="crmNavigateBack\(\)"/);
assert.match(src,/#crm-main #crm-top\{position:sticky;top:0/);
console.log('PASS CRM back navigation: real previous section, same-section re-render, native history forward/back, rapid taps, role restriction and deep link stay in CRM.');
