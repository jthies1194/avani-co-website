const assert=require('node:assert/strict'),{install,plan}=require('./spotlights');
// A denied first choice must not prevent the worker from finding a cleared one.
const permitted=plan('2026-12-20',[],[],p=>p.identity==='fairhope');
assert.equal(permitted.identity,'fairhope');
assert.equal(plan('2026-12-20',[],[],p=>p.identity==='crocker').identity,'crocker');
assert.equal(plan('2026-12-20',[],[],()=>false),null);
assert.equal(plan('2026-12-20',[{identity:'fairhope',day:'2026-12-19'}],[],p=>p.identity==='fairhope'),null);
const first={key:'a',identity:'first',status:'Active',house:true,addressVisible:true,price:500000,beds:3,baths:2,sqft:2000,credit:'Test',address:'Test',photoCount:12,photoFingerprint:'1234567890abcdef'};
const second={...first,key:'b',identity:'second',photoCount:8};
assert.equal(plan('2026-12-21',[],[first,second],p=>p.identity==='second').identity,'second');
const token='a'.repeat(64),identity='crocker',db=new Map(),routes={};let files=0;
const grant={identity,evidence:'Explicit test permission for social video only',license:'social-video',expires:'2099-01-01',cameraReady:true,credit:'Test credit',photos:Array.from({length:8},(_,i)=>'https://example.com/test'+i+'.jpg')};
const setup=install({app:{get:(k,f)=>routes['GET '+k]=f,post:(k,f)=>routes['POST '+k]=f},getSetting:async k=>db.get(k),setSetting:async(k,v)=>{db.set(k,v);return true},growthDay:()=> '2026-12-20',siteIsPrivate:async()=>false,requireSession:async()=>null,fetchCandidates:async()=>[],fetchExact:async()=>null,accuracy:'Test accuracy',credit:'Test',storage:{getBucket:async()=>({data:{public:false}}),from:()=>({upload:async()=>{files++;return{}},list:async()=>({data:[]})})},bucket:'private-test',workerToken:token,workerGrants:JSON.stringify([grant])});
const res=()=>({code:200,set(){return this},status(n){this.code=n;return this},sendStatus(n){this.code=n;return this},json(x){this.body=x;return this}});
(async()=>{const get=routes['GET /api/internal/spotlight-worker'],post=routes['POST /api/internal/spotlight-worker'];let r=res();await get({headers:{authorization:'Bearer bad'}},r);assert.equal(r.code,403);
const headers={authorization:'Bearer '+token,'content-type':'application/json'};r=res();await get({headers},r);assert.equal(r.body.state,'ready-private');assert.equal(r.body.media.photos.length,8);assert.equal(r.body.spotlight.title,'Crocker Homes');const id=r.body.spotlight.id;
const media=Buffer.alloc(64);media.write('ftyp',4);r=res();await post({headers,body:{spotlightId:'stale',media:media.toString('base64'),mime:'video/mp4'}},r);assert.equal(r.code,409);
r=res();await post({headers,body:{spotlightId:id,media:media.toString('base64'),mime:'video/mp4'}},r);assert.equal(r.body.ok,true);assert.equal(files,1);r=res();await get({headers},r);assert.equal(r.body.state,'already-staged');console.log('PASS: worker token scoped to private preview, stale IDs rejected, one-time permission grant, upload dedup')})().catch(e=>{console.error(e);process.exitCode=1});
