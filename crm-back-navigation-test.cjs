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

// Explicit public site route is independent from the previous-CRM Back control.
// Exercise the actual switchView and exit handler against synthetic app surfaces.
const swStart=src.indexOf('function switchView(v,'),swEnd=src.indexOf('let ALL_LISTINGS',swStart);
function surface(names=[]){const classes=new Set(names);return {style:{},scrollTop:400,classList:{contains:k=>classes.has(k),toggle(k,on){on?classes.add(k):classes.delete(k)},remove:k=>classes.delete(k)},hidden:false};}
const mobileAndDesktop=()=>{
 const nodes={'view-crm':surface(['active']),'view-site':surface(),'crm-body':surface(),'crm-rail':surface(['workspace-open']),'chat-panel':surface(['open']),'chat-fab':surface(),'lt-sheet':surface(['on']),'activity-modal-overlay':surface(['active']),'rv-overlay':surface(['on']),'crm-back':{disabled:true,title:''}};
 const body=surface(['in-crm','is-staff','is-broker','crm-dark']);body.style.overflow='hidden';
 let state={rv:1},url='/old-route#today',scroll=null,resets=0,closed=0,init=0,pushes=0;
 const agent={id:'test-agent',role:'broker'};
 const c={Date,Math,Number,currentAgent:agent,crmSection:'sec-today',crmPendingSection:null,location:{pathname:'/old-route',hash:'#today'},allowedSections:()=>[{id:'sec-today'}],crmHubPage:id=>id,crmRouteFromHash:()=>null,
 document:{getElementById:id=>nodes[id]||null,body},window:{addEventListener(){},scrollTo:v=>scroll=v},setTimeout:()=>0,
 history:{get state(){return state},replaceState(s,_,u){state=s;url=u},pushState(s,_,u){state=s;url=u;pushes++},back(){throw Error('Website must not unwind history')}},
 workspaceMenu:on=>nodes['crm-rail'].classList.toggle('workspace-open',on),crmTipHide(){},ltCloseSheet(){nodes['lt-sheet'].classList.remove('on');body.style.overflow=''},
 closeReportViewer:opts=>{assert.equal(opts.fromPop,true);nodes['rv-overlay'].classList.remove('on')},closeActivityModal(){nodes['activity-modal-overlay'].classList.remove('active');closed++},
 newContactInboxReset(){resets++},isAdminOrOwner:()=>true,isOwner:()=>true,clearCrmBackground(){body.classList.remove('crm-dark')},initCRM(){init++}
 };
 vm.createContext(c);vm.runInContext(src.slice(swStart,swEnd)+src.slice(start,end),c);
 c.crmNavigateWebsite();assert.equal(url,'/');assert.equal(state.view,'site');assert.equal(pushes,1);assert.equal(c.currentAgent,agent);assert.equal(init,0);assert.equal(resets,1);assert.equal(closed,1);assert.equal(nodes['view-site'].classList.contains('active'),true);assert.equal(nodes['view-crm'].classList.contains('active'),false);assert.equal(nodes['crm-rail'].classList.contains('workspace-open'),false);assert.equal(nodes['rv-overlay'].classList.contains('on'),false);assert.equal(body.classList.contains('in-crm'),false);assert.equal(body.style.overflow,'');assert.equal(scroll.top,0);assert.equal(nodes['crm-body'].scrollTop,0);
 c.crmNavigateWebsite();assert.equal(pushes,1,'double tap must not duplicate history');
};
mobileAndDesktop();
assert.match(src,/id="crm-website" type="button" onclick="crmNavigateWebsite\(\)"/);
assert.match(src,/#crm-main #crm-top #crm-website\{[^}]*min-height:44px/);
assert.match(src,/#crm-main #crm-top\{min-height:46px;[^}]*flex-wrap:wrap/);
console.log('PASS explicit Back to Website: canonical home, existing authenticated identity, internal Back unchanged, overlay/history cleanup, scroll reset, 44px responsive control.');
