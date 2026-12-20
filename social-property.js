'use strict';
const crypto=require('node:crypto');
const reach=require('./growth-intelligence'), relocation=require('./growth-relocation');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const fmt=n=>Number(n).toLocaleString('en-US');
const clean=x=>String(x||'').replace(/[<>\r\n]/g,' ').trim().slice(0,140);
function photoURL(u){try{const v=new URL(u);return v.protocol==='https:'&&v.hostname==='media.perchwell.com'&&!v.username&&!v.password&&!v.port&&/^\/property_images\/pictures\/(?:\d+\/)+watermark\/(?:PI-[a-z0-9-]+\.(?:jpe?g|png|webp)|open-uri\d{8}-[a-z0-9-]+)$/i.test(v.pathname)?v.href:null}catch{return null}}
function normalize(r,photos){
 if(!r||r.StandardStatus!=='Active'||r.PropertyType!=='Residential'||r._addressWithheld||r.InternetAddressDisplayYN===false||r.InternetEntireListingDisplayYN===false||r.IDXParticipationYN===false)return null;
 const key=String(r.ListingKey||''),price=Number(r.ListPrice),beds=Number(r.BedroomsTotal),baths=Number(r.BathroomsTotalDecimal??(r.BathroomsFull!=null&&r.BathroomsHalf!=null?Number(r.BathroomsFull)+Number(r.BathroomsHalf)*.5:r.BathroomsTotalInteger)),sqft=Number(r.LivingArea);
 const work=[r.PublicRemarks,r.BALDWIN_ConstructionStatus,r.PropertyCondition].join(' '),newBuild=r.NewConstructionYN===true||/new construction/i.test(work),complete=/^(?:complete|completed|new construction complete|new construction completed)$/i.test(String(r.BALDWIN_ConstructionStatus||''));
 if(/under construction|to be built|proposed construction|pre.?construction|renderings?|estimated completion|est\. completion/i.test(work)&&!complete||newBuild&&!complete)return null;
 const seen=new Set(),urls=(photos||[]).map(photoURL).filter(u=>{if(!u)return false;const k=new URL(u).pathname;if(seen.has(k))return false;seen.add(k);return true});
 const office=clean(r.ListOfficeName),agent=clean(r.ListAgentFullName),city=clean(r.City),address=clean(r.UnparsedAddress);
 if(!/^[a-zA-Z0-9_-]{1,64}$/.test(key)||!office||!city||!address||![price,beds,baths,sqft].every(n=>Number.isFinite(n)&&n>0)||urls.length<6)return null;
 return {key,price,beds,baths,sqft,office,agent,city,address,urls,subdivision:clean(r.SubdivisionName),newBuild,modified:clean(r.ModificationTimestamp),waterfront:r.WaterfrontYN===true,acres:Number(r.LotSizeAcres)||0};
}
function fingerprint(r){return hash(JSON.stringify(r))}
function choose(rows,day,topic,seen=[]){
 const unused=rows.filter(r=>!seen.includes(r.key));
 const rank=r=>topic==='luxury'?(r.price>=1e6?100:0):topic==='construction'||topic==='incentives'?(r.newBuild?100:0):topic==='family'?(r.beds>=5&&r.price<=400000?100:0):topic==='land'?(r.acres>=2?100:0):topic==='waterfront'?(r.waterfront?100:0):r.price<600000?100:0;
 return unused.sort((a,b)=>rank(b)-rank(a)||Math.min(b.urls.length,30)-Math.min(a.urls.length,30)||hash(day+a.key).localeCompare(hash(day+b.key)))[0]||null;
}
async function fetchPhoto(url,net=fetch){
 if(!photoURL(url))throw Error('Invalid property image');
 const r=await net(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!r.ok||!/^image\/(?:jpeg|png|webp)(?:;|$)/i.test(r.headers.get('content-type')||''))throw Error('Image unavailable');
 const n=Number(r.headers.get('content-length'));if(n>8*1024*1024)throw Error('Image too large');
 const reader=r.body.getReader(),parts=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>8*1024*1024)throw Error('Image too large');parts.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
 const bytes=Buffer.concat(parts);if(bytes.length<8000||!((bytes[0]===255&&bytes[1]===216&&bytes[2]===255)||bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')))throw Error('Image bytes invalid');
 return {url,sha:hash(bytes),bytes,type:r.headers.get('content-type').split(';')[0]};
}
async function selectPhotos(r,count,net=fetch){
 // Keep MLS photo ordering but sample across the first 18 distinct shots.
 // Download and validate the exact bytes. No generated/placeholder picture.
 const base=r.urls.slice(0,18),indices=[0,3,6,9,12,15,1,4,7,10,13,16,2,5,8,11,14,17];
 const results=[],seen=new Set();
 for(let i=0;i<indices.length&&results.length<count;i+=3){
  const batch=await Promise.all(indices.slice(i,i+3).filter(j=>j<base.length).map(j=>fetchPhoto(base[j],net).catch(()=>null)));
  for(const p of batch){if(p&&!seen.has(p.sha)&&results.length<count){results.push(p);seen.add(p.sha)}}
 }
 if(results.length<count)throw Error('Not enough distinct working photos');
 return results;
}
async function selectVideoPhotos(r,count,day,usedHashes=new Set(),net=fetch){
 // Spread the camera route across the full current gallery, keeping its MLS ordering.
 const base=r.urls.slice(0,60), chosen=[],seen=new Set(usedHashes);
 const stride=Math.max(1,Math.floor(base.length/count));
 const start=Number.parseInt(hash(day+r.key).slice(0,6),16)%stride;
 const indices=Array.from({length:base.length},(_,i)=>i).sort((a,b)=>((a-start+stride)%stride)-((b-start+stride)%stride)||a-b);
 for(let i=0;i<indices.length&&chosen.length<count;i+=4){
  const batch=await Promise.all(indices.slice(i,i+4).map(index=>fetchPhoto(base[index],net).then(p=>({...p,index})).catch(()=>null)));
  for(const p of batch)if(p&&!seen.has(p.sha)&&chosen.length<count){seen.add(p.sha);chosen.push(p)}
 }
 if(chosen.length<count)throw Error('Not enough fresh distinct photos');
 return chosen.sort((a,b)=>a.index-b.index);
}
function link(r,channel,day,agent='jimmythies',market=null){const u=new URL('https://bamacoast.com/listing/'+r.key);u.search=new URLSearchParams({agent,utm_source:channel,utm_medium:'organic_social',utm_campaign:relocation.campaign(market,day)||'bamacoast_growth_'+reach.campaignTopic(r)+'_'+day});return u.href}
function title(r,day){const p='$'+fmt(r.price),a=['Would you pay '+p+' for this home?','Take a look at this '+p+' home','What does '+p+' buy in '+r.city+'?'];return a[Number(day.slice(-2))%a.length]+' '+r.city}
function copy(r,url,day,brokerage,phone,accuracy,idx){
 const market=relocation.parse(new URL(url).searchParams.get('utm_campaign'));
 const price='$'+fmt(r.price),i=Number(day.slice(-2))%3,location=r.city+', AL',tag=r.city.replace(/[^a-zA-Z0-9]/g,'')+'AL';
 const modes=r.waterfront?['🌊 WATER VIEWS & COASTAL LIVING!','🌅 Imagine starting your morning by the water.','🌴 What would waterfront living look like for you?']:r.acres>=2?['🌳 '+fmt(r.acres)+' ACRES. ROOM TO BREATHE!','🏡 More space, more possibilities: '+fmt(r.acres)+' acres.','🌿 What would you do with '+fmt(r.acres)+' acres?']:r.newBuild?['🔑 BRAND-NEW POSSIBILITIES IN '+r.city.toUpperCase()+'!','🏡 Could this be your next new home?','✨ A fresh start in '+r.city+' — explore this new build.']:r.price>=1e6?['✨ A MILLION-DOLLAR LOOK INSIDE '+r.city.toUpperCase()+'!','🏡 Would you spend '+price+' on this Gulf Coast home?','🌴 Luxury living in '+r.city+' — take a look inside.']:['🏡 What does '+price+' buy in '+r.city+'?','✨ Could this be your next Gulf Coast home?','🔑 Take a peek inside this '+r.city+' home!'];
 const questions=['Which room would you head to first? Tell me below! 👇','What is on your must-have list? Comment below! 👇','Would you tour this one? Tag someone who would love it. 👇'];
 return (market?'🌴 '+relocation.hook(market)+'\n\n':'')+modes[i]+'\n\n📍 '+location+' | '+price+'\n🛏️ '+r.beds+' beds • '+r.baths+' baths\n📐 '+fmt(r.sqft)+' sq ft'+(r.acres>=1?' • '+fmt(r.acres)+' acres':'')+'\n\n'+questions[i]+'\n\n📸 Explore all '+r.urls.length+' listing photos and request a showing:\n'+url+'\n\n📲 Jimmy Thies | '+brokerage+' | '+phone+'\n\nListing courtesy: '+[r.agent,r.office].filter(Boolean).join(' · ')+'\n'+idx+'\n'+accuracy+'\n\n'+[...new Set([...reach.tags(r,'facebook',day),...relocation.tags(market)])].join(' ');
}
async function publishMulti({api,id,headers,photos,message,net=fetch}){
 if(!Array.isArray(photos)||photos.length<4||photos.length>6||new Set(photos.map(x=>x.sha)).size!==photos.length)throw Error('Photo count gate');
 const ids=[];
 for(const p of photos){
  const form=new FormData();form.append('published','false');form.append('source',new Blob([p.bytes],{type:p.type}),p.sha.slice(0,10)+(p.type==='image/png'?'.png':p.type==='image/webp'?'.webp':'.jpg'));
  const res=await net(api+'/'+id+'/photos',{method:'POST',headers,body:form,redirect:'error',signal:AbortSignal.timeout(30000)});
  const value=await res.json();if(!res.ok||!/^\d+$/.test(String(value.id)))throw Error('Unpublished photo not accepted');ids.push(String(value.id));
 }
 if(new Set(ids).size!==photos.length)throw Error('Duplicate attached photos');
 const body=new URLSearchParams({message});ids.forEach((id,i)=>body.set('attached_media['+i+']',JSON.stringify({media_fbid:id})));
 const res=await net(api+'/'+id+'/feed',{method:'POST',headers:{...headers,'Content-Type':'application/x-www-form-urlencoded'},body,redirect:'error',signal:AbortSignal.timeout(30000)});
 const p=await res.json();if(!res.ok||!p.id)throw Error('Multi-photo post not confirmed');return p.id;
}
module.exports={normalize,photoURL,choose,fingerprint,fetchPhoto,selectPhotos,selectVideoPhotos,link,title,copy,publishMulti,hash};
