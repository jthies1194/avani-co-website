'use strict';
// One specific reviewed, organic two-photo post for the BamaCoast Facebook Page.
const {createHash}=require('node:crypto');
const PAGE='110122064839150', API='https://graph.facebook.com/v24.0/';
const CONTROL='growthControl:foleyDepotPhoto20261221', RECEIPT='growthDispatch:foleyDepotPhoto20261221';
const RELEASE='foley-depot-follow-v1', END=Date.parse('2026-12-22T02:00:00Z'), BS=393216;
const MESSAGE="If your only view of Foley is through the windshield on Highway 59, you’re missing a good stop. 🚂\n\nAt the old L&N depot on Laurel Avenue, there’s a 60-foot model railroad with a quarter mile of track. Then step outside and take a walk around downtown. It’s a different Foley when you’re not just trying to get to the beach.\n\nShare this with the person who always drives straight through Foley. Follow BamaCoast for more Gulf Coast stops worth pulling over for.\n\n📍 125 E. Laurel Ave. Check the City of Foley (https://cityoffoley.org/foley-depot-museum-model-train-exhibit/) for current hours.\n\nPhotos: Doris Rich Photograph Collection, University of South Alabama (https://commons.wikimedia.org/wiki/File:Foley_Train_Depot_1908.jpg) (archival depot) and Dofftoubab / Wikimedia Commons (https://commons.wikimedia.org/wiki/File:Downtown_Foley,_Alabama.jpg) (downtown Foley).";
const EDIT_CONTROL='growthControl:foleyDepotTags20261221', EDIT_RECEIPT='growthDispatch:foleyDepotTags20261221';
const EDIT_RELEASE='foley-depot-tags-v1', EDIT_ID='110122064839150_1194348043096486';
const TAGGED=MESSAGE+'\n\n#FoleyAL #BaldwinCounty #AlabamaGulfCoast';
const ASSETS=Object.freeze([
 Object.freeze({file:'Foley-Railroad-Depot-Archive.jpg',size:72184,sha:'a17015ac0e0d17dc390a3da2cfc7bfd92f9ad3aeaa1cfb2b62f17dcfb22457b2'}),
 Object.freeze({file:'Downtown-Foley-Alabama.jpg',size:938902,sha:'fd8c5b80677b54db5f293d9192ae3e2432ec6d2238487989f4068f67902ec5c9'})
]);
const part=(i,j)=>CONTROL+':photo:'+i+':'+j;
const count=a=>Math.ceil(a.size/BS);
const matches=(p,t)=>p?.state==='approved'&&p.channel==='facebook'&&p.page===PAGE&&p.release===RELEASE&&Date.parse(p.approvedAt)<=t&&t<Date.parse(p.expiresAt)&&Date.parse(p.expiresAt)-Date.parse(p.approvedAt)<=7200000&&Array.isArray(p.hashes)&&p.hashes.join(',')===ASSETS.map(x=>x.sha).join(',');
const idOK=s=>typeof s==='string'&&/^\d{1,32}$/.test(s);
const postID=s=>typeof s==='string'&&new RegExp('^'+PAGE+'_\\d{1,32}$').test(s);
function cleanURL(v){try{if(typeof v!=='string'||!v.startsWith('https://'))return null;const u=new URL(v);return u.protocol==='https:'&&['www.facebook.com','facebook.com'].includes(u.hostname)&&!u.port&&!u.username&&!u.password&&/\/(post|posts|permalink|photos)/.test(u.pathname)?u.href:null}catch{return null}}
function install(d){
 const {getSetting,setSetting,delSetting,growthReserve,siteIsPrivate}=d, now=d.now||Date.now;
 const net=d.fetch||global.fetch,cfg=d.config||(()=>({page:process.env.META_PAGE_ID,token:process.env.META_PAGE_ACCESS_TOKEN}));
 let busy=false;
 const timestamp=()=>new Date(now()).toISOString();
 async function graph(c,path,params,body){const u=new URL(API+path);if(params)u.search=new URLSearchParams(params);const r=await net(u.href,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+c.token},body,redirect:'error',signal:AbortSignal.timeout(25000)});const x=await r.json();if(!r.ok||!x||x.error)throw Error('provider response uncertain');return x}
 async function config(){const c=cfg();if(c?.page!==PAGE||!c.token)return null;const me=await graph(c,'me',{fields:'id'});return me.id===PAGE?c:null}
 async function photos(){const output=[];for(const [i,a] of ASSETS.entries()){const pieces=[];for(let j=0;j<count(a);j++){const n=Math.min(BS,a.size-j*BS),s=await getSetting(part(i,j));if(typeof s!=='string'||s.length!==4*Math.ceil(n/3)||!/^[A-Za-z0-9+/]+={0,2}$/.test(s))return null;const b=Buffer.from(s,'base64');if(b.length!==n)return null;pieces.push(b)}const b=Buffer.concat(pieces);if(b.length!==a.size||b[0]!==255||b[1]!==216||b[2]!==255||createHash('sha256').update(b).digest('hex')!==a.sha)return null;output.push(b)}return output}
 async function cleanup(){let ok=true;for(const [i,a] of ASSETS.entries())for(let j=0;j<count(a);j++)if(!await delSetting(part(i,j)))ok=false;return ok}
 async function permitted(){return !await siteIsPrivate()&&(await getSetting('growthControl:settings'))?.facebook!==false}
 async function verify(c,r){const post=await graph(c,r.id,{fields:'id,permalink_url,is_published,message'});const permalink=cleanURL(post.permalink_url);
  if(post.id===r.id&&post.is_published===true&&post.message===MESSAGE&&permalink)await setSetting(RECEIPT,{...r,state:'published',permalink,checkedAt:timestamp()});
 }
 async function run(){
  if(busy||now()>=END)return;busy=true;
  try{
   const prior=await getSetting(RECEIPT),p=await getSetting(CONTROL);
   if(prior){
    if(prior.state!=='claimed'&&(p?.state==='approved'||p?.state==='consumed'&&p.cleanup===false)){const clean=await cleanup();await setSetting(CONTROL,{state:'consumed',cleanup:clean,at:timestamp()})}
    if(prior.state==='accepted'&&postID(prior.id)&&now()-Date.parse(prior.at)<7200000){const c=await config();if(c)await verify(c,prior)}
    return;
   }
   if(!matches(p,now())){if(p?.state==='approved'&&now()>=Date.parse(p.expiresAt)){const clean=await cleanup();await setSetting(CONTROL,{...p,state:clean?'expired':'approved',cleanup:clean})}return}
   const media=await photos();if(!media||!matches(p,now()))return;
   const base={page:PAGE,channel:'facebook',format:'photo-pair',at:timestamp()},k=RECEIPT;
   if(!await growthReserve(k,base))return;
   let r={...base,state:'needsReview',phase:'preflight'};
   try{
    if(!await permitted()){r.state='held-disabled';return}
    const c=await config();if(!c){r.state='held-page';return}
    const recent=await graph(c,PAGE+'/feed',{fields:'id,message,is_published,permalink_url',limit:'15'});
    if(!Array.isArray(recent.data))return;
    const exact=recent.data.filter(x=>x.message===MESSAGE);
    if(exact.length){
     const old=exact.find(x=>postID(x.id)&&x.is_published===true&&cleanURL(x.permalink_url));
     if(old)r={...r,state:'published',id:old.id,permalink:cleanURL(old.permalink_url),phase:'existing'};
     else r.reason='matching-unverified-post';
     return;
    }
    const photoIDs=[];
    for(const [i,b] of media.entries()){
     if(!matches(p,now()))return;
     r.phase='upload-photo-'+(i+1);
     if(!await setSetting(k,{...r,state:'claimed'}))return;
     const form=new FormData();form.append('published','false');form.append('source',new Blob([b],{type:'image/jpeg'}),ASSETS[i].file);
     const x=await graph(c,PAGE+'/photos',null,form);
     if(!idOK(x.id)||photoIDs.includes(x.id))return;photoIDs.push(x.id);
    }
    if(!await permitted()||!matches(p,now()))return;
    r.phase='publish-feed';
    if(!await setSetting(k,{...r,state:'claimed'}))return;
    const form=new URLSearchParams({message:MESSAGE,published:'true'});
    photoIDs.forEach((id,i)=>form.set('attached_media['+i+']',JSON.stringify({media_fbid:id})));
    const done=await graph(c,PAGE+'/feed',null,form);
    if(!postID(done.id))return;r={...r,state:'accepted',id:done.id,phase:'verify'};
   }finally{await setSetting(k,r);const clean=await cleanup();await setSetting(CONTROL,{state:'consumed',cleanup:clean,at:timestamp()})}
  }finally{busy=false}
 }
 let editing=false;
 async function edit(){
  if(editing||now()>=END)return;editing=true;
  try{
   const p=await getSetting(EDIT_CONTROL),r=await getSetting(EDIT_RECEIPT);
   if(r?.state==='updated'||r?.state==='held-conflict')return;
   if(p?.state!=='approved'||p.release!==EDIT_RELEASE||p.page!==PAGE||p.id!==EDIT_ID||p.channel!=='facebook'||!(Date.parse(p.approvedAt)<=now()&&now()<Date.parse(p.expiresAt)&&Date.parse(p.expiresAt)-Date.parse(p.approvedAt)<=7200000))return;
   if(!await permitted())return;
   const original=await getSetting(RECEIPT);
   if(original?.state!=='published'||original.id!==EDIT_ID||original.page!==PAGE||!cleanURL(original.permalink))return;
   const c=await config();if(!c)return;
   const base={id:EDIT_ID,page:PAGE,permalink:original.permalink,at:r?.at||timestamp()};
   const read=()=>graph(c,EDIT_ID,{fields:'id,message,is_published,permalink_url'});
   const observed=await read();
   if(observed.id!==EDIT_ID||observed.is_published!==true||cleanURL(observed.permalink_url)!==original.permalink)return;
   if(observed.message===TAGGED){await setSetting(EDIT_RECEIPT,{...base,state:'updated',checkedAt:timestamp()});return}
   if(r)return; // Only read after any uncertain or accepted update; never repeat the write.
   if(observed.message!==MESSAGE){await setSetting(EDIT_RECEIPT,{...base,state:'held-conflict'});return}
   if(!await growthReserve(EDIT_RECEIPT,base))return;
   let outcome={...base,state:'needsReview'};
   try{
    const state=await graph(c,EDIT_ID,null,new URLSearchParams({message:TAGGED}));
    if(state.success!==true)return;
    outcome.state='accepted';
    const verified=await read();
    if(verified.id===EDIT_ID&&verified.is_published===true&&verified.message===TAGGED&&cleanURL(verified.permalink_url)===original.permalink)outcome={...base,state:'updated',checkedAt:timestamp()};
   }finally{await setSetting(EDIT_RECEIPT,outcome)}
  }finally{editing=false}
 }
 return {run:async()=>{await Promise.all([run(),edit().catch(()=>{})]);}};
}
module.exports={install,ASSETS,PAGE,CONTROL,RECEIPT,RELEASE,MESSAGE,part,EDIT_CONTROL,EDIT_RECEIPT,EDIT_RELEASE,EDIT_ID,TAGGED};
