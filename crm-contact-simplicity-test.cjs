'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm'),A=require('./crm-contact-alerts');
const html=fs.readFileSync('public/index.html','utf8'),server=fs.readFileSync('server.js','utf8');
const now=Date.parse('2026-12-31T21:00:00Z'),rec={leadId:'lead-1',email:'fixture@example.invalid',pace:'daily',consentAt:'2026-12-30T00:00:00Z'};
assert.equal(A.deliveryState(rec,[{id:'lead-1',email:rec.email,unsubscribed:true}],null,now),'suppressed');
assert.equal(A.deliveryState(rec,[{id:'other',email:rec.email,doNotContact:true}],null,now),'suppressed');
assert.equal(A.deliveryState(rec,[],{state:'needsReview'},now),'needs-review');
assert.equal(A.deliveryState({...rec,consentAt:null},[],null,now),'permission-required');
assert.equal(A.deliveryState({...rec,pace:'paused'},[],null,now),'paused');
assert.equal(A.deliveryState(rec,[],null,now),'active');
assert.match(html,/class="lt-log-interaction" onclick="crmOpenInteraction\(this\)">Log Interaction/);
const scope={nciWho:()=> 'broker',previewing:()=>false};vm.createContext(scope);
vm.runInContext(html.slice(html.indexOf('function crmOpenInteraction('),html.indexOf('function crmInteractionOutcomes(')),scope);
let scrolled=false,focused=false;const form={open:false,scrollIntoView(){scrolled=true},querySelector(){return {focus(){focused=true}}}};
scope.crmOpenInteraction({closest:()=>({querySelector:()=>({querySelector:()=>form})})});
assert.equal(form.open,true);assert.ok(scrolled&&focused);
assert.match(html,/Who’s on follow-up/);assert.match(html,/More Tools<\/summary>/);assert.match(html,/Campaign templates/);
assert.match(html,/\?roster=1/);assert.match(server,/if\(req.query\?\.roster==='1'\)/);
const ss=html.slice(html.indexOf('async function renderSearches(){'),html.indexOf('async function ssDelete('));
assert.match(ss,/deliveryStatus/);assert.match(ss,/emails blocked/);assert.doesNotMatch(ss,/fetch\('\/api\/search',/);
assert.match(server,/crmContactAlerts.deliveryState\(rec,leads/);
assert.match(html,/data-lpignore="true" data-1p-ignore="true" data-bwignore="true"/);
const searchCtx={currentAgent:{email:'broker@example.invalid'},ltQuery:'',document:{activeElement:null,getElementById:()=>null},ltFilter:v=>{searchCtx.ltQuery=v;}};
vm.createContext(searchCtx);vm.runInContext(html.slice(html.indexOf('function crmGuardContactSearch('),html.indexOf('function ltFilter(')),searchCtx);
const field={value:'broker@example.invalid',dataset:{},matches:()=>false};
assert.equal(searchCtx.crmGuardContactSearch(field,{inputType:'insertReplacementText'}),true);assert.equal(field.value,'');
field.value='broker@example.invalid';searchCtx.document.activeElement=field;searchCtx.crmContactSearchInput({currentTarget:field,isTrusted:true,inputType:'insertFromPaste'});assert.equal(searchCtx.ltQuery,'broker@example.invalid');
assert.match(html,/#sec-today.on,#sec-leads.on,#sec-pipeline.on,#sec-growth-followups.on/);
console.log('PASS listing-alert truthful status, no duplicate-creating pace action, sticky interaction button, compact contact hub and lightweight enrolled-contact roster.');

// Actual board renderer and criterion/source selection against synthetic leads.
(async()=>{
 const start=html.indexOf('function ltTileSearches(l){'),end=html.indexOf('function ltSetView(v){',start);
 assert(start>0&&end>start);const code=html.slice(start,end);
 class El{constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.attrs={};this.style={setProperty(){}};this.classList={add(){},remove(){}};this.hidden=false;this.listeners={};this._text='';}
  append(...x){this.children.push(...x);}replaceChildren(...x){this.children=x;}setAttribute(k,v){this.attrs[k]=v;}addEventListener(k,v){this.listeners[k]=v;}scrollIntoView(){}focus(){}
  set textContent(v){this._text=String(v);this.children=[];}get textContent(){return this._text+this.children.map(x=>x.textContent).join(' ');}get childElementCount(){return this.children.length;}
 }
 const all=(node,cls)=>[...(node.className===cls?[node]:[]),...node.children.flatMap(x=>all(x,cls))];
 const owner={id:'a',role:'broker',name:'Synthetic Agent'},lead={id:'one',name:'Sample Buyer',email:'sample@example.invalid',assignedAgentId:'a',stage:'New',type:'buyer',source:'quiz-buyer',quiz:{path:'buy',cities:['Gulf Shores','Orange Beach'],type:'Condo',maxPrice:400000,beds:2,musts:['waterfront'],timeline:'now',financing:'approved'},message:'Wants listing alerts.',campaign:{first:{utm_source:'facebook'}}};
 const alert={contactId:'one',leadId:'one',email:lead.email,criteria:{cities:['Fairhope'],maxPrice:450000,beds:3,baths:2,type:'Residential',garage:2,pool:true},deliveryStatus:'needs-review',criteriaEditedAt:'2026-12-31T20:00:00Z'};
 let preview=false,who='a:broker',opened=[],updates=[];
 const ctx={window:{__leadTileSearches:{epoch:7,identity:who,rows:[alert,{...alert,contactId:'not-one',leadId:'not-one',criteria:{cities:['Wrong Town']}}]}},document:{createElement:t=>new El(t)},nciEpoch:7,nciWho:()=>who,previewing:()=>preview,currentAgent:owner,STAGES:['New','Contacted','Qualified','Showing','Offer','Closed'],currentFilterStage:'all',ltQuery:'',crmSection:'sec-leads',canSeeLeads:()=>true,ltAgentName:()=>owner.name,crmCallbackLabel:()=>'',ltTouchTone:()=>({days:null,text:'Never'}),quizOriginCampaign:c=>c,crmOpenContactWorkspace:(id)=>opened.push(id),updateStage:async(id,stage)=>{updates.push([id,stage]);return true;},ltSel:null,ltSetView:()=>{}};
 vm.createContext(ctx);vm.runInContext(code,ctx);
 assert.equal(ctx.ltTileSearches(lead).length,1);
 let summary=ctx.ltTileSummary(lead,ctx.ltTileSearches(lead));assert.equal(summary.budget,'Up to $450,000');assert.equal(summary.area,'Fairhope');assert.equal(summary.alert,'Delivery unconfirmed');assert.equal(summary.sourceLabel,'Facebook');assert.ok(summary.flags.includes('2+ garage'));
 summary=ctx.ltTileSummary({...lead,unsubscribed:true},ctx.ltTileSearches(lead));assert.equal(summary.alert,'Email unsubscribed');assert.match(summary.follow,/restricted/);
 summary=ctx.ltTileSummary({...lead,searchPreferences:{updatedAt:'2026-12-31T21:00:00Z',criteria:{cities:['Daphne'],maxPrice:350000,beds:2,waterfront:true}}},[alert]);assert.equal(summary.area,'Daphne');assert.equal(summary.provenance,'Saved preferences');
 summary=ctx.ltTileSummary(lead,[]);assert.equal(summary.budget,'Up to $400,000');assert.match(summary.area,/Orange Beach/);assert.ok(summary.flags.includes('Waterfront'));assert.equal(summary.financing,'Pre-approved');
 assert.equal(ctx.ltTileSummary({id:'unknown',name:'Unknown'},[]).hasSearch,false);
 const compass={id:'cc',coastCompass:{criteria:{areas:['spanish','daphne','point'],explicitRegions:true,types:['house','townhouse'],budget:350000,beds:3,baths:2,garage:1,hoa:'no',vibe:'bay'}}};
 summary=ctx.ltTileSummary(compass,[]);assert.match(summary.area,/Spanish Fort.*Point Clear/);assert.match(summary.specs.join(' '),/House.*Townhouse.*3\+ beds/);assert.ok(summary.flags.includes('No HOA'));assert.ok(summary.flags.includes('Bay lifestyle'));
 summary=ctx.ltTileSummary({type:'seller',quiz:{path:'sell',address:'123 Synthetic Rd',ptype:'Detached house',timeline:'soon'}},[]);assert.equal(summary.address,'123 Synthetic Rd');assert.equal(summary.intent,'Seller');
 assert.equal(ctx.ltTileSearches({...lead,id:'unrelated'}).length,0);ctx.nciEpoch=8;assert.equal(ctx.ltTileSearches(lead).length,0);ctx.nciEpoch=7;preview=true;assert.equal(ctx.ltTileSearches(lead).length,0);preview=false;
 assert.match(ctx.ltTileSearchText(lead),/Fairhope.*3\+ beds.*Pool/);
 const host=new El('div'),old=Array.from({length:12},(_,i)=>({...lead,id:'old-'+i,name:'Older '+i,email:'other-'+i+'@example.invalid'}));
 ctx.renderWorkspaceBoard(host,[lead,...old,{...lead,id:'closed',name:'Closed Sample',stage:'Closed'}]);
 assert.equal(all(host,'workspace-lane').length,6);
 assert.equal(all(host,'workspace-lead').length,6,'first five New leads and one Closed tile only');
 assert.match(host.textContent,/Up to \$450,000.*Fairhope.*3\+ beds.*Delivery unconfirmed/);
 assert.doesNotMatch(host.textContent,/sample@example.invalid|Wrong Town|Older 11/);
 const tile=all(host,'workspace-tile-open')[0];tile.onclick();assert.deepEqual(opened,['one']);assert.deepEqual(updates,[]);
 const lane=all(host,'workspace-lane')[0],more=all(lane,'workspace-more')[0];more.onclick();assert.equal(all(lane,'workspace-lead').length,10);
 const select=all(lane,'workspace-stage-edit')[0].children[1];select.value='Qualified';select.onchange();
 assert.deepEqual(updates,[]);assert.match(host.textContent,/Confirm stage move/);
 const review=all(host,'workspace-move-review')[0];review.children[2].onclick();assert.equal(review.hidden,true);assert.deepEqual(updates,[]);
 select.value='Qualified';select.onchange();await review.children[1].onclick();assert.deepEqual(updates,[['one','Qualified']]);
 ctx.currentFilterStage='Closed';ctx.renderWorkspaceBoard(host,[{...lead,id:'closed',stage:'Closed'}]);assert.equal(all(host,'workspace-lane').length,1);
 assert.match(html,/localStorage.getItem\('leadTileView'\)/);assert.match(html,/let ltView = 'board'/);assert.match(html,/workspace-board\.workspace-one-lane/);assert.match(html,/A(?:ctors|gent)|Contacts & leads/);
 console.log('PASS compact lead board with exact linked saved criteria, original and updated preferences, Coast Compass, restricted statuses, no inferred identity, five-card paging, tap exact contact, no stage action without confirmation.');
 // Chrome in release CI verifies the actual DOM and responsive tile styles, never
 // logging into CRM or fetching live records. Local cloud may lack the browser binary.
 if(process.env.CI==='true'){
  const os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
  const css=html.slice(html.indexOf('#crm-main .workspace-board{'),html.indexOf('#crm-main .workspace-move-review'));
  const small=html.slice(html.indexOf(' /* Mobile shows one complete stage'),html.indexOf(' #crm-main .lt-panel.narrow{width:auto}',html.indexOf(' /* Mobile shows one complete stage')));assert.match(small,/flex:0 0 100%/);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-lead-tiles-'));
  try{
   for(const width of [320,375,390,430,768,1280]){
    const frame=path.join(dir,'board-'+width+'.html'),options={leads:[lead,...old,{...lead,id:'closed',stage:'Closed'}],alert,owner};
    const fixture=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;font:16px system-ui}#crm-main{width:min(100%,${width<=1000?width+'px':'980px'})} ${css} @media(max-width:1000px){${small}}</style><main id="crm-main"><div id="sec-leads" style="padding:12px"><div class="lead-list-wrap"><div id="lead-tbody"><div id="host"></div></div></div></div></main><p id="proof">Pending</p><script>
const opts=${JSON.stringify(options).replace(/</g,'\\u003c')};const currentAgent=opts.owner,STAGES=['New','Contacted','Qualified','Showing','Offer','Closed'],currentFilterStage='all',crmSection='sec-leads',nciEpoch=7,ltQuery='';
window.__leadTileSearches={epoch:7,identity:'a:broker',rows:[opts.alert]};
const nciWho=()=> 'a:broker',previewing=()=>false,canSeeLeads=()=>true,ltAgentName=()=>currentAgent.name,ltTouchTone=()=>({days:null,text:'Never'}),crmCallbackLabel=()=>'',quizOriginCampaign=c=>c;let picked='',writes=0;const crmOpenContactWorkspace=id=>picked=id,updateStage=()=>{writes++;return true};
${code}
try{const h=document.getElementById('host');renderWorkspaceBoard(h,opts.leads);const board=h.querySelector('.workspace-board'),card=h.querySelector('.workspace-lead'),tile=h.querySelector('.workspace-tile-open');
if(h.querySelectorAll('.workspace-lead').length!==6||!tile.textContent.includes('Up to $450,000')||!tile.textContent.includes('Fairhope'))throw Error('Tile content missing');
if(board.scrollWidth<=board.clientWidth||card.getBoundingClientRect().width<240||card.getBoundingClientRect().width>board.clientWidth||board.getBoundingClientRect().right>document.getElementById('crm-main').getBoundingClientRect().right+1)throw Error('Board layout overflows or tiles unreadable');
if(${width}<=1000){const lanes=board.querySelectorAll('.workspace-lane'),r=board.getBoundingClientRect(),first=lanes[0].getBoundingClientRect(),second=lanes[1].getBoundingClientRect();if(Math.abs(first.width-board.clientWidth)>1||Math.abs(first.left-r.left)>1||second.left<r.right-1)throw Error('Mobile shows clipped or partial stage');board.scrollLeft=lanes[1].offsetLeft-lanes[0].offsetLeft;if(Math.abs(lanes[1].getBoundingClientRect().left-r.left)>2)throw Error('Mobile next stage does not align');board.scrollLeft=0;}
if(getComputedStyle(tile).backgroundColor!=='rgb(255, 255, 255)'||getComputedStyle(tile.querySelector('.workspace-tile-name')).color!=='rgb(20, 44, 69)')throw Error('Name contrast');
tile.click();if(picked!=='one'||writes)throw Error('Exact contact click failed');
h.querySelector('.workspace-more').click();if(h.querySelectorAll('.workspace-lead').length!==11)throw Error('Paging failed');
document.getElementById('proof').textContent='TILE-BROWSER-PASS';}catch(e){document.getElementById('proof').textContent='TILE-BROWSER-FAIL: '+e.message;}
</script>`;
    fs.writeFileSync(frame,fixture);
    const result=spawnSync(process.env.CHROME_BIN||'google-chrome',['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--window-size='+width+',844','--dump-dom','file://'+frame],{encoding:'utf8',timeout:30000,maxBuffer:4e6});
    assert.equal(result.status,0,String(result.error||result.stderr).slice(-1500));assert.match(result.stdout,/<p id="proof">TILE-BROWSER-PASS<\/p>/,result.stdout.match(/<p id="proof">[^<]+<\/p>/)?.[0]||'No DOM proof');
   }
   console.log('PASS real Chrome board render and exact open contact at desktop and mobile widths.');
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 }
})().catch(e=>{console.error(e);process.exitCode=1});

// Dashboard recent-activity cards: user-visible distinction between actual
// recorded events and outside inboxes, role scope and manual reply safeguards.
(()=>{
 const start=html.indexOf('function crmActivityBuild('),end=html.indexOf('function crmActivityRender(',start);
 const ctx={quizRepresentationHold:l=>['working','unsure','prefer-not'].includes(l.quiz?.representation)};
 vm.createContext(ctx);vm.runInContext(html.slice(start,end),ctx);
 const now=Date.now(),iso=new Date(now-10000).toISOString();
 const a={id:'a',name:'Sample A',email:'a@example.invalid',assignedAgentId:'agent',createdAt:iso,source:'quiz-buyer',stage:'New',events:[{k:'email_reply',at:iso},{k:'showing_request',at:iso},{k:'email_open',at:iso}]};
 const b={id:'b',name:'Sample B',assignedAgentId:'other',createdAt:iso,events:[]};
 const old={id:'old',name:'Old contact',assignedAgentId:'agent',createdAt:new Date(now-100*86400000).toISOString()};
 const merged={...a,id:'merged',relationship:{mergeInto:'a'}};
 const shared=[{leadId:'a',key:'photo-home',at:now-1000},{leadId:'other',key:'wrong',at:now-1000}];
 const base={now,days:1,role:'broker',agentId:'agent'};
 let result=ctx.crmActivityBuild([a,b,old,merged],shared,base);assert.equal(result.length,5);assert.equal(result[0].type,'Viewed listing');assert.ok(result.some(e=>e.type==='Email reply · logged'));assert.ok(!result.some(e=>e.id==='old'||e.id==='merged'||e.key==='wrong'||e.type.includes('email_open')));
 result=ctx.crmActivityBuild([a,b],shared,{...base,role:'agent'});assert.equal(result.length,3);assert.ok(result.every(e=>e.id==='a'&&e.kind!=='views'));
 result=ctx.crmActivityBuild([a,b],shared,{...base,kind:'new',snoozed:new Map([['a',iso]])});assert.equal(result.length,1);assert.equal(result[0].id,'b');
 result=ctx.crmActivityBuild([a,b],shared,{...base,kind:'messages'});assert.equal(result.length,1);
 assert.equal(ctx.crmActivityEmailAllowed(a),true);for(const extra of [{unsubscribed:true},{doNotContact:true},{quiz:{representation:'working'}},{coastCompass:{representation:'unsure'}},{email:'bad email'}])assert.equal(ctx.crmActivityEmailAllowed({...a,...extra}),false);
 assert.match(html,/id="crm-activity-feed"/);assert.match(html,/Reply by email/);assert.match(html,/crmPhoneReview\(\)/);assert.match(html,/Outside inboxes are not synced/);
 console.log('PASS recent dashboard feed ordering, filters, role scoping, snooze, and restricted reply actions.');
})();

if(process.env.CI==='true'){
 const os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
 const start=html.indexOf('let crmActivityDays='),end=html.indexOf('function newContactInboxRender(',start),code=html.slice(start,end);
 const begin=html.indexOf('/* Recent activity tiles,'),finish=html.indexOf('</style>',begin),css=html.slice(begin,finish);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-dashboard-feed-'));
 try{
  for(const width of [390,1280]){
   const file=path.join(dir,'activity-'+width+'.html');
   fs.writeFileSync(file,`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;font:16px system-ui}#crm-main{width:min(100%,${width===390?'390px':'980px'});padding:12px}${css}</style><main id="crm-main"><section id="crm-activity-feed" hidden></section></main><p id="proof">Pending</p><script>
   const currentAgent={id:'broker',role:'broker'},nciIdentity='broker:broker',nciEpoch=1,crmSection='sec-today',nciWho=()=>nciIdentity,previewing=()=>false,quizRepresentationHold=()=>false,nciSnoozed=new Map(),nciHandled=new Map(),d=new Date(Date.now()-1000).toISOString();
   const nciRowsCache=[{id:'a',name:'Synthetic first lead',email:'a@example.invalid',assignedAgentId:'broker',createdAt:d,source:'quiz-buyer'},{id:'b',name:'Restricted lead',email:'b@example.invalid',unsubscribed:true,assignedAgentId:'broker',createdAt:d}];
   const nciText=(tag,txt,cls)=>{const el=document.createElement(tag);el.textContent=txt;if(cls)el.className=cls;return el;};const ltTileSearches=()=>[],ltTileSummary=l=>({intent:'Buyer',budget:'Up to $400,000',area:'Gulf Shores',specs:['2+ beds'],flags:['Waterfront'],sourceLabel:'Website',last:'No contact logged',restricted:l.unsubscribed}),crmPhoneDecision=l=>({ok:!l.unsubscribed,phone:'2515550100'}),crmPhoneReview=()=>false,nciSnoozeControl=()=>document.createElement('div');let picked='';const crmOpenContactWorkspace=id=>picked=id;
   ${code}
   try{crmActivityLeadStatus='ready';crmActivityViewStatus='ready';crmActivityViews=[{leadId:'a',key:'home',at:Date.now()-500}];crmActivityListings={home:{address:'Synthetic home',currentPrice:300000,office:'Fixture brokerage'}};crmActivityRender();
   const host=document.getElementById('crm-activity-feed'),cards=[...host.querySelectorAll('.af-card')];if(cards.length!==3||!cards[0].textContent.includes('Viewed listing')||!cards[0].textContent.includes('Fixture brokerage'))throw Error('Activity content missing');const restricted=cards.find(x=>x.textContent.includes('Restricted lead'));if(restricted.querySelector('a[href^="mailto:"],a[href^="tel:"]'))throw Error('Restricted action exposed');if(!cards.find(x=>x.textContent.includes('Up to $400,000')))throw Error('Search info missing');
   if(cards.some(c=>c.getBoundingClientRect().right>host.getBoundingClientRect().right+1))throw Error('Card overflows');if(${width}===390&&Math.abs(cards[0].getBoundingClientRect().left-cards[1].getBoundingClientRect().left)>1)throw Error('Mobile cards not aligned');
   cards[0].querySelector('.af-name').click();if(picked!=='a')throw Error('Wrong contact');document.getElementById('proof').textContent='ACTIVITY-PASS';}catch(e){document.getElementById('proof').textContent='ACTIVITY-FAIL: '+e.message;}
   </script>`);
   const r=spawnSync(process.env.CHROME_BIN||'google-chrome',['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--window-size='+width+',844','--dump-dom','file://'+file],{encoding:'utf8',timeout:30000,maxBuffer:4e6});
   assert.equal(r.status,0,String(r.error||r.stderr).slice(-1500));assert.match(r.stdout,/<p id="proof">ACTIVITY-PASS<\/p>/,r.stdout.match(/<p id="proof">[^<]+<\/p>/)?.[0]||'No DOM proof');
  }
  console.log('PASS actual activity renderer at mobile and desktop widths, exact contact link, restricted action hidden, and full card fit.');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
}

// Summary tiles must use precisely the same scope as their destination.
(async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
 const html=fs.readFileSync('public/index.html','utf8');
 const source=html.slice(html.indexOf('const STAGES = ["New"'),html.indexOf('/* ⚠ v293. `opts.reuse`'));
 let called=0,scrolled=0;const search={scrollIntoView(){scrolled++;}};
 const ctx={currentFilterStage:'all',window:{__wnFilter:'stale',__focusLead:'old'},ltQuery:'old',ltSel:'old',ltCloseSheet(){},canSeeLeads:()=>true,loadLeads:async()=>{called++;},document:{getElementById:()=>search}};
 vm.createContext(ctx);vm.runInContext(source,ctx);
 const rows=['New','Contacted','Qualified','Showing','Offer','Closed','Unspecified'].map(stage=>({stage}));
 assert.equal(rows.filter(l=>ctx.leadStageMatches(l,'all')).length,7);
 assert.equal(rows.filter(l=>ctx.leadStageMatches(l,'pipeline')).length,4);
 assert.equal(rows.filter(l=>ctx.leadStageMatches(l,'New')).length,1);
 assert.equal(rows.filter(l=>ctx.leadStageMatches(l,'Closed')).length,1);
 assert.match(ctx.leadSummaryTile('pipeline',4,'In pipeline'),/onclick="openLeadSummary\('pipeline'\)"/);
 await ctx.openLeadSummary('pipeline');
 assert.equal(ctx.currentFilterStage,'pipeline');assert.equal(ctx.window.__wnFilter,null);assert.equal(ctx.ltQuery,'');assert.equal(called,1);assert.equal(scrolled,1);
 assert.match(ctx.leadSummaryTile('pipeline',4,'In pipeline'),/aria-pressed="true"/);
 assert.match(html,/<details class="lead-tools"><summary>More lead tools/);
 assert.match(html,/const pipelineLanes=only==='pipeline'\?LEAD_PIPELINE_STAGES.filter/);
 console.log('PASS clickable lead summary tiles, count-consistent pipeline, filter reset, scroll to results and compact tools.');
})().catch(e=>{console.error(e);process.exitCode=1;});
