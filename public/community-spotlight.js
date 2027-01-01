/* One public/editorial calendar, no audience profiling, rankings or personal data.
   Sunday in Central time starts each week. Official sources are evidence, not media grants. */
(function(root,factory){
 const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.bcCommunitySpotlight=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const DAY=86400000,ANCHOR=Date.parse('2026-12-20T00:00:00Z'),ORIGIN='https://bamacoast.com';
const rows=Object.freeze([
 {id:'north-hills-at-fairhope',name:'North Hills at Fairhope',town:'Fairhope',feature:'Custom-home designs and a published builder guild.',source:'https://www.northhillsatfairhope.com/builders',amenity:'Fairhope Municipal Pier and the city’s public bayfront parks.',amenitySource:'https://www.fairhopeal.gov/257/Community-Parks-Trails',area:'/homes/fairhope'},
 {id:'craft-farms',name:'Craft Farms',town:'Gulf Shores',feature:'Residential homesites laid out around two Arnold Palmer-designed golf courses.',source:'https://craftfarmspoa.org/',amenity:'City of Gulf Shores public beach access locations.',amenitySource:'https://www.gulfshoresal.gov/beaches',area:'/homes/gulf-shores'},
 {id:'ono-north',name:'Ono North',town:'Orange Beach',feature:'The owners association describes pools, tennis and recreation facilities on Ono Island. Access depends on association rules.',source:'https://ononorthpoa.com/general-information',amenity:'Orange Beach’s Wolf Bay Waterfront Park and public canoe-trail sites.',amenitySource:'https://www.orangebeachal.gov/367/Parks-Trails',area:'/homes/orange-beach'},
 {id:'lakeview-estates',name:'Lake View Estates',town:'Foley',feature:'A property owners association within GlenLakes, a golf-course subdivision.',source:'https://www.lakeviewestates-foley.com/map/',amenity:'Graham Creek Nature Preserve, with walking trails and paddlecraft access.',amenitySource:'https://cityoffoley.org/parks/',area:'/homes/foley'},
 {id:'timbercreek',name:'TimberCreek',town:'Daphne',feature:'The property owners association publishes details about its community center and recreation pool.',source:'https://www.timbercreekpoa.net/',amenity:'Daphne’s May Day Park, Mobile Bay access and public pier.',amenitySource:'https://daphneal.com/Facilities/Facility/Details/May-Day-Park-12',area:'/homes/daphne'},
 {id:'stonebridge',name:'Stonebridge',town:'Spanish Fort',feature:'The developer describes residential neighborhoods, pools, clubhouses, and recreational courts and fields.',source:'https://www.68ventures.com/projects/stonebridge/',amenity:'Meaher State Park’s boardwalk, fishing pier and boat ramp.',amenitySource:'https://www.alapark.com/parks/meaher-state-park',area:'/homes/spanish-fort'},
 {id:'steelwood',name:'Steelwood',town:'Loxley',feature:'A lakefront residential community with a private golf club. Confirm club membership requirements separately.',source:'https://www.steelwoodcountryclub.com/',amenity:'City of Loxley Municipal Park and public recreation facilities.',amenitySource:'https://cityofloxley.com/parks-and-recreation/',area:'/homes/loxley'},
 {id:'amberley',name:'Amberley',town:'Robertsdale',feature:'The builder describes brick homes and publishes floor-plan information for its residential community.',source:'https://www.adamshomes.com/communities/alabama/baldwin-county/amberley',amenity:'Robertsdale’s Garrett Park, municipal sports facilities and walking trail.',amenitySource:'https://www.robertsdale.org/parks-and-recreation',area:'/homes/robertsdale'}
].map(x=>Object.freeze({...x,path:'/discover/community-'+x.id})));
const policy='Explore and compare any available community. Verify property availability and current terms, amenity access, hours, fees, association rules and routes independently. Club access or membership is not included unless confirmed for the property.';
const previewGuide='Show dated, authentic and permission-cleared architecture, property features and nearby amenities. Include nearby groceries, shopping centers, pharmacy and everyday errands, with actual addresses and live directions from a named nearby origin. Confirm current public or membership-based access, any stated distances, fees and hours. No resident demographics, audience exclusion, safety or school-quality claims, desirability rankings or protected-class preferences. Do not imply a specific home comes with membership, or that a model photo depicts an available property. Keep all housing options open. Required broker and Equal Housing Opportunity footer. Broker checks facts, photo rights and preview before any publication.';
const centralDay=(now=new Date())=>{const d=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(x=>[x.type,x.value]));return d.year+'-'+d.month+'-'+d.day;};
function week(day=centralDay()){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return null;
 const t=Date.parse(day+'T00:00:00Z');if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==day)return null;
 const start=t-new Date(t).getUTCDay()*DAY;return new Date(start).toISOString().slice(0,10);
}
function get(id){return rows.find(r=>r.id===id)||null;}
function weekly(day=centralDay()){
 const w=week(day);if(!w)return null;const i=Math.floor((Date.parse(w+'T00:00:00Z')-ANCHOR)/(7*DAY));
 return {...rows[((i%rows.length)+rows.length)%rows.length],week:w};
}
function body(r){return r.feature+' Around '+r.town+': '+r.amenity;}
function link(r,channel,day){
 const u=new URL(r.path,ORIGIN);u.searchParams.set('utm_source',channel);u.searchParams.set('utm_medium','organic_social');u.searchParams.set('utm_content','community-'+r.id);u.searchParams.set('utm_campaign','bamacoast_growth_spotlight_'+day);return u.href;
}
function caption(r,channel,day,brokerage='Avani & Co Real Estate | Southern Sands',phone='251-229-3216'){
 const cta=channel==='instagram'?'Explore BamaCoast.com and browse all communities.': 'View the community guide and explore other areas: '+link(r,channel,day);
 return 'Community spotlight: '+r.name+' | '+r.town+', Alabama\n\n'+body(r)+'\n\n'+policy+'\n'+cta+'\n\n'+brokerage+' | '+phone+'\nInformation deemed reliable, not guaranteed. Equal Housing Opportunity.\n#BamaCoast #BaldwinCountyAL #AlabamaGulfCoast #'+r.town.replace(/\W/g,'')+'AL';
}
function social(r,day,brokerage,phone){return Object.fromEntries(['facebook','instagram','tiktok','youtube','pinterest','google-business'].map(ch=>[ch,{link:link(r,ch,day),caption:caption(r,ch,day,brokerage,phone)}]));}
return Object.freeze({rows,centralDay,week,get,weekly,policy,previewGuide,body,link,caption,social});
});
