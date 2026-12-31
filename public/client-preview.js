/* Broker-only, isolated preview of the actual public client application.
   No credentials, real client records, network writes or shared storage enter it. */
(function(root){
 'use strict';
 const DEMO_ID='bc-preview-client';
 function publicPreviewListings(rows){
   const active=(rows||[]).filter(x=>x&&x.StandardStatus==='Active'&&typeof x.UnparsedAddress==='string').slice(0,12);
   const clean=x=>String(x??'').replace(/[<>"']/g,'').slice(0,1000);
   const safePhoto=u=>{try{const p=new URL(u);return p.protocol==='https:'&&!p.username&&!p.password?p.href:'';}catch{return '';}};
   if(!active.length)return [
    {ListingKey:'preview-demo-1',ListingId:'PREVIEW-1',StandardStatus:'Active',ListPrice:349000,City:'Gulf Shores',UnparsedAddress:'Example coastal cottage (demo)',BedroomsTotal:3,BathroomsTotalInteger:2,LivingArea:1540,PropertySubType:'Residential Detached',PropertyType:'Residential'},
    {ListingKey:'preview-demo-2',ListingId:'PREVIEW-2',StandardStatus:'Active',ListPrice:429000,City:'Orange Beach',UnparsedAddress:'Example beach condo (demo)',BedroomsTotal:2,BathroomsTotalInteger:2,LivingArea:1100,PropertySubType:'Residential Attached',PropertyType:'Residential'},
    {ListingKey:'preview-demo-3',ListingId:'PREVIEW-3',StandardStatus:'Active',ListPrice:289000,City:'Foley',UnparsedAddress:'Example new home (demo)',BedroomsTotal:3,BathroomsTotalInteger:2,LivingArea:1550,PropertySubType:'Residential Detached',PropertyType:'Residential'}
   ];
   return active.map((x,i)=>({ListingKey:'preview-'+i,ListingId:clean(x.ListingId),StandardStatus:'Active',ListPrice:Number(x.ListPrice)||0,City:clean(x.City),UnparsedAddress:clean(x.UnparsedAddress),BedroomsTotal:Number(x.BedroomsTotal)||0,BathroomsTotalInteger:Number(x.BathroomsTotalInteger)||0,LivingArea:Number(x.LivingArea)||0,PropertyType:clean(x.PropertyType),PropertySubType:clean(x.PropertySubType),ListOfficeName:clean(x.ListOfficeName),PublicRemarks:clean(x.PublicRemarks),Media:[x.photo,...(Array.isArray(x.photos)?x.photos:[])].map(safePhoto).filter(Boolean).slice(0,6)}));
 }
 // This entire function is serialized into the opaque sandbox. It receives only
 // demo state and the public listing projection. No real agent/client token.
 function previewBootstrap(payload){
   'use strict';
   const listings=payload.listings, origin=payload.origin, id='bc-preview-client';
   const sample={id,name:'Demo Client',favorites:listings.length?[listings[0].ListingKey]:[],savedSearches:[{city:'Gulf Shores',beds:'2',price:'500000',priceMin:'',label:'Gulf Shores · 2+ bd · under $500k'}]};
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
     if(path==='/api/client/'+id+'/favorites'&&method==='POST'){const v=parse(opts).favorites;if(Array.isArray(v))sample.favorites=v.filter(k=>listings.some(l=>l.ListingKey===k));return response({ok:true,favorites:sample.favorites,preview:true});}
     if(path==='/api/client/'+id+'/saved-searches'&&method==='POST'){const v=parse(opts).savedSearches;if(Array.isArray(v))sample.savedSearches=v.slice(0,20);return response({ok:true,preview:true});}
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
     // Logging out would unnecessarily leave the demo; the outer Close button
     // returns the broker to the unchanged CRM. Map and share need external services.
     if(b&&(b.id==='map-toggle'||b.classList.contains('out')||/^\s*log out\s*$/i.test(b.textContent||''))){
       e.preventDefault();e.stopImmediatePropagation();try{window.showToast?.('Preview only. Close preview to return to the CRM.');}catch{}
     }
   },true);
   window.addEventListener('message',e=>{if(e.source!==parent)return;if(e.data==='bc-preview-account'){try{window.openMyAccount?.();}catch{}}else if(e.data==='bc-preview-listings')document.getElementById('listings')?.scrollIntoView({block:'start'});});
   document.addEventListener('DOMContentLoaded',()=>{
     const bar=document.createElement('div');bar.className='bc-client-preview-label';bar.textContent='DEMO CLIENT · PRIVATE PREVIEW · CHANGES STAY HERE';bar.setAttribute('role','status');document.body.append(bar);
     // Never display the staff app from the sandbox, even if an old nav handler runs.
     const staff=document.getElementById('view-crm');if(staff)staff.hidden=true;
   });
 }
 function makePreviewDocument(shell,origin,listings){
   const u=new URL(origin);if(!/^https?:$/.test(u.protocol)||u.username||u.password)throw Error('Invalid preview origin');
   if(!/<head(?:\s[^>]*)?>/i.test(shell)||!shell.includes('id="client-bar"')||!shell.includes('id="my-account-overlay"'))throw Error('Client page unavailable');
   const hosts=new Set([u.origin]);for(const l of listings)for(const m of l.Media||[]){try{const p=new URL(m);if(p.protocol==='https:'&&!p.username&&!p.password)hosts.add(p.origin);}catch{}}
   const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: "+[...hosts].join(' ')+"; font-src data: "+u.origin+"; connect-src 'none'; form-action 'none'; frame-src 'none'; object-src 'none'; media-src "+u.origin+"; base-uri "+u.origin+";";
   const safe=JSON.stringify({origin:u.origin,listings}).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
   const boot='('+previewBootstrap.toString()+')('+safe+');';
   const injection='<meta http-equiv="Content-Security-Policy" content="'+csp+'"><base href="'+u.origin+'/"><style>.bc-client-preview-label{position:fixed;z-index:2147483600;bottom:8px;left:50%;transform:translateX(-50%);font:700 10px/1.3 system-ui;letter-spacing:.08em;background:#12374a;color:white;border-radius:5px;padding:8px 12px;white-space:nowrap;pointer-events:none}#view-crm{display:none!important}</style><scr'+'ipt>'+boot+'</scr'+'ipt>';
   return shell.replace(/<head(?:\s[^>]*)?>/i,m=>m+injection);
 }
 let opened=null,seq=0;
 async function openClientPreview(){
   if(typeof isOwner!=='function'||!isOwner()||typeof brokerIdentity!=='undefined'&&brokerIdentity)return;
   if(opened)return;
   const nonce=++seq, overlay=document.createElement('div');
   overlay.id='bc-client-preview';overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-label','View as Client');
   overlay.style.cssText='position:fixed;inset:0;z-index:2147483000;background:#e8edf0;display:flex;flex-direction:column;color:#173d48;font-family:system-ui';
   overlay.innerHTML='<div style="background:#12374a;color:white;padding:12px 16px;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:170px;"><strong style="font-size:18px">View as Client</strong><div style="font-size:12px">Real website layout, demo buyer only. No live account changes or contacts.</div></div><button type="button" id="bc-preview-desktop" style="padding:10px;border-radius:6px;background:white;color:#173d48">Desktop</button><button type="button" id="bc-preview-mobile" style="padding:10px;border-radius:6px;background:white;color:#173d48">Phone</button><button type="button" id="bc-preview-close" style="padding:10px;border-radius:6px;background:#e6c381;color:#173d48;font-weight:700">← Back to CRM</button><button type="button" id="bc-preview-account" style="padding:10px;border-radius:6px;background:white;color:#173d48">My Account</button><button type="button" id="bc-preview-listings" style="padding:10px;border-radius:6px;background:white;color:#173d48">Browse listings</button></div><div id="bc-preview-status" role="status" style="padding:10px;text-align:center">Opening the client website…</div><div style="flex:1;min-height:0;display:flex;justify-content:center;padding:0 8px 8px"><iframe id="bc-preview-frame" title="Client website preview — demo account" sandbox="allow-scripts" style="display:block;flex:none;width:100%;max-width:100%;height:100%;border:1px solid #a6b5be;background:white;border-radius:8px"></iframe></div>';
   const previous=document.activeElement, oldOverflow=document.body.style.overflow;document.body.style.overflow='hidden';document.body.append(overlay);opened={overlay,previous,oldOverflow};
   const frame=overlay.querySelector('iframe'),status=overlay.querySelector('#bc-preview-status');
   overlay.querySelector('#bc-preview-desktop').onclick=()=>{frame.style.width='100%';};
   overlay.querySelector('#bc-preview-mobile').onclick=()=>{frame.style.width='390px';};
   overlay.querySelector('#bc-preview-close').onclick=closeClientPreview;
   overlay.querySelector('#bc-preview-account').onclick=()=>{frame.contentWindow?.postMessage('bc-preview-account','*');};
   overlay.querySelector('#bc-preview-listings').onclick=()=>{frame.contentWindow?.postMessage('bc-preview-listings','*');};
   overlay.querySelector('#bc-preview-close').focus();
   try{
     const r=await fetch('/?client-preview-shell=1',{credentials:'omit',cache:'no-store'});if(!r.ok)throw Error('Client page could not load');
     const shell=await r.text();if(!opened||seq!==nonce)return;
     const rows=publicPreviewListings(typeof ALL_LISTINGS!=='undefined'?ALL_LISTINGS:[]);
     frame.addEventListener('load',()=>{if(opened&&seq===nonce)status.textContent='Demo account • scroll, search, save favorites, or open My Account';},{once:true});
     frame.srcdoc=makePreviewDocument(shell,location.origin,rows);
   }catch(e){if(opened&&seq===nonce)status.textContent='Could not load the client preview. Close and try again.';}
 }
 function closeClientPreview(){
   if(!opened)return;const {overlay,previous,oldOverflow}=opened;opened=null;++seq;overlay.remove();document.body.style.overflow=oldOverflow;previous?.focus?.();
 }
 if(typeof document!=='undefined')document.addEventListener('keydown',e=>{if(e.key==='Escape'&&opened)closeClientPreview();});
 if(typeof module!=='undefined'&&module.exports)module.exports={publicPreviewListings,makePreviewDocument,previewBootstrap};
 else{root.openClientPreview=openClientPreview;root.closeClientPreview=closeClientPreview;}
})(typeof window!=='undefined'?window:globalThis);
