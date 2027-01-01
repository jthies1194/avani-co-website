const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'public/index.html'),'utf8');
const panel=html.split('<div id="guide-loans" class="guide-panel">')[1].split('<div id="guide-faq"')[0];
for(const t of ['Conventional','FHA','VA','USDA','Conventional second-home loan','Conventional investment-property loan','DSCR rental loan','Bank-statement mortgage','1099 / profit-and-loss mortgage','Asset-based / asset depletion','Portfolio / non-warrantable condo','Jumbo','Construction-to-permanent','Renovation / FHA 203(k)','Cash purchase'])assert.ok(panel.includes(t),t);
assert.equal((panel.match(/<article class="loan">/g)||[]).length,15);
for(const id of ['everyday','rentals','income','special']){assert.ok(panel.includes('id="loan-'+id+'"'));assert.ok(panel.includes("getElementById('loan-"+id+"')"))}
for(const t of ['not a mortgage lender or loan originator','not a profit forecast','not a substitute for personal-use financing','not referrals, recommendations, offers','must','/discover/va-buyers','/discover/payment-calculator','/discover/condo-calculator','href="#contact"'].filter(s=>s!=='must'))assert.ok(panel.includes(t),t);
assert.doesNotMatch(panel,/<form|fetch\(|https?:\/\/[^"]+(?:apply|quote)/i);
const buttons=['steps','loans','faq','costs'].map(guide=>({dataset:{guide},classList:{toggle(_,flag){this.on=flag}}}));
const panels=buttons.map(b=>({id:'guide-'+b.dataset.guide,classList:{toggle(_,flag){this.on=flag}}}));
const fn=html.match(/function showGuide\(which\)\{[\s\S]*?\n\}/)[0];let faq=0;
const context={document:{querySelectorAll:s=>s.includes('button')?buttons:panels},renderFaq:()=>faq++};
vm.createContext(context);vm.runInContext(fn,context);
for(let i=0;i<buttons.length;i++){vm.runInContext('showGuide('+JSON.stringify(buttons[i].dataset.guide)+')',context);assert.equal(buttons.filter(x=>x.classList.on).length,1);assert.equal(panels.filter(x=>x.classList.on).length,1);assert.ok(panels[i].classList.on)}
assert.equal(faq,1);
console.log('PASS all 15 options; group navigation, sources, lender boundaries, existing CTA and guide tab logic.');
