'use strict';
// Broker approved four additional organic campaigns on Dec 20, 2026.
const {buildBatch}=require('./growth-editorial');
const assets={newbuild:{jpeg:[require('./growth-editorial-active-newbuild-0.json'),require('./growth-editorial-active-newbuild-1.json'),require('./growth-editorial-active-newbuild-2.json'),require('./growth-editorial-active-newbuild-3.json')].join(''),sha256:'3569acb27aa8a71653aca8b31704ee476dbab12bb31723b83dbbdcdda11f3591'},reductions:{jpeg:[require('./growth-editorial-active-reductions-0.json'),require('./growth-editorial-active-reductions-1.json'),require('./growth-editorial-active-reductions-2.json'),require('./growth-editorial-active-reductions-3.json')].join(''),sha256:'2ac43a887c471c9d9aa7ae49f1b2bb71b5f24610c6d98f7285dfad03ae22f9bc'},newlistings:{jpeg:[require('./growth-editorial-active-newlistings-0.json'),require('./growth-editorial-active-newlistings-1.json'),require('./growth-editorial-active-newlistings-2.json'),require('./growth-editorial-active-newlistings-3.json')].join(''),sha256:'cb68566bae42c5eb32047cd4f72c7f5351aa81f87be2cee988a4208deaa52531'},relocation:{jpeg:[require('./growth-editorial-active-relocation-0.json'),require('./growth-editorial-active-relocation-1.json'),require('./growth-editorial-active-relocation-2.json')].join(''),sha256:'520d380e28559cd6ea7e8386e1abc0745402551ad3513f16ef47f89f5d20677c'}};
const BATCH='2026-12-20-active-four-v2';
const data={
  "newbuild": {
    "slug": "/listing/f0aea8d6bba58315e4010d4ae4037216",
    "topic": "construction",
    "title": "Fairhope, built beautifully: 214 Tensaw Avenue",
    "cta": "Interested in this home?",
    "requireListings": false,
    "facebook": "Fairhope new construction: $1,095,000. Three bedrooms, three bathrooms, 2,003 sq ft. A stunning kitchen, timeless finishes and coastal Southern style. Which feature would you pick?\n\nSee the full gallery and request a private showing: {link}\n\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\nListing courtesy: Michelle L. Beckham, Bellator Real Estate, LLC Beckham Partners\nPrices and availability may change.\n#BamaCoast #AlabamaGulfCoast #BaldwinCountyAL #RealEstate",
    "instagram": "Fairhope new construction: $1,095,000. Three bedrooms, three bathrooms, 2,003 sq ft. A stunning kitchen, timeless finishes and coastal Southern style. Which feature would you pick?\n\nTap the link in our bio (BamaCoast.com/instagram) and choose 214 Tensaw Avenue to see the full gallery, or call/text Jimmy to arrange a showing.\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\nListing courtesy: Michelle L. Beckham, Bellator Real Estate, LLC Beckham Partners\nPrices and availability may change.\n#BamaCoast #AlabamaGulfCoast #BaldwinCountyAL #RealEstate",
    "pinterest": "Fairhope new construction: $1,095,000. Three bedrooms, three bathrooms, 2,003 sq ft. A stunning kitchen, timeless finishes and coastal Southern style. Which feature would you pick? Request a private showing. Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216. Listing courtesy: Michelle L. Beckham, Bellator Real Estate, LLC Beckham Partners. Prices and availability may change.",
    "google-business": "Fairhope new construction: $1,095,000. Three bedrooms, three bathrooms, 2,003 sq ft. A stunning kitchen, timeless finishes and coastal Southern style. Which feature would you pick? See the full gallery and request a private showing. Jimmy Thies | Avani & Co Real Estate | Southern Sands. Listing courtesy: Michelle L. Beckham, Bellator Real Estate, LLC Beckham Partners. Prices and availability may change.",
    "listingGuard": {
      "key": "f0aea8d6bba58315e4010d4ae4037216",
      "address": "214 Tensaw Avenue",
      "office": "Bellator Real Estate, LLC Beckham Partners",
      "price": 1095000,
      "rights": "listing-broker-consent-required",
      "fields": {
        "BedroomsTotal": 3,
        "BathroomsTotalDecimal": 3,
        "LivingArea": 2003,
        "BALDWIN_ConstructionStatus": "NewConstruction"
      }
    }
  },
  "reductions": {
    "slug": "/listing/726b4d1739b42958d3e729d4ce1b373b",
    "topic": "reductions",
    "title": "Now offered under $2 million | Gulf Shores luxury estate",
    "cta": "Interested in this home?",
    "requireListings": false,
    "facebook": "Gulf Shores luxury estate now offered at $1,999,999, down $189,901 from the original $2,189,900 asking price. Four bedrooms, 3.5 bathrooms, and 3,811 sq ft of exceptional indoor and outdoor living.\n\nSee the full gallery and request a private showing: {link}\n\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\nListing courtesy: Erin E Kaiser, Crescent Sotheby's Intl Rty-Gulf Shores\nPrices and availability may change.\n#BamaCoast #AlabamaGulfCoast #BaldwinCountyAL #RealEstate",
    "instagram": "Gulf Shores luxury estate now offered at $1,999,999, down $189,901 from the original $2,189,900 asking price. Four bedrooms, 3.5 bathrooms, and 3,811 sq ft of exceptional indoor and outdoor living.\n\nTap the link in our bio (BamaCoast.com/instagram) and choose 18294 Treasure Oaks Road to see the full gallery, or call/text Jimmy to arrange a showing.\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\nListing courtesy: Erin E Kaiser, Crescent Sotheby's Intl Rty-Gulf Shores\nPrices and availability may change.\n#BamaCoast #AlabamaGulfCoast #BaldwinCountyAL #RealEstate",
    "pinterest": "Gulf Shores luxury estate now offered at $1,999,999, down $189,901 from the original $2,189,900 asking price. Four bedrooms, 3.5 bathrooms, and 3,811 sq ft of exceptional indoor and outdoor living. Request a private showing. Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216. Listing courtesy: Erin E Kaiser, Crescent Sotheby's Intl Rty-Gulf Shores. Prices and availability may change.",
    "google-business": "Gulf Shores luxury estate now offered at $1,999,999, down $189,901 from the original $2,189,900 asking price. Four bedrooms, 3.5 bathrooms, and 3,811 sq ft of exceptional indoor and outdoor living. See the full gallery and request a private showing. Jimmy Thies | Avani & Co Real Estate | Southern Sands. Listing courtesy: Erin E Kaiser, Crescent Sotheby's Intl Rty-Gulf Shores. Prices and availability may change.",
    "listingGuard": {
      "key": "726b4d1739b42958d3e729d4ce1b373b",
      "address": "18294 Treasure Oaks Road",
      "office": "Crescent Sotheby's Intl Rty-Gulf Shores",
      "price": 1999999,
      "rights": "listing-broker-consent-required",
      "fields": {
        "BedroomsTotal": 4,
        "BathroomsTotalDecimal": 3.5,
        "LivingArea": 3811,
        "OriginalListPrice": 2189900
      }
    }
  },
  "relocation": {
    "slug": "/listing/c4a810dfda0bb772e7b3694fdb9e4e3f",
    "topic": "relocation",
    "title": "THIS is coastal living | Little Lagoon in Gulf Shores",
    "cta": "Interested in this home?",
    "requireListings": false,
    "facebook": "Little Lagoon living in Gulf Shores: $500,000. Three bedrooms, two bathrooms, and 1,248 sq ft. Water views, private porches and resort-style amenities. Thinking about relocating to the Alabama Gulf Coast?\n\nSee the full gallery and request a private showing: {link}\n\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\nListed by Jimmy Thies, Avani & Co RE Southern Sands\nPrices and availability may change.\n#BamaCoast #AlabamaGulfCoast #BaldwinCountyAL #RealEstate",
    "instagram": "Little Lagoon living in Gulf Shores: $500,000. Three bedrooms, two bathrooms, and 1,248 sq ft. Water views, private porches and resort-style amenities. Thinking about relocating to the Alabama Gulf Coast?\n\nTap the link in our bio (BamaCoast.com/instagram) and choose 1516 Sandpiper Lane Unit 209 to see the full gallery, or call/text Jimmy to arrange a showing.\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\nListed by Jimmy Thies, Avani & Co RE Southern Sands\nPrices and availability may change.\n#BamaCoast #AlabamaGulfCoast #BaldwinCountyAL #RealEstate",
    "pinterest": "Little Lagoon living in Gulf Shores: $500,000. Three bedrooms, two bathrooms, and 1,248 sq ft. Water views, private porches and resort-style amenities. Thinking about relocating to the Alabama Gulf Coast? Request a private showing. Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216. Listed by Jimmy Thies, Avani & Co RE Southern Sands. Prices and availability may change.",
    "google-business": "Little Lagoon living in Gulf Shores: $500,000. Three bedrooms, two bathrooms, and 1,248 sq ft. Water views, private porches and resort-style amenities. Thinking about relocating to the Alabama Gulf Coast? See the full gallery and request a private showing. Jimmy Thies | Avani & Co Real Estate | Southern Sands. Listed by Jimmy Thies, Avani & Co RE Southern Sands. Prices and availability may change.",
    "listingGuard": {
      "key": "c4a810dfda0bb772e7b3694fdb9e4e3f",
      "address": "1516 Sandpiper Lane",
      "office": "Avani & Co RE Southern Sands",
      "price": 500000,
      "rights": "brokerage-owned-approved",
      "fields": {
        "BedroomsTotal": 3,
        "BathroomsTotalDecimal": 2,
        "LivingArea": 1248
      },
      "searchAddress": "1516 Sandpiper Lane # 209"
    }
  },
  "newlistings": {
    "slug": "/listing/d4211e184844f878aa2c33dd5ca4e441",
    "topic": "new",
    "title": "Ono Island at sunset | 33349 River Road",
    "cta": "Interested in this home?",
    "requireListings": false,
    "facebook": "Ono Island waterfront living: $3,600,000. Four bedrooms, 4.5 bathrooms, and 3,302 sq ft. Imagine taking in those water views at sunset.\n\nSee the full gallery and request a private showing: {link}\n\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\nListing courtesy: William Harrell, Blue Heron Realty\nPrices and availability may change.\n#BamaCoast #AlabamaGulfCoast #BaldwinCountyAL #RealEstate",
    "instagram": "Ono Island waterfront living: $3,600,000. Four bedrooms, 4.5 bathrooms, and 3,302 sq ft. Imagine taking in those water views at sunset.\n\nTap the link in our bio (BamaCoast.com/instagram) and choose 33349 River Road to see the full gallery, or call/text Jimmy to arrange a showing.\nJimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216\nListing courtesy: William Harrell, Blue Heron Realty\nPrices and availability may change.\n#BamaCoast #AlabamaGulfCoast #BaldwinCountyAL #RealEstate",
    "pinterest": "Ono Island waterfront living: $3,600,000. Four bedrooms, 4.5 bathrooms, and 3,302 sq ft. Imagine taking in those water views at sunset. Request a private showing. Jimmy Thies | Avani & Co Real Estate | Southern Sands | 251-229-3216. Listing courtesy: William Harrell, Blue Heron Realty. Prices and availability may change.",
    "google-business": "Ono Island waterfront living: $3,600,000. Four bedrooms, 4.5 bathrooms, and 3,302 sq ft. Imagine taking in those water views at sunset. See the full gallery and request a private showing. Jimmy Thies | Avani & Co Real Estate | Southern Sands. Listing courtesy: William Harrell, Blue Heron Realty. Prices and availability may change.",
    "listingGuard": {
      "key": "d4211e184844f878aa2c33dd5ca4e441",
      "address": "33349 River Road",
      "office": "Blue Heron Realty",
      "price": 3600000,
      "rights": "listing-broker-consent-required",
      "fields": {
        "BedroomsTotal": 4,
        "BathroomsTotalDecimal": 4.5,
        "LivingArea": 3302
      }
    }
  }
};
const plan=[['newlistings',36],['newbuild',60],['reductions',132],['relocation',156]].flatMap(([k,offset])=>['facebook','instagram','pinterest','google-business'].map((ch,i)=>[k,ch,offset+i*2]));
module.exports=buildBatch({BATCH,plan,data,assets,maxSlotDelayHours:8});
