'use strict';
const crypto=require('node:crypto'),M=require('./public/coast-compass/compass-match.js'),areas=require('./coast-compass-areas.json');
const CALLBACK_TEXT='I confirm this is my phone number and request one live call from Avani & Co Real Estate | Southern Sands about my home search. No automated calls or texts. Consent is optional and may be withdrawn.';
const PREFIX='coastCompass:',TTL=10*60*1000,SESSION=30*60*1000,HOUR=60*60*1000;
function err(status,message){return Object.assign(new Error(message),{status})}
function cleanCompassCampaign(value,now=Date.now()){
 const label=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_. -]{0,119}$/.test(x)&&!/[A-Za-z0-9]{40,}/.test(x)?x:'';
 const source=label(value?.utm_source).toLowerCase();
 const out={utm_source:/^[a-z0-9][a-z0-9_.-]{0,119}$/.test(source)?source:'unknown',landedOn:'/coast-compass/',at:new Date(now).toISOString()};
 for(const k of ['utm_medium','utm_campaign','utm_content']){const val=label(value?.[k]);if(val)out[k]=val;}
 return out;
}
function mergeCompassCampaign(existing,touch){const legacy=existing?.first||(!existing?.last&&existing?.utm_source?existing:null);return {first:legacy||touch,last:touch.utm_source==='unknown'&&existing?.last?existing.last:touch};}
const normEmail=x=>typeof x==='string'?x.trim().toLowerCase():'';
const emailOK=x=>x.length<=160&&/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(x);
const nonce=()=>crypto.randomBytes(32).toString('hex');
const validNonce=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function make({db,sendCode,query,secret,now=()=>Date.now(),newCode=()=>String(crypto.randomInt(0,1000000)).padStart(6,'0'),makeNonce=nonce}){
 if(!secret||typeof secret!=='string'||secret.length<24)throw Error('Coast Compass verification unavailable.');
 const hmac=(label,x)=>crypto.createHmac('sha256',secret).update(PREFIX+label+':'+String(x)).digest('hex');
 const safeEqual=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
 async function rate(label,value,limit){const key=PREFIX+'rate:'+label+':'+Math.floor(now()/HOUR)+':'+hmac(label,value);
  for(let i=0;i<5;i++){const v=await db.read(key);if(!v){if(await db.insert(key,{count:1,expiresAt:now()+2*HOUR}))return;continue}if(v.count>=limit)throw err(429,'Please wait before trying again.');if(await db.cas(key,v,{...v,count:v.count+1}))return}
  throw err(503,'Please try again shortly.');
 }
 async function request(email,ip){email=normEmail(email);if(!emailOK(email))throw err(400,'Enter a valid email address.');await rate('email',email,3);await rate('ip',ip||'unknown',8);await rate('global','all',120);
  const challenge=makeNonce(),code=newCode();if(!validNonce(challenge)||!/^\d{6}$/.test(code))throw err(503,'Verification is unavailable.');
  const key=PREFIX+'challenge:'+hmac('challenge',challenge),r={email,codeHash:hmac('code',challenge+':'+code),attempts:0,expiresAt:now()+TTL,used:false};
  if(!await db.insert(key,r))throw err(503,'Could not start verification.');try{await sendCode(email,code)}catch(e){await db.cas(key,r,{...r,expiresAt:now(),used:true,codeHash:null});throw err(503,'Could not send a verification email. Please try again later.');}
  return {challenge,expiresIn:TTL/1000};
 }
 async function verify(challenge,code,ip){if(!validNonce(challenge)||typeof code!=='string'||!/^\d{6}$/.test(code))throw err(400,'Enter a six-digit code.');await rate('verify-ip',ip||'unknown',25);
  const key=PREFIX+'challenge:'+hmac('challenge',challenge);
  for(let i=0;i<5;i++){let r=await db.read(key);if(!r||r.used||r.expiresAt<=now()||r.attempts>=5)throw err(400,'This code is invalid or expired. Request a new code.');
   let ok=safeEqual(r.codeHash,hmac('code',challenge+':'+code));const updated=ok?{...r,used:true,codeHash:null,verifiedAt:now()}:{...r,attempts:r.attempts+1};
   if(!await db.cas(key,r,updated))continue;
   if(!ok)throw err(400,'That verification code is incorrect or expired.');
   const token=makeNonce();if(!validNonce(token)||!await db.insert(PREFIX+'session:'+hmac('session',token),{email:r.email,expiresAt:now()+SESSION,verifiedAt:now()}))throw err(503,'Please request a new code.');
   return {token,expiresIn:SESSION/1000};
  }throw err(409,'Verification was changed. Please try again.');
 }
 async function session(token){if(!validNonce(token))throw err(401,'Verify your email to view listings.');const s=await db.read(PREFIX+'session:'+hmac('session',token));if(!s||s.expiresAt<=now()||!emailOK(s.email))throw err(401,'Your verification expired. Enter a new code.');return s}
 async function matches(token,raw,contact,recordSearch,campaign){let s=await session(token);await rate('search',s.email,30);let c;try{c=M.pickCriteria(raw||{},areas)}catch(e){throw err(400,e.message)}const r=await query(c);if(!r||!Array.isArray(r.rows))throw err(503,'Current listings are temporarily unavailable.');
  const homes=r.rows.map(row=>M.fromListing(row,areas)).filter(Boolean);
  const found=M.match(homes,c,12);
  if(recordSearch){
   const name=typeof contact?.name==='string'?contact.name.trim().slice(0,100):'',phone=typeof contact?.phone==='string'?contact.phone.trim().slice(0,40):'';
   if(phone&&!/^\+?\d{10,15}$/.test(phone.replace(/[\s().-]/g,'')))throw err(400,'Enter a valid phone number or leave it blank.');
   await recordSearch(s.email,c,{name,phone,campaign:cleanCompassCampaign(campaign,now())});
  }
  return {...found,partial:!!r.partial};
 }
 async function save(token,raw,savePreferences){const s=await session(token);await rate('save',s.email,10);let c;try{c=M.pickCriteria(raw?.criteria||{},areas)}catch(e){throw err(400,e.message)}
  const represented=raw?.represented,frequency=raw?.frequency,callback=raw?.callback,phone=String(raw?.phone||'').trim(),name=typeof raw?.name==='string'?raw.name.trim().slice(0,100):'';
  if(!['yes','no','unsure'].includes(represented)||!['none','daily','instant','weekly'].includes(frequency)||!['yes','no'].includes(callback)||callback==='yes'&&!/^\+?\d{10,15}$/.test(phone.replace(/[\s().-]/g,'')))throw err(400,'Check your agent status, alerts, and callback details.');
  if(frequency!=='none'&&raw.alertConsent!==true)throw err(400,'Please confirm that you want listing alert emails.');
  if(callback==='yes'&&raw.callbackConsent!==true)throw err(400,'Please confirm the requested callback.');
  return savePreferences(s.email,c,{name,campaign:cleanCompassCampaign(raw.campaign,now()),represented,frequency,callback,phone:callback==='yes'?phone:'',alertConsent:raw.alertConsent===true,callbackConsent:raw.callbackConsent===true,callbackText:callback==='yes'?CALLBACK_TEXT:null});
 }
 return {request,verify,matches,save,session};
}
function install({app,db,sendCode,query,secret,savePreferences,recordSearch,ipOf}){
 const noStore=res=>res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
 const bearer=req=>String(req.headers.authorization||'').startsWith('Bearer ')?String(req.headers.authorization).slice(7).trim():'';
 let svc;try{svc=make({db,sendCode,query,secret})}catch(e){svc=null;}
 function run(fn){return async(req,res)=>{noStore(res);if(!svc)return res.status(503).json({error:'Verification is temporarily unavailable.'});try{res.json(await fn(req,svc))}catch(e){res.status(e.status||503).json({error:e.status?e.message:'Could not complete this request. Please try again.'})}}}
 app.post('/api/coast-compass/request-code',run((r,s)=>s.request(r.body?.email,ipOf(r))));
 app.post('/api/coast-compass/verify-code',run((r,s)=>s.verify(r.body?.challenge,r.body?.code,ipOf(r))));
 app.post('/api/coast-compass/matches',run((r,s)=>s.matches(bearer(r),r.body?.criteria,r.body?.contact,recordSearch,r.body?.campaign)));
 app.post('/api/coast-compass/save',run((r,s)=>s.save(bearer(r),r.body,savePreferences)));
}
module.exports={make,install,PREFIX,areas,cleanCompassCampaign,mergeCompassCampaign};
