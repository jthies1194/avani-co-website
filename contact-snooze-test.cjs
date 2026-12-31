'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {keyOf,active,scoped,install,isNew}=require('./contact-snooze');
const t=Date.parse('2026-12-31T03:45:00Z');let now=t;
const rows={new:{id:'new',stage:'New',assignedAgentId:'a'},touched:{id:'touched',stage:'Contacted',firstTouchAt:'2026-12-01',assignedAgentId:'a'},other:{id:'other',stage:'New',assignedAgentId:'b'},merged:{id:'merged',assignedAgentId:'a',relationship:{mergeInto:'new'}}};
assert.equal(isNew(rows.new),true);assert.equal(isNew(rows.touched),false);assert.equal(isNew(rows.merged),false);
const a={role:'agent',agentId:'a'},b={role:'agent',agentId:'b'},broker={role:'broker',agentId:'broker'};
assert.notEqual(keyOf(a),keyOf(b));assert.match(keyOf(a),/^contactSnooze:[a-f0-9]{64}$/);
const leadSnapshot=JSON.stringify(rows);
let route,writes=0,readCount=0,store=new Map(),fail=false;
install({app:{post:(p,h)=>{assert.equal(p,'/api/crm/lead/:id/inbox-snooze');route=h;}},requireSession:async req=>req.session,contact:async(sess,id)=>rows[id]&&(sess.role==='broker'||rows[id].assignedAgentId===sess.agentId)?{value:rows[id]}:null,read:async k=>{readCount++;return store.get(k)||null;},insert:async(k,v)=>{if(fail||store.has(k))return false;store.set(k,v);writes++;return true;},cas:async(k,old,v)=>{if(fail||store.get(k)!==old)return false;store.set(k,v);writes++;return true;},now:()=>now});
const call=async(id,session,minutes)=>{let status=200,payload;const res={status(s){status=s;return this},set(){return this},json(d){payload=d;return this}};await route({params:{id},session,body:{minutes}},res);return{status,payload};};
(async()=>{
 assert.equal((await call('new',{role:'admin',agentId:'a'},30)).status,403);assert.equal((await call('other',a,30)).status,409);assert.equal((await call('new',a,999)).status,400);assert.equal((await call('merged',a,30)).status,409);assert.equal((await call('touched',a,30)).status,409);assert.equal(writes,0);assert.equal(readCount,0);
 let r=await call('new',a,30);assert.equal(r.status,200);assert.equal(Date.parse(r.payload.until),t+30*60000);assert.equal(writes,1);
 assert.equal(scoped(store.get(keyOf(a)),Object.values(rows),now).length,1);assert.deepEqual(scoped(store.get(keyOf(a)),[rows.other],now),[]);assert.equal(scoped(store.get(keyOf(b)),Object.values(rows),now).length,0);
 r=await call('new',broker,120);assert.equal(Date.parse(r.payload.until),t+120*60000);assert.equal(Date.parse(store.get(keyOf(a)).entries[0].until),t+30*60000);
 now=t+31*60000;assert.equal(active(store.get(keyOf(a)),now).length,0);assert.equal(active(store.get(keyOf(broker)),now).length,1);
 r=await call('new',broker,0);assert.equal(r.payload.until,null);assert.equal(active(store.get(keyOf(broker)),now).length,0);assert.equal(scoped(store.get(keyOf(broker)),Object.values(rows),now).length,1,'explicitly resumed contact remains available without reviving historical backlog');assert.equal(scoped(store.get(keyOf(broker)),Object.values(rows),now+25*3600000).length,0,'resumed alert ages out');
 fail=true;r=await call('new',a,1440);assert.equal(r.status,409);fail=false;assert.equal(active(store.get(keyOf(a)),now).length,0);
 assert.equal(JSON.stringify(rows),leadSnapshot,'lead state and first-touch status never change');
 const server=fs.readFileSync('server.js','utf8'),html=fs.readFileSync('public/index.html','utf8');
 assert.match(server,/contactProfile\|contactSnooze/);assert.match(server,/crmContactSnooze\.scoped\(await searchRecRead\(crmContactSnooze\.keyOf\(sess\)\),leads\)/);
 assert.match(html,/Snooze alert/);assert.match(html,/Close for now/);assert.match(html,/Show now/);assert.match(html,/newContactInboxRender\(data.leads,identity,epoch,data.inboxSnoozes,data.inboxHandled\)/);assert.match(html,/awake=all.filter\(l=>!nciSnoozed.has/);assert.match(html,/nciSnoozeTimer=setTimeout/);
 // Execute the actual dashboard rendering function with synthetic contacts and a fixed clock.
 const elements=new Map();
 class El {
  constructor(tag){this.tag=tag;this.children=[];this.className='';this.hidden=false;this.style={};this.textContent='';this.classList={toggle:()=>{}};}
  append(...a){this.children.push(...a)} appendChild(e){this.children.push(e);return e} replaceChildren(...a){this.children=a}
  setAttribute(){} querySelector(sel){return this.children.find(e=>'.'+e.className===sel)||null}
  get text(){return [this.textContent,...this.children.map(x=>x.text||'')].join(' ')}
 }
 const root=new El('section');elements.set('new-contact-inbox',root);
 const fixed=Date.parse('2026-12-31T06:40:00Z');
 class FakeDate extends Date {static now(){return fixed}}
 const dashboard={Date:FakeDate,document:{getElementById:id=>elements.get(id),createElement:t=>new El(t)},Map,Set,Math,JSON,Number,Array,String,nciWho:()=> 'broker:broker',nciIdentity:'broker:broker',nciEpoch:1,nciRangeDays:1,nciAllRecent:false,nciQuery:'',nciRowsCache:[],nciSnoozed:new Map(),nciDue:new Map(),nciHandled:new Map(),nciHandledUnavailable:false,nciSnoozeTimer:null,nciRenderKey:'',nciLeadIds:new Set(),nciContacts:new Map(),currentAgent:{role:'broker',id:'broker'},nciText:(tag,text,cls)=>Object.assign(new El(tag),{textContent:text,className:cls||''}),nciHead:(el,title)=>{const e=new El('div');e.className='nci-head';e.append(dashboard.nciText('h2',title));el.append(e);},nciSource:l=>l.source||'New inquiry',crmCallbackLabel:()=>'',nciSnoozeControl:()=>new El('snooze'),clearTimeout:()=>{},setTimeout:()=>1,showCrmSection:id=>dashboard.opened=id};
 vm.createContext(dashboard);vm.runInContext(html.slice(html.indexOf('function newContactInboxRender('),html.indexOf('async function newContactInboxRefresh(')),dashboard);
 const old=Array.from({length:265},(_,i)=>({id:'old'+i,name:'Historical '+i,createdAt:'2026-08-31T02:36:00Z',stage:'New'}));
 dashboard.newContactInboxRender(old,'broker:broker',1,[]);
 assert.match(root.text,/No new contacts in the last 24 hours/);assert.doesNotMatch(root.text,/Historical|265|awaiting first contact/);assert.equal(dashboard.nciContacts.size,0);
 const fresh={id:'fresh',name:'Fresh Buyer',createdAt:'2026-12-30T23:15:00Z',stage:'New'};
 const f2={id:'fresh2',name:'Second Buyer',createdAt:'2026-12-31T06:30:00Z',stage:'New'};
 dashboard.newContactInboxRender([...old,fresh,f2], 'broker:broker',1,[]);
 assert.match(root.text,/2 new contacts in the last 24 hours/);assert.match(root.text,/Fresh Buyer/);assert.doesNotMatch(root.text,/Historical/);
 dashboard.newContactInboxRender([...old,fresh,f2], 'broker:broker',1,[{id:'fresh2',until:'2026-12-31T07:40:00Z'},{id:'old3',until:'2026-12-31T06:20:00Z'}]);
 assert.match(root.text,/1 new contact in the last 24 hours/);assert.match(root.text,/Snoozed follow-ups ready/);assert.match(root.text,/Historical 3/);assert.doesNotMatch(root.text,/Historical 4/);assert.match(root.text,/Snoozed contacts/);
 root.querySelector('.nci-head').children.at(-1).onclick();assert.equal(dashboard.opened,'sec-leads');
 const past=(id,days,other={})=>({id,name:id,createdAt:new Date(fixed-days*86400000).toISOString(),stage:'New',assignedAgentId:'broker',...other});
 const dated=[fresh,f2,past('two days',2),past('six days',6),past('thirteen days',13),past('twenty nine days',29),past('too old',31,{name:'Old Contact',email:'old@example.invalid',accountPhone:'251-555-1234'}),past('contacted',2,{firstTouchAt:fresh.createdAt,stage:'Engaged'}),past('merged',2,{relationship:{mergeInto:'fresh'}}),past('future',-1)];
 dashboard.newContactInboxRender([fresh,f2], 'broker:broker',1,[],[{id:'fresh',kind:'email-accepted',at:fresh.createdAt},{id:'fresh2',kind:'alert-configured',at:f2.createdAt}]);
 assert.match(root.text,/No new contacts in the last 24 hours/);assert.equal(dashboard.nciContacts.size,0);
 const handledSelect=root.querySelector('.nci-filters').children[1].children[0];handledSelect.value='1';handledSelect.onchange();
 assert.match(root.text,/2 contacts in the last 24 hours/);assert.match(root.text,/Email accepted/);assert.match(root.text,/Listing alert set up by agent/);
 const resetFilter=root.querySelector('.nci-filters').children[1].children[0];resetFilter.value='0';resetFilter.onchange();
 dashboard.newContactInboxRender([fresh,f2], 'broker:broker',1,[],null);assert.match(root.text,/could not be verified/);assert.match(root.text,/2 new contacts/);
 const original=JSON.stringify(dated);
 dashboard.newContactInboxRender(dated,'broker:broker',1,[],[]);
 const pick=(idx,value)=>{const select=root.querySelector('.nci-filters').children[idx].children[0];select.value=String(value);select.onchange();};
 pick(0,3);assert.match(root.text,/3 new contacts in the last 3 days/);assert.match(root.text,/two days/);assert.doesNotMatch(root.text,/six days|contacted|merged|future/);
 pick(0,7);assert.match(root.text,/4 new contacts in the last 7 days/);
 pick(0,14);assert.match(root.text,/5 new contacts in the last 14 days/);
 pick(0,30);assert.match(root.text,/6 new contacts in the last 30 days/);assert.doesNotMatch(root.text,/too old|merged|future/);
 pick(1,1);assert.match(root.text,/7 contacts in the last 30 days/);assert.match(root.text,/Previously contacted/);assert.ok(dashboard.nciContacts.has('contacted'));
 pick(1,0);pick(0,1);assert.match(root.text,/2 new contacts in the last 24 hours/);
 const search=value=>{const form=root.querySelector('.nci-search');form.children[0].value=value;form.onsubmit({preventDefault(){}});};
 search('old contact');assert.match(root.text,/1 contact found/);assert.ok(dashboard.nciContacts.has('too old'));assert.doesNotMatch(root.text,/Fresh Buyer/);
 search('OLD@EXAMPLE.INVALID');assert.ok(dashboard.nciContacts.has('too old'));
 search('(251) 555-1234');assert.ok(dashboard.nciContacts.has('too old'));
 search('contacted');assert.ok(dashboard.nciContacts.has('contacted'));assert.match(root.text,/Previously contacted/);
 search('merged');assert.match(root.text,/No contacts found/);assert.equal(dashboard.nciContacts.size,0);
 root.querySelector('.nci-search').children.at(-1).onclick();assert.match(root.text,/2 new contacts in the last 24 hours/);
 dashboard.currentAgent.role='agent';dashboard.newContactInboxRender(dated,'broker:broker',1,[],[]);pick(0,30);assert.equal(dashboard.nciContacts.size,4);assert.ok(!dashboard.nciContacts.has('fresh'));
 assert.equal(JSON.stringify(dated),original);
 assert.equal(old.length,265);assert.ok(old.every(l=>l.stage==='New'&&!l.firstTouchAt));
 console.log('PASS per-agent scoped snooze, expiry, resume, merged/touched/unauthorized rejection, conflicts, no change to lead stage or first-touch data, visible UI and recheck wiring.');
})().catch(e=>{console.error(e);process.exitCode=1});
