'use strict';
const assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),m=require('./builder-suggestions'),d=require('./discovery');
(async()=>{
 assert.equal(m.prepare({name:' ' }),null);assert.equal(m.prepare({name:'x'.repeat(101)}),null);assert.equal(m.prepare({name:'<script>'}),null);
 const data=new Map(),notes=[];let now=0;
 const service=m.create({rate:m.createRate(()=>now),now:()=>new Date(now).toISOString(),insert:async(k,v)=>{if(data.has(k))return 'duplicate';data.set(k,v);return true;},list:async()=>[...data.values()],read:async k=>data.get(k),update:async(k,v)=>{data.set(k,v);return true;},notify:async v=>notes.push(v)});
 const r=await service.submit({name:'  Sample Home Builders ',town:' Foley '},'one');assert.equal(r.status,200);assert.equal(data.size,1);assert.equal((await service.staffList())[0].name,'Sample Home Builders');assert.equal((await service.staffList())[0].town,'Foley');assert.equal(notes.length,1);
 assert.equal((await service.submit({name:'sample home builders',town:'foley'},'one')).duplicate,true);assert.equal(data.size,1);assert.equal(notes.length,1);
 assert.equal((await service.submit({name:'X'},'one')).status,400);assert.equal((await service.submit({name:'Another builder',websiteConfirm:'bot'},'one')).status,400);
 const id=(await service.staffList())[0].id;assert.equal((await service.setStatus(id,'archive')).status,200);assert.equal((await service.staffList())[0].archived,true);assert.equal((await service.staffList())[0].read,true);assert.equal((await service.setStatus('bad','read')).status,400);
 for(let i=0;i<3;i++)assert.equal((await service.submit({name:'Example '+i,town:'Foley'},'one')).status,200);assert.equal((await service.submit({name:'Limit reached'},'one')).status,429);
 now=3600000;assert.equal((await service.submit({name:'Next hour'},'one')).status,200);
 const hub=d.render(d.pages.find(x=>x.kind==='builders'),[],'Accuracy','IDX',false,'ready');assert.match(hub,/Know a builder we missed/);assert.match(hub,/not an all-inclusive list/);assert.match(hub,/No account or contact information needed/);
 let handler,reset=false,sent;
 const form={addEventListener:(_,f)=>handler=f,reset:()=>reset=true},button={},status={};
 class FD{get(k){return {name:'New Example',town:'Daphne',websiteConfirm:''}[k]}}
 vm.runInNewContext(hub.match(/<script>([\s\S]+)<\/script>/)[1],{location:{search:'',pathname:'/discover/custom-builders',origin:'https://bamacoast.com'},URL,URLSearchParams,Blob,FormData:FD,document:{referrer:'',body:{dataset:{campaign:'fixture'}},querySelectorAll:()=>[],getElementById:k=>({'builder-suggestion':form,'builder-suggest-send':button,'builder-suggest-status':status}[k])},navigator:{sendBeacon(){}},fetch:async(url,opt)=>{sent={url,body:JSON.parse(opt.body)};return {ok:true,json:async()=>({ok:true})}}});
 await handler({preventDefault(){}});assert.equal(sent.url,'/api/builder-suggestions');assert.equal(sent.body.name,'New Example');assert(reset);assert.match(status.textContent,/Thank you/);assert.equal(button.disabled,false);
 const server=fs.readFileSync('server.js','utf8'),home=fs.readFileSync('public/index.html','utf8');
 assert.match(server,/\^builderSuggestion:/);assert.match(server,/app\.get\('\/api\/builder-suggestions'[\s\S]*?if\(!isStaff\(sess\)\)/);assert.match(server,/app\.post\('\/api\/builder-suggestions\/:id\/status'[\s\S]*?if\(!isStaff\(sess\)\)/);assert.match(home,/ideaAll\.filter\(i=>i\?\.source!=='builder-suggestion'\)/);
 console.log('PASS builder suggestion validation, durable insert/dedupe, rate limits, archive, responsive public form, private review integration; no live requests or sends.');
})().catch(e=>{console.error(e);process.exitCode=1});
