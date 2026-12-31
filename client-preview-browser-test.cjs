'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),{spawn}=require('node:child_process');
const {makePreviewDocument,publicPreviewListings}=require('./public/client-preview');
const chrome=process.env.CHROME_BIN||'google-chrome';
(async()=>{
 const shell=fs.readFileSync('public/index.html','utf8'),calls=[];
 let hostHtml='';
 const server=http.createServer((req,res)=>{
   calls.push({method:req.method,path:req.url});
   if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html'});return res.end(hostHtml);}
   res.writeHead(404);res.end();
 });
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-client-preview-ci-'));
 try{
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const inspector='('+function(){
   let attempts=0,phase=0;
   const timer=setInterval(()=>{
     try{
       if(++attempts>200)throw Error('Timed out waiting for client UI');
       if(phase===0){
         if(!document.querySelector('#client-bar.show'))return;
         if(!document.getElementById('cb-who').textContent.includes('Demo Client')||window.AUTH_TOKEN)throw Error('Demo account or isolation failed');
         document.getElementById('client-login-link').click();phase=1;
       }else if(phase===1){
         if(!document.querySelector('#my-account-overlay.active'))return;
         if(!document.getElementById('my-account-name').textContent.includes('Demo')||!document.getElementById('my-saved-searches').textContent.includes('Gulf Shores'))throw Error('Actual client account view did not load');
         document.querySelector('#my-account-overlay .modal-close').click();
         document.getElementById('cb-srch').click();phase=2;
       }else if(phase===2){
         if(!document.querySelector('#saved-list.show'))return;
         if(!document.getElementById('saved-list').textContent.includes('Gulf Shores'))throw Error('Saved search view missing');
         clearInterval(timer);parent.postMessage({kind:'bc-preview-ci',ok:true},'*');
       }
     }catch(e){clearInterval(timer);parent.postMessage({kind:'bc-preview-ci',ok:false,detail:e.message},'*');}
   },40);
  }.toString()+')();';
  // Inject only for the synthetic browser test; production preview has no
  // inspector, no access to parent, and no messaging of client information.
  const doc=makePreviewDocument(shell,origin,publicPreviewListings([])).replace(/<\/body>\s*<\/html>\s*$/i,'<script>'+inspector+'</script></body></html>');
  const payload=JSON.stringify(doc).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
  hostHtml='<!doctype html><meta charset="utf-8"><pre id="result" data-status="pending">Pending</pre><iframe sandbox="allow-scripts" style="width:390px;height:844px"></iframe><script>const f=document.querySelector("iframe");window.addEventListener("message",e=>{if(e.source!==f.contentWindow||e.data?.kind!=="bc-preview-ci")return;const r=document.getElementById("result");r.dataset.status=e.data.ok?"passed":"failed";r.textContent=e.data.ok?"Actual client layout verified":e.data.detail;});f.srcdoc='+payload+';</script>';
  const args=['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking','--no-first-run','--no-default-browser-check','--window-size=390,844','--virtual-time-budget=16000','--user-data-dir='+dir,'--dump-dom',origin+'/'];
  const result=await new Promise((resolve,reject)=>{
   const proc=spawn(chrome,args,{stdio:['ignore','pipe','pipe']});let out='',err='';
   const timeout=setTimeout(()=>{proc.kill('SIGKILL');reject(Error('Chrome preview smoke timed out'));},45000);
   proc.stdout.on('data',b=>out+=b);proc.stderr.on('data',b=>err+=b);
   proc.on('error',e=>{clearTimeout(timeout);reject(e);});
   proc.on('close',code=>{clearTimeout(timeout);resolve({code,out,err});});
  });
  assert.equal(result.code,0,'Chrome failed: '+result.err.slice(-800));
  const status=result.out.match(/<pre id="result" data-status="([^"]+)">([^<]*)<\/pre>/);
  assert.equal(status?.[1],'passed','Actual client iframe not ready: '+(status?.[2]||'no result'));
  assert.equal(calls.filter(x=>x.method!=='GET'||x.path.startsWith('/api/')).length,0,'Opaque preview touched the local mock API');
  console.log('PASS actual mobile-sized public client page inside isolated iframe, logged-in demo, account modal, saved searches, no real API calls.');
 }finally{server.close();fs.rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
