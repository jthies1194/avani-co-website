'use strict';
const MESSAGE="Moving from Colorado?\n\nIf you’re looking at Alabama’s Gulf Coast, tour Foley and Gulf Shores on the same trip before you pick a ZIP code. In Foley, ask builders what’s included in the price. In Gulf Shores, get an insurance quote on the actual address before you compare monthly costs.\n\nText COLORADO to 251-229-3216 with your budget and what you need in a home. I’ll put together a side-by-side list so you can see what’s worth touring. Share this with someone thinking about the move, and follow BamaCoast.com for more Gulf Coast tips.\n\nJimmy Thies | Avani & Co Real Estate | Southern Sands\nListing details and availability are subject to change. Verify independently.\n\n#Colorado #Denver #ColoradoSprings #MoveFromColorado #MovingToAlabama #AlabamaGulfCoast";
const PAGE='110122064839150', PUBLIC='1193560969841860';
const CONTROL='growthControl:coloradoText20261223', RECEIPT='growthDispatch:coloradoText20261223';
const START=Date.parse('2026-12-23T17:33:59Z'), END=Date.parse('2026-12-24T05:00:00Z');
const API='https://graph.facebook.com/v24.0/';
const validID=id=>typeof id==='string' && /^110122064839150_\d{1,32}$/.test(id);
const fields='id,message,permalink_url,is_published';
function link(value,id){
 try{const u=new URL(value),post=id.split('_')[1];if(u.protocol!=='https:'||!['www.facebook.com','facebook.com'].includes(u.hostname)||u.username||u.password||u.port)return null;
 if(u.pathname===`/${PUBLIC}/posts/${post}`||u.pathname===`/${PAGE}/posts/${post}`||
 (['/permalink.php','/story.php'].includes(u.pathname)&&[PAGE,PUBLIC].includes(u.searchParams.get('id'))&&u.searchParams.get('story_fbid')===post))return u.href;
 }catch{} return null;
}
function install(d){
 const {getSetting,setSetting,growthReserve,siteIsPrivate}=d;
 const net=d.fetch||global.fetch, now=d.now||Date.now;
 const cfg=d.config||(()=>({page:process.env.META_PAGE_ID,token:process.env.META_PAGE_ACCESS_TOKEN}));
 let busy=false;
 async function allowed(){const q=await getSetting(CONTROL);const a=Date.parse(q?.approvedAt),e=Date.parse(q?.expiresAt),t=now();
 return q?.state==='approved'&&q?.page===PAGE&&q?.release==='colorado-text-v1'&&q?.channel==='facebook'&&a>=START&&a<=t&&t<e&&e<=END&&e-a<=7200000&&
 !await siteIsPrivate()&&(await getSetting('growthControl:settings'))?.facebook!==false;}
 async function graph(token,route,query,body){
 const u=new URL(API+route);if(query)u.search=new URLSearchParams(query);
 const response=await net(u.href,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token},body,redirect:'error',signal:AbortSignal.timeout(15000)});
 const j=await response.json();if(!response.ok||!j||j.error)throw Error('Facebook response not confirmed');return j;}
 const trim=s=>typeof s==='string'?s.replace(/\r\n/g,'\n').trim():'';
 const same=p=>trim(p?.message)===MESSAGE;
 const confirmed=p=>validID(p?.id)&&p.is_published===true&&same(p)&&link(p.permalink_url,p.id);
 async function run(){
 if(busy||now()<START||now()>=END)return;
 busy=true;
 try{
 const prior=await getSetting(RECEIPT);
 if(prior&&prior.state!=='accepted')return;
 if(!prior&&!await allowed())return;
 const c=cfg();if(c?.page!==PAGE||!c.token)return;
 const base={page:PAGE,channel:'facebook',format:'text-only',at:new Date(now()).toISOString()};
 if((await graph(c.token,'me',{fields:'id'})).id!==PAGE)return;
 if(prior){if(!validID(prior.id))return;const p=await graph(c.token,prior.id,{fields});if(p.id===prior.id&&confirmed(p))await setSetting(RECEIPT,{...prior,state:'published',permalink:link(p.permalink_url,p.id)});return;}
 const feed=await graph(c.token,PAGE+'/feed',{fields,limit:'50',since:String(Math.floor(START/1000)-86400)});
 if(!Array.isArray(feed.data)||feed.paging?.next)return;
 const matched=feed.data.filter(same);
 if(matched.length){const p=matched.length===1&&matched[0];await setSetting(RECEIPT,confirmed(p)?{...base,state:'published',id:p.id,permalink:link(p.permalink_url,p.id),phase:'existing'}:{...base,state:'needsReview',phase:'existing'});return;}
 if(!await allowed()||!await growthReserve(RECEIPT,{...base,state:'claimed'}))return;
 let outcome={...base,state:'needsReview'};
 try{if(!await allowed())return;const p=await graph(c.token,PAGE+'/feed',null,new URLSearchParams({message:MESSAGE,published:'true'}));
 if(!validID(p.id))return;outcome={...base,state:'accepted',id:p.id};
 const v=await graph(c.token,p.id,{fields});if(v.id===p.id&&confirmed(v))outcome={...outcome,state:'published',permalink:link(v.permalink_url,v.id)};
 }finally{await setSetting(RECEIPT,outcome);}
 }finally{busy=false;}
 }
 return {run};
}
module.exports={install,MESSAGE,PAGE,CONTROL,RECEIPT};
