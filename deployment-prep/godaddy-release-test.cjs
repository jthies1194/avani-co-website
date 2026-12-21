'use strict';
const assert=require('node:assert/strict'),m=require('./godaddy-release.cjs'),sha='a'.repeat(40),releaseProof='commission-20261221-test';
const app={id:m.APP,name:m.APP_NAME,appType:'NODEJS',source:'GITHUB',sourceDetails:{repositoryFullName:m.REPO,branch:m.BRANCH}},status={variants:[{variant:'PREVIEW',status:'ACTIVE',lifecycleState:'running'},{variant:'PUBLISH',status:'ACTIVE',lifecycleState:'running'}]};
let calls=[],wrongHash=false,wrongApp=false,wrongHead=false,omittedHash=false,wrongProof=false;
const net=async(url,opt={})=>{calls.push({url,method:opt.method,body:opt.body,headers:opt.headers});let out;
 if(url===m.GH){assert(!opt.headers.Authorization);out={commit:{sha:wrongHead?'b'.repeat(40):sha}}}
 else if(url===m.HOST)out={...app,id:wrongApp?'different':app.id};
 else if(url===m.HOST+'/status')out=status;
 else if(url===m.HOST+'/imports'&&opt.method==='POST')out={importId:'import123',status:'PENDING'};
 else if(url===m.HOST+'/imports/import123')out={importId:'import123',status:'COMPLETED',gitHash:wrongHash?'b'.repeat(40):omittedHash?undefined:sha};
 else if(url===m.HOST+'/deployments'&&opt.method==='POST')out={deploymentId:'deploy1',status:'PENDING'};
 else if(url===m.HOST+'/deployments/deploy1')out={deploymentId:'deploy1',status:'COMPLETED',gitHash:omittedHash?undefined:sha};
 else if(url==='https://bamacoast.com/bamacoast-release-proof.json?release='+releaseProof){assert(!opt.headers?.Authorization);return new Response(JSON.stringify({release:wrongProof?'old':releaseProof}))}
 else if(url==='https://bamacoast.com/instagram'){assert(!opt.headers?.Authorization);return new Response('Homes from Instagram | BamaCoast')}
 else throw Error('Unexpected URL');
 return new Response(JSON.stringify(out));};
const d={token:'fixture-not-a-secret-token-123',sha,releaseProof,net,wait:async()=>{},log:()=>{}};
(async()=>{await m.run(d);assert.equal(calls.filter(x=>x.method==='POST').length,0);calls=[];wrongHead=true;await assert.rejects(m.run({...d,mode:'publish'}));assert.equal(calls.filter(x=>x.method==='POST').length,0);wrongHead=false;calls=[];wrongApp=true;await assert.rejects(m.run({...d,mode:'publish'}));assert.equal(calls.filter(x=>x.method==='POST').length,0);wrongApp=false;calls=[];wrongHash=true;await assert.rejects(m.run({...d,mode:'publish'}));assert.equal(calls.filter(x=>x.method==='POST').length,1);wrongHash=false;calls=[];await m.run({...d,mode:'publish'});const writes=calls.filter(x=>x.method==='POST');assert.equal(writes.length,2);assert(writes.every(x=>x.headers['Idempotency-Key']));assert.equal(JSON.parse(writes[0].body).branch,m.BRANCH);assert.deepEqual(JSON.parse(writes[1].body),{});assert.equal(writes[1].headers['Content-Type'],'application/json');omittedHash=true;calls=[];await m.run({...d,mode:'publish'});assert.equal(calls.filter(x=>x.method==='POST').length,2);wrongProof=true;calls=[];await assert.rejects(m.run({...d,mode:'publish'}),/release proof mismatched/);assert.equal(calls.filter(x=>x.method==='POST').length,2);console.log('PASS: read-only check, exact app/branch/SHA, healthy preview and runtime, single import/publish, no credential leaks or unrelated mutations.')})().catch(e=>{console.error(e);process.exitCode=1});
