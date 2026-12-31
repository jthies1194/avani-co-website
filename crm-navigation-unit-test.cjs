'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const s=fs.readFileSync('public/index.html','utf8');
const a=s.indexOf('const CRM_GROUPS = '),b=s.indexOf('/* ---------- personal tab order ----------',a);
assert(a>=0&&b>a);
const orderA=s.indexOf('function orderedSections(list)'),orderB=s.indexOf('/* "View as"',orderA);
const ctx=vm.createContext({currentAgent:{role:'broker'},crmTabFavs:[],crmTabOrder:[],crmTabNames:{},escapeHtml:String,window:{},isAdminOrOwner:()=>['broker','admin'].includes(ctx.currentAgent.role),isOwner:()=>ctx.currentAgent.role==='broker',canSeeLeads:()=>ctx.currentAgent.role!=='admin',previewing:()=>false,document:{getElementById:()=>null}});
vm.runInContext(s.slice(a,b)+'\n'+s.slice(orderA,orderB),ctx);
const run=code=>vm.runInContext(code,ctx),toPlain=x=>JSON.parse(JSON.stringify(x));
const all=toPlain(run('CRM_SECTIONS.map(x=>x.id)')),hubs=toPlain(run('CRM_HUBS'));
const mapped=hubs.flatMap(x=>x.items.map(i=>i[0]));
assert.equal(new Set(mapped).size,mapped.length,'Each destination appears once in the hierarchy');
assert.deepEqual(mapped.slice().sort(),all.slice().sort(),'Every registered destination is reachable');
assert.equal(hubs.length,8);
for(const id of all){assert.equal(run('crmRouteFromHash('+JSON.stringify('#'+id.slice(4))+')'),id);assert(s.includes('id="'+id+'"'),'Existing or added section DOM must be present: '+id);}
assert.equal(run("crmRouteFromHash('#crm')"),'sec-today');
assert.equal(run("crmRouteFromHash('#tracker')"),'sec-pipeline');
assert.equal(run("crmRouteFromHash('#client-login')"),null);
assert.equal(run("crmRouteFromHash('#made-up')"),null);
assert.equal(run("crmHubRoot('sec-comps')"),'sec-prospect');
assert.equal(run("crmHubRoot('sec-growth-alerts')"),'sec-leads');
assert.equal(run("crmHubRoot('sec-marketing')"),'sec-campaign-center');
assert.equal(run("crmHubRoot('sec-calendar')"),'sec-today');
assert.equal(run("crmHubRoot('sec-pipeline')"),'sec-commissions');
assert.equal(run("crmHubRoot('sec-commissions')"),'sec-commissions');
assert.equal(run("crmHubRoot('sec-taxes')"),'sec-taxes');
run("crmTabFavs=['sec-pipeline']");
assert.equal(run("crmAllowedTarget('sec-commissions')"),'sec-commissions','Transactions always opens closing ledger');

