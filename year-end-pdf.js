'use strict';
/* One ordinary confidential PDF. Existing year-end report capture and verified
   private document inventory are reused; no storage write or public URL. */
const crypto=require('node:crypto');
const {inventory,parseReports,receiptTypeMatches}=require('./year-end-package'),{prefix}=require('./closed-deal-documents');
const MAX_SOURCE_BYTES=80*1024*1024,MAX_PDF_BYTES=96*1024*1024,MAX_EMAIL_BYTES=18*1024*1024,MAX_PAGES=2500;
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const CATEGORY={w9:'W-9',closing:'Closing statement',contract:'Contract',addenda:'Addenda',disclosure:'Disclosure',other:'Other document'};
const REPORT_NAMES={yearend:'Year-end financial summary', '1099':'1099 review worksheet',commissions:'Commission statement',expenses:'Expense report'};
function validYear(v){return /^\d{4}$/.test(String(v??''))&&Number(v)>=1900&&Number(v)<=new Date().getFullYear()?Number(v):null;}
function cleanRecipient(s){const v=String(s??'').trim();return v.length<=254&&/^[A-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(v)&&!/[\r\n,;]/.test(v)?v:'';}
function reportBlocks(bytes){
 const {parseDocument}=require('htmlparser2'),doc=parseDocument(bytes.toString('utf8'),{decodeEntities:true});
 const find=(node,name)=>node.name===name?node:(node.children||[]).map(x=>find(x,name)).find(Boolean);
 const body=find(doc,'body');if(!body)throw Error('Malformed report');
 const blocks=[],blkNames=new Set(['h1','h2','h3','h4','p','div','ul','ol','li','table','section','article','header','footer']);
 const val=(n)=>{
  if(n.type==='text')return n.data;
  if(n.name==='br')return '\n';
  if(['style','script','noscript'].includes(n.name))return '';
  return (n.children||[]).map(val).join('')+(['div','p','li'].includes(n.name)?'\n':'');
 };
 const compact=x=>String(x??'').replace(/\r/g,'').split('\n').map(line=>line.replace(/[ \t\f]+/g,' ').trim()).filter(Boolean).join('\n');
 const walk=n=>{
  const name=n.name;
  if(n.type==='text'){const t=compact(n.data);if(t)blocks.push({type:'paragraph',text:t});return;}
  if(['style','script','noscript','iframe','form'].includes(name))return;
  if(name==='table'){
   const rows=[];
   const visit=x=>{if(x.name==='tr'){
     const cells=(x.children||[]).filter(y=>y.name==='td'||y.name==='th').map(y=>({text:compact(val(y)),span:Math.min(12,Math.max(1,Number(y.attribs?.colspan)||1))}));
     if(cells.length)rows.push({header:(x.children||[]).some(y=>y.name==='th'),cells});
     return;}if(x.name==='table'&&x!==n)return;(x.children||[]).forEach(visit);};
   visit(n);if(rows.length)blocks.push({type:'table',rows});return;
  }
  if(/^h[1-6]$/.test(name||'')){const text=compact(val(n));if(text)blocks.push({type:'heading',text});return;}
  if(name==='li'){const text=compact(val(n));if(text)blocks.push({type:'paragraph',text:'- '+text});return;}
  if((n.children||[]).some(c=>blkNames.has(c.name))){(n.children||[]).forEach(walk);return;}
  const text=compact(val(n));if(text)blocks.push({type:'paragraph',text});
 };
 (body.children||[]).forEach(walk);
 if(!blocks.length)throw Error('Empty report');return blocks;
}
function printer(doc,font,bold,lib){
 const {PageSizes,rgb}=lib,blue=rgb(.07,.22,.31),gray=rgb(.3,.36,.4),gold=rgb(.8,.67,.34),pale=rgb(.945,.96,.968),line=rgb(.78,.85,.87);
 const margin=34,wide=[PageSizes.Letter[1],PageSizes.Letter[0]],width=wide[0]-2*margin;
 let page,y,label='';const owned=[];
 const safe=(value)=>Array.from(String(value??'').replace(/\r/g,'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').replace(/[\u2013\u2014]/g,'-').replace(/[\u2018\u2019]/g,"'").replace(/[\u201c\u201d]/g,'"').replace(/\u2192/g,'->')).map(c=>{if(c==='\n')return c;try{font.encodeText(c);return c;}catch{return '[U+'+c.codePointAt(0).toString(16).toUpperCase()+']';}}).join('');
 const wrap=(value, available, size, face=font)=>{
  const out=[];for(const part of safe(value).split('\n')){
   let cur='';for(const word of part.split(/\s+/).filter(Boolean)){
    const joined=cur?cur+' '+word:word;
    if(face.widthOfTextAtSize(joined,size)<=available){cur=joined;continue;}
    if(cur){out.push(cur);cur='';}
    for(const char of word){if(cur&&face.widthOfTextAtSize(cur+char,size)>available){out.push(cur);cur='';}cur+=char;}
   }out.push(cur);
  }return out.length?out:[''];
 };
 function draw(t,x,yy,size=10,face=font,color=blue,target=page){target.drawText(safe(t).replace(/\n/g,' '),{x,y:yy,size,font:face,color});}
 function fresh(next){if(next)label=next;page=doc.addPage(wide);owned.push(page);if(doc.getPageCount()>MAX_PAGES)throw Error('Package has too many pages for one PDF');y=wide[1]-margin;
  draw('AVANI & CO REAL ESTATE | SOUTHERN SANDS',margin,y,11,bold);y-=20;page.drawLine({start:{x:margin,y},end:{x:wide[0]-margin,y},thickness:1.4,color:gold});y-=20;draw(label,margin,y,11,bold,gray);y-=23;
 }
 function lineText(text,size=10,face=font,color=blue){
  for(const ln of wrap(text,width,size,face)){if(y<margin+16)fresh();draw(ln,margin,y,size,face,color);y-=size*1.34;}y-=5;
 }
 function table(rows){
  if(!rows.length)return;
  const n=Math.min(12,Math.max(...rows.map(r=>r.cells.reduce((a,c)=>a+c.span,0))));if(!n)return;
  const weights=Array(n).fill(1);if(n>=5)weights[0]=1.9;
  const total=weights.reduce((a,b)=>a+b,0),sizes=weights.map(x=>width*x/total),sz=n>7?8:9,lh=sz+3,pad=5;
  const header=rows.find(r=>r.header);
  function renderRow(row,repeat=false){
   let idx=0;
   const cells=row.cells.map(c=>{const i=idx,span=Math.max(0,Math.min(c.span,n-i));idx+=span;return {x:margin+sizes.slice(0,i).reduce((a,b)=>a+b,0),w:sizes.slice(i,i+span).reduce((a,b)=>a+b,0),text:c.text};}).filter(c=>c.w>0);
   const wrapped=cells.map(c=>({...c,lines:wrap(c.text,Math.max(c.w-2*pad,8),sz,row.header?bold:font)}));
   let used=0,lines=Math.max(1,...wrapped.map(c=>c.lines.length));
   while(used<lines){
    if(y<margin+lh+pad*2){fresh();if(header&&!row.header&&!repeat)renderRow(header,true);}
    const fit=Math.max(1,Math.floor((y-margin-pad*2)/lh)),take=Math.min(lines-used,fit),h=take*lh+pad*2;
    if(row.header)page.drawRectangle({x:margin,y:y-h,width,height:h,color:pale});
    for(const c of wrapped){
     c.lines.slice(used,used+take).forEach((ln,i)=>draw(ln,c.x+pad,y-pad-sz-i*lh,sz,row.header?bold:font));
    }
    page.drawLine({start:{x:margin,y:y-h},end:{x:margin+width,y:y-h},thickness:.35,color:line});y-=h;used+=take;
   }
  }
  rows.forEach(r=>renderRow(r));y-=12;
 }
 function report(name,blocks){fresh(name);for(const b of blocks){if(b.type==='heading'){y-=4;lineText(b.text,13,bold);}else if(b.type==='table')table(b.rows);else lineText(b.text,10,font);}}
 function divider(name,items){fresh(name);for(const t of items)lineText(t,12,font);}
 function footer(){for(const p of owned)draw('Confidential accounting review | page '+(doc.getPages().findIndex(x=>x.ref.toString()===p.ref.toString())+1),margin,14,8,font,gray,p);}
 return {fresh,report,divider,lineText,footer,safe,draw,wrap,blue,gray,gold};
}
function stripPageActions(page,doc,lib){
 const {PDFName,PDFArray,PDFDict}=lib;
 for(const k of ['AA','A','JS','OpenAction'])page.node.delete(PDFName.of(k));
 const annotations=page.node.lookupMaybe(PDFName.of('Annots'),PDFArray);
 if(!annotations)return;
 for(let i=0;i<annotations.size();i++){const a=doc.context.lookup(annotations.get(i));if(a instanceof PDFDict)for(const k of ['A','AA','JS','OpenAction','RichMediaContent'])a.delete(PDFName.of(k));}
}
async function addDocument(out,bytes,ext,lib){
 const {PDFDocument,PageSizes}=lib;
 if(ext==='pdf'){
  let source;try{
   source=await PDFDocument.load(bytes,{updateMetadata:false});
   const acro=source.catalog.lookupMaybe(lib.PDFName.of('AcroForm'),lib.PDFDict);
   if(acro?.has(lib.PDFName.of('XFA')))throw Error('XFA source requires a printable PDF copy');
   if(acro){const form=source.getForm();if(form.getFields().length)form.flatten({updateFieldAppearances:true});}
  }catch{throw Error('A source PDF is encrypted, damaged or cannot be safely flattened. Replace it with a readable PDF copy and retry.');}
  const n=source.getPageCount();if(n<1||out.getPageCount()+n>MAX_PAGES)throw Error('Source PDF page limit exceeded.');
  const pages=await out.copyPages(source,source.getPageIndices());for(const p of pages){out.addPage(p);stripPageActions(p,out,lib);}return n;
 }
 const sharp=require('sharp');let meta;
 try{meta=await sharp(bytes,{limitInputPixels:30000000,failOn:'error'}).metadata();}catch{throw Error('A retained image could not be decoded.');}
 const frames=Number(meta.pages)||1;if(frames<1||frames>100||out.getPageCount()+frames>MAX_PAGES)throw Error('Source image page limit exceeded.');
 for(let i=0;i<frames;i++){
  let image;
  if(frames===1&&(!meta.orientation||meta.orientation===1)&&ext==='jpg')image=await out.embedJpg(bytes);
  else if(frames===1&&(!meta.orientation||meta.orientation===1)&&ext==='png')image=await out.embedPng(bytes);
  else{const converted=await sharp(bytes,{page:i,limitInputPixels:30000000,failOn:'error'}).autoOrient().png().toBuffer();image=await out.embedPng(converted);}
  const w=image.width,h=image.height,landscape=w>h*1.2,size=landscape?[PageSizes.Letter[1],PageSizes.Letter[0]]:PageSizes.Letter,page=out.addPage(size);
  const scale=Math.min((size[0]-40)/w,(size[1]-40)/h),dw=w*scale,dh=h*scale;
  page.drawImage(image,{x:(size[0]-dw)/2,y:(size[1]-dh)/2,width:dw,height:dh});
 }
 return frames;
}
async function makePdf({snapshot,reports,download,readReceipt,verifySnapshot,alive=()=>true}){
 if(snapshot.payloadBytes>MAX_SOURCE_BYTES)throw Error('The complete package exceeds the safe one-PDF limit. Download the original documents individually; no files were omitted.');
 const lib=require('pdf-lib'),{PDFDocument,StandardFonts,PageSizes,rgb}=lib;
 const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica),bold=await doc.embedFont(StandardFonts.HelveticaBold);
 doc.setTitle('BamaCoast '+snapshot.year+' confidential year-end package');doc.setAuthor('Avani & Co Real Estate | Southern Sands');doc.setCreator('BamaCoast CRM');
 const cover=doc.addPage(PageSizes.Letter),p=printer(doc,font,bold,lib),index=[];
 const guard=()=>{if(!alive())throw Error('Package creation was canceled.');};
 for(const [name,bytes] of reports){guard();const key=name.split('/').at(-1).replace(/-\d{4}\.html$/,''),title=REPORT_NAMES[key]||key,start=doc.getPageCount()+1;p.report(title,reportBlocks(bytes));index.push([title,start,doc.getPageCount()]);}
 const startDocs=doc.getPageCount()+1;
 p.report('Transaction and receipt index',[
  {type:'paragraph',text:'Retained originals are appended after these review reports. Documents are organized by property; transactions with no files remain listed for follow-up. Compiled PDF copies are not the original electronically signed records.'},
  {type:'table',rows:[{header:true,cells:['Property / close','Scope','W-9 status','Documents'].map(text=>({text,span:1}))},...snapshot.docs.map(d=>({cells:[d.address+' | '+d.closed,d.scope,d.referralApplicable?(d.referralW9?'Recorded as confirmed':'Not confirmed'):'No referral',String(d.files.length)].map(text=>({text,span:1}))}))]},
  {type:'paragraph',text:'Expense receipts: '+snapshot.receipts.length+'. Unassigned closing dates: '+(snapshot.unassignedClosings||0)+'; unassigned expense dates: '+(snapshot.unassignedExpenses||0)+'. Review any missing dates or documents.'}
 ]);
 index.push(['Transaction and receipt index',startDocs,doc.getPageCount()]);
 let included=0;
 for(const d of snapshot.docs){
  if(!d.files.length)continue;guard();const start=doc.getPageCount()+1;
  p.divider(d.address||'Transaction documents',[d.closed+' | '+d.scope,String(d.files.length)+' retained document(s)',...d.files.map((f,i)=>(i+1)+'. '+(CATEGORY[f.category]||'Document')+' | '+f.archivePath.split('/').at(-1))]);
  for(const f of d.files){guard();const b=await download(prefix(d.dealId)+'/'+f.id);if(!Buffer.isBuffer(b)||b.length!==f.size||hash(b)!==f.checksum)throw Error('A retained transaction document failed verification. No incomplete PDF was produced.');await addDocument(doc,b,f.id.split('.').at(-1),lib);included++;}
  index.push([d.address||'Transaction documents',start,doc.getPageCount()]);
 }
 if(snapshot.receipts.length){const start=doc.getPageCount()+1;p.divider('Expense receipts',snapshot.receipts.map(r=>r.date+' | '+(r.description||'Receipt')));
  for(const r of snapshot.receipts){guard();const b=await readReceipt(r.id),ext=r.archivePath.split('.').at(-1);if(!Buffer.isBuffer(b)||b.length!==r.size||!receiptTypeMatches(b,ext))throw Error('A retained expense receipt failed verification. No incomplete PDF was produced.');p.divider('Expense receipt',[r.date+' | '+(r.description||'Receipt')]);await addDocument(doc,b,ext,lib);included++;}
  index.push(['Expense receipts',start,doc.getPageCount()]);
 }
 guard();if(included!==snapshot.docCount+snapshot.receipts.length||await verifySnapshot()!==snapshot.version)throw Error('Records or attachments changed while preparing the PDF. Rebuild for a complete copy.');
 p.footer();
 // A single ordinary portrait cover; the detailed property index is part of
 // the actual report pages. Page references cover sections, not external links.
 let y=735;const coverDraw=(t,size=12,face=font,color=p.blue)=>{for(const ln of p.wrap(t,510,size,face)){if(y<44)return;cover.drawText(p.safe(ln),{x:50,y,size,font:face,color});y-=size*1.35;}y-=5;};
 coverDraw('AVANI & CO REAL ESTATE | SOUTHERN SANDS',13,bold);y-=8;coverDraw(snapshot.year+' COMPLETE YEAR-END PACKAGE',24,bold);coverDraw('CONFIDENTIAL - FOR AUTHORIZED CPA / ATTORNEY REVIEW',10,bold,p.gray);
 coverDraw(snapshot.docs.length+' transaction'+(snapshot.docs.length===1?'':'s')+' | '+snapshot.docCount+' retained transaction file'+(snapshot.docCount===1?'':'s')+' | '+snapshot.receipts.length+' expense receipt'+(snapshot.receipts.length===1?'':'s'),12,bold);
 coverDraw('Financial review forms automatically populated from recorded CRM facts. Actual payment years, recipient details and tax treatment must be reconciled before filing. Source documents follow the reports; original electronically signed files remain in the CRM. Keep this PDF secure.',11);
 y-=7;coverDraw('Contents',15,bold);
 const primary=index.slice(0,5);for(const [name,a,b] of primary)coverDraw(name+' - page '+a+(b!==a?' to '+b:''),11);
 if(index.length>5)coverDraw('Retained transaction documents and receipts - starts on page '+index[5][1],11);
 cover.drawText('Prepared for accounting review only | '+doc.getPageCount()+' pages',{x:50,y:29,size:9,font,color:p.gray});
 guard();const bytes=Buffer.from(await doc.save({useObjectStreams:true,addDefaultPage:false}));
 if(bytes.length>MAX_PDF_BYTES)throw Error('This package is too large for one safe PDF. Download original records individually.');
 return {bytes,pages:doc.getPageCount(),files:included,sha256:hash(bytes)};
}
function install({app,requireSession,requireSupabase,readLedger,readSetting,readAgents,privateBucket,list,download,readReceipt,sendPdf}){
 const opts={readLedger,readSetting,readAgents,privateBucket,list};let busy=false;
 app.post('/api/crm/year-end-package/pdf',async(req,res)=>{
  res.set('Cache-Control','private, no-store, max-age=0');res.set('X-Content-Type-Options','nosniff');res.set('X-Robots-Tag','noindex,nofollow');
  let acquired=false,sending=false;
  try{
   const sess=await requireSession(req,res);if(!sess)return;
   if(sess.role!=='broker')return res.status(403).json({error:'Only the broker may access the confidential year-end PDF.'});
   if(!requireSupabase(res))return;
   const year=validYear(req.body?.year),mode=req.body?.mode;
   if(!year||!['download','email'].includes(mode))return res.status(400).json({error:'Select the year and Download PDF or Email to CPA.'});
   const to=mode==='email'?cleanRecipient(req.body?.to):'';
   if(mode==='email'&&(!to||req.body?.confirmRecipient!==to))return res.status(400).json({error:'Verify and confirm one authorized CPA email address.'});
   if(busy)return res.status(409).json({error:'A year-end PDF is already being prepared.'});
   busy=acquired=true;
   const snapshot=await inventory({...opts,year});if(snapshot.version!==req.body?.version)return res.status(409).json({error:'The records changed. Rebuild the latest PDF.'});
   let reports;try{reports=parseReports(req.body?.reports,year);}catch{return res.status(400).json({error:'All four populated reports are required.'});}
   const result=await makePdf({snapshot,reports,download,readReceipt,alive:()=>!res.destroyed,verifySnapshot:async()=> (await inventory({...opts,year})).version});
   if(mode==='email'){
    if(result.bytes.length>MAX_EMAIL_BYTES)return res.status(413).json({error:'The complete PDF is too large for email attachments. Download the PDF and share it securely with your CPA.'});
    if(res.destroyed)return;
    sending=true;const idempotencyKey='bc-year-end-'+hash(Buffer.from([sess.agentId,year,snapshot.version,to.toLowerCase()].join('|')));
    let sent;try{sent=await sendPdf({to,year,bytes:result.bytes,idempotencyKey,sess});}catch{return res.status(502).json({error:'Email acceptance could not be confirmed. Check with your CPA before trying again.'});}
    if(!sent?.id)return res.status(502).json({error:'The email provider did not confirm acceptance. Check before trying again.'});
    return res.json({ok:true,status:'accepted',pages:result.pages,files:result.files});
   }
   res.set('Content-Disposition','attachment; filename="BamaCoast-year-end-'+year+'.pdf"');res.set('X-Package-Page-Count',String(result.pages));res.set('X-Package-File-Count',String(result.files));res.type('application/pdf').send(result.bytes);
  }catch(e){
   if(res.headersSent){res.destroy();return;}
   const m=String(e?.message||'');const safe=/^(A source PDF|A retained |Source PDF|Source image|The complete package|This package|Package has|Records or attachments|Package creation)/.test(m)?m:'The complete year-end PDF could not be verified. No incomplete package was delivered.';
   res.status(sending?502:503).json({error:safe});
  }finally{if(acquired)busy=false;}
 });
}
module.exports={install,makePdf,reportBlocks,cleanRecipient,addDocument};
