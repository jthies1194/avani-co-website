'use strict';
const crypto=require('node:crypto');
const ISS='https://token.actions.githubusercontent.com';
const AUD='https://bamacoast.com/api/internal/community-video';
const REPO='jthies1194/avani-co-website';
const WF=REPO+'/.github/workflows/community-video.yml@refs/heads/main';
function verifier(fetcher=fetch,clock=()=>Date.now()){
 let cache=[],expires=0,refresh;
 async function keys(){
  if(clock()<expires)return cache;
  if(!refresh)refresh=(async()=>{
   const r=await fetcher(ISS+'/.well-known/jwks',{redirect:'error',signal:AbortSignal.timeout(7000)});
   if(!r.ok)throw Error('Issuer keys unavailable');
   const raw=await r.text();if(raw.length>200000)throw Error('Issuer data too large');
   const data=JSON.parse(raw);if(!Array.isArray(data.keys)||data.keys.length>20)throw Error('Invalid issuer keys');
   cache=data.keys.filter(k=>k.kty==='RSA'&&typeof k.kid==='string'&&(k.use===undefined||k.use==='sig')&&(k.alg===undefined||k.alg==='RS256'));
   expires=clock()+10*60*1000;return cache;
  })().finally(()=>refresh=null);
  return refresh;
 }
 return async header=>{
  try{
   if(typeof header!=='string'||header.length>12000||!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(header))return false;
   const parts=header.slice(7).split('.'),h=JSON.parse(Buffer.from(parts[0],'base64url')),p=JSON.parse(Buffer.from(parts[1],'base64url'));
   const now=Math.floor(clock()/1000);
   if(h.alg!=='RS256'||typeof h.kid!=='string'||p.iss!==ISS||p.aud!==AUD||p.repository!==REPO||p.repository_id!=='1335283679'||p.repository_owner_id!=='317374797'||p.ref!=='refs/heads/main'||p.workflow_ref!==WF||p.runner_environment!=='github-hosted'||!['schedule','workflow_dispatch','push'].includes(p.event_name)||p.head_ref||p.base_ref||!Number.isFinite(p.exp)||!Number.isFinite(p.iat)||!Number.isFinite(p.nbf)||p.exp<=now||p.nbf>now+30||p.iat>now+30||now-p.iat>600||p.exp-p.iat>600)return false;
   const k=(await keys()).find(k=>k.kid===h.kid);if(!k)return false;
   return crypto.verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),crypto.createPublicKey({key:k,format:'jwk'}),Buffer.from(parts[2],'base64url'));
  }catch{return false;}
 };
}
module.exports={verifier,ISS,AUD,REPO,WF};
