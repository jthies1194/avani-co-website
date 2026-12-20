const assert=require('node:assert/strict'),crypto=require('node:crypto'),{install:spotlights}=require('./spotlights'),{install:google,seal,CHANNEL}=require('./google-growth');
const db=new Map(),routes=new Map(),files=new Map(),claims=new Set();
const day='2026-12-21',token='a'.repeat(64),photos=Array.from({length:8},(_,i)=>'https://example.com/fixture'+i+'.jpg');
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const r={key:'fictional_home',identity:'fixture-address',status:'Active',house:true,addressVisible:true,constructionUncertain:false,photoCount:8,photoFingerprint:hash(photos),photoDigests:photos.map(hash),price:500000,beds:3,baths:2.5,sqft:2000,city:'Testville',address:'Fixture address',credit:'Test Brokerage',modified:'2026-12-21'};
let current=r,privacy=false,auto='enabled',grant={identity:r.identity,evidence:'Synthetic permission fixture for automatic social video publication',license:'social-video',expires:'2099-01-01',cameraReady:true,autoPublic:true,photos},actualUploads=0,requestedVisibility,providerVisibility='public';
const base={app:{get:(k,f)=>routes.set('GET '+k,f),post:(k,f)=>routes.set('POST '+k,f)},getSetting:async k=>db.get(k),setSetting:async(k,v)=>{db.set(k,v);return true},growthDay:()=>day,siteIsPrivate:async()=>privacy,requireSession:async()=>({role:'broker'}),fetchCandidates:async()=>[r],fetchExact:async()=>current,accuracy:'Accuracy disclaimer.',credit:'Test MLS credit',get autoYouTube(){return auto},autoPolicy:'rights-cleared-v1',workerToken:token,get workerGrants(){return JSON.stringify([grant])},storage:{getBucket:async()=>({data:{public:false}}),from:()=>({upload:async(k,b)=>{files.set(k,b);return{}},download:async k=>({data:{arrayBuffer:async()=>Uint8Array.from(files.get(k)).buffer}}),list:async()=>({data:[]})})},bucket:'private-test'};
const s=spotlights(base);
const cfg={id:'test-client',secret:'not-real',key:Buffer.alloc(32,1)};
db.set('growthControl:google:youtube',{sealed:seal({refresh:'test-refresh'},cfg,'youtube'),clientHash:crypto.createHash('sha256').update(cfg.id).digest('hex')});
const mock=(body,headers={})=>({ok:true,status:200,json:async()=>body,headers:{get:k=>headers[k]}});
const g=google({...base,config:()=>cfg,checkTemplate:()=>true,verifySpotlight:s.verify,growthReserve:async k=>{if(claims.has(k))return false;claims.add(k);db.set(k,{state:'claimed'});return true},fetch:async(url,o)=>{
 if(url.endsWith('/token'))return mock({access_token:'test-access'});
 if(url.includes('/channels?'))return mock({items:[{id:CHANNEL}]});
 if(url.includes('uploadType=resumable')){actualUploads++;requestedVisibility=JSON.parse(o.body).status.privacyStatus;return mock({},{location:'https://youtube.googleapis.com/upload/youtube/v3/videos?upload_id=fixture'});}
 if(url.includes('upload_id=fixture'))return mock({id:'abcdefghijk',snippet:{channelId:CHANNEL},status:{privacyStatus:providerVisibility}});
 throw Error('Unexpected mock endpoint');
}});
const response=()=>({code:200,set(){return this},status(n){this.code=n;return this},sendStatus(n){this.code=n;return this},json(x){this.body=x;return this}});
const req=(body={},auth='Bearer '+token)=>({headers:{authorization:auth,'content-type':'application/json',origin:'https://bamacoast.com'},body});
async function call(method,path,body={},auth){const q=response();await routes.get(method+' '+path)(req(body,auth),q);return q}
(async()=>{
 const get='/api/internal/spotlight-worker',post=get;
 assert.equal(await s.autoCandidate(),null);
 auto='disabled';assert.equal((await call('GET',get)).body.renderMode,'private-review');
 auto='enabled';let job=(await call('GET',get)).body;assert.equal(job.renderMode,'publication-candidate');
 const video=Buffer.alloc(64);video.write('ftyp',4);const v={spotlightId:job.spotlight.id,mime:'video/mp4',renderMode:'publication-candidate',media:video.toString('base64')};
 assert.equal((await call('POST',post,v,'Bearer bad')).code,403);
 auto='disabled';assert.equal((await call('POST',post,v)).code,409);auto='enabled';
 assert.equal((await call('POST',post,v)).body.ok,true);
 assert.equal((await s.autoCandidate()).privacy,'public');
 const mediaKey='growthControl:spotlightMedia:'+job.spotlight.id,stored=db.get(mediaKey);db.set(mediaKey,{...stored,autoGrantHash:undefined});assert.equal(await s.autoCandidate(),null);db.set(mediaKey,stored);
 grant={...grant,autoPublic:false};assert.equal(await s.autoCandidate(),null);grant={...grant,autoPublic:true};
 grant={...grant,expires:'2000-01-01'};assert.equal(await s.autoCandidate(),null);grant={...grant,expires:'2099-01-01'};
 current={...r,price:550000};assert.equal(await s.autoCandidate(),null);current=r;
 privacy=true;assert.equal(await s.autoCandidate(),null);privacy=false;
 auto='disabled';assert.equal((await g.autoPublish()).state,'hold');assert.equal(actualUploads,0);auto='enabled';
 const path=[...files.keys()][0];files.set(path,Buffer.alloc(64));assert.equal(await s.autoCandidate(),null);files.set(path,video);
 // Provider may refuse public visibility: record review and never retry blindly.
 providerVisibility='private';const results=await Promise.all([g.autoPublish(),g.autoPublish()]);
 assert.equal(results[0].state,'needsReview');assert.equal(results[1].state,'needsReview');assert.equal(actualUploads,1);assert.equal(requestedVisibility,'public');
 assert.equal((await g.autoPublish()).state,'already-attempted');assert.equal(actualUploads,1);
 // Reset isolated mock state only, then verify a successful public result.
 claims.clear();db.delete('growthDispatch:youtube:daily:'+day);providerVisibility='public';
 const success=await g.autoPublish();assert.equal(success.state,'accepted');assert.equal(success.privacy,'public');assert.equal(actualUploads,2);
 assert.equal((await g.autoPublish()).state,'already-attempted');assert.equal(actualUploads,2);
 console.log('PASS: disabled default, exact worker authorization, explicit per-grant public permission, expired/changed/stale/private-site/tampered-media holds, checked public upload request, provider visibility mismatch hold, one attempt per day. All data and provider calls mocked.');
})().catch(e=>{console.error(e);process.exitCode=1});
