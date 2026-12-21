'use strict';
const assert=require('node:assert/strict'),r=require('./growth-relocation'),w=require('./approved-relocation-tag-edit'),v=require('./facebook-two-approved');
const {PAGE,FOLEY,BUYER,CONTROL,SUMMARY,RELEASE}=w;
const now=Date.parse('2026-12-21T23:30:00Z'),a=v.ASSETS[0],vid='1186320417464483', city=PAGE+'_9912',unrelated=PAGE+'_9913';
const p=id=>'https://www.facebook.com/1193560969841860/posts/'+id.split('_').pop();
const vurl='https://www.facebook.com/reel/'+vid+'/';
const denver='Considering a move from Denver, CO to Alabama’s Gulf Coast?\nhttps://bamacoast.com/listing/abc?utm_source=facebook&utm_medium=organic_social&utm_campaign=bamacoast_growth_reloc-denver-a_2026-12-21';
const messages=[
 [FOLEY,'If your only view of Foley is through the windshield on Highway 59, you are missing a good stop.\n#FoleyAL #BaldwinCounty #AlabamaGulfCoast'],
 [BUYER,'Five or more bedrooms for $400K or less in Baldwin County?\n#BamaCoast'],
 [vid,v.caption(a)],[city,denver],[unrelated,'A random unrelated Page update']
];
function mock(o={}){
 const k=new Map(),pms=new Map(messages),writes=[];
 k.set(CONTROL,{state:o.disabled?'held':'approved',release:RELEASE,page:PAGE,channel:'facebook',approvedAt:new Date(now-2000).toISOString(),expiresAt:new Date(now+1800000).toISOString()});
 k.set('growthDispatch:foleyDepotPhoto20261221',{page:PAGE,id:FOLEY,state:'published',permalink:p(FOLEY)});
 k.set('growthDispatch:editorial:2026-12-20-buyer-seller-v1:buyer:facebook',{id:BUYER,state:'published',permalink:p(BUYER)});
 k.set('growthDispatch:facebookReel:manual:'+a.sha,{page:PAGE,id:vid,assetSha:a.sha,state:'published',permalink:vurl});
 const photo=id=>({id,is_published:true,message:pms.get(id),permalink_url:p(id),created_time:new Date(now-20000).toISOString()});
 const d={now:()=>now,getSetting:async x=>k.get(x)||null,setSetting:async(x,y)=>{k.set(x,y);return true},growthReserve:async(x,y)=>{if(k.has(x))return false;k.set(x,{...y,state:'claimed'});return true},siteIsPrivate:async()=>o.private,config:()=>({page:PAGE,token:'fake'}),
 fetch:async(url,init)=>{const z=new URL(url);assert.equal(z.hostname,'graph.facebook.com');assert.equal(init.redirect,'error');const id=z.pathname.split('/').pop();let x;
  if(id==='me')x={id:o.wrong?'555555':PAGE};
  else if(id==='feed'){assert.equal(init.method,'GET');x={data:[photo(city),photo(unrelated)]}}
  else if(init.method==='POST'){
   assert.notEqual(id,unrelated);writes.push(id);const field=id===vid?'description':'message';
   assert.deepEqual(Array.from(init.body.keys()),[field]);
   pms.set(id,init.body.get(field));if(o.uncertain)throw Error('unknown result');x={success:true};
  }else if(id===vid)x={id,description:pms.get(id),permalink_url:vurl,status:{publishing_phase:{publish_status:'published'}}};
  else x=photo(id);
  return {ok:true,json:async()=>x};
 }};
 return {x:w.install(d),k,pms,writes};
}
(async()=>{
 const base=['#First','#Second','#Third','#Fourth','#Fifth'];
 assert.deepEqual(r.captionTags(base,{id:'denver',variant:'a'},5),['#Denver','#MoveFromDenver','#Relocation','#MovingToAlabama','#AlabamaGulfCoast']);
 assert.deepEqual(r.captionTags(base,{id:'houston',variant:'b'},5).slice(0,2),['#Houston','#MoveFromHouston']);
 assert(!r.captionTags(base,null,5).some(x=>/Denver/.test(x)));
 for(const c of r.cities)assert.match(r.captionTags(base,{id:c.id,variant:'c'},5)[1],/^#MoveFrom[A-Za-z0-9]+$/);
 const found=w.links(denver);assert.equal(found[0].market.id,'denver');
 for(const o of [{disabled:true},{private:true},{wrong:true}]){const q=mock(o);await q.x.run();assert.equal(q.writes.length,0);}
 for(const o of [{},{uncertain:true}]){
  let q=mock(o);await Promise.all([q.x.run(),q.x.run()]);await q.x.run();
  assert.deepEqual(new Set(q.writes),new Set([FOLEY,BUYER,vid,city]));assert.equal(q.writes.length,4);assert(q.pms.get(city).includes('#MoveFromDenver'));assert(q.pms.get(vid).startsWith(v.caption(a)));assert(!q.pms.get(vid).includes('#Denver'));assert(!q.pms.get(FOLEY).includes('#Denver'));
  assert.equal(q.k.get(SUMMARY).state,'complete');assert.equal(q.k.get(SUMMARY).updates.every(x=>x.state==='updated'),true);
 }
 console.log('Existing relocation rotation and recent Facebook edits verified with mock providers; no new posts, paid calls or duplicate writes.');
})().catch(e=>{console.error(e);process.exitCode=1});
