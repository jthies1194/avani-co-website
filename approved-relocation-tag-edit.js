'use strict';
// Only the existing owner-approved Page posts; no publishing, boosting, or rescheduling.
const tags=require('./growth-relocation');
const vids=require('./facebook-two-approved');
const PAGE='110122064839150', API='https://graph.facebook.com/v24.0/';
const CONTROL='growthControl:relocationTagEdit20261221', SUMMARY='growthDispatch:relocationTagEdit20261221';
const RELEASE='existing-facebook-relocation-tags-v1', END=Date.parse('2026-12-22T02:00:00Z');
const FOLEY='110122064839150_1194348043096486',BUYER='110122064839150_1193560933175197';
const hashes=[
 ['callaway','80ccbdee55e9c0e435d794321b4f25508385a99a4881b4db7e3ae99da11bc98e','1186320417464483'],
 ['sawgrass','f194bea259744f2301672a70cbbe382e514249e79d3490b16e477f21db79256e','1657521812047478'],
 ['sandpiper','0b302e86d621b719e0389e033ba46c04937c1a4ed7b71d5abfe9c46464854f32','2614764615694910']
];
const postID=s=>typeof s==='string'&&new RegExp('^'+PAGE+'_\\d{1,32}$').test(s);
const proofURL=s=>{try{const u=new URL(s);return u.protocol==='https:'&&['www.facebook.com','facebook.com'].includes(u.hostname)&&u.pathname!=='/'&&!u.username&&!u.password&&!u.port?u.href.replace(/\/$/,''):null}catch{return null}};
const recentDate=t=>Number.isFinite(Date.parse(t))&&Date.parse(t)>=Date.parse('2026-12-20T00:00:00Z')&&Date.parse(t)<Date.parse('2026-12-22T00:00:00Z');
const signature=(p,now)=>p?.state==='approved'&&p.release===RELEASE&&p.page===PAGE&&p.channel==='facebook'&&Date.parse(p.approvedAt)<=now&&now<Date.parse(p.expiresAt)&&Date.parse(p.expiresAt)-Date.parse(p.approvedAt)<=7200000;
function links(msg){
 if(typeof msg!=='string')return [];
 const out=[];for(const m of msg.matchAll(/https:\/\/bamacoast\.com\/[^\s<>")]+/g))try{const u=new URL(m[0]);if(u.origin==='https://bamacoast.com'&&u.searchParams.get('utm_source')==='facebook')out.push({u,market:tags.parse(u.searchParams.get('utm_campaign'))})}catch{}
 return out;
}
function append(msg, extra){
 const existing=new Set((msg.match(/#[a-z0-9]+/ig)||[]).map(x=>x.toLowerCase()));
 const needed=extra.filter(t=>{const s=t.toLowerCase();if(existing.has(s))return false;existing.add(s);return true});
 return needed.length?msg+'\n\n'+needed.join(' '):msg;
}
function install(d){
 const {getSetting,setSetting,growthReserve,siteIsPrivate}=d,now=d.now||Date.now;
 const net=d.fetch||global.fetch,cfg=d.config||(()=>({page:process.env.META_PAGE_ID,token:process.env.META_PAGE_ACCESS_TOKEN}));
 let busy=false;
 const at=()=>new Date(now()).toISOString();
 async function graph(c,path,params,body){
  const u=new URL(API+path);if(params)u.search=new URLSearchParams(params);
  const r=await net(u.href,{method:body?'POST':'GET',body,headers:{Authorization:'Bearer '+c.token},redirect:'error',signal:AbortSignal.timeout(20000)});const x=await r.json();
  if(!r.ok||!x||x.error)throw Error('provider response uncertain');
  return x;
 }
 async function verifyPhoto(c,id){return graph(c,id,{fields:'id,is_published,message,permalink_url'});}
 async function choose(c){
  const out=[];
  const f=await getSetting('growthDispatch:foleyDepotPhoto20261221');
  if(f?.id===FOLEY&&f.page===PAGE&&f.state==='published')out.push({label:'foley',id:FOLEY,field:'message',permalink:f.permalink,ident:x=>x.startsWith('If your only view of Foley is through the windshield on Highway 59,')});
  const b=await getSetting('growthDispatch:editorial:2026-12-20-buyer-seller-v1:buyer:facebook');
  if(b?.id===BUYER&&b.state==='published')out.push({label:'baldwin-buyer',id:BUYER,field:'message',permalink:b.permalink,ident:x=>/Five or more bedrooms for \$400K or less in Baldwin County\?/.test(x)});
  for(const [label,h,id] of hashes){
   const old=await getSetting('growthDispatch:facebookReel:'+(label==='sandpiper'?'recovery:':'manual:')+h);
   if(old?.id!==id||old.page!==PAGE||old.state!=='published'||old.assetSha!==h)continue;
   const a=[...vids.ASSETS,vids.SANDPIPER].find(x=>x?.sha===h);if(!a)continue;
   const expected=vids.caption(a);
   out.push({label,id,field:'description',permalink:old.permalink,ident:x=>x===expected||x===append(expected,tags.SHARED)});
  }
  let scan='unavailable';
  try{
   const feed=await graph(c,PAGE+'/feed',{fields:'id,is_published,message,permalink_url,created_time',limit:'30'});
   if(Array.isArray(feed.data)){
    scan='checked';
    const candidates=[];
    for(const post of feed.data){
     if(!postID(post.id)||post.is_published!==true||!proofURL(post.permalink_url)||!recentDate(post.created_time)||out.some(a=>a.id===post.id))continue;
     const market=links(post.message).map(l=>l.market).find(x=>x&&['2026-12-20','2026-12-21'].includes(x.day)&&post.message.toLowerCase().includes(x.name.toLowerCase()));
     if(!market)continue;
     const key=tags.campaign(market,market.day);
     candidates.push({label:'relocation:'+market.id,id:post.id,field:'message',permalink:post.permalink_url,market,ident:x=>x.toLowerCase().includes(market.name.toLowerCase())&&links(x).some(l=>l.market&&tags.campaign(l.market,l.market.day)===key)});
    }
    // Stable candidates only; do not guess which of several versions to update.
    for(const item of candidates.filter((a,i,arr)=>arr.findIndex(x=>x.id===a.id)===i).slice(0,4))out.push(item);
   }
  }catch{}
  return {out,scan};
 }
 async function one(c,a){
  const k=SUMMARY+':'+a.id,old=await getSetting(k);
  if(['updated','already-tagged','held-conflict','provider-rejected'].includes(old?.state))return old;
  const read=()=>a.field==='message'?verifyPhoto(c,a.id):graph(c,a.id,{fields:'id,description,permalink_url,status'});
  const base={id:a.id,label:a.label,permalink:a.permalink,at:old?.at||at()};
  const extra=a.market?tags.captionTags([],a.market,5):tags.SHARED;
  const isExpected=x=>x.id===a.id&&(a.field==='message'?x.is_published===true:x.status?.publishing_phase?.publish_status==='published')&&proofURL(x.permalink_url)&&proofURL(x.permalink_url)===proofURL(a.permalink)&&typeof x[a.field]==='string'&&a.ident(x[a.field]);
  try{
   const initial=await read();
   if(!isExpected(initial)){if(old)return old;const r={...base,state:'held-conflict'};await setSetting(k,r);return r}
   const value=initial[a.field],next=append(value,extra);
   if(next===value){const r={...base,state:old?'updated':'already-tagged'};await setSetting(k,r);return r}
   if(old)return old;
   if(!signature(await getSetting(CONTROL),now())||await siteIsPrivate()||(await getSetting('growthControl:settings'))?.facebook===false)return {...base,state:'held-disabled'};
   if(!await growthReserve(k,base))return {...base,state:'claimed'};
   let r={...base,state:'needsReview'};
   try{
    const up=await graph(c,a.id,null,new URLSearchParams({[a.field]:next}));
    if(up.success===true||up.id===a.id)r.state='accepted';
    const verify=await read();
    if(isExpected(verify)&&verify[a.field]===next)r.state='updated';
   }catch{try{const verify=await read();if(isExpected(verify)&&verify[a.field]===next)r.state='updated';}catch{}}
   await setSetting(k,r);return r;
  }catch{return old||{...base,state:'unavailable'};}
 }
 async function run(){
  if(busy||now()>=END)return;busy=true;
  try{
   if(!signature(await getSetting(CONTROL),now())||await siteIsPrivate()||(await getSetting('growthControl:settings'))?.facebook===false)return;
   if((await getSetting(SUMMARY))?.state==='complete')return;
   const c=cfg();if(c?.page!==PAGE||!c.token)return;
   const me=await graph(c,'me',{fields:'id'});if(me.id!==PAGE)return;
   const {out,scan}=await choose(c);
   const updates=[];for(const item of out)updates.push(await one(c,item));
   if(updates.length)await setSetting(SUMMARY,{state:updates.every(x=>['updated','already-tagged','held-conflict','provider-rejected'].includes(x.state))?'complete':'checked',updates,scan,at:at()});
  }finally{busy=false}
 }
 return {run};
}
module.exports={install,CONTROL,SUMMARY,RELEASE,append,links,PAGE,FOLEY,BUYER};
