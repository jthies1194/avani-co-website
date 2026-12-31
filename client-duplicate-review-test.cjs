'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),m=require('./client-relationships');
const leads=[
{id:'a',name:'Synthetic Person',email:'Person@example.invalid',assignedAgentId:'agent',source:'dotloop',stage:'New',notes:'Original A note',createdAt:'2026-01-01'},
{id:'b',name:'Synthetic Person',email:'person@example.invalid ',assignedAgentId:'agent',source:'dotloop',stage:'New',notes:'Original B note',createdAt:'2026-01-02',relationship:{outcomes:[{kind:'appointment',date:'2026-01-01'}]}},
{id:'c',name:'Synthetic Person',email:'different@example.invalid',assignedAgentId:'agent',source:'manual',stage:'New'},
{id:'d',name:'Synthetic Other Owner',email:'person@example.invalid',assignedAgentId:'other',source:'manual',stage:'New'},
{id:'e',name:'Synthetic Phone A',phone:'1 (251) 555-0123',assignedAgentId:'agent',source:'manual',stage:'New'},
{id:'f',name:'Synthetic Phone B',phone:'2515550123',assignedAgentId:'agent',source:'manual',stage:'New',notes:'Phone record B'},
{id:'g',name:'Synthetic Consolidated',email:'person@example.invalid',assignedAgentId:'agent',source:'dotloop',stage:'New',relationship:{mergeInto:'a'}},
];
const grouped=m.contactGroups([...leads,leads[0]]);assert.equal(grouped.all.length,7);assert.deepEqual(grouped.byId.get('a'),{id:'a',count:2});assert.deepEqual(grouped.byId.get('b'),{id:'a',count:2});assert.equal(grouped.byId.get('c').count,1);assert.equal(grouped.byId.get('d').count,1);assert.deepEqual(grouped.byId.get('e'),{id:'e',count:2});assert.equal(grouped.byId.get('g').count,1);
let writes=0;const routes={};m.install({app:{get:(p,f)=>routes[p]=f,post:(p,f)=>routes[p]=f},requireSession:async(req,res)=>req.session,bboAuthorized:s=>['broker','agent'].includes(s.role),crmLeadRows:async s=>[...leads,leads[0]].filter(r=>s.role==='broker'||r.assignedAgentId===s.agentId),builtCampaigns:async()=>m.campaigns(),getDeals:async()=>[],saveLead:async()=>{writes++;return true;}});
async function api(session){let data,status=200;const res={set:()=>res,status:s=>(status=s,res),json:d=>data=d};await routes['/api/crm/client-relationships']({session},res);assert.equal(status,200);return data;}
(async()=>{
 const agent=await api({role:'agent',agentId:'agent'}),broker=await api({role:'broker',agentId:'broker'});
 assert.equal(broker.rows.length,7);assert.equal(agent.rows.length,6);assert.ok(!agent.rows.some(r=>r.id==='d'));assert.equal(agent.rows.find(r=>r.id==='a').group.count,2);
 assert.equal(agent.rows.find(r=>r.id==='a').notes,'Original A note');assert.equal(agent.rows.find(r=>r.id==='b').notes,'Original B note');assert.equal(agent.rows.find(r=>r.id==='b').outcomes.length,1);assert.equal(writes,0);
 if(!fs.existsSync('/usr/lib/chromium/chromium')){
   // Run the actual script delivered by the entrypoint against a minimal DOM in
   // environments without Chromium. It exercises event handlers, not CSS.
   class Node{
     constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.style={};this.dataset={};this.attr={};this.value='';this.checked=false;this.hidden=false;this.txt='';}
     set textContent(t){this.txt=String(t);this.children=[];}
     get textContent(){return this.txt+this.children.map(x=>x.textContent).join('');}
     append(...items){this.children.push(...items);}
     replaceChildren(...items){this.children=items;this.txt='';}
     get options(){return this.children;}
     remove(i){this.children.splice(i,1);}
     setAttribute(k,v){this.attr[k]=String(v);}
     scrollIntoView(){}
   }
   const ids=new Map(),html=m.page();
   for(const match of html.matchAll(/<([a-z]+)[^>]*?\bid=(?:"([^"]+)"|([a-zA-Z0-9_-]+))/g))ids.set(match[2]||match[3],new Node(match[1]));
   const $=id=>ids.get(id);
   $('filter').append(new Node('option'),new Node('option'));
   const fetch=async()=>({ok:true,json:async()=>agent});
   const document={getElementById:$,createElement:t=>new Node(t),createTextNode:t=>{const n=new Node('text');n.textContent=t;return n;}};
   const script=html.match(/<script>([\s\S]+)<\/script>/)[1];let writes=0;
   vm.runInNewContext(script,{document,fetch:async(u,o)=>{if(o?.method==='POST')writes++;return fetch();},sessionStorage:{getItem:()=>null},localStorage:{getItem:()=>null},confirm:()=>false,Date,console});
   await new Promise(r=>setImmediate(r));
   assert.equal($('contactQueue').children.length,3);
   assert.match($('status').textContent,/3 displayed contacts · 5 matching records · 2 possible duplicate groups/);
   const visible=()=>$('list').children.find(n=>n.tagName==='ARTICLE'&&!n.hidden);
   $('contactQueue').children.find(n=>n.textContent.includes('Synthetic Person · New · 2 records')).onclick();
   assert.match(visible().textContent,/Possible duplicate group · 2 separate records/);
   const group=visible().children.find(n=>n.className==='duplicate-group');
   group.children.find(n=>n.tagName==='BUTTON'&&n.textContent.includes('2026-01-02')).onclick();
   assert.match(visible().textContent,/Original B note/);
   assert.match(visible().textContent,/Record appointment \/ referral \(1\)/);
   $('duplicates').checked=true;$('duplicates').onchange();assert.equal($('contactQueue').children.length,3);
   $('linked').checked=true;$('linked').onchange();assert.ok($('contactQueue').children.some(x=>x.textContent.includes('Synthetic Consolidated')));
   assert.equal(writes,0);
   console.log('PASS: actual Client Management page script, API role scope, group selection, separate notes and events, same-name separate, same-number format, same ID repeated, consolidated toggle, zero writes. Chromium unavailable; visual CSS/mobile layout not browser-verified.');
   return;
 }
 const {chromium}=require('playwright');
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});try{
 for(const viewport of [{width:1280,height:850},{width:390,height:844}]){
  const page=await browser.newPage({viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://crm-test.invalid/**',async route=>{const u=new URL(route.request().url());if(route.request().method()!=='GET')throw Error('Unexpected write');if(u.pathname==='/client-relationships')return route.fulfill({status:200,contentType:'text/html',body:m.page()});if(u.pathname==='/api/crm/client-relationships')return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(agent)});return route.abort();});
  await page.goto('https://crm-test.invalid/client-relationships');await page.waitForSelector('#contactQueue button');
  assert.equal(await page.locator('#contactQueue button').count(),3); // two grouped pairs and a same-name distinct contact; consolidated hidden
  assert.match(await page.locator('#status').innerText(),/3 displayed contacts · 5 matching records · 2 possible duplicate groups/);
  await page.locator('#contactQueue button').filter({hasText:'Synthetic Person · New · 2 records'}).click();
  const visible=()=>page.locator('#list article:visible');
  assert.equal(await visible().count(),1);assert.match(await visible().innerText(),/Possible duplicate group · 2 separate records/);
  await visible().locator('.duplicate-group button').filter({hasText:'2026-01-02'}).click();
  await visible().locator('summary').filter({hasText:'Original record notes'}).click();
  assert.match(await visible().innerText(),/Original B note/);assert.equal(await visible().locator('summary').filter({hasText:'Record appointment / referral (1)'}).count(),1);
  await page.locator('#duplicates').check();assert.equal(await page.locator('#contactQueue button').count(),3); // name-only review is still available, not grouped
  await page.locator('#linked').check();assert.ok((await page.locator('#contactQueue button').allTextContents()).some(x=>x.includes('Synthetic Consolidated')));
  assert.deepEqual(errors,[]);assert.equal(writes,0);await page.close();
 }
 }finally{await browser.close();}
 console.log('PASS: actual Client Management entry, API auth scope, desktop and mobile grouping, review individual notes/outcomes, same-name separate, same-number format, same-record repeated, consolidated toggle, zero writes.');
})().catch(e=>{console.error(e);process.exitCode=1;});
