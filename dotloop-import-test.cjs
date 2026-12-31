'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),m=require('./dotloop-import');
const owner='agent',other='other';
const existing=[{id:'old',email:'existing@example.invalid',assignedAgentId:owner,notes:'Original history'},{id:'other',email:'shared@example.invalid',assignedAgentId:other}];
const planned=m.plan([{email:' Existing@example.invalid '},{email:'new@example.invalid'},{email:' NEW@example.invalid '},{email:'shared@example.invalid'},{email:'invalid'}],existing,owner);
assert.deepEqual(planned.map(r=>r.status),['duplicate','ready','duplicate','ready','invalid']);
assert.equal(planned[1].lead.email,'new@example.invalid');assert.equal(planned[1].lead.assignedAgentId,owner);assert.equal(planned[1].lead.drip,undefined);assert.equal(planned[1].lead.consentAt,undefined);
const base={name:'Example',email:'example@example.invalid',assignedAgentId:owner,source:'dotloop',stage:'New',notes:''};
const primary={...base,id:'a',createdAt:'2026-08-31T00:00:00Z'},copy={...base,id:'z',createdAt:'2026-08-31T00:01:00Z'};
const different=[{...copy,id:'notes',notes:'Preserve'},{...copy,id:'otherowner',assignedAgentId:other},{...copy,id:'differentemail',email:'different@example.invalid'},{...copy,id:'differentname',name:'Another'},{...copy,id:'otherSource',source:'quiz-buyer'},{...copy,id:'noOwner',assignedAgentId:''},{...copy,id:'activity',firstTouchAt:'2026-09-01'}];
assert.deepEqual(m.distinctImportedContacts([copy,...different,primary]).map(x=>x.id),[...different.map(x=>x.id),'a']);
assert.deepEqual(m.distinctImportedContacts([primary,copy]).map(x=>x.id),['a']);
assert.equal(copy.id,'z');assert.equal(copy.notes,'');
const server=fs.readFileSync('server.js','utf8');
assert.match(server,/contactSnooze\|contactDuplicateArchive/);
assert.match(server,/distinctImportedContacts\(await crmLeadRows\(sess\)\)/);
assert.match(server,/contactDuplicateArchive:'\+String\(key\)\.slice\(5\)/);
assert.match(fs.readFileSync('client-relationships.js','utf8'),/contactGroups\(require\('.\/dotloop-import'\)\.distinctImportedContacts/);
const routes={};let rows=[...existing],reads=0,writes=0,failRead=false,failWrite=false;
m.install({app:{post:(p,f)=>routes[p]=f},requireSession:async(req,res)=>{if(!req.session){res.status(401).json({});return null;}return req.session;},bboAuthorized:s=>['broker','agent'].includes(s.role),read:async s=>{reads++;if(failRead)throw Error('read');return rows.filter(x=>x.assignedAgentId===s.agentId)},insert:async l=>{if(failWrite)throw Error('write');if(rows.some(x=>x.id===l.id))return false;rows.push(l);writes++;return true;}});
const session={role:'agent',agentId:owner};
async function call(endpoint,data,s=session){let status=200,out;const res={status:n=>(status=n,res),json:d=>out=d};await routes['/api/crm/dotloop-import/'+endpoint]({session:s,body:{rows:data}},res);return {status,out}}
(async()=>{
 const inputs=[{name:'New',email:'New@example.invalid'},{name:'Existing',email:'existing@example.invalid'}];
 let r=await call('preview',inputs);assert.deepEqual(r.out.results.map(x=>x.status),['ready','duplicate']);assert.equal(writes,0);
 rows.push({id:'added-after-preview',email:'new@example.invalid',assignedAgentId:owner,notes:'Keep this'});r=await call('commit',inputs);assert.deepEqual(r.out.results.map(x=>x.status),['duplicate','duplicate']);assert.equal(writes,0);assert.equal(reads,2);
 const race=[{name:'Race',email:'race@example.invalid',assignedAgentId:other,source:'attacker',drip:{campaign:'should be ignored'}}];
 const [a,b]=await Promise.all([call('commit',race),call('commit',race)]);
 assert.deepEqual([a.out.results[0].status,b.out.results[0].status].sort(),['added','duplicate']);assert.equal(writes,1);
 assert.equal(rows.find(x=>x.email==='race@example.invalid').assignedAgentId,owner);assert.equal(rows.find(x=>x.email==='race@example.invalid').drip,undefined);
 r=await call('preview',[{email:'shared@example.invalid'}]);assert.equal(r.out.results[0].status,'ready'); // no cross-owner leakage
 assert.equal((await call('commit',race,{role:'admin',agentId:owner})).status,403);
 failRead=true;assert.equal((await call('commit',[{email:'readfail@example.invalid'}])).status,503);assert.equal(writes,1);failRead=false;
 failWrite=true;r=await call('commit',[{email:'savefail@example.invalid'}]);assert.equal(r.out.results[0].status,'failed');assert.equal(writes,1);failWrite=false;
 // Use actual imported-contact UI script and exact production module.
 const html=fs.readFileSync('public/index.html','utf8'),script=html.slice(html.indexOf('let dlRows = []'),html.indexOf('</script>',html.indexOf('let dlRows = []')));
 const dom={'dl-paste':{value:'* Existing\nexisting@example.invalid\n* Fresh\nfresh@example.invalid'},'dl-rows':{innerHTML:'',textContent:''}};
 const sent=[],toasts=[];
 const context={document:{getElementById:id=>dom[id]},fetch:async(url,opt)=>{const endpoint=url.split('/').at(-1);sent.push(endpoint);const result=await call(endpoint,JSON.parse(opt.body).rows);return {ok:result.status===200,json:async()=>result.out};},escapeHtml:v=>String(v),showToast:v=>toasts.push(v),confirm:()=>true,DASH_LEADS:[],console};
 vm.runInNewContext(script,context);context.dlParse();await new Promise(r=>setImmediate(r));
 assert.deepEqual(sent,['preview']);assert.match(dom['dl-rows'].innerHTML,/1 already in your list/);
 rows.push({id:'concurrent-manual',email:'fresh@example.invalid',assignedAgentId:owner,notes:'Do not replace'});await context.dlSave();assert.deepEqual(sent,['preview','commit']);assert.match(toasts.at(-1),/0 added · 1 already existed/);assert.equal(rows.find(x=>x.id==='concurrent-manual').notes,'Do not replace');
 assert.equal(writes,1);
 console.log('PASS: fresh preview and commit read, stale DASH_LEADS ignored, duplicate pasted rows, repeat & concurrent deterministic insert-only, same-owner check, no cross-role disclosure, no mutation of existing records, read/write failure, no outreach.');
})().catch(e=>{console.error(e);process.exitCode=1});
