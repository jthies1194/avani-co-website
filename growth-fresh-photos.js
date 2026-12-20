'use strict';
// Wikimedia Commons is the only external discovery source. No scraping, MLS
// downloads, credentials, arbitrary URL fetches, or paid image generation.
const crypto=require('node:crypto');
const decode=require('./vendor/jpeg-decoder');
const API='https://commons.wikimedia.org/w/api.php';
const UA='BamaCoastMarketing/1.0 (https://bamacoast.com/contact; 251-229-3216)';
const LABEL='Illustrative photograph; not a listed property.';
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const licenses={
 'CC BY 4.0':'https://creativecommons.org/licenses/by/4.0/',
 'CC BY 3.0':'https://creativecommons.org/licenses/by/3.0/',
 'CC BY-SA 4.0':'https://creativecommons.org/licenses/by-sa/4.0/',
 'CC BY-SA 3.0':'https://creativecommons.org/licenses/by-sa/3.0/',
 'CC0':'https://creativecommons.org/publicdomain/zero/1.0/',
 'Public domain':'https://creativecommons.org/publicdomain/mark/1.0/'
};
const cache=new Map();
let pauseUntil=0;
const plain=s=>String(s||'').replace(/<[^>]*>/g,' ').replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&nbsp;/gi,' ').replace(/&lt;|&gt;|&#\d+;|&#x[0-9a-f]+;/gi,' ').replace(/\s+/g,' ').trim();
function urlOk(raw,host,prefix){
 try{const u=new URL(raw);return u.protocol==='https:'&&u.hostname===host&&!u.port&&!u.username&&!u.password&&u.pathname.startsWith(prefix)&&!u.hash&&!u.search;}catch{return false;}
}
function thumbOk(raw){
 try{const u=new URL(raw);
  if(!['upload.wikimedia.org','thumb.wikimedia.org'].includes(u.hostname)||u.protocol!=='https:'||u.port||u.username||u.password||u.hash||!u.pathname.startsWith('/wikipedia/commons/'))return false;
  const values={utm_source:'commons.wikimedia.org',utm_campaign:'imageinfo',utm_content:'thumbnail'};
  for(const [k,v] of u.searchParams)if(values[k]!==v)return false;
  return true;
 }catch{return false;}
}
function licenseMatches(raw,canonical){
 try{const a=new URL(raw),b=new URL(canonical);return ['http:','https:'].includes(a.protocol)&&a.hostname===b.hostname&&!a.port&&!a.username&&!a.password&&!a.search&&!a.hash&&a.pathname.replace(/\/deed\.[a-z-]+$/i,'').replace(/\/$/,'')===b.pathname.replace(/\/$/,'');}catch{return false;}
}
function topicQueries(topic,city){
 const place=String(city||'').replace(/-/g,' ').trim();
 if(!/^[a-z ]{3,30}$/i.test(place))return [];
 const area=place+' Alabama';
 const local={query:'"'+place+'" Alabama '+(/gulf shores|orange beach/i.test(place)?'beach':/fairhope|daphne/i.test(place)?'pier':'park'),required:[place],subject:/\b(beach|pier|park|bay|lagoon|waterfront|downtown|street|harbor|marina|sunset|shore|trail|boardwalk|river|nature|landscape)\b/i};
 const coast={query:'"Gulf Shores" Alabama beach',required:['gulf shores'],subject:/\b(beach|pier|park|bay|lagoon|waterfront|harbor|marina|sunset|shore|trail|boardwalk|river|nature|landscape)\b/i};
 const home={query:'modern house exterior',required:[],subject:/\b(house|home|residence|residential)\b/i,residential:true};
 const kitchen={query:'modern kitchen interior',required:[],subject:/\b(kitchen)\b/i};
 const luxury={query:'waterfront house',required:[],subject:/\b(waterfront|beachfront|seafront|coastal|oceanfront|lakefront)\b/i,residential:true};
 const land={query:'"Baldwin County" Alabama landscape',required:['baldwin county'],subject:/\b(landscape|pasture|field|farm|forest|meadow|river|wetland|nature)\b/i};
 if(topic==='local')return [local];
 if(['buyer','relocation','education'].includes(topic))return [local,coast];
 if(topic==='land')return [land];
 if(topic==='luxury')return [luxury,coast];
 if(['construction','incentives','build-education','incentive-education'].includes(topic))return [kitchen,home];
 if(['seller','new','family','reductions'].includes(topic))return [home,kitchen];
 return [];
}
function candidate(page,q){
 const i=page?.imageinfo?.[0],m=i?.extmetadata||{},item=k=>plain(m[k]?.value);
 const title=plain(page?.title).replace(/^File:/i,'');
 if(!i||!Number.isSafeInteger(page.pageid)||!title||title.length>180||!/^.+\.jpe?g$/i.test(title)||i.mime!=='image/jpeg'||(i.thumbmime&&i.thumbmime!=='image/jpeg'))return null;
 if(!thumbOk(i.thumburl)||!urlOk(i.descriptionurl,'commons.wikimedia.org','/wiki/File:'))return null;
 const author=item('Attribution')||item('Artist'),license=item('LicenseShortName'),licenseUrl=licenses[license];
 if(license==='Public domain'||!licenseUrl||!author||author.length>110||!/^[^<>\u0000-\u001f]+$/u.test(author)||item('Restrictions')||(item('Permission').length>250&&!/class=["'][^"']*\blicensetpl\b/i.test(String(m.Permission?.value||'')))||!/^https?:\/\/creativecommons\.org\//i.test(String(m.LicenseUrl?.value||'')))return null;
 // Require the verified license identifier and canonical license URL to agree.
 if(!licenseMatches(m.LicenseUrl?.value,licenseUrl))return null;
 const info=title+' '+item('ImageDescription')+' '+item('Categories');
 // Search categories can mention unrelated terms. The actual file title
 // must identify the subject; residential images must explicitly depict a home.
 if(q.required.some(v=>!info.toLowerCase().includes(v.toLowerCase()))||!q.subject.test(title))return null;
 if(q.residential&&!/\b(house|home|residence|residential|villa|cottage|bungalow)\b/i.test(title))return null;
 if(/\b(museum|gallery|tate modern|office|factory|warehouse|hotel|church|school|shopping center|commercial|apartment building|government building|castle|palace)\b/i.test(title))return null;
 if(/\b(map|diagram|drawing|illustration|logo|flag|poster|signage|screenshot|rendering|concept|demolition|under construction|construction site|portrait|selfie|group photo|crowd|festival|parade|protest|accident|disaster|oil spill|emergency response|hurricane damage|flood damage|historical photograph|black and white)\b/i.test(title+' '+item('ImageDescription')))return null;
 const width=Number(i.thumbwidth),height=Number(i.thumbheight);
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<900||height<480||width>1800||height>1600||width/height<1.18||width/height>2.6)return null;
 return {pageId:page.pageid,title,author,license,licenseUrl,sourceUrl:i.descriptionurl,downloadUrl:i.thumburl,width,height};
}
async function bounded(url,{fetcher=fetch,limit=1000000,type}={}){
 if(Date.now()<pauseUntil)throw Error('Image source cooling down.');
 const response=await fetcher(url,{headers:{'User-Agent':UA,'Accept':type==='image/jpeg'?'image/jpeg':'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)});
 if(response.status===429||response.status===503){
  const raw=response.headers.get('retry-after'),ms=raw&&!isNaN(Number(raw))?Number(raw)*1000:Date.parse(raw||'')-Date.now();
  pauseUntil=Date.now()+Math.max(30*60000,Number.isFinite(ms)?ms:0);throw Error('Image source rate limited.');
 }
 if(!response.ok||!String(response.headers.get('content-type')).toLowerCase().startsWith(type))throw Error('Image source response invalid.');
 const size=Number(response.headers.get('content-length'));if(size>limit)throw Error('Image source response too large.');
 if(!response.body)throw Error('Image source missing body.');
 const reader=response.body.getReader();let total=0,chunks=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>limit)throw Error('Image source size limit.');chunks.push(Buffer.from(value));}}
 finally{await reader.cancel().catch(()=>{});}
 return Buffer.concat(chunks,total);
}
function fingerprint(bytes){
 if(bytes.length<10000||bytes.length>800000||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)throw Error('Invalid JPEG.');
 const data=decode(bytes,{useTArray:true,formatAsRGBA:true,tolerantDecoding:false,maxResolutionInMP:4,maxMemoryUsageInMB:64});
 const {width:w,height:h}=data;
 if(w<900||h<480||w>1800||h>1600||w/h<1.18||w/h>2.6)throw Error('Image dimensions unsuitable.');
 const lum=(x,y)=>{const i=(y*w+x)*4;return .299*data.data[i]+.587*data.data[i+1]+.114*data.data[i+2];};
 // Average each grid cell before computing difference hash, robust to resizing
 // and JPEG recompression. Reject blank, extremely dark or low-contrast files.
 const grid=[];for(let y=0;y<8;y++)for(let x=0;x<9;x++){
  let sum=0;for(let yy=0;yy<5;yy++)for(let xx=0;xx<5;xx++)sum+=lum(Math.min(w-1,Math.floor((x+(xx+.5)/5)*w/9)),Math.min(h-1,Math.floor((y+(yy+.5)/5)*h/8)));grid.push(sum/25);
 }
 const mean=grid.reduce((a,b)=>a+b,0)/grid.length,sigma=Math.sqrt(grid.reduce((a,b)=>a+(b-mean)**2,0)/grid.length);
 if(mean<35||mean>235||sigma<13)throw Error('Image lacks useful contrast.');
 let bits=0n;for(let y=0;y<8;y++)for(let x=0;x<8;x++)bits=(bits<<1n)|(grid[y*9+x]>grid[y*9+x+1]?1n:0n);
 return {fingerprint:bits.toString(16).padStart(16,'0'),width:w,height:h};
}
function similar(a,b){if(!/^[a-f0-9]{16}$/.test(a)||!/^[a-f0-9]{16}$/.test(b))return false;let n=BigInt('0x'+a)^BigInt('0x'+b),c=0;while(n){n&=n-1n;c++;}return c<=7;}
function meta(v){
 if(v?.license==='Public domain'&&(!v.archiveId||!/^\d{7}$/.test(String(v.archiveId))||!v.title?.includes('NARA - '+v.archiveId)||!v.title?.startsWith("Alabama's Coastal Connection")))return null;
 if(!v||!/^commons-[a-f0-9]{64}$/.test(v.id)||v.id!=='commons-'+v.sha||!Number.isSafeInteger(v.pageId)||!thumbOk(v.downloadUrl)||!urlOk(v.sourceUrl,'commons.wikimedia.org','/wiki/File:')||licenses[v.license]!==v.licenseUrl||!v.author||v.author.length>110||!v.title||v.title.length>180||!/^[a-f0-9]{16}$/.test(v.fingerprint)||!Number.isInteger(v.width)||!Number.isInteger(v.height)||v.width<900||v.height<480||v.width>1800||v.height>1600)return null;
 return {...v,path:'/growth-photo/'+v.id+'.jpg',label:LABEL};
}
function credit(v){return 'Photo: '+v.author+' · '+v.license+' · Wikimedia Commons; resized preview. '+LABEL;}
function remember(v){cache.set(v.id,v.bytes);while(cache.size>8)cache.delete(cache.keys().next().value);}
async function retrieve(record,fetcher=fetch){
 const v=meta(record);if(!v)throw Error('Invalid stored image.');
 const bytes=cache.get(v.id)||await bounded(v.downloadUrl,{fetcher,type:'image/jpeg',limit:800000});
 if(digest(bytes)!==v.sha)throw Error('Published image changed.');
 const item={...v,bytes};remember(item);return item;
}
// All candidates are checked for prior use against persistent source/file and
// fingerprint history, not just the last picture. One bounded search per call.
async function discover({topic,city,history=[],seen,fetcher=fetch,offset=0,diagnostics=null,localVideo=false}){
 const qs=topicQueries(topic,city);if(!qs.length)return null;
 for(const q of qs){
  const u=new URL(API);u.search=new URLSearchParams({action:'query',format:'json',formatversion:'2',generator:'search',gsrsearch:q.query,gsrnamespace:'6',gsrlimit:'10',gsroffset:String(Math.max(0,Math.min(250,offset))),prop:'imageinfo',iiprop:'url|size|mime|thumbmime|extmetadata',iiurlwidth:'1200',iiextmetadatafilter:'Artist|Attribution|LicenseShortName|LicenseUrl|Restrictions|Permission|ImageDescription|Categories'});
  let result;try{result=JSON.parse((await bounded(u.href,{fetcher,type:'application/json'})).toString('utf8'));if(diagnostics)diagnostics.responses=(diagnostics.responses||0)+1;}catch(e){if(diagnostics)diagnostics.error=String(e.message).slice(0,100);return null;}
  if(result.error){if(diagnostics)diagnostics.sourceError=String(result.error.code||'unknown').slice(0,60);return null;}
  const pages=(result.query?.pages||[]).sort((a,b)=>(a.index||0)-(b.index||0));
  if(diagnostics)diagnostics.pages=(diagnostics.pages||0)+pages.length;
  let tried=0;
  for(const page of pages){
   const c=candidate(page,q);if(localVideo&&c){const info=page.imageinfo[0].extmetadata||{},location=plain(info.ImageDescription?.value)+' '+plain(info.Categories?.value)+' '+c.title;if(!q.required.every(place=>c.title.toLowerCase().includes(place.toLowerCase()))||! /\balabama\b/i.test(location)||!['CC BY 4.0','CC BY 3.0','CC0'].includes(c.license))continue;}if(!c||history.some(h=>h.pageId===c.pageId)||await seen('page:'+c.pageId))continue;
   if(tried++>=3)break;
   if(diagnostics)diagnostics.eligible=(diagnostics.eligible||0)+1;
   try{
    const bytes=await bounded(c.downloadUrl,{fetcher,type:'image/jpeg',limit:800000}),sha=digest(bytes);
    if(diagnostics)diagnostics.downloaded=(diagnostics.downloaded||0)+1;
    if(await seen('sha:'+sha))continue;
    const f=fingerprint(bytes);
    if(Math.abs(f.width/f.height-c.width/c.height)>.035||f.width<c.width*.85||f.width>c.width*1.2||history.some(h=>similar(h.fingerprint,f.fingerprint)))continue;
    const v=meta({...c,...f,id:'commons-'+sha,sha});if(!v)continue;
    const out={...v,bytes};remember(out);return out;
   }catch(e){if(diagnostics)diagnostics.error=String(e.message).slice(0,100);if(Date.now()<pauseUntil)return null;}
  }
 }
 return null;
}
// The National Archives collection explicitly marks individual images public
// domain. Their dates are historical and are always identified as archival.
// Never infer public domain from an agency name alone.
async function discoverArchives({history=[],seen,offset=0,diagnostics={},fetcher=fetch}){
 const u=new URL(API);
 u.search=new URLSearchParams({action:'query',format:'json',formatversion:'2',generator:'search',gsrsearch:'intitle:"Alabama\'s Coastal Connection" intitle:"NARA"',gsrnamespace:'6',gsrlimit:'40',gsroffset:String(offset),prop:'imageinfo',iiprop:'url|size|mime|thumbmime|extmetadata',iiurlwidth:'1200',iiextmetadatafilter:'Artist|Attribution|LicenseShortName|LicenseUrl|Restrictions|Permission|ImageDescription|Categories|Credit'});
 const result=JSON.parse((await bounded(u.href,{fetcher,type:'application/json',limit:2200000})).toString('utf8'));
 const out=[];diagnostics.pages=(result.query?.pages||[]).length;
 for(const page of result.query?.pages||[]){
  if(out.length>=6)break;
  const i=page.imageinfo?.[0],m=i?.extmetadata||{},item=k=>plain(m[k]?.value),title=plain(page.title).replace(/^File:/i,''),id=title.match(/^Alabama's Coastal Connection - .+ - NARA - (\d{7})\.jpg$/i)?.[1],desc=item('ImageDescription'),city=desc.match(/Location:\s*(Gulf Shores|Orange Beach|Fairhope|Daphne|Foley|Spanish Fort|Fort Morgan),\s*Alabama\b/i)?.[1]?.toLowerCase();
  if(!id||!city||!i||i.mime!=='image/jpeg'||!thumbOk(i.thumburl)||!urlOk(i.descriptionurl,'commons.wikimedia.org','/wiki/File:')||!Number.isSafeInteger(page.pageid)||!/^public domain$/i.test(item('LicenseShortName'))||!/Status:\s*Public domain\b/i.test(desc)||! /\b(beach|sunset|pier|trail|downtown|harbor|marina|coast|river|bay|lighthouse|bridge|boat|shore|park|lagoon|dunes)\b/i.test(title)||/\b(signage|sign|museum|about the|festival|crowd|parade|damage|oil spill)\b/i.test(title)||history.some(h=>h.pageId===page.pageid)||await seen('page:'+page.pageid))continue;
  const author=item('Attribution')||item('Artist')||'U.S. National Archives';
  const attribution=author.length<=110&&!/unknown author/i.test(author)?author:'U.S. National Archives';
  diagnostics.eligible=(diagnostics.eligible||0)+1;
  try{
   const bytes=await bounded(i.thumburl,{fetcher,type:'image/jpeg',limit:800000}),sha=digest(bytes),f=fingerprint(bytes);
   if(await seen('sha:'+sha)||[...history,...out].some(h=>similar(h.fingerprint,f.fingerprint)))continue;
   const rec=meta({pageId:page.pageid,title,author:attribution,license:'Public domain',licenseUrl:licenses['Public domain'],sourceUrl:i.descriptionurl,downloadUrl:i.thumburl,sha,id:'commons-'+sha,...f,archiveId:id,city});
   if(rec){out.push({...rec,bytes});remember({...rec,bytes});}
  }catch(e){diagnostics.error=String(e.message).slice(0,100);if(Date.now()<pauseUntil)break;}
 }
 return out;
}
module.exports={discoverArchives,LABEL,topicQueries,candidate,meta,credit,discover,retrieve,fingerprint,similar};
