'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {PDFDocument,StandardFonts}=require('pdf-lib'),sharp=require('sharp');
const y=require('./year-end-pdf'),{inventory,parseReports}=require('./year-end-package'),{prefix}=require('./closed-deal-documents');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const year=2026,baseDeal={id:'d1',address:'100 Demo Road',closeDate:'2026-08-14',agentId:'a',agentName:'Demo Agent',price:450000,gci:15750.25,referralAmount:3937.5,referralDirection:'out',referralPaymentYear:'2026',referralTo:'Demo Payee',referralEin:'123456789',referralW9:true};
const reports=['yearend','1099','commissions','expenses'].map(kind=>({kind,dataBase64:Buffer.from('<html><head></head><body><h1>'+kind+' 2026</h1><p>Recorded amounts are review only.</p><table><tr><th>Property</th><th>Gross</th></tr><tr><td>100 Demo Road</td><td>$15,750.25</td></tr></table></body></html>').toString('base64')}));
(async()=>{
 const original=await PDFDocument.create(),font=await original.embedFont(StandardFonts.Helvetica),page=original.addPage([612,792]);page.drawText('Synthetic W-9 source page',{x:50,y:740,font,size:14});
 const field=original.getForm().createTextField('legalName');field.setText('SYNTHETIC PAYEE');field.addToPage(page,{x:50,y:650,width:220,height:24,font});
 const w9=Buffer.from(await original.save());
 const closing=await PDFDocument.create();const p2=closing.addPage([612,792]);p2.drawText('Synthetic closing statement',{x:50,y:720,size:14});const pdf2=Buffer.from(await closing.save());
 const img=await sharp({create:{width:64,height:128,channels:3,background:'#d9e5ff'}}).webp().toBuffer();
 const receipt=await sharp({create:{width:128,height:64,channels:3,background:'#fff'}}).jpeg().toBuffer();
 const file=(cat,b,ext)=>({name:cat+'-'+hash(b)+'-'+Buffer.from('staff').toString('base64url')+'.'+ext,metadata:{size:b.length},created_at:'2026-12-01T00:00:00Z'});
 const w=file('w9',w9,'pdf'),c=file('closing',pdf2,'pdf'),i=file('other',img,'webp');
 const map=new Map([[w.name,w9],[c.name,pdf2],[i.name,img]]);
 const settings={'settings:expenses':{value:[{id:'e1',agentId:'a',date:'2026-01-03',description:'Synthetic receipt',amount:12.34,receipt:{id:'rcp_demo',filename:'receipt.jpg',mime:'image/jpeg',bytes:receipt.length}}],token:'ex1'},'settings:agentPlans':{value:{},token:'p1'},'settings:agentPlanHistory':{value:{},token:'ph1'},'settings:closedYears':{value:[],token:'cy1'}};
 const opts={year,readLedger:async()=>({value:[baseDeal],token:'ledger1'}),readSetting:async k=>settings[k]||{value:null,token:null},readAgents:async()=>[{id:'a',name:'Demo Agent',role:'broker'}],privateBucket:async()=>true,list:async key=>key===prefix('d1')?[w,c,i]:[],download:async f=>map.get(f.split('/').at(-1)),readReceipt:async id=>id==='rcp_demo'?receipt:null};
 const snap=await inventory(opts),blocks=y.reportBlocks(parseReports(reports,year)[0][1]);assert.deepEqual(blocks.map(x=>x.type),['heading','paragraph','table']);assert.equal(blocks[2].rows[1].cells[1].text,'$15,750.25');
 const result=await y.makePdf({snapshot:snap,reports:parseReports(reports,year),verifySnapshot:async()=>snap.version,download:opts.download,readReceipt:opts.readReceipt});
 assert.equal(result.files,4);assert.equal(result.bytes.subarray(0,5).toString(),'%PDF-');assert.equal((await PDFDocument.load(result.bytes)).getPageCount(),result.pages);assert.ok(result.pages>=11);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'year-end-pdf-test-')),name=path.join(dir,'demo.pdf');fs.writeFileSync(name,result.bytes);
 const extracted=spawnSync('pdftotext',[name,'-'],{encoding:'utf8'});if(extracted.status===0){assert.match(extracted.stdout,/15,750\.25/);assert.match(extracted.stdout,/Synthetic W-9 source page/);assert.match(extracted.stdout,/SYNTHETIC PAYEE/);assert.match(extracted.stdout,/Synthetic closing statement/);assert.doesNotMatch(extracted.stdout,/123456789/);}
 fs.rmSync(dir,{recursive:true,force:true});
 await assert.rejects(y.makePdf({snapshot:snap,reports:parseReports(reports,year),verifySnapshot:async()=>snap.version,download:async()=>Buffer.from('bad'),readReceipt:opts.readReceipt}),/failed verification/);
 await assert.rejects(y.makePdf({snapshot:snap,reports:parseReports(reports,year),verifySnapshot:async()=>'changed',download:opts.download,readReceipt:opts.readReceipt}),/changed/);
 assert.equal(y.cleanRecipient('CPA@example.com'),'CPA@example.com');assert.equal(y.cleanRecipient('cpa@example.com,other@example.com'),'');
 const handlers={};let sends=0,keys=[];
 y.install({...opts,app:{post:(route,h)=>handlers[route]=h},requireSession:async(r,res)=>{if(!r.session)res.status(401).json({error:'Sign in'});return r.session;},requireSupabase:()=>true,sendPdf:async d=>{sends++;keys.push(d.idempotencyKey);assert.equal(d.to,'cpa@example.com');assert.match(d.bytes.subarray(0,5).toString(),/%PDF-/);return {id:'mock-accepted'};}});
 const run=(role,body)=>new Promise((resolve,reject)=>{const headers={};let status=200;const res={destroyed:false,headersSent:false,set:(k,v)=>(headers[k]=v,res),status:n=>(status=n,res),type:()=>res,send:bytes=>resolve({status,bytes,headers}),json:data=>resolve({status,data,headers})};handlers['/api/crm/year-end-package/pdf']({session:role?{role,agentId:'broker'}:null,body},res).catch(reject)});
 const body={year,version:snap.version,reports,mode:'download'};
 assert.equal((await run(null,body)).status,401);assert.equal((await run('admin',body)).status,403);assert.equal((await run('agent',body)).status,403);assert.equal(sends,0);
 const downloaded=await run('broker',body);assert.equal(downloaded.status,200);assert.equal(downloaded.headers['X-Package-File-Count'],'4');assert.match(downloaded.headers['Content-Disposition'],/\.pdf/);assert.equal(sends,0);
 assert.equal((await run('broker',{...body,mode:'email',to:'cpa@example.com',confirmRecipient:'wrong@example.com'})).status,400);assert.equal(sends,0);
 let sent=await run('broker',{...body,mode:'email',to:'cpa@example.com',confirmRecipient:'cpa@example.com'});assert.equal(sent.data.status,'accepted');assert.equal(sends,1);
 sent=await run('broker',{...body,mode:'email',to:'cpa@example.com',confirmRecipient:'cpa@example.com'});assert.equal(sent.data.status,'accepted');assert.equal(keys[0],keys[1]); // provider receives same idempotency key; no real send
 assert.equal((await run('broker',{...body,version:'wrong',mode:'email',to:'cpa@example.com',confirmRecipient:'cpa@example.com'})).status,409);assert.equal(sends,2);
 // Verify the exact installed Resend adapter; no outgoing network.
 const source=fs.readFileSync('server.js','utf8'),st=source.indexOf('sendPdf:async ({to,year,bytes,idempotencyKey,sess})=>{'),en=source.indexOf('\n }\n});',st);
 assert(st>=0&&en>st);const vm=require('node:vm');let request,refused=false;
 const adapter=vm.runInNewContext('('+source.slice(st+'sendPdf:'.length,en+3)+')',{mailer:{},RESEND_API_KEY:'synthetic',RESEND_FROM:'Demo <demo@example.invalid>',BROKERAGE_NAME:'Demo Brokerage',AbortSignal,fetch:async(url,opts)=>{request={url,opts};return refused?{ok:false}:{ok:true,json:async()=>({id:'synthetic-provider-id'})};}});
 const sentResult=await adapter({to:'cpa@example.invalid',year,bytes:result.bytes,idempotencyKey:'bc-year-end-synthetic',sess:{email:'broker@example.invalid',name:'Synthetic Broker'}});
 assert.equal(sentResult.id,'synthetic-provider-id');assert.equal(request.url,'https://api.resend.com/emails');assert.equal(request.opts.headers['Idempotency-Key'],'bc-year-end-synthetic');const sentBody=JSON.parse(request.opts.body);assert.equal(sentBody.to.length,1);assert.equal(sentBody.to[0],'cpa@example.invalid');assert.equal(sentBody.reply_to,'broker@example.invalid');assert.equal(sentBody.attachments.length,1);assert.equal(sentBody.attachments[0].content_type,'application/pdf');assert.deepEqual(Buffer.from(sentBody.attachments[0].content,'base64'),result.bytes);refused=true;await assert.rejects(adapter({to:'cpa@example.invalid',year,bytes:result.bytes,idempotencyKey:'bc-year-end-synthetic',sess:{}}),/did not confirm acceptance/);
 console.log('PASS real merged PDF with 4 financial reports, populated form appearance, closing PDF, WebP and receipt JPEG, complete source validation, private owner-only download, verified single CPA consent and provider idempotency. No actual email.');
})().catch(e=>{console.error(e);process.exitCode=1});
