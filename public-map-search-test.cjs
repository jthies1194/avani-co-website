const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('public/index.html','utf8');
const begin = source.indexOf('async function fetchMapRows(p){');
const end = source.indexOf('\nfunction mapDrawPins(rows){',begin);
assert(begin > 0 && end > begin);
const sample = {ListingKey:'public-example',Latitude:30.27,Longitude:-87.69,City:'Gulf Shores'};
const invalid = {ListingKey:'missing-coords',Latitude:null,Longitude:null};
const result = (rows, map={}) => ({value:rows,map:{fetched:rows.length,...map},total:935});
const good = data => ({ok:true,status:200,json:async()=>data});
const bad = status => ({ok:false,status,json:async()=>{throw new Error('HTML gateway')}});
function sandbox(responses){
  const calls=[], notes=[],pins=[],opened=[];
  const here={hidden:false};const map = {getBounds:()=>({toBBoxString:()=>'-88,30,-87,31'}),closePopup(){}};
  const ctx=vm.createContext({
    MAPX:{ready:true,open:true,request:0,pts:[],map,layer:{clearLayers(){pins.push([])}}},
    URLSearchParams,Number,console:{error(){}},document:{getElementById:()=>here},
    mapParams:()=>new URLSearchParams({city:'Gulf Shores',max:'350000'}),
    mapNote:(text,warn)=>notes.push([text,!!warn]),mapDrawPins:r=>pins.push(r),
    normalizeListing:r=>r,SEARCH_RESULTS:[],SEARCH_MODE:false,SEARCH_SKIP:9,SEARCH_TOTAL:0,ALL_LISTINGS:[],
    renderListings(){},openListingDetail:key=>opened.push(key),
    fetch:async(url)=>{calls.push(new URLSearchParams(url.split('?')[1]));assert(responses.length);return await responses.shift();}
  });
  vm.runInContext(source.slice(begin,end)+'\n'+source.slice(source.indexOf('function closeMapPopupAndOpen(key){'),source.indexOf('\nfunction mapSearchHere()')),ctx);
  return {ctx,calls,notes,pins,here,opened};
}
(async()=>{
 let t=sandbox([good(result([sample],{capped:true}))]);await t.ctx.mapRefresh();
 assert.equal(t.calls[0].get('top'),'100');assert.equal(t.calls[0].get('city'),'Gulf Shores');assert.equal(t.calls[0].get('max'),'350000');assert.equal(t.calls[0].has('bbox'),true);
 assert.equal(t.ctx.SEARCH_TOTAL,1);assert.equal(t.pins[0][0].ListingKey,sample.ListingKey);assert.match(t.notes.at(-1)[0],/results may be incomplete/);assert.equal(t.ctx.MAPX.listMode,true);
 t.ctx.closeMapPopupAndOpen(sample.ListingKey);assert.deepEqual(t.opened,[sample.ListingKey]);
 t=sandbox([bad(502),good(result([sample,invalid],{capped:true}))]);t.ctx.MAPX.pts=[{lng:-87.8,lat:30.2},{lng:-87.5,lat:30.2},{lng:-87.6,lat:30.3}];await t.ctx.mapRefresh();
 assert.deepEqual(t.calls.map(p=>p.get('top')),['100','50']);assert.equal(t.calls[0].get('poly'),t.calls[1].get('poly'));assert.equal(t.calls[0].has('bbox'),false);assert.equal(t.ctx.SEARCH_TOTAL,1);assert.equal(t.pins[0].length,1);
 t=sandbox([bad(502),bad(502)]);await t.ctx.mapRefresh();assert.equal(t.here.hidden,false);assert.match(t.notes.at(-1)[0],/previous search/);
 t=sandbox([bad(403)]);await t.ctx.mapRefresh();assert.equal(t.calls.length,1);assert.equal(t.here.hidden,false);
 t=sandbox([good(result([],{retried:true,fetched:100}))]);await t.ctx.mapRefresh();assert.match(t.notes.at(-1)[0],/incomplete/);
 let resolve;const first = new Promise(r=>resolve=r);
 t=sandbox([first,good(result([{...sample,ListingKey:'latest'}],{capped:true}))]);const old=t.ctx.mapRefresh();await t.ctx.mapRefresh();resolve(good(result([sample],{capped:true})));await old;assert.equal(t.ctx.SEARCH_RESULTS[0].ListingKey,'latest');
 assert.match(source,/function setPropertyType\(t\)\{[\s\S]*?runSearch\(\);/);assert.match(source,/if\(window\.MAPX && window\.MAPX\.open && window\.MAPX\.listMode\) return;/);assert.match(source,/Map results are limited/);assert.match(source,/homes on map/);assert.match(source,/window\.MAPX\.ready && window\.MAPX\.open/);
 console.log('Public map search tests passed: bounded retry, exact filters/shape, incomplete warnings, matching list, pin detail, retry control and latest request.');
})().catch(e=>{console.error(e);process.exitCode=1});