run("crmTabFavs=['sec-comps'];crmTabOrder=['sec-calendar','sec-marketing','sec-leads']");
assert.equal(run("crmAllowedTarget('sec-prospect')"),'sec-comps','Pinned child preserves exact destination');
assert.equal(run("orderedSections(CRM_SECTIONS.filter(x=>CRM_HUBS.some(h=>h.root===x.id)))[0].id"),'sec-prospect');
assert.equal(run("orderedSections(CRM_SECTIONS.filter(x=>CRM_HUBS.some(h=>h.root===x.id)))[1].id"),'sec-today');
for(const [role,allowed,forbidden] of [
 ['broker',['sec-system-checks','sec-maintenance','sec-website-settings','sec-leads','sec-agents','sec-storage'],[]],
 ['admin',['sec-today','sec-website-settings','sec-agents','sec-storage','sec-marketing','sec-setup'],['sec-leads','sec-prospect','sec-growth-alerts','sec-system-checks','sec-maintenance']],
 ['agent',['sec-leads','sec-lead-import','sec-growth-alerts','sec-market','sec-setup'],['sec-system-checks','sec-maintenance','sec-website-settings','sec-agents','sec-storage']]
]){
 ctx.currentAgent={role};const ids=toPlain(run('allowedSections().map(x=>x.id)'));
 for(const id of allowed)assert(ids.includes(id),role+' should see '+id);
 for(const id of forbidden)assert(!ids.includes(id),role+' should not see '+id);
 if(role==='admin')assert.equal(run("crmAllowedTarget('sec-campaign-center')"),'sec-marketing','Filtered hub uses first authorized destination');
}
assert.match(s,/crmPendingSection=crmTarget/,'Recognized deep link survives login gate');
assert.match(s,/const target=crmPendingSection\|\|crmRouteFromHash\(location.hash\)\|\|crmSection/,'Post-auth target restored');
assert.match(s,/if\(id==='sec-tracker'\)id='sec-pipeline'/,'Legacy callback alias');
assert.match(s,/if\(id==='sec-maintenance'&&isOwner\(\)/,'Destructive controls require owner role');
assert.match(s,/data-crm-area="publishing"/,'Publishing panels are separate');
assert.match(s,/data-crm-area="overview"/,'Performance panels are separate');
assert.match(s,/Pending deals', 'Awaiting review', "showCrmSection\('sec-commissions'\)"/,'Closing approvals route to closed ledger rather than client testimonials');
assert.match(s,/name:'Taxes & CPA'/);
const home=s.slice(s.indexOf('<div class="workspace-home">'),s.indexOf('async function saveGoal()')>0?s.indexOf('async function saveGoal()'):s.indexOf('function saveGoal()'));
for(const title of ['Contacts &amp; leads','Closed transactions','Import / log a closing','Active deals','Business expenses','Taxes &amp; CPA','Social media'])assert(home.includes(title),title);
assert.doesNotMatch(home,/newLeads\.length|See all \$\{newLeads|Needs a call|Going cold/);
assert.match(home,/class="wh-extra"/);
console.log('PASS all canonical routes and DOM destinations, old hash/pin/order aliases, role-filtered subpages and login target recovery wiring; no browser/network/storage mutations.');

(async()=>{
  const nodes={'sec-today':{innerHTML:'',querySelector:()=>null}};
  const source=s.slice(s.indexOf('let __dashGen = 0;'),s.indexOf('function saveGoal()'));
  const a={document:{getElementById:id=>nodes[id]},currentAgent:{id:'owner',name:'Sample Owner',role:'broker'},DASH_LEADS:Array.from({length:265},(_,i)=>({id:'old'+i,stage:'New',createdAt:'2026-08-31',name:'Historical '+i})),ensureCommissionData:async()=>{},isAdminOrOwner:()=>['broker','admin'].includes(a.currentAgent.role),isOwner:()=>a.currentAgent.role==='broker',canSeeLeads:()=>a.currentAgent.role!=='admin',cdData:{agents:[],subs:[]},computeAgentYear:()=>({rows:[],totals:{agentNet:0,deskFees:0,gci:0,volume:0}}),localStorage:{getItem:()=>null},goalLoad:async()=>null,goalCardHtml:()=>'',setTimeout:()=>0,loadCalendar:async()=>{},calAll:()=>[],greeting:()=> 'Good morning',escapeHtml:String,fmtMoney:n=>String(n),console,Date,Math,Number};
  vm.createContext(a);vm.runInContext(source,a);
  await a.renderDashboard();
  assert.match(nodes['sec-today'].innerHTML,/Taxes &amp; CPA/);
  assert.match(nodes['sec-today'].innerHTML,/Import \/ log a closing/);
  assert.doesNotMatch(nodes['sec-today'].innerHTML,/Historical|265|Needs a call|Urgent/);
  assert.match(nodes['sec-today'].innerHTML,/<details class="wh-extra"\s*>/);
  a.currentAgent={id:'admin',name:'Sample Admin',role:'admin'};
  await a.renderDashboard();
  assert.doesNotMatch(nodes['sec-today'].innerHTML,/Contacts &amp; leads|Social media/);
  assert.match(nodes['sec-today'].innerHTML,/Taxes &amp; CPA/);
  a.currentAgent={id:'agent',name:'Sample Agent',role:'agent'};
  await a.renderDashboard();
  assert.match(nodes['sec-today'].innerHTML,/Contacts &amp; leads/);
  assert.doesNotMatch(nodes['sec-today'].innerHTML,/Import \/ log a closing/);
  console.log('PASS actual dashboard renderer with 265 historical contacts and broker/admin/agent access; no old names or counts, direct tasks, optional reports collapsed.');
})().catch(e=>{console.error(e);process.exitCode=1});
