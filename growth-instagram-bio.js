'use strict';
// Public Instagram landing page. Only provider-confirmed organic listing posts,
// freshly verified against the existing active/public MLS lookup. Read only.
const p=require('./social-property');
const ORIGIN='https://bamacoast.com', validKey=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(x);
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const track=(path,topic)=>path+'?'+new URLSearchParams({agent:'jimmythies',utm_source:'instagram',utm_medium:'organic_social',utm_campaign:topic});
const editorial=['newlistings','newbuild','reductions','relocation'].map(k=>'growthDispatch:editorial:2026-12-20-active-four-v2:'+k+':instagram');
function keys(day){
 const t=Date.parse(day+'T12:00:00Z');
 if(!Number.isFinite(t))return editorial;
 return [...Array.from({length:14},(_,i)=>'growthDispatch:distribution:instagram:'+new Date(t-i*86400000).toISOString().slice(0,10)),...editorial];
}
function candidate(row){
 if(row?.state!=='published'||row.channel!=='instagram'||!/^\d+$/.test(String(row.id||'')))return null;
 try{const u=new URL(row.collection||row.link);if(u.origin!==ORIGIN||!u.pathname.startsWith('/listing/'))return null;
 const key=u.pathname.slice('/listing/'.length);
 if(!validKey(key)||(row.listingKey&&row.listingKey!==key))return null;
 const campaign=u.searchParams.get('utm_campaign');
 return {key,at:Date.parse(row.at)||0,link:track('/listing/'+key,/^[a-zA-Z0-9_-]{1,150}$/.test(campaign||'')?campaign:'bamacoast_instagram_gallery')};
 }catch{return null}
}
async function collect(d){
 const found=(await Promise.all(keys(d.growthDay()).map(async k=>{try{return candidate(await d.getSetting(k))}catch{return null}}))).filter(Boolean).sort((a,b)=>b.at-a.at);
 const seen=new Set(),chosen=found.filter(x=>{if(seen.has(x.key))return false;seen.add(x.key);return true}).slice(0,12);
 const rows=await Promise.all(chosen.map(async x=>{try{
 const r=await d.fetchExact(x.key);
 if(!r||r.key!==x.key||!r.address||!r.city||!r.office||!Number.isFinite(r.price)||r.price<=0)return null;
 const image=p.photoURL(r.urls?.[0]);if(!image)return null;
 return {address:r.address,city:r.city,price:r.price,beds:r.beds,baths:r.baths,sqft:r.sqft,agent:r.agent,office:r.office,image,link:x.link};
 }catch{return null}}));
 return rows.filter(Boolean);
}
function render(rows){
 const cards=rows.map(r=>'<article><a href="'+esc(r.link)+'"><img alt="'+esc(r.address)+'" loading="lazy" src="'+esc(r.image)+'"><div class="detail"><div class="city">'+esc(r.city)+', AL</div><h2>'+esc(r.address)+'</h2><strong>$'+esc(r.price.toLocaleString('en-US'))+'</strong><p>'+esc(r.beds)+' beds · '+esc(r.baths)+' baths · '+esc(Number(r.sqft).toLocaleString('en-US'))+' sq ft</p><span class="button">View photos &amp; request a showing →</span></div></a><small>Listing courtesy: '+esc([r.agent,r.office].filter(Boolean).join(' · '))+' | Baldwin REALTORS® MLS.</small></article>').join('');
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,follow"><meta name="release" content="instagram-sandpiper-correction-20261221"><title>Homes from Instagram | BamaCoast</title><style>*{box-sizing:border-box}body{margin:0;background:#f5f3ed;color:#122d48;font:16px system-ui,sans-serif}main{max-width:860px;margin:auto;padding:20px}header{text-align:center;padding:28px 8px 20px}header h1{font:700 clamp(29px,6vw,42px) Georgia,serif;margin:8px 0}header p{line-height:1.55;margin:10px auto;max-width:530px}.brand{font-weight:800;letter-spacing:.17em;text-transform:uppercase;color:#84652c}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:20px}article{background:white;border:1px solid #ded8cb;border-radius:14px;overflow:hidden;box-shadow:0 5px 18px #122d4810}a{color:inherit;text-decoration:none}img{display:block;width:100%;aspect-ratio:4/3;object-fit:cover}.detail{padding:18px}.city{font-size:13px;text-transform:uppercase;letter-spacing:.09em;color:#84652c;font-weight:700}h2{font-size:20px;line-height:1.25;margin:6px 0}strong{font-size:24px}p{margin:8px 0 16px}.button,.action{display:block;background:#143b60;color:white;border-radius:8px;text-align:center;padding:13px 9px;font-weight:700}.action{margin:10px 0}.gold{background:#9b742e}.outline{background:white;color:#143b60;border:1px solid #143b60}small{display:block;padding:0 18px 14px;line-height:1.45;color:#526371;font-size:11px}.footer{text-align:center;margin-top:28px;font-size:14px;line-height:1.6}.footer a{display:inline-block;text-decoration:underline;padding:8px}.empty{padding:24px;text-align:center;background:#fff;border-radius:12px}a:focus-visible{outline:3px solid #9b742e;outline-offset:3px}</style></head><body><main><header><div class="brand">BamaCoast · Avani &amp; Co</div><h1>See a home you loved?</h1><p>Find the property from our Instagram posts, explore every photo, and request a private showing with Jimmy Thies.</p></header><section class="grid" aria-label="Recently featured active homes">'+(cards||'<p class="empty">Featured homes are refreshed as listings change. Explore current homes below.</p>')+'</section><section aria-label="Buyer and seller resources"><a class="action" href="'+esc(track('/','bamacoast_instagram_browse'))+'">Browse all available homes</a><a class="action outline" href="'+esc(track('/discover/five-bedroom-homes-under-400k','bamacoast_instagram_buyer'))+'">Explore 5+ bedroom homes up to $400K</a><a class="action gold" href="'+esc(track('/discover/sell-your-home','bamacoast_instagram_seller'))+'">Thinking about selling? Get your home value</a></section><footer class="footer"><b>Jimmy Thies | Avani &amp; Co Real Estate | Southern Sands</b><br><a href="tel:+12512293216">Call 251-229-3216</a> · <a href="sms:+12512293216">Text Jimmy</a><br>Information deemed reliable, not guaranteed. Prices and availability may change. Equal Housing Opportunity.</footer></main></body></html>';
}
function install(d){
 if(!d.app||typeof d.app.get!=='function')return;
 let cached=null,expires=0,pending=null;
 d.app.get('/instagram',async(req,res)=>{
  try{
   if(await d.siteIsPrivate())return res.sendStatus(404);
   if(!cached||Date.now()>expires){
    if(!pending)pending=collect(d).then(rows=>{cached=rows;expires=Date.now()+30_000;return rows}).finally(()=>pending=null);
    await pending;
   }
   res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).type('html').send(render(cached||[]));
  }catch{res.sendStatus(503)}
 });
}
module.exports={install,collect,render,candidate};
