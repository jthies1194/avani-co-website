'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),d=require('./discovery');
const html=fs.readFileSync('public/index.html','utf8');
const start=html.indexOf('const QZ_TOWNS'),end=html.indexOf('/* \\u26a0 Rule 1, caught before',start);
assert(start>=0&&end>start);
const src=html.slice(start,end);
const nodes=new Map(),stub=id=>{if(!nodes.has(id))nodes.set(id,{style:{},classList:{add(){},remove(){}},innerHTML:'',value:'',checked:false});return nodes.get(id)};
const document={getElementById:stub,body:{style:{}}};
let requests=0,historyValue='';
const context=vm.createContext({document,escapeHtml:s=>String(s).replace(/[<>&"']/g,'X'),URLSearchParams,location:{search:'?q=buy&preset=five-bed-400k&agent=jimmythies&utm_source=facebook&utm_campaign=bamacoast_growth_family_2026-12-21',pathname:'/'},history:{replaceState:(_,__,v)=>historyValue=v},setTimeout:fn=>fn(),fetch:()=>{requests++;throw new Error('No network in this test')}});
const run=s=>vm.runInContext(s,context);
run('let QZ_CFG=null; async function qzLoadConfig(){};'+src);
(async()=>{
 await run("qzOpen('buy','','five-bed-400k')");
 assert.equal(run('qzSteps().length'),6);
 assert.equal(run('qzA.maxPrice'),400000); assert.equal(run('qzA.beds'),5);
 assert(stub('qz-body').innerHTML.includes('Your selected home search'));
 assert(stub('qz-body').innerHTML.includes('Minimum bedrooms'));
 run("qzSetPresetChoice('maxPrice',2);qzSetPresetChoice('beds',3)");
 assert.equal(run('qzCriteria().maxPrice'),600000);assert.equal(run('qzCriteria().beds'),4);
 run("qzSetPresetChoice('timeline',0);qzSetPresetChoice('beds',999);qzStep=qzSteps().length;qzRender()");
 assert.equal(run('qzA.beds'),4);assert.equal(run('qzA.timeline'),undefined);
 assert(stub('qz-body').innerHTML.includes('Your selected home search'));
 assert(stub('qz-body').innerHTML.includes('id="qz-consent"'));
 assert(stub('qz-send').disabled);
 stub('qz-name').value='Synthetic';stub('qz-email').value='synthetic@example.invalid';run('qzSyncSend()');assert(stub('qz-send').disabled);
 stub('qz-consent').checked=true;run('qzSyncSend()');assert(!stub('qz-send').disabled);
 assert.equal(requests,0);
 await run("qzOpen('buy','','unknown')");
 assert.equal(run('qzSteps().length'),8); assert.equal(run('qzA.maxPrice'),undefined);
 await run("qzOpen('sell','','five-bed-400k')");
 assert.equal(run('qzSteps().length'),4);assert.equal(run('qzA.beds'),undefined);
 run("QZ_CFG={buy:QZ_BUY.map(s=>s.key==='maxPrice'?{...s,opts:[{v:250000,l:'Other'}]}:s),sell:QZ_SELL}");
 await run("qzOpen('buy','','five-bed-400k')");
 assert.equal(run('qzSteps().length'),8);assert.equal(run('qzA.maxPrice'),undefined);
 run('QZ_CFG={buy:QZ_BUY.slice(0,6),sell:QZ_SELL};qzCheckQuery()');await new Promise(r=>setImmediate(r));
 assert.equal(run('qzSteps().length'),6);assert.equal(run('qzA.beds'),5);assert(run('qzSteps().some(q=>q.key==="representation"&&q.always)'));run('qzStep=qzSteps().findIndex(q=>q.key==="representation");qzRender()');assert(stub('qz-body').innerHTML.includes('Are you currently working with a real estate agent?'));assert(historyValue.includes('utm_source=facebook'));assert(historyValue.includes('agent=jimmythies'));assert(!historyValue.includes('preset='));
 const page=d.render(d.pages.find(p=>p.kind==='family'),[],'verify','credit',false,'ready');
 assert(page.includes('Alert me to 5+ bedroom homes up to $400K'));assert(page.includes('/?q=buy&amp;preset=five-bed-400k'));
 const sell=d.render(d.pages.find(p=>p.kind==='seller'),[],'verify','credit',false,'ready');assert(!sell.includes('preset=five-bed-400k'));
 assert.equal(requests,0);
 console.log('PASS: landing CTA, editable 5+/$400K selections, two fewer questions, saved config, unknown/seller fallback, referrer attribution, unchanged required consent; no network activity or sends.');
})().catch(e=>{console.error(e);process.exitCode=1});

// The public home has one obvious sales action strip, with a single route for
// each action; preserve the search, contact and old deep-link anchors.
{
 const html=fs.readFileSync('public/index.html','utf8'),site=html.slice(html.indexOf('id="view-site"'),html.indexOf('id="view-crm"'));
 const hero=site.slice(site.indexOf('<div class="hero-alt"'),site.indexOf('</section>',site.indexOf('<div class="hero-alt"')));
 assert.match(hero,/qzOpen\('buy'\)/);assert.match(hero,/qzOpen\('sell'\)/);assert.match(hero,/qzOpen\('cash'\)/);
 assert.equal((site.match(/id="value"/g)||[]).length,1);assert.equal((site.match(/id="cash"/g)||[]).length,1);assert.equal((site.match(/id="team"/g)||[]).length,1);
 assert.doesNotMatch(site,/<div class="cash-band"|<div class="lead-band"|Not ready to browse alone\?|Call Jimmy ·/);
 assert.match(hero,/Cash offers are not guaranteed/);assert.match(site,/id="contact"[^>]*>/);assert.match(site,/submitContactForm\(\)/);
 assert.match(site,/id="hero-quick-search"/);assert.match(site,/id="listings"/);assert.match(site,/id="f-city"/);assert.match(site,/saveCurrentSearch\(\)/);
 assert(site.indexOf('id="listings"')<site.indexOf('id="bc-discover-spotlight"'));assert(site.indexOf('id="listings"')<site.indexOf('id="bc-military-guide"'));
 assert.match(html,/If you want to discuss the property by phone, choose the optional callback below/);assert.match(html,/compensation are established separately in a written agreement/);
 console.log('PASS compact public homepage, single seller/buyer panels, neutral signed-in call, search and contact preserved, cash request caveats and optional callback.');
}
