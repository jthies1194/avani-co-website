'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const v=require('./growth-visuals');
const ids=['coastal','community','construction','interior','land','luxury','seller'];
for(const id of ids){const i=v.image(id);assert(i);assert(i.bytes.length>10000);assert.match(i.path,/^\/growth-photo\/[a-z]+-[a-f0-9]{12}\.jpg$/);}
assert.equal(new Set(ids.map(id=>v.image(id).sha)).size,ids.length);
assert.equal(v.image('../server'),null);
let history=[];
for(let j=0;j<20;j++){
 const i=v.choose('construction',history);assert(i);assert.notEqual(i.id,history[0]?.imageId);
 history.unshift({imageId:i.id});
}
assert.equal(new Set(history.slice(0,3).map(x=>x.imageId)).size,3);
assert.equal(v.choose('land',[{imageId:'land'}]),null);
assert.equal(v.choose('unknown',[]),null);
const rows=[{ListingKey:'a',ListPrice:400000,StandardStatus:'Active'},{ListingKey:'b',ListPrice:320000,StandardStatus:'Active'}];
assert.equal(v.snapshot(rows),v.snapshot([...rows].reverse()));
assert.notEqual(v.snapshot(rows),v.snapshot([{...rows[0],ListPrice:1},rows[1]]));
assert.notEqual(v.snapshot(rows),v.snapshot([{...rows[0],StandardStatus:'Closed'},rows[1]]));
const visual=v.image('coastal'),origin='https://bamacoast.com',link=origin+'/list/lg'+'a'.repeat(24);
const snapshot=v.snapshot(rows),html='<meta property="og:image" content="'+origin+visual.path+'"><meta name="growth-verified-count" content="2"><meta name="growth-verified-snapshot" content="'+snapshot+'">'+v.LABEL;
const input={link,origin,visual,expectedCount:2,expectedSnapshot:snapshot};
const response=(data,ct,status=200)=>new Response(data,{status,headers:{'Content-Type':ct}});
let requests=[];
const fetcher=async(url,opts)=>{requests.push(url);assert.equal(opts.redirect,'error');return url===link?response(html,'text/html'):response(visual.bytes,'image/jpeg');};
(async()=>{
 assert(await v.preflight({...input,fetcher}));assert.deepEqual(requests,[link,origin+visual.path]);
 for(const bad of [
  async()=>response('page missing','text/html',404),
  async()=>response(html.replace('content="2"','content="1"'),'text/html'),
  async()=>response(html.replace(snapshot,'outdated'),'text/html'),
  async()=>response(html.replace(visual.path,'/old-slide.png'),'text/html'),
  async()=>response(html.replace(v.LABEL,''),'text/html'),
  async(url)=>url===link?response(html,'text/html'):response('broken','image/jpeg'),
  async(url)=>url===link?response(html,'text/html'):response(visual.bytes,'text/html')
 ])await assert.rejects(v.preflight({...input,fetcher:bad}));
 await assert.rejects(v.preflight({...input,link:'https://example.com/list/lg'+'a'.repeat(24),fetcher}));
 const s=fs.readFileSync(__dirname+'/server.js','utf8');
 const start=s.indexOf('async function growthFacebook('),end=s.indexOf('let growthConfirmCount',start);
 const sender=s.slice(start,end);assert(sender.indexOf('await growthVisuals.preflight')<sender.indexOf("await growthDelivery(dispatch"));
 assert(sender.includes('{imageId:visual.id,topic:actual,collection:link'));assert(sender.includes("growthDispatch:facebook:%"));
 console.log('PASS: seven unique image assets, topic matching, durable history rotation, stale price/status, missing/broken images, missing disclosure and wrong destination hold publishing.');
})().catch(e=>{console.error(e);process.exitCode=1});
