'use strict';
// One explicitly requested replacement carousel for the two Sandpiper posts.
// Never delete, modify or reset the prior published records. No recurring repost.
const p=require('./social-property');
const KEY='growthDispatch:instagramCorrection:2026-12-21-sandpiper-clean',MARKER='instagram-sandpiper-correction-20261221',LISTING='c4a810dfda0bb772e7b3694fdb9e4e3f',DAY='2026-12-21';
const priorKeys=['growthDispatch:distribution:instagram:2026-12-20','growthDispatch:distribution:instagram:2026-12-21'];
const priorIds=['18423373894086647','18483189745138411'];
const CAPTION='🌊 Little Lagoon waterfront living in Gulf Shores, Alabama.\n\n1516 Sandpiper Lane #209\n$500,000 | 3 beds | 2 baths | 1,248 sq ft\n\nImagine relaxing on your private porch with lagoon views, then spending the afternoon by the pool. Explore all 44 photos, details and showing requests at BamaCoast.com/instagram. Select Sandpiper Lane.\n\nCall or text Jimmy at 251-229-3216.\nJimmy Thies | Avani & Co Real Estate | Southern Sands\nListing courtesy: Jimmy Thies · Avani & Co RE Southern Sands | Baldwin REALTORS® MLS.\nInformation deemed reliable, not guaranteed. Verify independently. Price and availability subject to change. Equal Housing Opportunity.\n\n#BamaCoast #GulfShoresAL #LittleLagoon #AlabamaRealEstate #CoastalLiving';
async function run(d,client,config,net=fetch,now=Date.now()){
 if(now<Date.parse('2026-12-21T07:10:00Z')||now>Date.parse('2026-12-21T13:00:00Z'))return;
 if(await d.siteIsPrivate()||await d.getSetting(KEY)||d.growthDay()!==DAY)return;
 const enabled=()=>d.getSetting('growthControl:distributionEnabled');
 if((await enabled())?.instagram!==true)return;
 const prior=await Promise.all(priorKeys.map(k=>d.getSetting(k)));
 if(!prior.every((x,i)=>x?.state==='published'&&x.channel==='instagram'&&x.id===priorIds[i]&&x.listingKey===LISTING))return;
 const allowed=async r=>(await d.getSetting('growthControl:instagramApprovedListings'))?.some?.(x=>x.key===r.key&&x.office===r.office&&x.rights==='brokerage-owned-approved');
 const r=await d.fetchExact(LISTING);
 if(!r||r.key!==LISTING||r.price!==500000||r.beds!==3||r.baths!==2||r.sqft!==1248||!r.address.includes('Sandpiper')||!await allowed(r))return;
 const live=await net('https://bamacoast.com/instagram?release='+MARKER,{redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!live.ok)return;const html=await live.text();if(!html.includes(MARKER)||!html.includes('/listing/'+LISTING))return;
 const link=p.link(r,'instagram',DAY);
 const dest=await net(link,{redirect:'error',signal:AbortSignal.timeout(15000)});
 if(!dest.ok)return; const listing=await dest.text();if(!listing.includes('class="status">Active</div>')||!listing.includes('See all 44 photos'))return;
 if(!config.igToken||!await client.igOK())return;
 const used=new Set(prior.flatMap(x=>Array.isArray(x.photoHashes)?x.photoHashes:[]));
 const photos=await p.selectVideoPhotos(r,3,DAY+'-clean-caption',used,d.fetchPhotoNet||net);
 if(photos.length!==3||photos.some(x=>x.type!=='image/jpeg')||new Set(photos.map(x=>x.sha)).size!==3)return;
 const exact=await d.fetchExact(LISTING);
 if(!exact||p.fingerprint(exact)!==p.fingerprint(r)||!await allowed(exact)||await d.siteIsPrivate()||(await enabled())?.instagram!==true)return;
 if(!await d.growthReserve(KEY,{channel:'instagram',listingKey:LISTING,collection:link,priorIds,photoHashes:photos.map(x=>x.sha)}))return;
 try{const sent=await client.instagram(photos.map(x=>x.url),CAPTION);
 if(sent.status!=='sent'||!/^\d+$/.test(sent.id||''))throw Error('unconfirmed confirmation');
 await d.setSetting(KEY,{state:'published',id:sent.id,permalink:sent.permalink||null,channel:'instagram',listingKey:LISTING,collection:link,at:new Date().toISOString(),priorIds,photoHashes:photos.map(x=>x.sha)});
 }catch{const old=await d.getSetting(KEY);if(old?.state==='claimed')await d.setSetting(KEY,{...old,state:'needsReview'})}
}
module.exports={run,KEY,MARKER,CAPTION};
