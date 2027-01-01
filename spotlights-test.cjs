const assert=require('node:assert/strict'), {plan,eligible,install,link}=require('./spotlights');
const r={key:'home1',identity:'same-address',status:'Active',house:true,addressVisible:true,constructionUncertain:false,photoCount:12,photoFingerprint:'1234567890abcdef',price:1500000,beds:4,baths:3,sqft:3000,city:'Fairhope',address:'Test home, Fairhope',credit:'Test Brokerage',modified:'2026-12-19'};
assert(eligible(r));for(const patch of [{status:'Pending'},{status:'Withdrawn'},{photoCount:3},{photoFingerprint:''},{baths:null},{house:false},{addressVisible:false},{constructionUncertain:true}])assert(!eligible({...r,...patch}));
assert.equal(plan('2026-12-21',[],[r]).kind,'home');
assert.notEqual(plan('2026-12-21',[{identity:r.identity,day:'2026-12-20'}],[r]).kind,'home');
assert.equal(plan('2026-12-20',[],[r]).id,'north-hills-at-fairhope');
assert.equal(plan('2026-12-20',[{identity:'north-hills-at-fairhope',day:'2026-12-19'}],[r]).id,'north-hills-at-fairhope'); // The whole week has one deterministic feature.
assert.equal(plan('2026-12-22',[],[r]).kind,'builder');

 // Sanitized shape observed in the actual Baldwin feed: detached subtype, 3 full
 // and 1 half bath, plus document and virtual-tour assets. URLs are fixtures.
const liveShape={ListingKey:'real-shape-test',StandardStatus:'Active',PropertyType:'Residential',PropertySubType:'Residential Detached',InternetEntireListingDisplayYN:true,InternetAddressDisplayYN:true,IDXParticipationYN:true,BALDWIN_ConstructionStatus:'Resale',PropertyCondition:[],ListPrice:849000,BedroomsTotal:3,BathroomsFull:3,BathroomsHalf:1,LivingArea:2177,UnparsedAddress:'Fixture address',City:'Gulf Shores',ListOfficeName:'Fixture brokerage',Media:[...Array.from({length:8},(_,i)=>({MediaCategory:'Photo',MimeType:'image/jpeg',MediaURL:'https://example.com/p'+i+'.jpg'})),{MediaCategory:'Document',MimeType:'application/pdf',MediaURL:'https://example.com/doc.pdf'},{MediaCategory:'UnbrandedVirtualTour',MediaURL:'https://example.com/tour'}]};
const norm=require('./spotlights').normalizeBaldwin;
const real=norm(liveShape,'id');assert(eligible(real));assert.equal(real.baths,3.5);assert.equal(real.photoCount,8);assert(real.credit);
assert(!eligible(norm({...liveShape,PropertySubType:'Townhouse'},'id')));
assert(!eligible(norm({...liveShape,PublicRemarks:'Est. Completion: Dec 2026'},'id')));
assert(!eligible(norm({...liveShape,Media:liveShape.Media.slice(3)},'id')));
assert.equal(norm({...liveShape,InternetAddressDisplayYN:false},'id'),null);
assert.equal(norm({...liveShape,StandardStatus:'Withdrawn'},'id'),null);
console.log('PASS: real Baldwin field-shape regression (sanitized fixture, no private data).');

const routes={},db=new Map(),files=new Map();
let day='2026-12-21',role='broker',current=r,privacy=false,bucketPublic=false,fetches=0;
const response=()=>({code:200,set(){return this},status(n){this.code=n;return this},sendStatus(n){this.code=n;return this},json(x){this.body=x;return this},type(x){this.mime=x;return this},send(x){this.body=x;return this}});
const req=(body={},origin='https://bamacoast.com')=>({body,headers:{origin,'content-type':'application/json'}});
const c=install({app:{get:(p,f)=>routes['GET '+p]=f,post:(p,f)=>routes['POST '+p]=f},getSetting:async k=>db.get(k),setSetting:async(k,v)=>{db.set(k,v);return true},growthDay:()=>day,siteIsPrivate:async()=>privacy,requireSession:async(req,res)=>role?{role}:(res.sendStatus(401),null),fetchCandidates:async()=>{fetches++;return [r]},fetchExact:async()=>current,accuracy:'Accuracy disclaimer',credit:'MLS credit',bucket:'private-preview',storage:{getBucket:async()=>({data:{public:bucketPublic}}),from:()=>({upload:async(path,b)=>{files.set(path,b);return{}},download:async path=>({data:{arrayBuffer:async()=>Uint8Array.from(files.get(path)).buffer}})})}});
(async()=>{
 const [a,b]=await Promise.all([c.sweep(),c.sweep()]);assert.equal(a.queueId,b.queueId);assert.equal(fetches,1);assert.equal((await c.sweep()).queueId,a.queueId);assert.equal(fetches,1);
 let res=response();role='agent';await routes['GET /api/crm/spotlights'](req(),res);assert.equal(res.code,403);
 role='broker';res=response();await routes['GET /api/crm/spotlights'](req(),res);assert.equal(res.body.spotlight.id,a.queueId);assert(res.body.spotlight.description.includes('Accuracy disclaimer'));
 const video=Buffer.alloc(64);video.write('ftyp',4);const media=video.toString('base64'),v={spotlightId:a.queueId,generatedDay:day,rightsEvidence:'Test permission record',factsChecked:true,description:link(a,'youtube'),media};
 assert(await c.verify(v));assert(!await c.verify({...v,rightsEvidence:''}));assert(!await c.verify({...v,publishAt:'2027-01-01'}));assert(!await c.verify({...v,description:'https://evil.example/'}));
 current={...r,price:r.price+1};assert(!await c.verify(v));current={...r,status:'Pending'};assert(!await c.verify(v));current={...r,photoFingerprint:'fedcba0987654321'};assert(!await c.verify(v));current=r;
 const post=routes['POST /api/crm/spotlights/preview'],get=routes['GET /api/crm/spotlights/preview'],payload={spotlightId:a.queueId,media,mime:'video/mp4'};
 res=response();await post(req(payload,'https://evil.example'),res);assert.equal(res.code,400);
 bucketPublic=true;res=response();await post(req(payload),res);assert.equal(res.code,503);assert.equal(files.size,0);
 bucketPublic=false;res=response();await post(req(payload),res);assert(res.body.ok);assert.equal(files.size,1);
 res=response();await get(req(),res);assert.deepEqual(res.body,video);assert.equal(res.mime,'video/mp4');
 const different=Buffer.from(video);different[17]=1;assert(!await c.verify({...v,media:different.toString('base64')}));
 role='agent';res=response();await get(req(),res);assert.equal(res.code,403);role='broker';
 day='2026-12-22';assert(!await c.verify(v));res=response();await get(req(),res);assert.equal(res.code,404);
 privacy=true;assert.equal(await c.sweep(),null);
 console.log('PASS: 7 listing eligibility gates, daily topic rotation, nonrepeat windows, concurrent sweep dedup, broker-only private storage, CSRF, public bucket rejection, exact media binding, changed price/status/date rejection, required rights and URL checks, private-site hold. All data and storage mocked.');
})().catch(e=>{console.error(e);process.exitCode=1});
