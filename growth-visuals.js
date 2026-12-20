'use strict';
const crypto=require('node:crypto');
const assets=require('./growth-visual-assets');
const LABEL='AI-generated lifestyle image; not a listed property.';
const GROUPS={
 local:['community','coastal','seller','land'], buyer:['seller','interior','construction','coastal','luxury'],
 education:['interior','seller','construction','coastal'], relocation:['coastal','community','seller','interior'],
 seller:['seller','interior','construction','coastal'], new:['seller','construction','interior','luxury'],
 reductions:['seller','interior','construction'], family:['seller','interior','construction'],
 luxury:['luxury','coastal','interior'], construction:['construction','interior','seller'],
 incentives:['construction','interior','seller'], 'build-education':['construction','interior','seller'],
 'incentive-education':['construction','interior','seller'], land:['land']
};
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
function image(id){
 if(!Object.hasOwn(assets,id))return null;
 const {base64,sha}=assets[id],bytes=Buffer.from(base64,'base64');
 if(bytes.length<10000||bytes.length>1000000||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217||digest(bytes)!==sha)return null;
 return {id,sha,bytes,path:'/growth-photo/'+id+'-'+sha.slice(0,12)+'.jpg'};
}
function choose(topic,history=[]){
 const eligible=(GROUPS[topic]||[]).map(image).filter(Boolean);
 const last=history[0]?.imageId;
 const candidates=eligible.filter(x=>x.id!==last);
 // Least recently used among relevant pictures, with topic order as tie-breaker.
 // Hold if the only suitable image is the last one sent.
 const age=x=>{const i=history.findIndex(h=>h.imageId===x.id);return i<0?Infinity:i;};
 return candidates.sort((a,b)=>age(a)===age(b)?eligible.indexOf(a)-eligible.indexOf(b):age(a)>age(b)?-1:1)[0]||null;
}
function snapshot(rows){
 return digest(JSON.stringify(rows.map(r=>[String(r.ListingKey),Number(r.ListPrice),String(r.StandardStatus)]).sort((a,b)=>a[0].localeCompare(b[0]))));
}
async function preflight({link,origin,visual,expectedSnapshot,expectedCount,fetcher=fetch}){
 const url=new URL(link),base=new URL(origin);
 if(url.origin!==base.origin||!/^\/list\/lg[a-f0-9]{24}$/.test(url.pathname)||!visual||!expectedCount)throw Error('Invalid marketing preview.');
 const resp=await fetcher(url.href,{redirect:'error',signal:AbortSignal.timeout(30000),headers:{'User-Agent':'BamaCoast-Marketing-Preflight/1.0'}});
 if(!resp.ok||!/^text\/html\b/i.test(resp.headers.get('content-type')||''))throw Error('Collection page unavailable.');
 const html=await resp.text(),expected=base.origin+visual.path;
 if(!html.includes('<meta property="og:image" content="'+expected+'">')||!html.includes('<meta name="growth-verified-snapshot" content="'+expectedSnapshot+'">')||!html.includes('<meta name="growth-verified-count" content="'+expectedCount+'">')||!html.includes(visual.label||LABEL))throw Error('Collection preview, availability or price changed.');
 const photo=await fetcher(expected,{redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!photo.ok||!/^image\/jpeg\b/i.test(photo.headers.get('content-type')||''))throw Error('Preview image unavailable.');
 const len=Number(photo.headers.get('content-length'));
 if(len>1000000)throw Error('Preview image too large.');
 const bytes=Buffer.from(await photo.arrayBuffer());
 if(bytes.length!==visual.bytes.length||digest(bytes)!==visual.sha)throw Error('Preview image differs from verified photograph.');
 return true;
}
module.exports={LABEL,image,choose,snapshot,preflight};
