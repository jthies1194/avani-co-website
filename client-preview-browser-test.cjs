'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{randomUUID}=require('node:crypto'),{spawn}=require('node:child_process');
const {makePreviewDocument,publicPreviewListings}=require('./public/client-preview');
const chrome=process.env.CHROME_BIN||'google-chrome',selected=process.argv.includes('--selected');
(async()=>{
 const shell=fs.readFileSync('public/index.html','utf8'),calls=[];
 let hostHtml='',child=null,notifyResult=null;
 const runToken=randomUUID();
 const server=http.createServer((req,res)=>{
   calls.push({method:req.method,path:req.url});
   if(req.url==='/'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/html'});return res.end(hostHtml);}
   if(req.url==='/__preview_test_result'&&req.method==='POST'){
    let body='';req.on('data',b=>{body+=b;if(body.length>4096)req.destroy();});
    req.on('end',()=>{let data;try{data=JSON.parse(body);}catch{}if(data?.token!==runToken){res.writeHead(403);return res.end();}res.writeHead(204);res.end();if(notifyResult)notifyResult(data);});return;
   }
   res.writeHead(404);res.end();
 });
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-client-preview-ci-'));
 try{
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const expected=selected?{name:'Exact Client',search:'Daphne',readOnly:true,qr:origin+'/listing/real-test-key'}:{name:'Demo Client',search:'Gulf Shores',readOnly:false};
  const inspector='('+function(expected){
   let attempts=0,phase=0;
   const timer=setInterval(()=>{
     try{
       if(++attempts>600)throw Error('Timed out waiting for client UI');
       if(phase===0){
         if(!document.querySelector('#client-bar.show'))return;
         if(!document.getElementById('cb-who').textContent.includes(expected.name)||window.AUTH_TOKEN)throw Error('Account or isolation failed');
         if(expected.readOnly){const qr=document.querySelector('.card-qr img');if(!qr)return;if(new URL(qr.src).searchParams.get('data')!==expected.qr)throw Error('QR does not link to actual public listing');}
         document.getElementById('client-login-link').click();phase=1;
       }else if(phase===1){
         if(!document.querySelector('#my-account-overlay.active'))return;
         if(!document.getElementById('my-account-name').textContent.includes(expected.name.split(' ')[0])||!document.getElementById('my-saved-searches').textContent.includes(expected.search))throw Error('Actual client account view did not load');
         if(expected.readOnly){if(!document.getElementById('my-favorites').textContent.includes('100 Synthetic Lane'))throw Error('Real client favorite missing');document.querySelector('#my-saved-searches button')?.click();if(!document.getElementById('my-saved-searches').textContent.includes(expected.search))throw Error('Read-only snapshot changed');}
         document.querySelector('#my-account-overlay .modal-close').click();
         document.getElementById('cb-srch').click();phase=2;
       }else if(phase===2){
         if(!document.querySelector('#saved-list.show'))return;
         if(!document.getElementById('saved-list').textContent.includes(expected.search))throw Error('Saved search view missing');
         clearInterval(timer);parent.postMessage({kind:'bc-preview-ci',ok:true},'*');
       }
     }catch(e){clearInterval(timer);parent.postMessage({kind:'bc-preview-ci',ok:false,detail:e.message},'*');}
   },40);
  }.toString()+')('+JSON.stringify(expected)+');';
  // Inject only for the synthetic browser test; production preview has no
  // inspector, no access to parent, and no messaging of client information.
  const rows=selected?publicPreviewListings([{ListingKey:'real-test-key',StandardStatus:'Active',City:'Daphne',UnparsedAddress:'100 Synthetic Lane',ListPrice:300000,BedroomsTotal:2,PropertyType:'Residential',PropertySubType:'Residential Detached'}]):publicPreviewListings([]);
  const account=selected?{name:'Exact Client',favorites:['real-test-key'],savedSearches:[{city:'Daphne',beds:'2',price:'350000',label:'Daphne · 2+ bd'}]}:null;
  const doc=makePreviewDocument(shell,origin,rows,account).replace(/<\/body>\s*<\/html>\s*$/i,'<script>'+inspector+'</script></body></html>');
  const payload=JSON.stringify(doc).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  hostHtml='<!doctype html><meta charset="utf-8"><pre id="result" data-status="pending">Pending</pre><iframe sandbox="allow-scripts" style="width:390px;height:844px"></iframe><script>const f=document.querySelector("iframe");window.addEventListener("message",e=>{if(e.source!==f.contentWindow||e.data?.kind!=="bc-preview-ci")return;const r=document.getElementById("result");r.dataset.status=e.data.ok?"passed":"failed";r.textContent=e.data.ok?"Actual client layout verified":e.data.detail;fetch("/__preview_test_result",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token:'+JSON.stringify(runToken)+',ok:e.data.ok,detail:e.data.detail||""})}).catch(()=>{});});f.srcdoc='+payload+';</script>';
  // A real-time callback from the synthetic parent waits for the actual child
  // DOM assertions. Chrome --dump-dom with virtual time can finish before an
  // opaque iframe's timers have started; do not weaken the browser assertions.
  const args=['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--host-resolver-rules=MAP api.qrserver.com 127.0.0.1','--disable-background-timer-throttling','--disable-renderer-backgrounding','--no-first-run','--no-default-browser-check','--window-size=390,844','--user-data-dir='+dir,origin+'/'];
  const result=await new Promise((resolve,reject)=>{
   child=spawn(chrome,args,{stdio:['ignore','ignore','pipe']});let err='',settled=false;
   const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(timeout);notifyResult=null;error?reject(error):resolve(value);};
   const timeout=setTimeout(()=>finish(Error('Chrome preview smoke timed out (no actual DOM result): '+err.slice(-800))),45000);
   notifyResult=value=>finish(null,value);
   child.stderr.on('data',b=>{err=(err+b).slice(-4000);});
   child.on('error',e=>finish(e));child.on('close',code=>finish(Error('Chrome closed before DOM proof: '+code+' '+err.slice(-800))));
  });
  assert.equal(result.ok,true,'Actual client iframe not ready: '+(result.detail||'no result'));
  assert.equal(calls.filter(x=>x.path.startsWith('/api/')||x.method!=='GET'&&!(x.path==='/__preview_test_result'&&x.method==='POST')).length,0,'Opaque preview touched the local mock API');
  assert.equal(calls.filter(x=>x.path==='/__preview_test_result'&&x.method==='POST').length,1,'Only the isolated test parent may report the browser result');
  console.log('PASS actual mobile-sized public client page inside isolated iframe, '+(selected?'selected read-only snapshot and QR':'logged-in demo')+', account modal, saved searches, no real API calls.');
 }finally{if(child&&child.exitCode===null){child.kill('SIGTERM');await new Promise(r=>{const t=setTimeout(()=>{child.kill('SIGKILL');r();},3000);child.once('close',()=>{clearTimeout(t);r();});});}server.closeAllConnections?.();server.close();try{fs.rmSync(dir,{recursive:true,force:true});}catch{}}
})().catch(e=>{console.error(e);process.exitCode=1});
