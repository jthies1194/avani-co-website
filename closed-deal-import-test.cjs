const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {queryFilter,candidate,matchingCandidates,makeDeal,duplicates,appendVerifiedDeal}=require('./closed-deal-import');
const row={ListingKey:'closed-209',ListingId:'123',StandardStatus:'Closed',UnparsedAddress:'1516 Sandpiper Lane',UnitNumber:'209',City:'Gulf Shores',StateOrProvince:'AL',PostalCode:'36542',ClosePrice:500000,CloseDate:'2026-12-01',ListPrice:599000,_src:'baldwin',_srcLabel:'Baldwin MLS',BuyerAgencyCompensation:42};
const candidates=[row,{...row,ListingKey:'active',StandardStatus:'Active'},{...row,ListingKey:'otherUnit',UnitNumber:'210'},{...row,ListingKey:'old',CloseDate:'2020-03-01',ClosePrice:200000},{...row,ListingKey:'wrongStreet',UnparsedAddress:'15160 Sandpiper Lane'},{...row,ListingKey:'unknownPrice',ClosePrice:null},{...row,ListingKey:'hidden',InternetAddressDisplayYN:false}];
let parsed=queryFilter('1516 Sandpiper Ln #209');assert.match(parsed.filter,/StandardStatus eq 'Closed'/);
let matches=matchingCandidates(candidates,parsed);assert.deepEqual(matches.map(m=>m.key),['closed-209','old']);assert.equal(matches[0].price,500000);assert.equal(matches[0].address,'1516 Sandpiper Lane #209, Gulf Shores, AL 36542');assert.equal(matches[0].BuyerAgencyCompensation,undefined);
assert.equal(matchingCandidates(candidates,queryFilter('1516 Sandpiper Lane')).length,3);
assert.equal(matchingCandidates(candidates,queryFilter('1516 Sandpiper Lane #999')).length,0);
assert.equal(queryFilter('Sandpiper'),null);
for(const q of ['123','MLS 123','MLS #123','#123','MLS number: 123']){
 const parsed=queryFilter(q);assert.equal(parsed.mode,'mls');assert.equal(parsed.listingId,'123');assert.equal(parsed.filter,"StandardStatus eq 'Closed' and ListingId eq '123'");
 const exact=matchingCandidates([row,{...row,ListingKey:'wrong-id',ListingId:'1234'},{...row,ListingKey:'wrong-key',ListingId:'321'},{...row,ListingKey:'no-id',ListingId:null},{...row,ListingKey:'active-id',StandardStatus:'Active'},{...row,ListingKey:'restricted',InternetAddressDisplayYN:false}],parsed);
 assert.deepEqual(exact.map(x=>x.key),['closed-209']);
}
assert.equal(queryFilter("123' or 1 eq 1").mode,'address');assert.equal(queryFilter('1516 Sandpiper Lane').mode,'address');
const selected=candidate(row), agent={id:'a',name:'Test'};
assert.throws(()=>makeDeal({address:selected.address,price:500000,closeDate:selected.closeDate,gci:'',side:'buy'},selected,agent));
assert.throws(()=>makeDeal({address:'1516 Sandpiper Lane #210, Gulf Shores, AL 36542',price:500000,closeDate:selected.closeDate,gci:1000,side:'buy'},selected,agent));
let deal=makeDeal({address:selected.address,price:500000,closeDate:selected.closeDate,gci:'12345.67',side:'buy',referralAmount:'100', notes:'Closing statement reconciled.'},selected,agent);
assert.equal(deal.gci,12345.67);assert.equal(deal.referralAmount,100);assert.equal(deal.notes,'Closing statement reconciled.');
assert.equal(duplicates([deal],{...deal,side:'list'}),false);
assert.equal(duplicates([deal],{...deal,side:'both'}),true);
assert.equal(duplicates([deal],{...deal,agentId:'another'}),false);
assert.equal(duplicates([deal],{...deal,mlsSource:null}),true);
(async()=>{
  let storage={'settings:closedDeals':[],'settings:closedYears':[]};
  let writes=0;
  const read=async k=>storage[k]??null;
  const insert=async(k,v)=>{writes++;storage[k]=v;return true;};
  const compareAndSwap=async(k,old,v)=>{writes++;assert.deepEqual(old,storage[k]);storage[k]=v;return true;};
  const sum=()=>storage['settings:closedDeals'].reduce((n,d)=>n+d.gci,0);
  assert.equal(writes,0);assert.equal(sum(),0);
  let result=await appendVerifiedDeal({read,insert,compareAndSwap,deal});assert.equal(result.ok,true);assert.equal(sum(),12345.67);
  result=await appendVerifiedDeal({read,insert,compareAndSwap,deal});assert.equal(result.status,409);assert.equal(writes,1);
  result=await appendVerifiedDeal({read,insert,compareAndSwap,deal:{...deal,id:'different-side',side:'list'}});assert.equal(result.ok,true);
  storage['settings:closedYears']=[{year:2026}];result=await appendVerifiedDeal({read,insert,compareAndSwap,deal:{...deal,id:'different-agent',agentId:'another'}});assert.equal(result.status,409);
  await assert.rejects(()=>appendVerifiedDeal({read:async()=>{throw Error('read failed')},insert,compareAndSwap,deal}),/read failed/);
  storage['settings:closedYears']=[];result=await appendVerifiedDeal({read,insert,compareAndSwap:async()=>false,deal:{...deal,id:'another-id',agentId:'another'}});assert.equal(result.status,409);
  const html=fs.readFileSync('public/index.html','utf8'), el={};
  for(const id of ['address','price','date','gci','pct','side','listpct','listamt','buypct','buyamt','notes','import-results','import-status','import-query','reftype','refpct','refamt','refdir','refnote'])el['cd-'+id]={value:'',textContent:'',children:[],style:{},isConnected:true,replaceChildren(){this.children=[]},appendChild(b){this.children.push(b)}};
  el['cd-address'].value='';el['cd-import-query'].value='MLS #123';el['cd-reftype'].value='pct';el['cd-refpct'].value='25';el['cd-gci'].value='10000';let failLookup=false, requested='';
  const ctx={document:{getElementById:id=>el[id],createElement:()=>({style:{}})},fmtMoney:n=>'$'+n,gciEditedManually:{},confirm:()=>true,fetch:async url=>{requested=url;return {ok:!failLookup,json:async()=>failLookup?{error:'Lookup down'}:{ok:true,matches}}}};
  const script=html.slice(html.indexOf('const referralOverrides='),html.indexOf('</script>',html.indexOf('const referralOverrides=')))+html.slice(html.indexOf('let cdImportedClosing='),html.indexOf('let cdEditRequest='));
  vm.createContext(ctx);vm.runInContext(script,ctx);ctx.calcReferral('cd');assert.equal(el['cd-refamt'].value,'2500.00');await ctx.lookupClosedDeal();
  assert.equal(requested,'/api/crm/closed-listing-lookup?q=MLS%20%23123');assert.equal(el['cd-address'].value,'');assert.equal(el['cd-gci'].value,'10000');assert.equal(el['cd-import-results'].children.length,2);el['cd-import-results'].children[0].onclick();assert.equal(el['cd-price'].value,500000);assert.equal(el['cd-gci'].value,'');assert.equal(el['cd-refamt'].value,'');
  failLookup=true;el['cd-gci'].value='12000';await ctx.lookupClosedDeal();assert.equal(el['cd-import-status'].textContent,'Lookup down');assert.equal(el['cd-gci'].value,'12000');assert.equal(el['cd-price'].value,500000);assert.equal(el['cd-address'].value,selected.address);
  // Execute the actual registered HTTP handlers with a fake authenticated MLS/DB.
  const server=fs.readFileSync('server.js','utf8');
  const routeCode=server.slice(server.indexOf("const closedDealImport = require('./closed-deal-import');"),server.indexOf("// All official ledger edits"));
  const handlers={};let role='broker', mlsDown=false, dbDown=false, routeWrites=0,lastMlsQuery;
  const db=new Map([['settings:closedYears',{value:[],updated_at:'v0'}],['settings:closedDeals',{value:[],updated_at:'v0'}]]);
  const supabase={from(table){
    let key,write,version,action;
    const builder={select(){if(action==='update'){return Promise.resolve(dbDown?{error:new Error('write failed')}:{data:db.get(key)?.updated_at===version?((db.set(key,write),routeWrites++),[{key}]):[]})}return this;},
      eq(col,value){if(col==='key'||col==='id')key=value;else if(col==='updated_at')version=value;return this;},
      async maybeSingle(){return dbDown?{error:Error('read failed')}:{data:table==='agents'?agent:db.get(key)??null};},
      async insert(row){routeWrites++;db.set(row.key,row);return{};},
      update(v){action='update';write=v;return this;}};return builder;
  }};
  vm.runInNewContext(routeCode,{nextOfficialStamp:()=>new Date().toISOString(),require,app:{get:(url,h)=>handlers[url]=h,post:(url,h)=>handlers[url]=h},requireSession:async()=>role?{role}:null,isStaff:s=>['broker','admin'].includes(s.role),requireSupabase:()=>true,mlsQuery:async opts=>{lastMlsQuery=opts;return {configured:true,sources:[{id:'baldwin',ok:!mlsDown}],value:opts.filter.includes('ListingKey eq')?[row]:opts.filter.includes('ListingId eq')?[row,{...row,ListingId:'1234',ListingKey:'different'}]:candidates}},supabase,KV_TABLE:'kv_store',console:{error(){}}});
  const invoke=async(url,req)=>{const response={statusCode:200,status(n){this.statusCode=n;return this;},json(payload){this.payload=payload;return this;}};await handlers[url](req,response);return response;};
  const lookup='/api/crm/closed-listing-lookup', save='/api/crm/closed-deal-import';
  role='agent';assert.equal((await invoke(lookup,{query:{q:'1516 Sandpiper Lane'}})).statusCode,403);
  assert.equal((await invoke(save,{body:{deal,selected}})).statusCode,403);
  role='broker';mlsDown=true;assert.equal((await invoke(lookup,{query:{q:'1516 Sandpiper Lane'}})).statusCode,503);
  mlsDown=false;let r=await invoke(lookup,{query:{q:'1516 Sandpiper Ln #209'}});assert.equal(r.payload.matches.length,2);assert.equal(routeWrites,0);r=await invoke(lookup,{query:{q:'MLS #123'}});assert.equal(r.payload.matches.length,1);assert.equal(r.payload.matches[0].key,'closed-209');assert.equal(lastMlsQuery.county,false);assert.match(lastMlsQuery.filter,/ListingId eq '123'/);assert.equal(routeWrites,0);
  r=await invoke(save,{body:{deal,selected:{...selected,price:1}}});assert.equal(r.statusCode,409);assert.equal(routeWrites,0);
  dbDown=true;r=await invoke(save,{body:{deal,selected}});assert.equal(r.statusCode,503);assert.equal(routeWrites,0);
  dbDown=false;r=await invoke(save,{body:{deal,selected}});assert.equal(r.statusCode,200);assert.equal(r.payload.ok,true);assert.equal(routeWrites,1);assert.equal(db.get('settings:closedDeals').value[0].gci,12345.67);
  r=await invoke(save,{body:{deal,selected}});assert.equal(r.statusCode,409);assert.equal(routeWrites,1);
  console.log('PASS: closed-only, unit and history, real sale data, protected opt-out, actual commission/notes, duplicate overlap, different sides/agents, closed years, ledger read/save failure, manual selection/save, UI failure/success, no writes before Save.');
})().catch(e=>{console.error(e);process.exitCode=1});
