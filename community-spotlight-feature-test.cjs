'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),d=require('./discovery'),c=require('./public/community-spotlight'),f=require('./community-spotlight-feature');
for(const {id} of c.rows){
 const r=c.get(id),p={title:r.name,body:c.body(r),kind:'community-spotlight',slug:'community-'+id,path:r.path,community:r};
 const data=[{key:'fixture',price:900000,address:'Example fixture only',facts:'3 beds · 4,000 sq ft',credit:'Fixture brokerage',photo:'/api/listing-photo?u=fixture'}];
 const page=d.render(p,data,'Accuracy','Baldwin IDX','', 'ready');
 for(const text of ['Housing &amp; architecture','Current homes in','Where to eat nearby','Driving around the area','What guests mention:', 'Open driving directions','4,000 sq ft'])assert(page.includes(text),text+' missing');
 for(const photo of f.features[id].photos){assert(fs.existsSync('public/assets/community-spotlight/'+photo.file+'.jpg'));assert(page.includes(photo.source.replace("'",'&#39;')));assert(page.includes(photo.author));assert(page.includes('Original'));assert(page.includes('resized'));}
 const fallback=d.render(p,[],'Accuracy','Baldwin IDX','', 'unavailable');assert(fallback.includes('temporarily unavailable'));assert(!fallback.includes('Example fixture only'));
}
// Exercise real discovery filtering in isolation, not a private or live MLS call.
const src=fs.readFileSync('server.js','utf8');const begin=src.indexOf('async function discoveryListings'),end=src.indexOf('// Relocation campaign',begin);
const fixture=(name,opts={})=>({ListingKey:name,SubdivisionName:'Craft Farms',City:'Gulf Shores',PropertyType:'Residential',StandardStatus:'Active',ListPrice:500000,UnparsedAddress:name,LivingArea:3000,LotSizeAcres:1,ArchitecturalStyle:['Traditional'],...opts});
let query='';const ctx=vm.createContext({discoveryCache:new Map(),GROWTH_TOPICS:[],mlsSourceById:()=>({id:'baldwin'}),ACTIVE_ONLY:"StandardStatus eq 'Active'",mlsWithCounty:x=>x,mlsFetchOne:async(_s,p)=>{query=p.$filter;return {ok:true,rows:[fixture('current'),fixture('neighbor',{SubdivisionName:'Craft Farms North'}),fixture('wrong city',{City:'Foley'}),fixture('expired',{StandardStatus:'Closed'}),fixture('land',{PropertyType:'Land'}),fixture('withheld',{InternetAddressDisplayYN:false}),fixture('restricted',{InternetEntireListingDisplayYN:false}),fixture('not idx',{IDXParticipationYN:false})]}},mlsCovered:()=>true,mlsDisplayable:r=>r.InternetEntireListingDisplayYN!==false,isLeaseType:()=>false,mlsDedupeKey:r=>r.UnparsedAddress,mlsApplyAddressOptOut:r=>{if(r.InternetAddressDisplayYN===false){r.UnparsedAddress='';r._addressWithheld=true}},listingCredit:()=> 'Fixture credit',listingPhotoUrl:r=>'/photo/'+r.ListingKey,PUBLIC_ORIGIN:'https://bamacoast.com'});
vm.runInContext(src.slice(begin,end),ctx);
(async()=>{const result=await vm.runInContext("discoveryListings('community:craft-farms')",ctx);assert(query.includes("contains(SubdivisionName,'Craft Farms')"));assert.equal(result.rows.length,2);assert.equal(result.rows[1].photo,'');assert.equal(result.rows[1].address,'Address withheld, Gulf Shores');assert.match(result.rows[0].facts,/3,000 sq ft.*1 acres.*Traditional/);console.log('PASS rich community feature rendering, real licensed local assets, current active subdivision filtering & stale/withheld/unrelated-listing suppression.');})().catch(e=>{console.error(e);process.exitCode=1});

// All eight guides contain local everyday errands and exact public share destination.
(async()=>{
 const shopping=require('./community-spotlight-shopping');
 for(const {id} of c.rows){
   const r=c.get(id),p={title:r.name,body:c.body(r),kind:'community-spotlight',slug:'community-'+id,path:r.path,community:r};
   const page=d.render(p,[],'Accuracy','Baldwin IDX','', 'ready');
   assert(page.includes('Shopping, groceries &amp; essentials nearby'));
   assert(page.includes('Share Community Spotlight'));
   assert(page.includes('data-community="'+id+'"'));
   assert(page.includes('value="https://bamacoast.com'+r.path+'"'));
   assert(shopping[id].places.length>=2);
   for(const [name,address,description,source] of shopping[id].places){
     assert(page.includes(address.replace(/&/g,'&amp;')));
     assert(page.includes(source.replace(/&/g,'&amp;')));
   }
   const code=page.match(/<script>([\s\S]+)<\/script>/)[1];
   const quiz={href:'https://bamacoast.com/?q=buy'},signup={href:'https://bamacoast.com/?register=1'},selected={href:'https://bamacoast.com/?listing=synthetic'};
   const field={value:'https://bamacoast.com'+r.path,hidden:true},status={},handlers={};let shared=null,copied=null;
   const el={ 'community-share':{addEventListener:(_k,fn)=>handlers.share=fn},'community-copy':{addEventListener:(_k,fn)=>handlers.copy=fn},'community-share-status':status,'community-share-link':field};
   vm.runInNewContext(code,{location:{search:'?utm_source=facebook&utm_campaign=bamacoast_growth_spotlight_2027-01-01&utm_content=untrusted',pathname:r.path,origin:'https://bamacoast.com'},document:{referrer:'',title:r.name,body:{dataset:{community:id,campaign:'bamacoast_growth_spotlight_2027-01-01'}},querySelectorAll:()=>[quiz,signup,selected],getElementById:k=>el[k]},URL,URLSearchParams,Blob,navigator:{sendBeacon(){},share:async x=>{shared=x;},clipboard:{writeText:async x=>{copied=x;}}}});
   for(const a of [quiz,signup,selected]){const u=new URL(a.href);assert.equal(u.searchParams.get('utm_content'),'community-'+id);assert.equal(u.searchParams.get('utm_campaign'),'bamacoast_growth_spotlight_2027-01-01');assert.equal(u.searchParams.get('utm_source'),'facebook');}
   await handlers.share();assert.equal(shared.url,field.value);
   await handlers.copy();assert.equal(copied,field.value);assert.equal(status.textContent,'Community link copied.');
 }
 console.log('PASS eight everyday shopping sections, permanent native sharing and exact community attribution for signup, quiz and listing links.');
})().catch(e=>{console.error(e);process.exitCode=1});
