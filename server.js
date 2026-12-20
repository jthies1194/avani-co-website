'use strict';
// Isolated GoDaddy PREVIEW test server. Never publish this branch.
// No CRM, mail, campaign or social modules are loaded; never logs tokens or listing details.
const http=require('node:http'),crypto=require('node:crypto'),fs=require('node:fs');
const {createClient}=require('@supabase/supabase-js');
const {eligible}=require('./spotlights');
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
let state={mode:'ISOLATED PREVIEW - DO NOT PUBLISH',checkedAt:null,storage:'pending',mls:'pending'};
async function checkStorage(){
 const url=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_KEY;if(!url||!key)return{storage:'missing host configuration'};
 const s=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}}).storage,bucket='bamacoast-spotlight-previews';
 let b=await s.getBucket(bucket);
 if(b.error){const list=await s.listBuckets();if(list.error||!Array.isArray(list.data)||list.data.some(x=>x.id===bucket))return{storage:'bucket check failed'};const c=await s.createBucket(bucket,{public:false,fileSizeLimit:8*1024*1024,allowedMimeTypes:['video/mp4','video/webm']});if(c.error)return{storage:'private bucket creation failed'};b=await s.getBucket(bucket);}
 if(b.error||b.data?.public!==false)return{storage:'DENIED: bucket is not private'};
 const path='isolated-tests/'+crypto.randomUUID()+'.mp4',buf=Buffer.from(fs.readFileSync(__dirname+'/spotlight-host-test-fixture.b64','utf8'),'base64'),store=s.from(bucket);
 const up=await store.upload(path,buf,{contentType:'video/mp4',upsert:false});
 if(up.error)return{storage:'fixture upload failed'};
 try{const dl=await store.download(path);if(dl.error||digest(Buffer.from(await dl.data.arrayBuffer()))!==digest(buf))return{storage:'private download/hash failed'};
  const publicUrl=store.getPublicUrl(path).data.publicUrl;const denied=await fetch(publicUrl,{redirect:'error',signal:AbortSignal.timeout(10000)});if(denied.ok)return{storage:'DENIED: public access succeeded'};
  return{storage:'PASS: dedicated private bucket, upload, exact hash, anonymous access denied',privateBucket:true};
 }finally{const removed=await store.remove([path]);if(removed.error)state.cleanup='fixture cleanup failed';else state.cleanup='PASS: only generated synthetic test fixture removed';}
}
async function checkMLS(){
 const ds=process.env.BRIDGE_BALDWIN_DATASET,t=process.env.BRIDGE_BALDWIN_TOKEN;if(!ds||!t)return{mls:'missing Baldwin feed configuration'};
 const u=new URL('https://api.bridgedataoutput.com/api/v2/OData/'+encodeURIComponent(ds)+'/Property');u.searchParams.set('access_token',t);u.searchParams.set('$filter',"StandardStatus eq 'Active' and PropertyType eq 'Residential' and ListPrice ge 250000 and contains(CountyOrParish,'Baldwin')");u.searchParams.set('$top','100');u.searchParams.set('$orderby','ModificationTimestamp desc');
 const r=await fetch(u,{redirect:'error',signal:AbortSignal.timeout(25000)});if(!r.ok)return{mls:'feed returned status '+r.status};
 const j=await r.json();if(!Array.isArray(j.value))return{mls:'invalid response'};
 let completeBaths=0,mediaEight=0,eligibleCount=0;
 for(const p of j.value){
  if(p.BathroomsFull!=null&&p.BathroomsHalf!=null)completeBaths++;
  const urls=[...new Set((Array.isArray(p.Media)?p.Media:[]).map(m=>typeof m==='string'?m:m?.MediaURL||m?.MediaUrl).filter(x=>typeof x==='string'&&x.startsWith('https:')))].sort();
  if(urls.length>=8)mediaEight++;
  const candidate={key:String(p.ListingKey||''),identity:digest(String(p.ListingKey||'')),status:p.StandardStatus,house:p.PropertyType==='Residential'&&/^(single family(?: residence)?|single family residential)$/i.test(String(p.PropertySubType||'')),addressVisible:p.InternetAddressDisplayYN!==false&&p.InternetEntireListingDisplayYN!==false,constructionUncertain:p.NewConstructionYN===true||/under construction|to be built|estimated completion|proposed construction|rendering/i.test(String(p.PublicRemarks||'')+' '+String(p.PropertyCondition||'')),price:Number(p.ListPrice),beds:Number(p.BedroomsTotal)||0,baths:p.BathroomsFull!=null&&p.BathroomsHalf!=null?Number(p.BathroomsFull)+.5*Number(p.BathroomsHalf):null,sqft:Number(p.LivingArea)||0,address:String(p.UnparsedAddress||''),credit:String(p.ListOfficeName||''),photoCount:urls.length,photoFingerprint:digest(JSON.stringify(urls))};
  if(eligible(candidate))eligibleCount++;
 }
 return{mls:j.value.length?'PASS: live authorized Baldwin active feed responded':'HOLD: no returned records',sampleCount:j.value.length,fullAndHalfBathRecords:completeBaths,eightPhotoRecords:mediaEight,eligibleSample:eligibleCount};
}
const server=http.createServer((req,res)=>{res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');res.end(JSON.stringify(state,null,2));});
server.listen(process.env.PORT||3000,async()=>{const results=await Promise.allSettled([checkStorage(),checkMLS()]);state={...state,...(results[0].status==='fulfilled'?results[0].value:{storage:'test failed safely'}),...(results[1].status==='fulfilled'?results[1].value:{mls:'test failed safely'}),checkedAt:new Date().toISOString()};console.log(JSON.stringify(state));});
