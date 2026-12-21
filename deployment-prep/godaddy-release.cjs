'use strict';
// Explicit release runner for existing BamaCoast. Never creates apps, changes
// subscriptions, connects domains, manages secrets, or reads email.
const {randomUUID}=require('node:crypto');
const APP='NODEJS-9zjm02aynt',APP_NAME='bamacoast-backend',REPO='jthies1194/avani-co-website',BRANCH='fresh-growth-2026-12-20',HOST='https://api.godaddy.com/v1/hosting/apps/'+APP,GH='https://api.github.com/repos/'+REPO+'/branches/'+BRANCH;
const validId=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
const requireThat=(v,message)=>{if(!v)throw Error(message)};
async function run({mode='check',token,sha,net=fetch,wait=ms=>new Promise(r=>setTimeout(r,ms)),log=console.log}){
 requireThat(['check','publish'].includes(mode),'Invalid mode');
 requireThat(typeof token==='string'&&token.length>20,'GoDaddy deployment credential missing');
 requireThat(/^[a-f0-9]{40}$/.test(sha||''),'Expected exact GitHub commit');
 async function request(url,{method='GET',body,authenticated=true}={}){
  requireThat(authenticated?url.startsWith(HOST):url===GH,'Blocked unexpected destination');
  const headers=authenticated?{Authorization:'Bearer '+token}:{Accept:'application/vnd.github+json'};
  if(method!=='GET')headers['Idempotency-Key']=randomUUID();
  if(body!==undefined)headers['Content-Type']='application/json';
  const r=await net(url,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
  requireThat(r.ok,method+' failed: HTTP '+r.status+' (no automatic retry or plan changes)');
  return r.json();
 }
 const head=async()=>{const b=await request(GH,{authenticated:false});requireThat(b.commit?.sha===sha,'Release branch changed; stop without publishing')};
 await head();const app=await request(HOST);
 requireThat(app.id===APP&&app.name===APP_NAME&&app.appType==='NODEJS','Wrong application');
 requireThat(app.source==='GITHUB'&&app.sourceDetails?.repositoryFullName===REPO&&app.sourceDetails?.branch===BRANCH,'Unexpected source configuration');
 const status=()=>request(HOST+'/status');
 const first=await status();
 requireThat(first.variants?.some(v=>v.variant==='PUBLISH'&&v.status==='ACTIVE'),'Live app not healthy; stop');
 if(mode==='check'){log('Verified exact existing Node.js application and GitHub branch; no writes.');return}
 const poll=async(path,idField,id)=>{requireThat(validId(id),'Missing operation ID; never retry a write');for(let i=0;i<48;i++){const x=await request(HOST+path+id);requireThat(x[idField]===id,'Mismatched operation');if(x.status==='COMPLETED')return x;requireThat(['PENDING','IN_PROGRESS','RUNNING','BUILDING','DEPLOYING'].includes(x.status),'Provider operation not complete: '+String(x.status).slice(0,30));await wait(7500)}throw Error('Timed out; check provider operation, do not repeat write')};
 const start=await request(HOST+'/imports',{method:'POST',body:{repositoryFullName:REPO,branch:BRANCH}});
 const imported=await poll('/imports/','importId',start.importId);
 requireThat(imported.gitHash===sha,'Preview source hash does not exactly match approved release');
 requireThat((await status()).variants?.some(v=>v.variant==='PREVIEW'&&v.status==='ACTIVE'&&v.lifecycleState==='running'),'Preview not verified healthy');
 await head();
 const deployment=await request(HOST+'/deployments',{method:'POST'});
 const published=await poll('/deployments/','deploymentId',deployment.deploymentId);
 requireThat(published.gitHash===sha,'Deployment hash mismatch; inspect production; no retries');
 requireThat((await status()).variants?.some(v=>v.variant==='PUBLISH'&&v.status==='ACTIVE'&&v.lifecycleState==='running'),'Production runtime not healthy');
 const live=await net('https://bamacoast.com/instagram',{redirect:'error',signal:AbortSignal.timeout(20000)});
 requireThat(live.ok&&(await live.text()).includes('Homes from Instagram | BamaCoast'),'Live site check failed');
 log('Verified production release '+sha+'; BamaCoast is healthy.');
}
if(require.main===module){const fs=require('node:fs');let mode='check';try{mode=JSON.parse(fs.readFileSync('.github/bamacoast-release-request.json','utf8')).mode}catch{};const token=process.env.GODADDY_DEPLOY_PAT,sha=process.env.GITHUB_SHA;run({mode,token,sha}).catch(e=>{console.error(String(e.message).replace(/gd_pat_[A-Za-z0-9_-]+/g,'[redacted]'));process.exitCode=1})}
module.exports={run,APP,APP_NAME,REPO,BRANCH,HOST,GH};
