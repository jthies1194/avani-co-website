'use strict';
const assert=require('node:assert/strict'),p=require('./social-property'),m=require('./growth-instagram-correction');
const day='2026-12-21',key='c4a810dfda0bb772e7b3694fdb9e4e3f',now=Date.parse('2026-12-21T07:12:00Z');
const urls=Array.from({length:15},(_,i)=>'https://media.perchwell.com/property_images/pictures/1/'+(100+i)+'/watermark/PI-fixture'+i+'.jpg');
const r=p.normalize({ListingKey:key,StandardStatus:'Active',PropertyType:'Residential',ListPrice:500000,BedroomsTotal:3,BathroomsTotalDecimal:2,LivingArea:1248,City:'Gulf Shores',UnparsedAddress:'1516 Sandpiper Lane #209',ListOfficeName:'Fixture Realty'},urls);
const controls='growthControl:distributionEnabled',allow='growthControl:instagramApprovedListings',prefix='growthDispatch:distribution:instagram:';
const db=new Map([[controls,{instagram:true}],[allow,[{key,office:r.office,rights:'brokerage-owned-approved'}]],[prefix+'2026-12-20',{state:'published',id:'18423373894086647',channel:'instagram',listingKey:key}],[prefix+day,{state:'published',id:'18483189745138411',channel:'instagram',listingKey:key}]]);
let marker=false,priv=false,calls=0,fail=false,current=r;
const net=async url=>{
 if(url.includes('/instagram?release='))return new Response(marker?m.MARKER+' /listing/'+key:'old');
 if(url.includes('/listing/'))return new Response('class="status">Active</div> See all 44 photos');
 const n=urls.indexOf(url),b=Buffer.alloc(14000,n+1);b[0]=255;b[1]=216;b[2]=255;return new Response(b,{headers:{'content-type':'image/jpeg'}});
};
const d={growthDay:()=>day,getSetting:async k=>db.get(k),setSetting:async(k,v)=>db.set(k,v),growthReserve:async(k,v)=>{if(db.has(k))return false;db.set(k,{...v,state:'claimed'});return true},siteIsPrivate:async()=>priv,fetchExact:async()=>current};
const c={igToken:'fixture'},client={igOK:async()=>true,instagram:async(urls,caption)=>{calls++;assert.equal(urls.length,3);assert.equal(new Set(urls).size,3);assert(caption.includes('BamaCoast.com/instagram'));assert(!caption.includes('utm_'));assert(caption.includes('Listing courtesy'));if(fail)throw Error('unknown');return {id:'12345',status:'sent',permalink:'https://www.instagram.com/p/TEST/'}}};
(async()=>{await m.run(d,client,c,net,now);assert.equal(calls,0);marker=true;priv=true;await m.run(d,client,c,net,now);assert.equal(calls,0);priv=false;current={...r,price:499000};await m.run(d,client,c,net,now);assert.equal(calls,0);current=r;await m.run(d,client,c,net,now);assert.equal(calls,1);assert.equal(db.get(m.KEY).state,'published');await m.run(d,client,c,net,now);assert.equal(calls,1);assert.equal(db.get(prefix+day).id,'18483189745138411');db.delete(m.KEY);fail=true;await m.run(d,client,c,net,now);assert.equal(calls,2);assert.equal(db.get(m.KEY).state,'needsReview');await m.run(d,client,c,net,now);assert.equal(calls,2);console.log('PASS: confirmed original posts, exact active home, photo rights, live release marker, single replacement, no ambiguous retry. All calls mocked.')})().catch(e=>{console.error(e);process.exitCode=1});
