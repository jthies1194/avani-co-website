'use strict';
// Explicit release runner for existing BamaCoast. Never creates apps, changes
// subscriptions, connects domains, manages secrets, or reads email.
const {randomUUID}=require('node:crypto');
const APP='NODEJS-9zjm02aynt',APP_NAME='bamacoast-backend',REPO='jthies1194/avani-co-website',BRANCH='fresh-growth-2026-12-20',HOST='https://api.godaddy.com/v1/hosting/apps/'+APP,GH='https://api.github.com/repos/'+REPO+'/branches/'+BRANCH;
const validId=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(x);
const requireThat=(v,message)=>{if(!v)throw Error(message)};
async function run({mode='check',token,sha,releaseProof,githubToken,net=fetch,wait=ms=>new Promise(r=>setTimeout(r,ms)),log=console.log}){
 requireThat(['check','publish'].includes(mode),'Invalid mode');
 requireThat(typeof token==='string'&&token.length>20,'GoDaddy deployment credential missing');
 requireThat(/^[a-f0-9]{40}$/.test(sha||''),'Expected exact GitHub commit');
 async function request(url,{method='GET',body,authenticated=true}={}){
  requireThat(authenticated?url.startsWith(HOST):url===GH,'Blocked unexpected destination');
  const headers=authenticated?{Authorization:'Bearer '+token}:{Accept:'application/vnd.github+json',...(githubToken?{Authorization:'Bearer '+githubToken}:{})};
  if(method!=='GET'){headers['Idempotency-Key']=randomUUID();headers['x-request-id']=randomUUID();}
  if(body!==undefined)headers['Content-Type']='application/json';
  const r=await net(url,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!r.ok){let issue='';try{const e=await r.json();issue=[e.code,e.name,...(Array.isArray(e.details)?e.details.map(x=>x.issue):[])].filter(x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(x)).join(',')}catch{}throw Error((authenticated?'GoDaddy '+url.slice(HOST.length):'GitHub branch lookup')+' '+method+' failed: HTTP '+r.status+(issue?' ('+issue+')':'')+' (no automatic retry or plan changes)')}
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
 requireThat(typeof releaseProof==='string'&&/^[a-zA-Z0-9_-]{16,100}$/.test(releaseProof),'Missing exact release proof');
 const inspectHash=(v,phase)=>{if(v===null||v===undefined||v===''){log(phase+' omitted commit hash; verifying fixed branch and exact release proof');return false;}requireThat(typeof v==='string'&&/^[a-fA-F0-9]{7,40}$/.test(v)&&sha.startsWith(v.toLowerCase()),phase+' returned a different commit hash');return true};
 const poll=async(path,idField,id)=>{requireThat(validId(id),'Missing operation ID; never retry a write');for(let i=0;i<48;i++){const x=await request(HOST+path+id);requireThat(x[idField]===id,'Mismatched operation');if(x.status==='COMPLETED')return x;requireThat(['PENDING','IN_PROGRESS','RUNNING','BUILDING','DEPLOYING'].includes(x.status),'Provider operation not complete: '+String(x.status).slice(0,30));await wait(7500)}throw Error('Timed out; check provider operation, do not repeat write')};
 const start=await request(HOST+'/imports',{method:'POST',body:{repositoryFullName:REPO,branch:BRANCH}});
 const imported=await poll('/imports/','importId',start.importId);
 inspectHash(start.gitHash,'Import request');inspectHash(imported.gitHash,'Completed import');
 requireThat(imported.importType===undefined||imported.importType==='GITHUB','Unexpected import type');
 const verified=await request(HOST);requireThat(verified.id===APP&&verified.source==='GITHUB'&&verified.sourceDetails?.repositoryFullName===REPO&&verified.sourceDetails?.branch===BRANCH,'Source connection changed during import');
 const preview=(await status()).variants?.find(v=>v.variant==='PREVIEW');
 requireThat(preview?.status==='ACTIVE'&&preview.lifecycleState==='running','Preview not verified healthy');inspectHash(preview.gitHash,'Preview runtime');
 await head();
 const deployment=await request(HOST+'/deployments',{method:'POST',body:{}});
 const published=await poll('/deployments/','deploymentId',deployment.deploymentId);
 inspectHash(deployment.gitHash,'Deployment request');inspectHash(published.gitHash,'Completed deployment');
 const production=(await status()).variants?.find(v=>v.variant==='PUBLISH');requireThat(production?.status==='ACTIVE'&&production.lifecycleState==='running','Production runtime not healthy');inspectHash(production.gitHash,'Production runtime');
 // GoDaddy's import and deployment response may omit gitHash. Verify the
 // unique proof included in the exact tested commit on the public website.
 let proofOK=false;for(let i=0;i<6;i++){try{const proof=await net('https://bamacoast.com/bamacoast-release-proof.json?release='+encodeURIComponent(releaseProof),{redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Cache-Control':'no-cache'}});if(proof.ok&&(await proof.json()).release===releaseProof){proofOK=true;break}}catch{}await wait(5000)}
 requireThat(proofOK,'Production release proof mismatched; never repeat a deployment automatically');
 const live=await net('https://bamacoast.com/instagram',{redirect:'error',signal:AbortSignal.timeout(20000)});
 requireThat(live.ok&&(await live.text()).includes('Homes from Instagram | BamaCoast'),'Live site check failed');
 log('Verified production release '+sha+'; BamaCoast is healthy.');
}
if(require.main===module){const fs=require('node:fs');let mode='check',releaseProof;try{const request=JSON.parse(fs.readFileSync('.github/bamacoast-release-request.json','utf8'));mode=request.mode;releaseProof=request.release;if(mode==='publish'&&JSON.parse(fs.readFileSync('public/bamacoast-release-proof.json','utf8')).release!==releaseProof)throw Error('Proof mismatch')}catch(e){if(mode==='publish'){console.error('Invalid release proof');process.exit(1)}};const token=process.env.GODADDY_DEPLOY_PAT,sha=process.env.GITHUB_SHA;run({mode,token,sha,releaseProof,githubToken:process.env.GITHUB_REPO_TOKEN}).catch(e=>{console.error(String(e.message).replace(/gd_pat_[A-Za-z0-9_-]+/g,'[redacted]'));process.exitCode=1})}
module.exports={run,APP,APP_NAME,REPO,BRANCH,HOST,GH};
