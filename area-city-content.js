'use strict';
// Local destinations and stores checked January 1, 2027. Named sources link
// to official city/state/operator pages. No subjective neighborhood rankings.
const place=(name,where,detail,source)=>({name,where,detail,source});
const publix=(label,where,slug)=>place(label,where,'Grocery shopping and pharmacy.','https://www.publix.com/locations/'+slug);
const target=place('Target · Pelican Place','3820 Gulf Shores Pkwy, Gulf Shores, AL','Household goods, grocery pickup and CVS pharmacy.','https://www.target.com/sl/gulf-shores/2154');
const craftPublix=publix('Publix at Craft Farms','160 Cotton Creek Dr, Gulf Shores, AL','1292-colonial-promenade-at-craft-farms');
const foleyPublix=publix('Publix at Foley Crossroads','9913 Foley-Beach Express, Foley, AL','2098-the-village-at-foley-crossroads');
const foleySquare=publix('Publix at Riviera Square','2614 S McKenzie St, Foley, AL','1673-riviera-square');
const easternPublix=publix('Publix at Eastern Shore Commons','10179 Eastern Shore Dr, Spanish Fort, AL','1400-eastern-shore-commons');
const easternCentre=place('Eastern Shore Centre','30500 Hwy 181, Spanish Fort, AL','Retail and dining near I-10 and AL-181.','https://easternshorecentre.com/about/');
const loxleyGrocery=place('Piggly Wiggly','1078 South Hickory St, Loxley, AL','Grocery and everyday essentials.','https://www.pigglywiggly.com/store-locations/alabama/');
const loxleyDrug=place('Loxley Drugs & Gifts','2140 E Relham Dr, Loxley, AL','Local pharmacy and gift shop.','https://loxleydrugs.com/pages/contact');
const foleyTanger=place('Tanger Foley','2601 S McKenzie St, Foley, AL','Open-air outlet shopping and services.','https://www.tanger.com/foley');
const profiles={
 'gulf-shores':{
  region:'Gulf beaches & lagoon',headline:'Beach days. Lagoon sunsets. Real life on the coast.',
  intro:'A Gulf-front condo, a home beside Little Lagoon, or a detached house farther inland: compare the location and property features that matter to you before choosing your next move.',
  housing:[['Gulf & West Beach','Condos and beach homes; review association dues, insurance, building condition and rental rules.'],['Little Lagoon & canals','Compare actual water frontage, dock rights, depth and flood information property by property.'],['North of the beach','Explore detached homes, garages, lots and golf communities along the Foley corridor.']],
  outdoors:[place('Gulf State Park','Gulf State Park Beach Pavilion, Gulf Shores, AL','Beach access, Lake Shelby and trails; check park passes, closures and conditions.','https://www.alapark.com/parks/gulf-state-park'),place('Mo’s Landing','Mo’s Landing Park, Fort Morgan Rd, Gulf Shores, AL','Public boat launch and access to the paved Fort Morgan Road trail.','https://www.gulfshoresal.gov/1221/Mos-Landing')],
  everyday:[target,craftPublix,place('Pelican Place','3800 Gulf Shores Pkwy, Gulf Shores, AL','Retail and local dining near Cotton Creek Drive.','https://plnms.com/property/pelican-place-at-craft-farms/')],
  photo:'beach',near:['orange-beach','fort-morgan','foley','bon-secour']
 },
 'orange-beach':{
  region:'Gulf beaches & waterways',headline:'From condo balconies to the bay and boat slips.',
  intro:'Explore beachfront towers, properties around Cotton Bayou and Wolf Bay, and residences near the island waterways. Compare actual views, water access, condo rules and property costs.',
  housing:[['Beach Boulevard','Gulf-front and across-the-road condos; check actual beach access and association fees.'],['Bay, bayou & canals','Review dock ownership, slip dimensions, water depth and actual frontage.'],['Single-family options','Compare detached homes, garages, yard size and neighborhood access rules.']],
  outdoors:[place('Wolf Bay Waterfront Park','Orange Beach Waterfront Park, Canal Rd, Orange Beach, AL','Public park on Wolf Bay, with a fishing pier and paved walking path.','https://www.orangebeachal.gov/375/Waterfront-Park-Kids-Park'),place('Cotton Bayou','Cotton Bayou Beach Access, Orange Beach, AL','Gulf State Park beach access and nearby trailheads.','https://www.alapark.com/parks/gulf-state-park/beaches')],
  everyday:[publix('Publix at Palm Pointe','25771 Perdido Beach Blvd, Orange Beach, AL','1213-the-shoppes-at-palm-pointe'),place('Rouses Market','25405 Perdido Beach Blvd, Orange Beach, AL','Groceries, fresh seafood, deli and bakery.','https://www.rouses.com/locations/rouses-markets-76/')],
  photo:'ono-island',near:['gulf-shores','fort-morgan','elberta','foley']
 },
 'fort-morgan':{
  region:'Gulf & Mobile Bay peninsula',headline:'Two shores, open skies and the long drive west.',
  intro:'Between the Gulf and Mobile Bay, compare raised beach houses, bay-facing properties, condos and resort communities. Homes are often listed under a Gulf Shores mailing address; verify each property’s actual location.',
  housing:[['Beach houses','Check elevation, flood zone, wind coverage, maintenance and rental restrictions.'],['Bay-facing homes','Compare actual access to Mobile Bay, shoreline, dock permits and insurance.'],['Resort & condo ownership','Review association documents, building condition and which amenities actually convey.']],
  outdoors:[place('Historic Fort Morgan','110 State Highway 180, Gulf Shores, AL','Historic site at the western end of the peninsula; check admission and hours.','https://www.alabama.travel/places-to-go/cities-and-towns/fort-morgan/'),place('Bon Secour National Wildlife Refuge','12295 State Highway 180, Gulf Shores, AL','Trails, wildlife and access points near the peninsula.','https://www.fws.gov/locations/bon-secour-national-wildlife-refuge')],
  everyday:[place('Sassy Bass Marketplace','5160 Highway 180, Gulf Shores, AL','General store for groceries and beach essentials along Fort Morgan Road.','https://sassybass.com/locations/'),place('Publix at Paradise Isle · Gulf Shores','1720 Gulf Shores Pkwy, Gulf Shores, AL','Full-service grocery and pharmacy in town; plan the drive along AL-180.','https://www.gulfshores.com/things-to-do/publix-at-paradise-isle/')],
  near:['gulf-shores','orange-beach','bon-secour','foley']
 },
 'fairhope':{
  region:'Eastern Shore · Mobile Bay',headline:'Bayfront mornings and a downtown worth exploring.',
  intro:'Compare older homes around downtown, bay-oriented properties, custom houses and newer subdivisions toward County Road 13 and AL-181.',
  housing:[['Downtown & older homes','Check condition, renovation rules where applicable and lot size.'],['Mobile Bay frontage','Compare bluff or shoreline setting, access and flood/insurance information.'],['Custom homes & newer builds','Explore individual floor plans, finishes, garages, lot dimensions and association terms.']],
  outdoors:[place('Fairhope Municipal Pier','4 North Beach Rd, Fairhope, AL','Bayfront park, pier and waterfront walking areas.','https://www.fairhopeal.gov/Facilities/Facility/Details/15'),place('Downtown Fairhope','North Church Street and Fairhope Ave, Fairhope, AL','Local shopping and dining; check the city parking and transportation guide.','https://www.fairhopeal.gov/273/Downtown-Parking-Transportation')],
  everyday:[publix('Publix at Planters Pointe','9867 State Hwy 104, Fairhope, AL','1799-planters-pointe-shopping-center'),place('Walmart Supercenter','10040 County Road 48, Fairhope, AL','Groceries, household goods and pharmacy.','https://www.walmart.com/store/4333-fairhope-al')],
  photo:'fairhope-pier',near:['daphne','spanish-fort','magnolia-springs','loxley']
 },
 'daphne':{
  region:'Eastern Shore · Mobile Bay',headline:'Bay access, neighborhood streets and the Eastern Shore.',
  intro:'Look at detached homes around Daphne’s subdivisions, properties closer to Mobile Bay and options near the AL-181/US-98 corridors. Compare the specific commute and amenities from each home.',
  housing:[['Bay-adjacent properties','Verify actual frontage, water access, elevation and views.'],['Subdivisions & golf communities','Compare size, age, HOA terms and individual amenities.'],['Townhomes and detached houses','Look at garage, maintenance obligations, bedrooms and lot space.']],
  outdoors:[place('May Day Park','100 College Ave, Daphne, AL','Public Mobile Bay access, picnic space and pier.','https://www.daphneal.com/467/Parks-Playgrounds-Bay-Access-Areas'),place('Village Point Park Preserve','Village Point Park Preserve, Daphne, AL','Walking paths and access to the bayfront park system.','https://www.daphneal.com/467/Parks-Playgrounds-Bay-Access-Areas')],
  everyday:[place('Target · Daphne','1698 US Highway 98, Daphne, AL','Household goods and everyday shopping.','https://www.target.com/store-locator/find-stores/36549'),easternCentre,easternPublix],near:['fairhope','spanish-fort','loxley','stapleton']
 },
 'foley':{
  region:'South Baldwin · inland coast',headline:'Historic downtown, new builds and everyday convenience.',
  intro:'Compare older homes by the downtown grid, new construction, golf-area homes and detached properties on larger lots around Foley.',
  housing:[['Established neighborhoods','Review construction year, roof, layout, lot and updates.'],['New construction','Compare exact builder plans, features, lot premiums and any written concessions.'],['More room outdoors','Look at lot size, garages, storage, utilities and property-specific restrictions.']],
  outdoors:[place('Heritage Park & Depot Museum','Foley Heritage Park, downtown Foley, AL','Downtown park and railroad museum setting.','https://cityoffoley.org/parks/'),place('Graham Creek Nature Preserve','Graham Creek Nature Preserve, Foley, AL','Municipal nature preserve with trails and outdoor recreation.','https://cityoffoley.org/parks/')],
  everyday:[foleySquare,foleyPublix,foleyTanger],photo:'foley-downtown',near:['gulf-shores','elberta','magnolia-springs','robertsdale']
 },
 'spanish-fort':{
  region:'Eastern Shore · Mobile-Tensaw Delta',headline:'The delta, bay views and the I-10 corridor.',
  intro:'Compare homes near the Eastern Shore, newer subdivisions east of AL-181 and properties around the Mobile-Tensaw Delta. Verify exact address and live routes to work or errands.',
  housing:[['Newer residential communities','Compare layouts, garages, lot sizes and association amenities.'],['Bay & delta-area properties','Review actual frontage, flood zone and public versus private water access.'],['Established homes','Compare age, condition and access to US-31 and I-10.']],
  outdoors:[place('Meaher State Park','5200 Battleship Pkwy East, Spanish Fort, AL','Boardwalk, park access, fishing and a boat ramp; check fees and conditions.','https://www.alapark.com/parks/meaher-state-park'),place('Historic Blakeley State Park','Historic Blakeley State Park, Spanish Fort, AL','Historic and outdoor destinations listed by the city.','https://www.cityofspanishfort.com/attractions')],
  everyday:[easternPublix,easternCentre,place('Eastern Shore Plaza','10200 Eastern Shore Blvd, Spanish Fort, AL','Specialty and everyday retail at I-10 and AL-181.','https://www.easternshoreplaza.com/')],
  photo:'meaher-view',near:['daphne','fairhope','stapleton','loxley']
 },
 'elberta':{
  region:'South Baldwin · US-98 corridor',headline:'A small-town crossroads with room to explore.',
  intro:'Look beyond the beach towers to detached homes, acreage and residential subdivisions between Foley and the Florida line. Check exact acreage, utilities and rules at each property.',
  housing:[['Detached homes','Compare home size, condition, garages and lots.'],['Acreage & outbuildings','Verify zoning, access, utilities, flood information and any deed restrictions.'],['Newer subdivisions','Review the exact floor plan and association requirements.']],
  outdoors:[place('Baldwin County Heritage Museum','25521 US Hwy 98, Elberta, AL','Historic buildings and artifacts from the county’s agricultural past.','https://baldwincoheritagemuseum.net/'),place('Elberta Town Park','Elberta Town Park, Elberta, AL','Downtown park and gazebo; consult current municipal visitor information.','https://encyclopediaofalabama.org/article/elberta/')],
  everyday:[foleyPublix,foleyTanger],near:['foley','orange-beach','robertsdale','bon-secour']
 },
 'robertsdale':{
  region:'Central Baldwin · AL-59 corridor',headline:'Central Baldwin living: land, parks and practical errands.',
  intro:'Explore detached houses, new subdivisions and parcels with more outdoor space around Robertsdale; compare the actual acreage, utilities and condition.',
  housing:[['Residential neighborhoods','Compare layout, garage and individual lot dimensions.'],['New builds','Check actual builder plans and offered features.'],['Acreage','Verify survey, zoning, access, well or sewer availability and restrictions.']],
  outdoors:[place('Garrett Park','Garrett Park, Pennsylvania St, Robertsdale, AL','Municipal sports and outdoor facilities.','https://www.robertsdale.org/parks-and-recreation'),place('Honey Bee Park & trail','Honey Bee Park, Robertsdale, AL','Downtown linear park and walking/bike trail along AL-59.','https://www.robertsdale.org/parks-and-recreation')],
  everyday:[place('Walmart Supercenter','21141 State Hwy 59, Robertsdale, AL','Groceries, household essentials and pharmacy.','https://www.walmart.com/store/6173-robertsdale-al'),place('Lee Drug Store','18530 Florida St, Robertsdale, AL','Locally owned pharmacy and gift shop.','https://leedrugstore.com/')],
  near:['loxley','foley','elberta','stapleton']
 },
 'magnolia-springs':{
  region:'South Baldwin · Magnolia River',headline:'Live-oak streets and the Magnolia River.',
  intro:'The Magnolia River runs through this historic town toward Weeks Bay. Compare older homes, riverfront properties and detached residences with their actual lot dimensions and water access.',
  housing:[['Historic houses','Check condition and applicable historic or renovation restrictions.'],['Riverfront properties','Verify shoreline, dock rights, flood zone and river access.'],['Garden and detached homes','Compare house size, lot, utility setup and maintenance.']],
  outdoors:[place('Magnolia River','Magnolia River, Magnolia Springs, AL','Town resources for river protection and access; verify the public access location.','https://www.townofmagnoliasprings.org/community/page/magnolia-river'),place('Oak Street & town history','Oak St, Magnolia Springs, AL','Explore the town’s live-oak canopy and riverfront heritage.','https://www.townofmagnoliasprings.org/community/page/history-magnolia-springs')],
  everyday:[place('Jesse’s Restaurant','14770 Oak St, Magnolia Springs, AL','Local steak and seafood restaurant in the historic village.','https://jessesrestaurant.com/magnolia-springs/'),foleySquare,foleyTanger],
  near:['foley','fairhope','bon-secour','gulf-shores']
 },
 'bon-secour':{
  region:'South Baldwin · working waterfront',headline:'Seafood docks, river bends and the coastal countryside.',
  intro:'Explore homes around the Bon Secour River and detached residences between Foley and Gulf Shores. Confirm whether a home actually has waterfront access or only a nearby waterway.',
  housing:[['River-area properties','Check actual frontage, elevation, dock access and flood information.'],['Detached residences','Compare layout, acreage, outbuildings and maintenance.'],['Land and larger parcels','Verify access, utilities, zoning and deed restrictions.']],
  outdoors:[place('Bon Secour waterfront','Bon Secour, AL','The state tourism guide describes the community’s fishing and seafood heritage.','https://alabama.travel/places-to-go/cities-and-towns/bon-secour/'),place('Billy’s Seafood','16780 River Rd, Bon Secour, AL','Open-air seafood market along the Bon Secour River.','https://billys-seafood.net/')],
  everyday:[place('Billy’s Seafood','16780 River Rd, Bon Secour, AL','Seafood market; check the day’s catch and hours.','https://billys-seafood.net/'),craftPublix,foleySquare],near:['gulf-shores','foley','magnolia-springs','fort-morgan']
 },
 'loxley':{
  region:'Central Baldwin · AL-59 & I-10',headline:'Central Baldwin’s parks, local shops and residential land.',
  intro:'Compare detached homes, larger lots and lake or golf communities in the Loxley area, with specific attention to utilities, travel routes and HOA access.',
  housing:[['Detached houses','Compare floor plans, garage, age and lot.'],['Golf and lake communities','Review membership, community access and individual property terms.'],['Larger lots','Verify surveys, zoning, utility access and restrictions.']],
  outdoors:[place('Loxley Municipal Park','North Hickory St, Loxley, AL','Municipal park and recreation spaces, including local events.','https://cityofloxley.com/parks-and-recreation/'),place('Loxley Civic Center','4198 Municipal Park Dr, Loxley, AL','City event and community facility within the park.','https://cityofloxley.com/civic-center/')],
  everyday:[loxleyGrocery,loxleyDrug,easternCentre],near:['stapleton','robertsdale','daphne','spanish-fort']
 },
 'stapleton':{
  region:'North-central Baldwin · US-31',headline:'Explore the US-31 corridor and homes with outdoor space.',
  intro:'Compare actual residential listings in Stapleton and look at detached homes, lots and acreage. The nearby Loxley and Bay Minette corridors offer additional shopping and public recreation.',
  housing:[['Detached houses','Compare floor space, garages and construction condition.'],['Larger parcels','Confirm lot size, utilities, access, flood information and restrictions.'],['Regional travel routes','Check exact drive times from an address toward Bay Minette, Loxley and the Eastern Shore.']],
  outdoors:[place('Loxley Municipal Park · nearby Loxley','North Hickory St, Loxley, AL','Public park and city recreation facilities in nearby Loxley.','https://cityofloxley.com/parks-and-recreation/')],
  everyday:[loxleyGrocery,loxleyDrug,place('Walmart Supercenter · Bay Minette','701 McMeans Ave, Bay Minette, AL','Groceries, pharmacy and household shopping in nearby Bay Minette.','https://www.walmart.com/store/2739-bay-minette-al')],
  near:['loxley','spanish-fort','robertsdale','daphne']
 }
};
module.exports={profiles};
