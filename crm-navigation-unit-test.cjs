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
assert.equal(hubs.length,7);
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
assert.equal(run("crmHubRoot('sec-taxes')"),'sec-expenses');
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
console.log('PASS all canonical routes and DOM destinations, old hash/pin/order aliases, role-filtered subpages and login target recovery wiring; no browser/network/storage mutations.');
