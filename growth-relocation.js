'use strict';
// Broad, publicly accessible editorial campaigns; never demographic or paid targeting.
const cities=[
 ['denver','Denver, CO','Denver'],['colorado-springs','Colorado Springs, CO','ColoradoSprings'],['new-york','New York City, NY','NewYorkCity'],['houston','Houston, TX','Houston'],['dallas-fort-worth','Dallas–Fort Worth, TX','DallasFortWorth'],['los-angeles','Los Angeles, CA','LosAngeles'],['san-diego','San Diego, CA','SanDiego'],['san-francisco','San Francisco, CA','SanFrancisco'],['san-jose','San Jose, CA','SanJose'],['sacramento','Sacramento, CA','Sacramento'],['orange-county','Orange County, CA','OrangeCountyCA'],['detroit','Detroit, MI','Detroit'],['grand-rapids','Grand Rapids, MI','GrandRapids'],['ann-arbor','Ann Arbor, MI','AnnArbor'],['traverse-city','Traverse City, MI','TraverseCity'],['minneapolis','Minneapolis, MN','Minneapolis'],['st-paul','St. Paul, MN','SaintPaul'],['rochester-mn','Rochester, MN','RochesterMN'],['duluth','Duluth, MN','Duluth'],['chicago','Chicago, IL','Chicago'],['boulder','Boulder, CO','Boulder'],['fort-collins','Fort Collins, CO','FortCollins'],['austin','Austin, TX','Austin'],['san-antonio','San Antonio, TX','SanAntonio'],['buffalo','Buffalo, NY','BuffaloNY'],['rochester-ny','Rochester, NY','RochesterNY'],['seattle','Seattle, WA','Seattle'],['boston','Boston, MA','Boston'],['nashville','Nashville, TN','Nashville'],['knoxville','Knoxville, TN','Knoxville'],['chattanooga','Chattanooga, TN','Chattanooga'],['atlanta','Atlanta, GA','Atlanta'],['phoenix','Phoenix, AZ','Phoenix'],['scottsdale','Scottsdale, AZ','Scottsdale'],['birmingham','Birmingham, AL','BirminghamAL'],['huntsville','Huntsville, AL','HuntsvilleAL'],['naperville','Naperville, IL','Naperville'],['bellevue','Bellevue, WA','Bellevue'],['alpharetta','Alpharetta, GA','Alpharetta']
].map(([id,name,tag])=>({id,name,tag}));
const map=new Map(cities.map(x=>[x.id,x])), variants=['a','b','c'], channels=['facebook','youtube','instagram','tiktok','pinterest','google-business'];
const bundles={a:['MovingToAlabama','CoastalLiving'],b:['AlabamaRelocation','GulfCoastLiving'],c:['Relocation','AlabamaHomes']};
const dayValid=d=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00Z'));
function campaign(m,day){return m&&map.has(m.id)&&variants.includes(m.variant)&&dayValid(day)?'bamacoast_growth_reloc-'+m.id+'-'+m.variant+'_'+day:''}
function parse(value){const m=/^bamacoast_growth_reloc-([a-z0-9-]+)-([abc])_(\d{4}-\d{2}-\d{2})$/.exec(String(value||''));if(!m||!map.has(m[1])||!dayValid(m[3]))return null;return {...map.get(m[1]),variant:m[2],day:m[3]};}
const SHARED=['#Relocation','#MovingToAlabama','#AlabamaGulfCoast'];
function tags(m){
 const x=map.get(m?.id);
 if(!x||!bundles[m.variant])return [];
 return ['#'+x.tag,'#MoveFrom'+x.tag,...SHARED,...bundles[m.variant].map(s=>'#'+s)];
}
function captionTags(local,m,limit=8){
 const primary=tags(m),arr=[...(primary.length?primary:SHARED),...(Array.isArray(local)?local:[])];
 const seen=new Set();return arr.filter(s=>{if(typeof s!=='string'||!/^#[A-Za-z0-9]+$/.test(s)||seen.has(s.toLowerCase()))return false;seen.add(s.toLowerCase());return true}).slice(0,limit);
}
function hook(m){const x=map.get(m?.id);return x?'Considering a move from '+x.name+' to Alabama’s Gulf Coast?':''}
function title(m,r){const x=map.get(m?.id);return x?x.name+' to the Gulf Coast? Explore '+r.city+', Alabama':''}
const row=()=>({views:0,registrations:0,inquiries:0,campaigns:0});
const num=x=>Number.isFinite(Number(x))?Math.max(0,Number(x)):0;
function summarize(views={},registrations={},inquiries={}){
 const markets={},variantsByChannel={},keys=new Set([...Object.keys(views),...Object.keys(registrations),...Object.keys(inquiries)]);
 for(const k of keys){const [channel,c,...rest]=k.split(':'),m=parse(c);if(rest.length||!channels.includes(channel)||!m)continue;
  const v=num(views[k]),s=num(registrations[k]),i=num(inquiries[k]);if(!v&&!s&&!i)continue;
  for(const r of [(markets[m.id]||=row()),((variantsByChannel[channel]||={})[m.variant]||=row())]){r.views+=v;r.registrations+=s;r.inquiries+=i;r.campaigns++}
 }
 return {markets,variantsByChannel};
}
function pick(day,channel,report,force=false){
 if(!dayValid(day)||!channels.includes(channel))return null;
 const n=Math.floor(Date.parse(day+'T00:00:00Z')/86400000),offset=channels.indexOf(channel);
 if(!force&&(n+offset)%2!==0)return null;
 // Four exploratory turns out of five; a coprime stride covers every city.
 const seq=force?n:Math.floor((n+offset)/2),idx=((seq*7+offset*11)%cities.length+cities.length)%cities.length;
 // Only exploit a sufficiently sampled, fresh observed result. Conversions outrank visits.
 const fresh=report&&Date.now()-Date.parse(report.checkedAt)>=0&&Date.now()-Date.parse(report.checkedAt)<24*3600000;
 const data=fresh?report.relocation:null, score=r=>(r.inquiries*5+r.registrations*3+Math.min(r.views,100)*.05)/Math.max(1,r.campaigns);
 const best=rows=>Object.entries(rows||{}).filter(([,r])=>r.campaigns>=3&&r.views>=20&&(r.registrations+r.inquiries)>=1).sort((a,b)=>score(b[1])-score(a[1]))[0]?.[0];
 const preferred=seq%5===0?best(data?.markets):null, v=seq%5===0?best(data?.variantsByChannel?.[channel]):null;
 return {...(map.get(preferred)||cities[idx]),variant:variants.includes(v)?v:variants[((seq+offset)%3+3)%3]};
}
async function plan(day,channel,getSetting,setSetting,force=false){
 const key='growthControl:relocationPlan:'+channel+':'+day,old=await getSetting(key);
 if(old?.local===true)return null;
 if(old){const c=parse(campaign(old,day));if(c)return {id:c.id,name:c.name,tag:c.tag,variant:c.variant};throw Error('Invalid saved city plan')}
 const m=pick(day,channel,await getSetting('growthControl:reachIntelligence'),force);
 if(!await setSetting(key,m||{local:true}))throw Error('City plan unavailable');
 return m;
}
module.exports={cities,channels,campaign,parse,tags,captionTags,hook,title,summarize,pick,plan,bundles,SHARED};
