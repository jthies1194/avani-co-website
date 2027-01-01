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
