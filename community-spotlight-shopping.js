'use strict';
// Store/operator locations checked Jan 1, 2027. These are examples, not rankings.
// Use visible origin and live directions; don't guess distance or travel time.
const publix=(name,address,slug)=>[name,address,'Groceries and in-store pharmacy.','https://www.publix.com/locations/'+slug];
const easternPublix=publix('Publix at Eastern Shore Commons','10179 Eastern Shore Dr, Spanish Fort, AL 36527','1400-eastern-shore-commons');
const easternCentre=['Eastern Shore Centre','30500 Hwy 181, Spanish Fort, AL 36527','Shopping and dining at the I-10 and AL-181 interchange.','https://easternshorecentre.com/about/'];
const easternPlaza=['Eastern Shore Plaza','10200 Eastern Shore Blvd, Spanish Fort, AL 36527','Household, apparel and specialty retailers along AL-181.','https://www.easternshoreplaza.com/'];
const shopping={
 'craft-farms':{
  intro:'The daily-errands story is right outside Craft Farms: Pelican Place and Colonial Promenade cluster around Gulf Shores Parkway and Cotton Creek Drive. Pick up groceries, a prescription or household items without making a trip to the beach.',
  places:[publix('Publix at Craft Farms','160 Cotton Creek Dr Ste 100, Gulf Shores, AL 36542','1292-colonial-promenade-at-craft-farms'),['Target at Pelican Place','3820 Gulf Shores Pkwy, Gulf Shores, AL 36542','Household essentials, groceries, pickup and CVS pharmacy.','https://www.target.com/sl/gulf-shores/2154'],['Pelican Place at Craft Farms','3800 Gulf Shores Pkwy, Gulf Shores, AL 36542','A shopping center with local and national stores and dining, including Kitty’s Kafe.','https://plnms.com/property/pelican-place-at-craft-farms/']]
 },
 'ono-north':{
  intro:'Once off the island, the Perdido Beach Boulevard corridor offers grocery and pharmacy stops. Island access is controlled; use the public mainland starting point below to compare routes, and allow for the bridge and seasonal traffic.',
  places:[publix('Publix at Palm Pointe','25771 Perdido Beach Blvd, Orange Beach, AL 36561','1213-the-shoppes-at-palm-pointe'),['Rouses Market','25405 Perdido Beach Blvd, Orange Beach, AL 36561','Groceries, fresh seafood, bakery and prepared meals.','https://www.rouses.com/locations/rouses-markets-76/']]
 },
 'lakeview-estates':{
  intro:'From the GlenLakes clubhouse, Miflin Road opens up errands along the Foley Beach Express and AL-59 retail corridor. There are grocery, pharmacy and outlet shopping options in the same part of Foley.',
  places:[publix('Publix at Foley Crossroads','9913 Foley-Beach Express, Foley, AL 36535','2098-the-village-at-foley-crossroads'),publix('Publix at Riviera Square','2614 S McKenzie St, Foley, AL 36535','1673-riviera-square'),['Tanger Foley','2601 S McKenzie St, Foley, AL 36535','Open-air outlet shopping with apparel, shoes and more.','https://www.tanger.com/foley']]
 },
 'timbercreek':{
  intro:'TimberCreek is part of the Daphne–Spanish Fort area near the Malbis interchange. Shopping centers, groceries and pharmacies are clustered on the other side of I-10 along AL-181.',
  places:[easternPublix,easternCentre,easternPlaza]
 },
 'stonebridge':{
  intro:'The developer locates the Stonebridge entrance east of AL-181 along US-31. Follow that corridor back toward the Malbis retail centers for groceries, pharmacy and household shopping.',
  origin:'Stonebridge model home, 13364 Antler Hill Road, Spanish Fort, AL 36527',originSource:'https://www.drhorton.com/alabama/baldwin-county/Spanish-Fort/Stonebridge',
  places:[easternPublix,easternCentre,easternPlaza]
 },
 'steelwood':{
  intro:'Steelwood has a private club and a more rural setting, so plan town errands separately. Loxley’s Hickory Street and Relham Drive offer groceries and a locally owned drugstore.',
  origin:'Steelwood Country Club, 17230 Dogwood Grove, Loxley, AL 36551',originSource:'https://www.steelwoodcountryclub.com/club/scripts/view/view_directions.asp',access:'Private club and neighborhood access may be restricted. Use only authorized routes.',
  places:[['Piggly Wiggly','1078 South Hickory Street, Loxley, AL 36551','Local grocery and household essentials.','https://www.pigglywiggly.com/store-locations/alabama/'],['Loxley Drugs & Gifts','2140 E Relham Dr, Loxley, AL 36551','Locally owned pharmacy and gift shop.','https://loxleydrugs.com/pages/contact']]
 },
 'amberley':{
  intro:'The Robertsdale AL-59 corridor is a useful place to plan regular shopping. There are everyday groceries and general retail, plus a longtime local pharmacy on Florida Street.',
  origin:'Amberley neighborhood, Fairhope Road, Robertsdale, AL',originSource:'https://www.robertsdale.org/content/theme/media/2024-10-21%20-%20CC%20Minutes.pdf',access:'Use the actual home address for a precise route; this is a neighborhood-level starting point.',
  places:[['Walmart Supercenter','21141 State Highway 59, Robertsdale, AL 36567','Groceries, household goods, pickup and pharmacy.','https://www.walmart.com/store/6173-robertsdale-al'],['Lee Drug Store','18530 Florida St, Robertsdale, AL 36567','Independent pharmacy and gift shop.','https://leedrugstore.com/'],['Walgreens','21951 State Highway 59 S, Robertsdale, AL 36567','Pharmacy and everyday essentials.','https://www.walgreens.com/locator/walgreens-21951%2Bstate%2Bhighway%2B59-robertsdale-al-36567/id%3D19324']]
 },
 'north-hills-at-fairhope':{
  intro:'North Hills is just north of AL-104, east of County Road 13. Planters Pointe on AL-104 offers grocery and pharmacy stops, with additional shopping along County Road 48 and in Fairhope.',
  origin:'AL-104 and County Road 13, Fairhope, AL',originSource:'https://www.fairhopeal.gov/home/showpublisheddocument/28624/638107708269470000',access:'Routes start at the nearby intersection, not a specific house.',
  places:[publix('Publix at Planters Pointe','9867 State Hwy 104, Fairhope, AL 36532','1799-planters-pointe-shopping-center'),['Piggly Wiggly at Plantation Pointe','100 Plantation Pointe, Fairhope, AL 36532','Grocery shopping in Fairhope.','https://www.pigglywiggly.com/store-locations/alabama/'],['Walmart Supercenter','10040 County Road 48, Fairhope, AL 36532','Household goods, groceries, pickup and pharmacy.','https://www.walmart.com/store/4333-fairhope-al']]
 }
};
module.exports=shopping;
