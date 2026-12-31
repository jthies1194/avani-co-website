'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto'),S=require('./search-recommendations');
const src=fs.readFileSync(__dirname+'/server.js','utf8');
const adapter=src.slice(src.indexOf('const RESEND_API_KEY ='),src.indexOf('// ---------- Client accounts'));
const receiptId='49a3999c-0ce1-4ea6-ab68-af2d76f518ac';
const worker=src.slice(src.indexOf('const SEARCH_GAP = '),src.indexOf('/* ==================== THE TIMER ===================='));
const filter=src.slice(src.indexOf('function searchFilter(c){'),src.indexOf('async function searchRun(criteria'));
const html=src.slice(src.indexOf('function listingEmailHtml('),src.indexOf('function unsubToken('));
const time=Date.parse('2026-12-31T01:00:00Z'),iso=ms=>new Date(ms).toISOString();
const key='savedSearch:synthetic-owner:synthetic-search';
const c={cities:['Gulf Shores'],city:'Gulf Shores',beds:2,maxPrice:400000,waterfront:true};
const recBase={id:'synthetic-search',email:'test@example.invalid',name:'Synthetic Buyer',agentName:'Synthetic Agent',leadId:'synthetic-lead',source:'quiz',pace:'instant',criteria:c,createdAt:iso(time-3*3600000),lastSent:iso(time-3*3600000),consentAt:iso(time-3*3600000),lastCheckedAt:iso(time-3600000),sentKeys:[]};
const listing=(key,extras={})=>({ListingKey:key,StandardStatus:'Active',CountyOrParish:'Baldwin',City:'Gulf Shores',PropertyType:'Residential',PropertySubType:'Single Family Residence',ListPrice:350000,BedroomsTotal:2,WaterfrontYN:true,WaterfrontFeatures:['Lagoon Front'],OnMarketDate:'2026-11-15',UnparsedAddress:key+' Fixture Rd',ListOfficeName:'Fixture Realty',...extras});
const exact=listing('exactA'),near=listing('closeB',{WaterfrontYN:false}),invalid=[
 listing('price',{ListPrice:450000}),listing('bed',{BedroomsTotal:1}),listing('unknown',{BedroomsTotal:null}),listing('location',{City:'Orange Beach'}),listing('noCity',{City:null}),listing('wrongType',{PropertyType:'Commercial'}),listing('lease',{PropertyType:'Residential Lease'}),listing('noCounty',{CountyOrParish:''}),listing('withheld',{InternetEntireListingDisplayYN:false}),listing('noIdx',{IDXParticipationYN:false}),listing('inactive',{StandardStatus:'Closed'}),listing('unknownWater',{WaterfrontYN:null})
];
assert.equal(S.classify(c,recBase,exact).kind,'exact');assert.equal(S.classify(c,recBase,near).kind,'close');assert.equal(S.classify(c,recBase,near).score,80);assert.equal(S.classify(c,recBase,listing('accessonly',{WaterfrontFeatures:['Deeded Access','Bay Access Less Than Or Equal To Quarter Mile']})).kind,'close');assert.equal(S.classify(c,recBase,listing('unknownfeatures',{WaterfrontFeatures:[]})),null);assert.match(S.recommendationLabel(S.classify(c,recBase,exact),listing('building',{WaterfrontFeatures:['Lagoon Front Building']})),/unit view\/location not verified/);
for(const row of invalid)assert.equal(S.classify(c,recBase,row),null,row.ListingKey);
assert.equal(S.classify({...c,noHoa:true},recBase,listing('withhoa',{AssociationYN:true})),null);
assert.equal(S.classify({...c,view:true},recBase,listing('2miss',{WaterfrontYN:false,ViewYN:false})),null);
assert.equal(S.classify({...c,type:'Condo'},recBase,listing('townhouse',{PropertySubType:'Townhouse'})),null);
assert.equal(S.classify({...c,type:'Condo'},recBase,listing('condo',{PropertySubType:'Condominium'})).kind,'exact');
assert.equal(S.closeEnabled(recBase,time),false);
assert.equal(S.closeEnabled({...recBase,closeMatches:true,closeMatchesConsentAt:iso(time-1000)},time),true);
assert.equal(S.starterEligible({...recBase,createdAt:iso(time-8*86400000)},time),false);
assert.equal(S.starterEligible(recBase,time),true);assert.equal(S.starterEligible({...recBase,sentKeys:['earlier']},time),false);
class FakeDate extends Date{constructor(...a){super(...(a.length?a:[FakeDate.now()]));}static now(){return FakeDate.t??time;}}
function testEnv(rec,inventory,options={}){
 FakeDate.t=time;
 const db=new Map([[key,structuredClone(rec)],['lead:synthetic-lead',{id:'synthetic-lead',email:'test@example.invalid',...(options.lead||{})}]]),sent=[],requests=[],queries=[];let failCAS=!!options.failCAS,changed=options.changed||{};const versions=new Map([[key,iso(time-3600000)]]);
 const copy=v=>v==null?v:structuredClone(v);
 class Query{
  constructor(){this.mode='read';this.filters={};}
  select(){return this;}
  eq(k,v){this.filters[k]=v;return this;}
  is(k,v){this.filters[k]=v;return this;}
  ilike(){return this;}order(){return this;}
  range(){return Promise.resolve({data:[...db.entries()].filter(([k])=>k===key).map(([k,value])=>({key:k,value:copy(value)})),error:null});}
  update(v){this.mode='update';this.next=v;return this;}
  async maybeSingle(){
   const id=this.filters.key;
   if(this.mode==='read')return {data:db.has(id)?{value:copy(db.get(id)),updated_at:versions.get(id)||null}:null,error:null};
   if(failCAS){failCAS=false;return {data:null,error:{message:'synthetic write failure'}};}
   if(!db.has(id)||(versions.get(id)||null)!==this.filters.updated_at)return {data:null,error:null};
   db.set(id,copy(this.next.value));versions.set(id,this.next.updated_at);return {data:{key:id},error:null};
  }
 }
 const mls=async(_source,params)=>{
  queries.push(params.$filter);
  const isIDs=params.$filter.includes('ListingKey eq');
  if(isIDs){const ids=[...params.$filter.matchAll(/ListingKey eq '([^']+)'/g)].map(x=>x[1]);return {ok:true,rows:inventory.filter(x=>ids.includes(x.ListingKey)).map(x=>copy({...x,...changed[x.ListingKey]}))};}
  if(options.feedError)return {ok:false,rows:[]};
  if(params.$filter.includes('PriceChangeTimestamp ge'))return {ok:true,rows:inventory.filter(x=>x.PriceChangeTimestamp).map(copy)};
  if(params.$filter.includes('OnMarketDate gt ')||params.$filter.includes('OnMarketDate ge ')){
    const day=params.$filter.match(/OnMarketDate g[et] (\d{4}-\d\d-\d\d)/)?.[1];return {ok:true,rows:inventory.filter(x=>String(x.OnMarketDate)>=day).map(copy)};
  }
  return {ok:true,rows:inventory.map(copy)};
 };
 const context={
  require:(p)=>{assert.equal(p,'./search-recommendations');return S;},crypto,Date:FakeDate,console,
  supabase:{from:()=>new Query()},KV_TABLE:'kv_store',DAY:86400000,ACTIVE_ONLY:"StandardStatus eq 'Active'",
  crmLeadRows:async()=>[...db.entries()].filter(([k])=>k.startsWith('lead:')).map(([,v])=>copy(v)),
  getSetting:async k=>copy(db.get(k)),setSetting:async(k,v)=>{db.set(k,copy(v));return true},
  growthReserve:async(k,v)=>{if(db.has(k))return false;db.set(k,{...copy(v),state:'claimed'});return true;},
  growthDelivery:async(k,fn)=>{if(db.has(k))return false;db.set(k,{state:'claimed'});await fn();db.set(k,{state:'accepted',at:iso(FakeDate.now())});return true;},
  mlsSourceById:x=>{assert.equal(x,'baldwin');return {};},mlsFetchOne:mls,mlsWithCounty:f=>f+" and contains(CountyOrParish,'Baldwin')",
  mlsCovered:r=>String(r.CountyOrParish||'').startsWith('Baldwin'),mlsDisplayable:r=>r.InternetEntireListingDisplayYN!==false,mlsApplyAddressOptOut:r=>{if(r.InternetAddressDisplayYN===false)r.UnparsedAddress='';},isLeaseType:t=>/lease$/i.test(t||''),
  bboQuote:t=>"'"+t+"'",searchToken:()=> 'synthetic-feed-token',slugify:s=>s,
  PUBLIC_ORIGIN:'https://example.invalid',BROKERAGE_NAME:'Fixture Realty',BROKERAGE_PHONE:'555-555-5555',BROKERAGE_ADDRESS:'Fixture Address',GROWTH_IDX_CREDIT:'Fixture IDX',GROWTH_ACCURACY:'Verify listing information.',
  listingCredit:r=>'Listed by '+r.ListOfficeName,listingCardHtml:r=>'<p>fixture '+r.ListingKey+'</p>',growthCheckTemplate:()=>true,
  process:{env:{RESEND_API_KEY:'fixture-only'}},contactMailBegin:async()=>[],contactMailFinish:async()=>{},
  fetch:async(url,req)=>{assert.equal(url,'https://api.resend.com/emails');assert.equal(req.method,'POST');requests.push(copy(req));sent.push(JSON.parse(req.body));if(options.networkError)throw Error('synthetic network uncertainty');return {ok:!options.httpError,status:options.httpError?422:200,text:async()=> 'synthetic provider rejection',json:async()=>{if(options.invalidJson)throw Error('bad JSON');return options.accepted===false?{}:Object.hasOwn(options,'response')?options.response:{id:receiptId};}}}

 };
 vm.createContext(context);vm.runInContext(adapter+'\n'+filter+'\n'+html+'\n'+worker,context);
 return {db,sent,requests,queries,pass:()=>context.searchAlertPass({keyFilter:'savedSearch:%',origin:'https://example.invalid',why:'synthetic'}),advance:ms=>{FakeDate.t+=ms}};
}
(async()=>{
 let e=testEnv(recBase,[exact,near,...invalid]);let r=await e.pass();assert.equal(r.error,null,JSON.stringify(r));assert.equal(e.sent.length,1);assert.match(e.sent[0].text,/Exact match/);assert(!e.sent[0].text.includes('closeB'));assert.deepEqual(e.db.get(key).sentKeys,['exactA']);assert(e.db.get(key).initialInventoryDoneAt);
 const [claimKey,claim]=[...e.db.entries()].find(([k])=>k.startsWith('growthDispatch:search-v2:'));
 assert.equal(claim.state,'accepted');assert.equal(claim.provider,'resend');assert.equal(claim.providerEmailId,receiptId);assert.equal(e.requests[0].headers['Idempotency-Key'],claimKey);
 await e.pass();assert.equal(e.sent.length,1);
 console.log('PASS existing consented buyer receives exact current inventory once; close alternatives require preference');
 const opted={...recBase,closeMatches:true,closeMatchesConsentAt:iso(time-1000)};
 e=testEnv(opted,[near,...invalid]);r=await e.pass();assert.equal(r.error,null,JSON.stringify(r));assert.equal(e.sent.length,1);assert.match(e.sent[0].text,/Close match — Waterfront frontage not listed/);assert.match(e.sent[0].html,/Close match — Waterfront frontage not listed/);assert(!e.sent[0].text.includes('unknownWater'));assert.deepEqual(e.db.get(key).sentRecommendedKeys,['closeB']);assert.equal(e.db.get(key).recommendationsHistory[0].score,80);assert.deepEqual(e.db.get(key).sentKeys,[]);await e.pass();assert.equal(e.sent.length,1);
 console.log('PASS opt-in close alternatives labeled in text and HTML; separate history and no repeat');
 e=testEnv(opted,[exact,...['a','b','c','d','e'].map(x=>listing('near'+x,{WaterfrontYN:false})),...invalid]);r=await e.pass();assert.equal(r.error,null);assert(e.sent[0].text.indexOf('Exact match')<e.sent[0].text.indexOf('Close match'));assert.equal(e.db.get(key).sentRecommendedKeys.length,3);
 console.log('PASS exact first; at most three recommendations, no hard mismatches');
 for(const rec of [{...opted,pace:'paused'},{...opted,pace:'daily'},{...opted,pace:'weekly'},{...recBase,consentAt:null}]){
  e=testEnv(rec,[near]);await e.pass();assert.equal(e.sent.length,0);
 }
 for(const lead of [{unsubscribed:true},{doNotContact:true}]){e=testEnv(opted,[near],{lead});await e.pass();assert.equal(e.sent.length,0);}
 console.log('PASS opted-out, paused, frequency suppressed, unconsented records held');
 e=testEnv(opted,[near],{failCAS:true});r=await e.pass();assert(r.error);assert.equal(e.sent.length,1);assert.equal(e.db.get(key).initialInventoryDoneAt,undefined);assert.equal([...e.db.values()].find(x=>x.state==='accepted').providerEmailId,receiptId);r=await e.pass();assert.equal(r.error,null);assert.equal(e.sent.length,1);assert.deepEqual(e.db.get(key).sentRecommendedKeys,['closeB']);
 console.log('PASS provider accepted but checkpoint failed: accepted receipt recovered without resend');
 e=testEnv(opted,[near],{accepted:false});r=await e.pass();assert(r.error);assert.equal(e.sent.length,1);r=await e.pass();assert(r.error);assert.equal(e.sent.length,1);assert(!e.db.get(key).sentRecommendedKeys);
 console.log('PASS ambiguous delivery holds stable slot and cannot resend');
 for(const opt of [{httpError:true},{networkError:true},{invalidJson:true},{response:{accepted:['test@example.invalid']}},{response:{id:'not-a-uuid'}},{response:{id:'00000000-0000-0000-0000-000000000000'}},{response:{id:receiptId,error:'rejected'}}]){
   e=testEnv(opted,[near],opt);r=await e.pass();assert(r.error);const [id,old]=[...e.db.entries()].find(([k])=>k.startsWith('growthDispatch:search-v2:'));assert.equal(old.state,'needsReview');assert.equal(old.providerEmailId,undefined);assert.equal(e.requests.length,1);
   r=await e.pass();assert(r.error);assert.equal(e.requests.length,1);assert.deepEqual(e.db.get(id),old);assert(!e.db.get(key).sentRecommendedKeys);
 }
 console.log('PASS actual Resend adapter: HTTP rejection, uncertain network, malformed JSON, SMTP-shaped success, invalid IDs remain held; original claim preserved');
 e=testEnv(opted,[near],{changed:{closeB:{ListPrice:450000}}});r=await e.pass();assert.equal(r.error,null);assert.equal(e.sent.length,0);assert(e.db.get(key).initialInventoryDoneAt);
 e=testEnv(opted,[near],{feedError:true});r=await e.pass();assert(r.error);assert.equal(e.sent.length,0);assert.equal(e.db.get(key).initialInventoryDoneAt,undefined);
 console.log('PASS recheck price decline/hold and feed errors do not send empty mail');
 e=testEnv({...opted,initialInventoryDoneAt:iso(time-200000),firstCloseInventoryCheckedAt:iso(time-200000)},[listing('sameDay',{OnMarketDate:'2026-12-31'})]);r=await e.pass();assert.equal(r.error,null);assert.equal(e.sent.length,1);assert.deepEqual(e.db.get(key).sentKeys,['sameDay']);
 console.log('PASS same-calendar-day new listing not silently lost');
 // Old consented exact-only subscriptions use V2 even beyond the initial window.
 e=testEnv({...recBase,createdAt:iso(time-20*86400000),initialInventoryDoneAt:iso(time-15*86400000),closeMatches:false},[listing('olderExact',{OnMarketDate:'2026-12-31'}),near]);
 r=await e.pass();assert.equal(r.error,null);assert.equal(e.sent.length,1);assert.deepEqual(e.db.get(key).sentKeys,['olderExact']);assert(e.requests[0].headers['Idempotency-Key'].startsWith('growthDispatch:search-v2:'));
 console.log('PASS older consented exact-only worker shares V2 reservation with manual sends');
 const todayDrop=listing('newAndDrop',{OnMarketDate:'2026-12-31',PriceChangeTimestamp:iso(time-1000),PreviousListPrice:365000});
 e=testEnv({...opted,initialInventoryDoneAt:iso(time-100000),firstCloseInventoryCheckedAt:iso(time-100000)},[todayDrop]);r=await e.pass();assert.equal(r.error,null);assert.equal(e.sent.length,1);assert.deepEqual(e.db.get(key).sentKeys,['newAndDrop']);assert.deepEqual(e.db.get(key).sentDrops,['newAndDrop:350000']);
 console.log('PASS a listing that is both new and reduced records both histories once');
 const routes={},token='a'.repeat(24),prefDb=new Map([['ssTok:'+token,{key}], [key,{...recBase}]]);let wantConflict=false;
 const pc=vm.createContext({app:{get:(p,f)=>routes.get=f,post:(p,f)=>routes.post=f},Date:FakeDate,getSetting:async k=>structuredClone(prefDb.get(k)),searchLabel:()=> 'Fixture criteria',BROKERAGE_NAME:'Fixture Realty',searchRecommendations:{hasConsent:r=>S.hasConsent(r,FakeDate.now()),closeEnabled:r=>S.closeEnabled(r,FakeDate.now())},searchRecCAS:async(k,b,a)=>{if(wantConflict)return false;if(JSON.stringify(prefDb.get(k))!==JSON.stringify(b))return false;prefDb.set(k,structuredClone(a));return true;}});
 vm.runInContext(src.slice(src.indexOf("app.get('/api/feed/:token'"),src.indexOf('/* ---------- follow-up sequences')),pc);
 async function pref(method,body={}){let status=200,result;await routes[method]({params:{token},body},{status(n){status=n;return this},json(v){result=v;return this}});return {status,result};}
 assert.equal((await pref('get')).result.closeMatches,false);
 assert.equal((await pref('post',{closeMatches:'true'})).status,400);
 assert.equal((await pref('post',{closeMatches:true})).result.closeMatches,true);
 assert.equal((await pref('post',{pace:'weekly'})).result.closeMatches,true);
 wantConflict=true;assert.equal((await pref('post',{closeMatches:false})).status,409);wantConflict=false;
 assert.equal((await pref('post',{closeMatches:false})).result.closeMatches,false);
 assert.equal(prefDb.get(key).pace,'weekly');prefDb.set(key,{...prefDb.get(key),consentAt:null});
 assert.equal((await pref('post',{closeMatches:true})).status,400);
 console.log('PASS recipient preference route opt-in, opt-out, pace retention, unconsented refusal and conflict handling');
 console.log('All worker tests used synthetic records, in-memory DB and mocked provider only.');
})().catch(e=>{console.error(e);process.exitCode=1;});
