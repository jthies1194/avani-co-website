const assert=require('node:assert/strict'),{install}=require('./spotlights');
async function check({exists,publicBucket,shouldCreate,shouldStore}){
 let created=0,stored=0;const db=new Map(),routes={};
 const s={getBucket:async()=>exists?{data:{public:publicBucket}}:{error:{message:'missing'}},listBuckets:async()=>({data:[]}),createBucket:async(name,opts)=>{assert.equal(name,'bamacoast-spotlight-previews');assert.equal(opts.public,false);assert.equal(opts.fileSizeLimit,8388608);assert.deepEqual(opts.allowedMimeTypes,['video/mp4','video/webm']);created++;exists=true;return{}},from:()=>({upload:async()=>{stored++;return{}},list:async()=>({data:[]})})};
 const c=install({app:{get:(k,f)=>routes['GET '+k]=f,post:(k,f)=>routes['POST '+k]=f},getSetting:async k=>db.get(k),setSetting:async(k,v)=>{db.set(k,v);return true},growthDay:()=> '2026-12-20',siteIsPrivate:async()=>false,requireSession:async()=>({role:'broker'}),fetchCandidates:async()=>[],fetchExact:async()=>null,accuracy:'test',credit:'test',storage:s,bucket:'bamacoast-spotlight-previews',autoProvision:true});
 const p=await c.sweep();const media=Buffer.alloc(64);media.write('ftyp',4);
 const req={headers:{origin:'https://bamacoast.com','content-type':'application/json'},body:{spotlightId:p.queueId,media:media.toString('base64'),mime:'video/mp4'}};
 const res={set(){return this},status(n){this.code=n;return this},json(x){this.body=x;return this}};
 await routes['POST /api/crm/spotlights/preview'](req,res);assert.equal(created,shouldCreate);assert.equal(stored,shouldStore);
}
(async()=>{await check({exists:false,publicBucket:false,shouldCreate:1,shouldStore:1});await check({exists:true,publicBucket:true,shouldCreate:0,shouldStore:0});await check({exists:true,publicBucket:false,shouldCreate:0,shouldStore:1});console.log('PASS: dedicated private bucket creation, no public bucket access, no unrelated bucket mutation')})().catch(e=>{console.error(e);process.exitCode=1})
