/* Broker-only, isolated preview of the actual public client application.
   No credentials, network writes or shared storage enter it; selected-client snapshots are read-only. */
(function(root){
 'use strict';
 const DEMO_ID='bc-preview-client';
 function publicPreviewListings(rows,limit=12,fallback=true){
   const seen=new Set(),active=(rows||[]).filter(x=>{if(!x||x.StandardStatus!=='Active'||x.InternetEntireListingDisplayYN===false||x.IDXParticipationYN===false||x.InternetAddressDisplayYN===false||x._addressWithheld||typeof x.UnparsedAddress!=='string'||!/^[-A-Za-z0-9_]{1,128}$/.test(x.ListingKey||'')||seen.has(x.ListingKey))return false;seen.add(x.ListingKey);return true;}).slice(0,limit);
   const clean=x=>String(x??'').replace(/[<>"']/g,'').slice(0,1000);
   const safePhoto=u=>{try{const p=new URL(u);return p.protocol==='https:'&&!p.username&&!p.password?p.href:'';}catch{return '';}};
   if(!active.length&&!fallback)return [];
   if(!active.length)return [
    {ListingKey:'preview-demo-1',ListingId:'PREVIEW-1',StandardStatus:'Active',ListPrice:349000,City:'Gulf Shores',UnparsedAddress:'Example coastal cottage (demo)',BedroomsTotal:3,BathroomsTotalInteger:2,LivingArea:1540,PropertySubType:'Residential Detached',PropertyType:'Residential'},
    {ListingKey:'preview-demo-2',ListingId:'PREVIEW-2',StandardStatus:'Active',ListPrice:429000,City:'Orange Beach',UnparsedAddress:'Example beach condo (demo)',BedroomsTotal:2,BathroomsTotalInteger:2,LivingArea:1100,PropertySubType:'Residential Attached',PropertyType:'Residential'},
    {ListingKey:'preview-demo-3',ListingId:'PREVIEW-3',StandardStatus:'Active',ListPrice:289000,City:'Foley',UnparsedAddress:'Example new home (demo)',BedroomsTotal:3,BathroomsTotalInteger:2,LivingArea:1550,PropertySubType:'Residential Detached',PropertyType:'Residential'}
   ];
   return active.map((x,i)=>({ListingKey:'preview-'+i,publicKey:x.ListingKey,ListingId:clean(x.ListingId),StandardStatus:'Active',ListPrice:Number(x.ListPrice)||0,City:clean(x.City),UnparsedAddress:clean(x.UnparsedAddress),BedroomsTotal:Number(x.BedroomsTotal)||0,BathroomsTotalInteger:Number(x.BathroomsTotalInteger)||0,LivingArea:Number(x.LivingArea)||0,PropertyType:clean(x.PropertyType),PropertySubType:clean(x.PropertySubType),ListOfficeName:clean(x.ListOfficeName),PublicRemarks:clean(x.PublicRemarks),Media:[x.photo,...(Array.isArray(x.photos)?x.photos:[]),...(Array.isArray(x.Media)?x.Media.map(m=>typeof m==='string'?m:m?.MediaURL):[]),...(Array.isArray(x.Photos)?x.Photos:[])].map(safePhoto).filter(Boolean).slice(0,6)}));
 }
 // This entire function is serialized into the opaque sandbox. It receives only
 // demo state and the public listing projection. No real agent/client token.
 function previewBootstrap(payload){
   'use strict';
   const listings=payload.listings, origin=payload.origin, id='bc-preview-client';
   const readOnly=!!payload.account;
   const sample=readOnly?{id,name:payload.account.name,favorites:payload.account.favorites,savedSearches:payload.account.savedSearches}:{id,name:'Demo Client',favorites:listings.length?[listings[0].ListingKey]:[],savedSearches:[{city:'Gulf Shores',beds:'2',price:'500000',priceMin:'',label:'Gulf Shores · 2+ bd · under $500k'}]};
   // Alias IDs remain inside the preview, while a QR code uses only a real public listing URL.
   window.bcPreviewListingUrl=key=>{const l=listings.find(x=>x.ListingKey===String(key));return l?.publicKey?origin+'/listing/'+encodeURIComponent(l.publicKey):'';};
   function memoryStorage(seed){
     const values=new Map(Object.entries(seed||{}));
     return {getItem:k=>values.has(String(k))?values.get(String(k)):null,setItem:(k,v)=>values.set(String(k),String(v)),removeItem:k=>values.delete(String(k)),clear:()=>values.clear(),key:i=>Array.from(values.keys())[i]??null,get length(){return values.size;}};
   }
   Object.defineProperty(window,'localStorage',{value:memoryStorage({clientId:id,clientToken:'preview-only-not-a-credential',accountUnlocked:'true'}),configurable:false});
   Object.defineProperty(window,'sessionStorage',{value:memoryStorage(),configurable:false});
   const response=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
   const parse=o=>{try{return JSON.parse(o?.body||'{}');}catch{return {};}};
   // Never call a network fetch, including from original app scripts.
   window.fetch=async function(input,opts={}){
     let url;try{url=new URL(typeof input==='string'?input:input.url,origin);}catch{return response({error:'Preview only'},403);}
     if(url.origin!==origin)return response({error:'Preview only'},403);
     const method=String(opts.method||'GET').toUpperCase(),path=url.pathname;
     if(path==='/api/client/'+id&&method==='GET')return response({client:sample});
     if(path==='/api/client/'+id+'/favorites'&&method==='POST'){if(readOnly)return response({error:'Read-only client snapshot'},403);const v=parse(opts).favorites;if(Array.isArray(v))sample.favorites=v.filter(k=>listings.some(l=>l.ListingKey===k));return response({ok:true,favorites:sample.favorites,preview:true});}
     if(path==='/api/client/'+id+'/saved-searches'&&method==='POST'){if(readOnly)return response({error:'Read-only client snapshot'},403);const v=parse(opts).savedSearches;if(Array.isArray(v))sample.savedSearches=v.slice(0,20);return response({ok:true,preview:true});}
     if(path==='/api/client/'+id+'/activity'&&method==='POST')return response({ok:true,preview:true});
     if(method!=='GET'&&method!=='HEAD')return response({error:'Demo only. Nothing was sent or saved to the real site.'},403);
     if(path==='/api/listings')return response({value:listings});
     if(path==='/api/search'){
       const q=url.searchParams,city=String(q.get('city')||'').toLowerCase().split(',').map(v=>v.trim()).filter(Boolean),beds=Number(q.get('beds'))||0,min=Number(q.get('min'))||0,max=Number(q.get('max'))||Infinity,subtypes=String(q.get('subtype')||'').split(',').filter(Boolean),ptype=q.get('ptype')||'';
       const found=listings.filter(l=>(!city.length||city.some(c=>(l.City+' '+l.UnparsedAddress).toLowerCase().includes(c)))&&l.BedroomsTotal>=beds&&l.ListPrice>=min&&l.ListPrice<=max&&(!subtypes.length||subtypes.includes(l.PropertySubType))&&(!ptype||ptype==='houses'&&/detached|single family/i.test(l.PropertySubType)||ptype==='attached'&&/attached|condo|town/i.test(l.PropertySubType)));
       const skip=Number(q.get('skip'))||0,top=Number(q.get('top'))||12;return response({value:found.slice(skip,skip+top),total:found.length});
     }
     if(path.startsWith('/api/listing/'))return response({value:listings.filter(l=>l.ListingKey===decodeURIComponent(path.split('/').pop()))});
     if(path==='/api/property-types')return response({menu:[{label:'Detached homes',values:['Residential Detached']},{label:'Condos & townhouses',values:['Residential Attached']}],statuses:[{key:'Active',label:'For sale',value:'Active'}],statusDefault:['Active']});
     if(path.startsWith('/api/kv/'))return response({value:null,missing:true});
     if(path==='/api/health')return response({ok:true,preview:true});
     // Unknown reads never contact production. The rest of the original page
     // gracefully falls back to its static text or empty collections.
     return response({error:'Preview data not available'},404);
   };
   try{Object.defineProperty(navigator,'sendBeacon',{value:()=>false});}catch{}
   try{Object.defineProperty(window,'open',{value:()=>null});}catch{}
   document.addEventListener('submit',e=>{e.preventDefault();e.stopImmediatePropagation();try{window.showToast?.('Preview only: no message or signup was sent.');}catch{}},true);
   document.addEventListener('click',e=>{
     const a=e.target.closest?.('a');
     if(a){
       const href=a.getAttribute('href')||'';
       if(a.classList.contains('u-agent')||(!href.startsWith('#')&&href)){
         e.preventDefault();e.stopImmediatePropagation();try{window.showToast?.('Preview only: external actions are disabled.');}catch{}
       }
     }
     const b=e.target.closest?.('button');
     const action=e.target.closest?.('[onclick]')?.getAttribute('onclick')||'',shareAction=e.target.closest?.('#share-pop button[data-do]')?.getAttribute('data-do');
     if((readOnly&&/\b(toggleFavorite|saveCurrentSearch|removeSavedSearch|slKeepFavorites)\s*\(/.test(action))||(shareAction&&shareAction!=='qr')){
       e.preventDefault();e.stopImmediatePropagation();try{window.showToast?.('Private preview only. Account and external actions are disabled.');}catch{}return;
     }
     // Logging out would unnecessarily leave the demo; the outer Close button
     // returns the broker to the unchanged CRM. Map and share need external services.
     if(b&&(b.id==='map-toggle'||b.classList.contains('out')||/^\s*log out\s*$/i.test(b.textContent||''))){
       e.preventDefault();e.stopImmediatePropagation();try{window.showToast?.('Preview only. Close preview to return to the CRM.');}catch{}
     }
   },true);
   window.addEventListener('message',e=>{if(e.source!==parent)return;if(e.data==='bc-preview-account'){try{window.openMyAccount?.();}catch{}}else if(e.data==='bc-preview-listings')document.getElementById('listings')?.scrollIntoView({block:'start'});});
   document.addEventListener('DOMContentLoaded',()=>{
     const bar=document.createElement('div');bar.className='bc-client-preview-label';bar.textContent=readOnly?'CLIENT SNAPSHOT · READ ONLY · NO CLIENT ACTIVITY':'DEMO CLIENT · PRIVATE PREVIEW · CHANGES STAY HERE';bar.setAttribute('role','status');document.body.append(bar);
     // Never display the staff app from the sandbox, even if an old nav handler runs.
     const staff=document.getElementById('view-crm');if(staff)staff.hidden=true;
     if(readOnly)for(const name of ['toggleFavorite','saveCurrentSearch','removeSavedSearch','slKeepFavorites']){if(typeof window[name]==='function')window[name]=()=>{try{window.showToast?.('Read-only client snapshot. Nothing was changed.');}catch{}};}
   });
 }
 function makePreviewDocument(shell,origin,listings,account=null){
   const u=new URL(origin);if(!/^https?:$/.test(u.protocol)||u.username||u.password)throw Error('Invalid preview origin');
   if(!/<head(?:\s[^>]*)?>/i.test(shell)||!shell.includes('id="client-bar"')||!shell.includes('id="my-account-overlay"'))throw Error('Client page unavailable');
   const hosts=new Set([u.origin]);for(const l of listings)for(const m of l.Media||[]){try{const p=new URL(m);if(p.protocol==='https:'&&!p.username&&!p.password)hosts.add(p.origin);}catch{}}
   hosts.add('https://api.qrserver.com');
   const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: "+[...hosts].join(' ')+"; font-src data: "+u.origin+"; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; media-src "+u.origin+"; base-uri "+u.origin+";";
   const snapshot=account?{name:String(account.name||'Website client').slice(0,100),favorites:listings.filter(l=>l.publicKey&&account.favorites?.includes(l.publicKey)).map(l=>l.ListingKey),savedSearches:account.savedSearches||[]}:null;
   const safe=JSON.stringify({origin:u.origin,listings,account:snapshot}).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
   const boot='('+previewBootstrap.toString()+')('+safe+');';
   const injection='<meta http-equiv="Content-Security-Policy" content="'+csp+'"><meta name="referrer" content="no-referrer"><base href="'+u.origin+'/"><style>.bc-client-preview-label{position:fixed;z-index:2147483600;bottom:8px;left:50%;transform:translateX(-50%);font:700 10px/1.3 system-ui;letter-spacing:.08em;background:#12374a;color:white;border-radius:5px;padding:8px 12px;white-space:nowrap;pointer-events:none}#view-crm{display:none!important}</style><scr'+'ipt>'+boot+'</scr'+'ipt>';
   return shell.replace(/<head(?:\s[^>]*)?>/i,m=>m+injection);
 }
 // Read activity in the broker overlay, never in the opaque iframe. Use only
 // the existing broker-scoped DTO, omitting raw identifiers and private rows.
 function previewBrowsingSummary(d){
   if(!d?.ok||!d.linked)return {message:'Viewed-home history is unavailable for this linked account.',rows:[]};
   const count=Math.min(20,Math.max(0,Math.floor(Number(d.recentViewCount)||0)));
   const summary=count+' distinct homes viewed in the last 14 days (up to 20).';
   if(d.shared!==true)return {message:summary+' Individual home history is not enabled for this account; earlier private views cannot be recovered.',rows:[]};
   const rows=(Array.isArray(d.views)?d.views:[]).slice(0,20).map(v=>{
     const l=d.listings&&Object.hasOwn(d.listings,String(v?.key||''))?d.listings[v.key]:null;
     const address=typeof l?.address==='string'&&l.address.trim()?l.address.slice(0,200):'Listing details unavailable';
     const price=Number(l?.currentPrice)>0?' · $'+Number(l.currentPrice).toLocaleString('en-US'):'';
     const at=typeof v?.at==='number'&&Number.isFinite(v.at)&&v.at>0?' · '+new Date(v.at).toLocaleString('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'';
     return address+price+at;
   });
   return {message:summary+' '+rows.length+' recently shared home'+(rows.length===1?'':'s')+'. Older or previously private views are unavailable.',rows};
 }
 function renderBrowsingSummary(host,d){
   const info=previewBrowsingSummary(d);host.replaceChildren();
   const title=document.createElement('summary');title.textContent='Recently viewed homes · '+info.rows.length+' shared';host.append(title);
   const p=document.createElement('p');p.style.margin='6px 0';p.textContent=info.message;host.append(p);
   if(info.rows.length){const ul=document.createElement('ul');ul.style.cssText='margin:4px 0;padding-left:20px;max-height:125px;overflow:auto';for(const row of info.rows){const li=document.createElement('li');li.textContent=row;ul.append(li);}host.append(ul);}
 }
 let opened=null,seq=0;
 async function openClientPreview(){
   if(typeof isOwner!=='function'||!isOwner()||typeof brokerIdentity!=='undefined'&&brokerIdentity)return;
   if(opened)return;
   const nonce=++seq, overlay=document.createElement('div');
   overlay.id='bc-client-preview';overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-label','View as Client');
   overlay.style.cssText='position:fixed;inset:0;z-index:2147483000;background:#e8edf0;display:flex;flex-direction:column;color:#173d48;font-family:system-ui';
   overlay.innerHTML='<div style="background:#12374a;color:white;padding:12px 16px;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:170px;"><strong style="font-size:18px">View as Client</strong><div style="font-size:12px">Select a linked website account or use the demo. No live account changes or contacts.</div></div><label style="display:flex;flex-direction:column;font-size:12px">View account<select id="bc-preview-client" aria-label="Choose client account" style="padding:8px;max-width:200px"><option value="">Demo Client</option></select></label><button type="button" id="bc-preview-desktop" style="padding:10px;border-radius:6px;background:white;color:#173d48">Desktop</button><button type="button" id="bc-preview-mobile" style="padding:10px;border-radius:6px;background:white;color:#173d48">Phone</button><button type="button" id="bc-preview-close" style="padding:10px;border-radius:6px;background:#e6c381;color:#173d48;font-weight:700">← Back to CRM</button><button type="button" id="bc-preview-account" style="padding:10px;border-radius:6px;background:white;color:#173d48">My Account</button><button type="button" id="bc-preview-listings" style="padding:10px;border-radius:6px;background:white;color:#173d48">Browse listings</button></div><div id="bc-preview-status" role="status" style="padding:10px;text-align:center">Opening the client website…</div><details id="bc-preview-browsing" hidden style="margin:0 8px 8px;padding:8px 12px;background:white;border:1px solid #a6b5be;border-radius:8px;font-size:13px;max-height:165px;overflow:auto"></details><div style="flex:1;min-height:0;display:flex;justify-content:center;padding:0 8px 8px"><iframe id="bc-preview-frame" title="Private client website preview" sandbox="allow-scripts" style="display:block;flex:none;width:100%;max-width:100%;height:100%;border:1px solid #a6b5be;background:white;border-radius:8px"></iframe></div>';
   const previous=document.activeElement, oldOverflow=document.body.style.overflow;document.body.style.overflow='hidden';document.body.append(overlay);opened={overlay,previous,oldOverflow};
   const frame=overlay.querySelector('iframe'),status=overlay.querySelector('#bc-preview-status'),browsing=overlay.querySelector('#bc-preview-browsing');
   overlay.querySelector('#bc-preview-desktop').onclick=()=>{frame.style.width='100%';};
   overlay.querySelector('#bc-preview-mobile').onclick=()=>{frame.style.width='390px';};
   overlay.querySelector('#bc-preview-close').onclick=closeClientPreview;
   overlay.querySelector('#bc-preview-account').onclick=()=>{frame.contentWindow?.postMessage('bc-preview-account','*');};
   overlay.querySelector('#bc-preview-listings').onclick=()=>{frame.contentWindow?.postMessage('bc-preview-listings','*');};
   overlay.querySelector('#bc-preview-close').focus();
   try{
     const r=await fetch('/?client-preview-shell=1',{credentials:'omit',cache:'no-store'});if(!r.ok)throw Error('Client page could not load');
     const shell=await r.text();if(!opened||seq!==nonce)return;
     const picker=overlay.querySelector('#bc-preview-client'),raw=typeof ALL_LISTINGS!=='undefined'?ALL_LISTINGS:[];
     let viewSeq=0;
     const show=async id=>{
       const view=++viewSeq;frame.srcdoc='';browsing.hidden=true;browsing.replaceChildren();status.textContent='Opening private preview…';
       try{
         let selected=null,rows;
         if(id){
           const r=await fetch('/api/crm/client-preview/'+encodeURIComponent(id),{cache:'no-store'}),d=await r.json();
           if(!r.ok||!d.ok||!d.account)throw Error(d.error||'Could not load account');
           selected=d.account;rows=publicPreviewListings([...(d.listings||[]),...raw],112,false);
         }else rows=publicPreviewListings(raw);
         if(!opened||seq!==nonce||view!==viewSeq)return;
         frame.srcdoc=makePreviewDocument(shell,location.origin,rows,selected);
         const count=selected?new Set(rows.filter(l=>selected.favorites.includes(l.publicKey)).map(l=>l.publicKey)).size:0;
         status.textContent=selected?'Read-only account snapshot • '+count+' of '+selected.favorites.length+' saved homes available in current public inventory • '+selected.savedSearches.length+' saved searches. No client activity recorded.':'Demo account • scroll, search, save demo favorites or open My Account.';
         if(selected){
           browsing.hidden=false;browsing.open=true;
           const loading=document.createElement('summary');loading.textContent='Recently viewed homes · loading';browsing.append(loading);
           let activity=null;try{const r=await fetch('/api/crm/lead/'+encodeURIComponent(id)+'/browsing',{cache:'no-store'});if(r.ok)activity=await r.json();}catch{}
           if(opened&&seq===nonce&&view===viewSeq)renderBrowsingSummary(browsing,activity);
         }
       }catch(e){if(opened&&seq===nonce&&view===viewSeq)status.textContent='Could not open that account. Select Demo Client or try again.';}
     };
     picker.onchange=()=>show(picker.value);
     await show('');
     try{
       const r=await fetch('/api/crm/client-preview',{cache:'no-store'}),d=await r.json();
       if(!opened||seq!==nonce)return;
       if(!r.ok||!d.ok)throw Error('Choices unavailable');
       for(const c of d.choices||[]){const opt=document.createElement('option');opt.value=c.id;opt.textContent=c.name;picker.append(opt);}
       if(!(d.choices||[]).length)status.textContent+=' No linked website accounts found.';
     }catch(e){if(opened&&seq===nonce)status.textContent+=' Account choices unavailable; demo remains available.';}
   }catch(e){if(opened&&seq===nonce)status.textContent='Could not load the client preview. Close and try again.';}
 }
 function closeClientPreview(){
   if(!opened)return;const {overlay,previous,oldOverflow}=opened;opened=null;++seq;overlay.remove();document.body.style.overflow=oldOverflow;previous?.focus?.();
 }
 if(typeof document!=='undefined')document.addEventListener('keydown',e=>{if(e.key==='Escape'&&opened)closeClientPreview();});
 if(typeof module!=='undefined'&&module.exports)module.exports={publicPreviewListings,makePreviewDocument,previewBootstrap,previewBrowsingSummary};
 else{root.openClientPreview=openClientPreview;root.closeClientPreview=closeClientPreview;}
})(typeof window!=='undefined'?window:globalThis);
