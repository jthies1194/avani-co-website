'use strict';
// Organic reach only. External signals are advisory, never facts about a listing.
const relocation=require('./growth-relocation');
const KEY='growthControl:reachIntelligence',HOUR=3600000,DAY=24*HOUR;
const groups={luxury:['LuxuryHomes','LuxuryRealEstate','LuxuryHomeTour','DreamHome'],family:['HomeTour','HomesForSale','RealEstate','HouseHunting'],construction:['NewConstruction','NewHomes','HomeBuilders','NewBuildHomes'],waterfront:['WaterfrontHomes','CoastalLiving','BeachHomes','WaterfrontLiving'],buyer:['HouseHunting','HomesForSale','HomeTour','RealEstate'],land:['AcreageHomes','LandForSale','Acreage','CountryLiving']};
const general=['AlabamaRealEstate','GulfCoastRealEstate','BaldwinCounty','AlabamaHomes','GulfCoastLiving','CoastalLiving','HomeTour','RealEstate','HomesForSale','HouseHunting'];
const whitelist=new Map([...new Set([...general,...Object.values(groups).flat(),...relocation.cities.map(c=>c.tag),...Object.values(relocation.bundles).flat()])].map(t=>[t.toLowerCase(),t]));
const byTag=x=>whitelist.get(String(x).replace(/^#/,'').toLowerCase());
const observed=s=>[...new Set([...String(s||'').matchAll(/#([a-zA-Z0-9]{2,40})\b/g)].map(m=>byTag(m[1])).filter(Boolean))];
const topic=r=>r.waterfront?'waterfront':r.acres>=2?'land':r.newBuild?'construction':r.price>=1e6?'luxury':r.beds>=5&&r.price<=400000?'family':'buyer';
const campaignTopic=r=>topic(r)==='waterfront'?'spotlight':topic(r); // Existing server's strict UTM allowlist.
const campaignRE=/^bamacoast_growth_(new|reductions|family|luxury|land|seller|buyer|local|education|relocation|construction|incentives|build-education|incentive-education|weekly-local|weekly-buyer|weekly-seller|weekly-build|spotlight)_\d{4}-\d{2}-\d{2}$/;
const channels=new Set(['facebook','youtube','tiktok','google','bing','chatgpt','google-business','pinterest','instagram','newsletter','direct']);
let cache=null;
const fresh=(v,now=Date.now())=>v&&Number.isFinite(Date.parse(v.checkedAt))&&now-Date.parse(v.checkedAt)>=0&&now-Date.parse(v.checkedAt)<DAY;
function tags(r,channel='facebook',day='',report=cache,now=Date.now()){
 const city=String(r.city||'').replace(/[^a-zA-Z0-9]/g,'').slice(0,30);
 const core=['BamaCoast',city?city+'AL':null,'BaldwinCounty','AlabamaRealEstate'].filter(Boolean);
 const candidates=[...new Set([...groups[topic(r)],'GulfCoastRealEstate','AlabamaHomes'])];
 const live=fresh(report?.youtubeTrends,now)&&report.youtubeTrends.state==='ok'?report.youtubeTrends.tags:[];
 const trends=fresh(report?.searchTrends,now)&&report.searchTrends.state==='ok'?report.searchTrends.tags:[];
 const rows=fresh(report,now)?report.tagPerformance?.[channel]||{}:{};
 const score=t=>(live.includes(t)?2:0)+(trends.includes(t)?1:0)+(rows[t]?.samples>=3?Math.min(4,Math.log1p(rows[t].views/rows[t].samples)):0);
 // Retain a stable local core; rotate one exploration slot even if a tag is winning.
 const ranked=candidates.slice().sort((a,b)=>score(b)-score(a));
 const seed=Number(day.slice(-2))||0, rotation=candidates.filter(t=>t!==ranked[0]);
 return [...new Set([...core,ranked[0],rotation[seed%rotation.length]])].map(t=>'#'+t);
}
function trendTags(xml){
 const result=new Set();for(const match of String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)){
  const title=(match[1].match(/<title>([\s\S]*?)<\/title>/i)||[])[1]||'';
  const q=title.replace(/<!\[CDATA\[|\]\]>/g,'').trim().toLowerCase();
  // Only explicit relevant search phrases, not general news or unrelated viral terms.
  for(const [tag,re] of [['NewConstruction',/\bnew construction (?:homes|houses)\b/],['LuxuryHomes',/\bluxury (?:homes|real estate)\b/],['WaterfrontHomes',/\bwaterfront (?:homes|real estate)\b/],['HomesForSale',/\bhomes for sale\b/],['AlabamaHomes',/\balabama (?:homes|real estate)\b/],['LandForSale',/\bland for sale\b/]])if(re.test(q))result.add(tag);
 }
 return [...result];
}
function campaignIn(text,channel){
 for(const m of String(text||'').matchAll(/https:\/\/bamacoast\.com\/[^\s<>"']+/g)){try{const url=new URL(m[0]),c=url.searchParams.get('utm_campaign');if((campaignRE.test(c)||relocation.parse(c))&&url.searchParams.get('utm_source')===channel)return c;}catch{}}
 return null;
}
const number=x=>Number.isFinite(Number(x))&&x!=null?Math.max(0,Number(x)):null;
function aggregate(buckets,posts){
 const campaigns={},sources={},registrations={},tagPerformance={};
 for(const b of buckets){
  for(const [key,n] of Object.entries(b?.growth||{})){const [channel,c]=key.split(':');if(!channels.has(channel)||!(campaignRE.test(c)||relocation.parse(c)))continue;campaigns[key]=(campaigns[key]||0)+(number(n)||0);sources[channel]=(sources[channel]||0)+(number(n)||0);}
  for(const [channel,n] of Object.entries(b?.registrations||{}))if(channels.has(channel))registrations[channel]=(registrations[channel]||0)+(number(n)||0);
 }
 const topicPerformance={};
 for(const [key,views] of Object.entries(campaigns)){const [channel,c]=key.split(':'),t=c.replace('bamacoast_growth_','').slice(0,-11);const row=(topicPerformance[channel]||={})[t]||={views:0,campaigns:0};row.views+=views;row.campaigns++;}
 // Same campaign may have several posts; only unambiguous single-post links inform tag choices.
 const ownTopics={};
 const byCampaign=new Map();for(const p of posts){if(!p.campaign)continue;const k=p.channel+':'+p.campaign;const a=byCampaign.get(k)||[];a.push(p);byCampaign.set(k,a);}
 for(const [k,a] of byCampaign){if(a.length!==1)continue;const p=a[0];if(Date.now()-Date.parse(p.publishedAt)<2*DAY||!Number.isFinite(Date.parse(p.publishedAt)))continue;const t=p.campaign.replace('bamacoast_growth_','').slice(0,-11);const outcome=(ownTopics[p.channel]||={})[t]||={samples:0,views:0};outcome.samples++;outcome.views+=campaigns[k]||0;for(const tag of p.tags){const row=(tagPerformance[p.channel]||={})[tag]||={samples:0,views:0};row.samples++;row.views+=campaigns[k]||0;}}
 return {sources,registrations,topicPerformance,tagPerformance,ownTopics};
}
function preferredTopic(day,baseline,report=cache,now=Date.now()){
 // One evidence-based slot per week; keep the other six days on editorial rotation.
 if(new Date(day+'T12:00:00Z').getUTCDay()!==0||!fresh(report,now))return baseline;
 const rows=Object.entries(report.ownTopics?.youtube||{}).filter(([k,v])=>['luxury','family','construction','buyer','land'].includes(k)&&v.samples>=3&&v.views>=5);
 rows.sort((a,b)=>b[1].views/b[1].samples-a[1].views/a[1].samples);return rows[0]?.[0]||baseline;
}
async function collect(d){
 const {getSetting,setSetting,access,net=fetch,day}=d,old=await getSetting(KEY);
 if(old)cache=old;
 if(old&&Date.now()-Date.parse(old.checkedAt)<6*HOUR)return old;
 const checkedAt=new Date().toISOString(), status=state=>({state,checkedAt,tags:[]});
 const json=async(url,headers={})=>{const r=await net(url,{headers,redirect:'error',signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Provider unavailable');return r.json();};
 const queries=['Alabama Gulf Coast homes for sale','Baldwin County new construction homes','Gulf Shores Orange Beach waterfront homes','Fairhope Alabama luxury home tour'];
 let searchTrends=status('unavailable'),youtubeTrends=status('not connected'),youtube={state:'not connected',posts:[]},facebook={state:'not connected',posts:[]};
 try{const r=await net('https://trends.google.com/trending/rss?geo=US',{redirect:'error',signal:AbortSignal.timeout(12000)});if(!r.ok)throw Error();const body=await r.text();if(body.length>1000000||!/<rss\b/i.test(body))throw Error();searchTrends={...status('ok'),tags:trendTags(body)};}catch{}
 const days=Array.from({length:30},(_,i)=>new Date(Date.parse(day+'T12:00:00Z')-i*DAY).toISOString().slice(0,10));
 const buckets=[],dispatch=[];
 for(let i=0;i<days.length;i+=5){const pairs=await Promise.all(days.slice(i,i+5).map(async date=>Promise.all([getSetting('analytics:'+date),getSetting('growthDispatch:youtube:daily:'+date)])));for(const [b,v] of pairs){buckets.push(b);if(v?.state==='accepted'&&v.privacy==='public'&&/^[\w-]{11}$/.test(v.id))dispatch.push(v.id);}}
 try{
 const token=await access('youtube');if(token){const headers={Authorization:'Bearer '+token};youtubeTrends=status('unavailable');youtube={state:'unavailable',posts:[]};
  if(old?.youtubeTrends&&fresh(old.youtubeTrends))youtubeTrends=old.youtubeTrends;
  else try{const q=new URL('https://www.googleapis.com/youtube/v3/search');q.search=new URLSearchParams({part:'snippet',q:queries[Number(day.slice(-2))%queries.length],type:'video',order:'viewCount',publishedAfter:new Date(Date.now()-7*DAY).toISOString(),regionCode:'US',maxResults:'15',safeSearch:'strict'});const r=await json(q.href,headers);const ids=(r.items||[]).map(x=>x.id?.videoId).filter(x=>/^[\w-]{11}$/.test(x));const v=ids.length?await json('https://www.googleapis.com/youtube/v3/videos?part=snippet&id='+ids.join(','),headers):{items:[]};youtubeTrends={...status('ok'),query:queries[Number(day.slice(-2))%queries.length],sampleSize:ids.length,tags:[...new Set((v.items||[]).flatMap(x=>observed(x.snippet?.title+' '+x.snippet?.description)))]};}catch{}
  try{const r=dispatch.length?await json('https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id='+[...new Set(dispatch)].join(','),headers):{items:[]};youtube={state:'ok',posts:(r.items||[]).filter(x=>x.snippet?.channelId===d.channel).map(x=>({channel:'youtube',campaign:campaignIn(x.snippet.description,'youtube'),publishedAt:x.snippet.publishedAt,tags:observed(x.snippet.description),views:number(x.statistics?.viewCount),likes:number(x.statistics?.likeCount),comments:number(x.statistics?.commentCount)}))};}catch{}
 }}catch{youtubeTrends=status('unavailable');youtube={state:'unavailable',posts:[]};}
 try{const id=process.env.META_PAGE_ID,token=process.env.META_PAGE_ACCESS_TOKEN;if(id&&token&&/^\d+$/.test(id)){facebook={state:'unavailable',posts:[]};const headers={Authorization:'Bearer '+token},base='https://graph.facebook.com/v24.0/';if(String((await json(base+'me?fields=id',headers)).id)!==id)throw Error();const q=new URL(base+id+'/published_posts');q.search=new URLSearchParams({fields:'id,message,created_time,reactions.limit(0).summary(true),comments.limit(0).summary(true),shares',limit:'60',since:String(Math.floor((Date.now()-30*DAY)/1000))});const r=await json(q.href,headers);facebook={state:'ok',posts:(r.data||[]).map(x=>({channel:'facebook',campaign:campaignIn(x.message,'facebook'),publishedAt:x.created_time,tags:observed(x.message),reactions:number(x.reactions?.summary?.total_count),comments:number(x.comments?.summary?.total_count),shares:number(x.shares?.count)}))};}}catch{}
 const posts=[...youtube.posts,...facebook.posts].filter(p=>p.campaign);
 let relocationReport=null;try{relocationReport=d.relocationAnalytics?await d.relocationAnalytics():null}catch{}
 const result={checkedAt,relocation:relocationReport,searchTrends,youtubeTrends,providers:{youtube:{state:youtube.state,posts:youtube.posts},facebook:{state:facebook.state,posts:facebook.posts}},...aggregate(buckets,posts)};
 if(await setSetting(KEY,result))cache=result;return result;
}
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function dashboard(report,analytics,distribution){
 const r=report||{},table=(headers,rows)=>'<table><thead><tr>'+headers.map(x=>'<th>'+esc(x)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
 const channels=[...new Set([...Object.keys(r.sources||{}),...Object.keys(r.registrations||{}),...Object.keys(analytics?.inquiries||{}),'facebook','youtube'])];
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Growth intelligence | BamaCoast</title><style>body{font:16px system-ui;color:#18354c;background:#f4f8fb;max-width:920px;margin:32px auto;padding:0 18px}section{background:white;border:1px solid #dce5eb;border-radius:12px;padding:18px;margin:18px 0;overflow:auto}table{width:100%;border-collapse:collapse;text-align:left}td,th{padding:9px;border-bottom:1px solid #e5ebef}small{color:#51697c}a{color:#176389}</style><a href="/#campaign-center">← CRM Growth Center</a><h1>Growth intelligence</h1><p>Last checked: '+esc(r.checkedAt||'Waiting for first run')+'. Refreshes every six hours; no paid spend.</p><section><h2>Traffic and leads · 30 days</h2>'+table(['Channel','Tagged views','Registrations','Recorded inquiries'],channels.map(c=>[c,r.sources?.[c]||0,r.registrations?.[c]||0,analytics?analytics.inquiries?.[c]||0:'Unavailable']))+'<small>Views are not unique visitors; not all traffic is attributed. Counts use persisted analytics.</small></section><section><h2>Topic performance</h2>'+table(['Channel','Actual campaign topic','Tagged views','Campaigns with views'],Object.entries(r.topicPerformance||{}).flatMap(([c,topics])=>Object.entries(topics).map(([t,v])=>[c,t,v.views,v.campaigns])))+'</section><section><h2>Relocation markets · 120 days</h2>'+table(['Origin market','Tagged views','Registrations','Inquiries','Campaigns with activity'],relocation.cities.map(c=>[c.name,r.relocation?.markets?.[c.id]?.views||0,r.relocation?.markets?.[c.id]?.registrations||0,r.relocation?.markets?.[c.id]?.inquiries||0,r.relocation?.markets?.[c.id]?.campaigns||0]))+'<h3>Hashtag bundle results</h3>'+table(['Channel','Bundle (plus city tag)','Tagged views','Registrations','Inquiries','Campaigns with activity'],Object.entries(r.relocation?.variantsByChannel||{}).flatMap(([c,vs])=>Object.entries(vs).map(([v,x])=>[c,(relocation.bundles[v]||[]).map(t=>"#"+t).join(" "),x.views,x.registrations,x.inquiries,x.campaigns])))+'<small>Campaign origin is editorial, not the visitor’s physical location. Page views are not unique people. Results are associations, not proof that a hashtag caused a lead. '+esc(r.relocation?"Results available":"Waiting for analytics")+'</small></section><section><h2>Trend signals</h2><p>Google Trends US search phrases: '+esc(r.searchTrends?.state||'waiting')+' — '+esc(r.searchTrends?.tags?.join(', ')||'No relevant match')+'</p><p>YouTube recent niche search: '+esc(r.youtubeTrends?.state||'waiting')+' — '+esc(r.youtubeTrends?.tags?.join(', ')||'No relevant match')+'</p><small>Observed tags, not guaranteed viral rankings. Only factually relevant tags can be selected.</small></section><section><h2>Hashtag learning</h2>'+table(['Channel','Tag','Unambiguous posts','Associated tagged views'],Object.entries(r.tagPerformance||{}).flatMap(([c,tags])=>Object.entries(tags).map(([t,v])=>[c,'#'+t,v.samples,v.views])))+'<small>Association, not causation. Automatic selection only uses performance after at least three eligible posts; otherwise it rotates.</small></section><section><h2>Social provider status</h2>'+table(['Provider','Read status','Recent posts returned'],Object.entries(r.providers||{}).map(([c,v])=>[c,v.state,v.state==='ok'?v.posts.length:'Unavailable']))+table(['Channel','Topic campaign','Video views','Reactions / likes','Comments','Shares'],Object.values(r.providers||{}).flatMap(v=>(v.posts||[]).filter(p=>p.campaign).map(p=>[p.channel,p.campaign,p.views??'Not supplied',p.reactions??p.likes??'Not supplied',p.comments??'Not supplied',p.shares??'Not supplied'])))+'<h3>Additional organic channels</h3>'+table(['Channel','Last status'],['instagram','tiktok','pinterest','google-business'].map(c=>[c,distribution?.channels?.[c]?.state||'Waiting for connection']))+'<small>Last distribution check: '+esc(distribution?.checkedAt||'Waiting')+'. Accepted means submitted, published means provider confirmed.</small></section></html>';
}
module.exports={KEY,tags,preferredTopic,topic,campaignTopic,trendTags,observed,campaignIn,aggregate,collect,dashboard};
