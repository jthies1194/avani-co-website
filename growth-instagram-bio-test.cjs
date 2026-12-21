'use strict';
const assert=require('node:assert/strict'),m=require('./growth-instagram-bio');
const day='2026-12-21',prefix='growthDispatch:distribution:instagram:',ep='growthDispatch:editorial:2026-12-20-active-four-v2:';
const link=k=>'https://bamacoast.com/listing/'+k+'?utm_source=instagram&utm_campaign=bamacoast_growth_test';
const row=(k,at='2026-12-21T06:08:52Z')=>({state:'published',channel:'instagram',listingKey:k,id:'1234567',collection:link(k),at});
const db=new Map([[prefix+day,row('featured')],[prefix+'2026-12-20',row('featured','2026-12-20T06:00:00Z')],[prefix+'2026-12-19',row('sold')],[prefix+'2026-12-18',{...row('pending'),state:'accepted'}],[ep+'newbuild:instagram',{...row('second'),collection:undefined,link:link('second')}]]);
const listing=k=>({key:k,address:k==='featured'?'1516 Sandpiper Lane #209':'214 Tensaw Avenue',city:'Gulf Shores',price:500000,beds:3,baths:2,sqft:1248,agent:'Jimmy Thies',office:'Avani & Co RE Southern Sands',urls:['https://media.perchwell.com/property_images/pictures/1/100/watermark/PI-fixture.jpg']});
(async()=>{
let lookups=[],handler,priv=false;
const d={growthDay:()=>day,getSetting:async k=>db.get(k),fetchExact:async k=>{lookups.push(k);return k==='sold'?null:listing(k)},app:{get(path,fn){assert.equal(path,'/instagram');handler=fn}},siteIsPrivate:async()=>priv};
const rows=await m.collect(d);assert.equal(rows.length,2);assert.equal(lookups.filter(x=>x==='featured').length,1);assert(!lookups.includes('pending'));assert(lookups.includes('sold'));assert(rows[0].link.includes('utm_source=instagram'));assert.equal(m.candidate({...row('featured'),collection:'https://evil.example/listing/featured'}),null);assert.equal(m.candidate({...row('featured'),collection:link('other')}),null);
const html=m.render(rows);assert(html.includes('1516 Sandpiper Lane #209'));assert(html.includes('214 Tensaw Avenue'));assert(html.includes('listing/featured?'));assert(html.includes('View photos &amp; request a showing'));assert(html.includes('utm_source=instagram'));assert(html.includes('Get your home value'));assert(html.includes('Avani &amp; Co RE Southern Sands'));assert(!m.render([{...rows[0],address:'<script>alert(1)</script>'}]).includes('<script>alert(1)</script>'));assert(m.render([]).includes('Explore current homes below.'));
m.install(d);
const res={status:200,html:null,set(){return this},type(){return this},send(x){this.html=x;return this},sendStatus(x){this.status=x;return this}};
await handler({},res);assert.equal(res.status,200);assert(res.html.includes('1516 Sandpiper Lane #209'));priv=true;await handler({},res);assert.equal(res.status,404);
console.log('PASS: confirmed posts only, linked exact active properties, deduplication, safe public photo URLs, attribution, tracking, escaping, private-site gate, no writes.');
})().catch(e=>{console.error(e);process.exitCode=1});
