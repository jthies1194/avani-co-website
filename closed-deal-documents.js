'use strict';
const crypto=require('node:crypto');
const max=9*1024*1024,dealLimit=50*1024*1024,fileCountLimit=40;
const categories={w9:'W-9',closing:'Settlement / closing statement',contract:'Contract',addenda:'Addenda',disclosure:'Disclosure',other:'Other'};
const filePattern=/^(w9|closing|contract|addenda|disclosure|other)-([a-f0-9]{64})-([A-Za-z0-9_-]{1,160})\.(pdf|jpg|png|webp)$/;
const prefix=id=>'tax-documents/'+crypto.createHash('sha256').update(String(id)).digest('hex');
function decode(input){
 if(typeof input!=='string'||input.length>Math.ceil(max*4/3)+100)return null;
 const raw=input.replace(/^data:[^,]{0,90},/,'');
 if(!raw||!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)||raw.length%4!==0)return null;
 const b=Buffer.from(raw,'base64');if(!b.length||b.length>max)return null;
 const ext=b.subarray(0,5).toString()==='%PDF-'?'pdf':b.subarray(0,3).equals(Buffer.from([255,216,255]))?'jpg':b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?'png':b.subarray(0,4).toString()==='RIFF'&&b.subarray(8,12).toString()==='WEBP'?'webp':'';
 return ext?{bytes:b,hash:crypto.createHash('sha256').update(b).digest('hex'),ext,mime:{pdf:'application/pdf',jpg:'image/jpeg',png:'image/png',webp:'image/webp'}[ext]}:null;
}
function metadata(rows){return (rows||[]).filter(r=>filePattern.test(r.name)).map(r=>{
 const size=Number(r.metadata?.size);if(r.metadata?.size==null||!Number.isFinite(size)||size<0)throw Error('File size unavailable');
 const parts=r.name.match(filePattern);return {id:r.name,category:parts[1],checksum:parts[2],uploaderId:Buffer.from(parts[3],'base64url').toString(),uploadedAt:r.created_at||r.updated_at||'',size};
});}
// Supabase list returns folders (id=null) and objects. Traverse rather than
// silently ignoring newly added tax-document folders or other project buckets.
async function bucketUsage(list){
 let bytes=0,count=0,folders=0;const pending=[''];
 while(pending.length){
  if(++folders>10000)throw Error('Storage inventory incomplete');
  const path=pending.pop();
  for(let offset=0;;offset+=100){
   if(offset>=10000)throw Error('Storage inventory incomplete');
   const rows=await list(path,offset);
   for(const o of rows){
    if(o.id==null&&o.metadata==null){pending.push(path?path+'/'+o.name:o.name);continue;}
    const size=Number(o.metadata?.size);if(o.metadata?.size==null||!Number.isFinite(size)||size<0)throw Error('Storage size unavailable');
    bytes+=size;count++;
   }
   if(rows.length<100)break;
  }
 }
 return {bytes,count};
}
async function wouldOrphanDocuments(old,next,hasFiles){
 if(!Array.isArray(old)||!Array.isArray(next))throw Error('Ledger unavailable');
 const kept=new Set(next.map(x=>x.id));
 for(const d of old)if(d.id&&!kept.has(d.id)&&await hasFiles(prefix(d.id)))return true;
 return false;
}
function install({app,requireSession,isStaff,requireSupabase,readLedger,privateBucket,list,upload,download,storageUsage,storageLimit,reserveAudit}){
 let busy=false; // serialize uploads in this process so simultaneous requests don't overshoot the budget.
 const auth=async(req,res)=>{
  res.set('Cache-Control','private, no-store, max-age=0');res.set('X-Content-Type-Options','nosniff');
  const s=await requireSession(req,res);if(!s)return null;if(!isStaff(s)){res.status(403).json({error:'Broker or admin only.'});return null;}if(!requireSupabase(res))return null;
  const ledger=await readLedger();if(!Array.isArray(ledger.value))throw Error('Ledger unavailable');
  const deal=ledger.value.filter(d=>d.id===req.params.id);if(deal.length!==1){res.status(404).json({error:'Saved deal not found.'});return null;}
  if(!await privateBucket()){res.status(503).json({error:'Private document storage is unavailable. Nothing was uploaded.'});return null;}
  if(!s.agentId){res.status(403).json({error:'Sign in as a staff account.'});return null;}return {path:prefix(deal[0].id),id:deal[0].id,uploaderId:String(s.agentId)};
 };
 const path='/api/crm/closed-deal/:id/documents', totals=files=>files.reduce((n,f)=>n+f.size,0);
 app.get(path,async(req,res)=>{try{const scope=await auth(req,res);if(!scope)return;const files=metadata(await list(scope.path));const used=await storageUsage();res.json({ok:true,files,dealBytes:totals(files),dealLimit,storageBytes:used,storageLimit,nearBudget:used>=storageLimit*0.8,fileCountLimit,max});}catch{res.status(503).json({error:'Could not load private transaction files or verify storage usage.'});}});
 app.post(path,async(req,res)=>{try{
  const scope=await auth(req,res);if(!scope)return;
  const file=decode(req.body?.dataBase64),cat=req.body?.category;
  if(!file||!Object.hasOwn(categories,cat))return res.status(400).json({error:'Choose a category and a PDF, JPG, PNG or WEBP (up to 9 MB).'});
  if(busy)return res.status(409).json({error:'Another document upload is in progress. Please retry shortly.'});
  busy=true;
  try{
   const existing=metadata(await list(scope.path)),match=existing.find(f=>f.id.match(filePattern)[2]===file.hash);
   if(match)return res.json({ok:true,id:match.id,duplicate:true});
   if(existing.length>=fileCountLimit||totals(existing)+file.bytes.length>dealLimit)return res.status(409).json({error:'This deal has reached its 40-file or 50 MB limit. No existing files were removed.'});
   const used=await storageUsage();
   if(used+file.bytes.length>storageLimit)return res.status(409).json({error:'The reserved free storage budget is full. No existing files were removed; no upgrade was purchased.'});
   const uploader=Buffer.from(scope.uploaderId).toString('base64url');if(uploader.length>160)throw Error('Invalid staff identity');
   const name=cat+'-'+file.hash+'-'+uploader+'.'+file.ext;
   // Reserve in the official ledger BEFORE the object write. Its CAS token
   // prevents a concurrent removal/reset from orphaning these audit files.
   if(!await reserveAudit(scope.id))return res.status(409).json({error:'Closure changed before upload. Nothing was uploaded.'});
   await upload(scope.path+'/'+name,file.bytes,file.mime);
   res.json({ok:true,id:name});
  }finally{busy=false;}
 }catch{res.status(503).json({error:'Could not confirm the upload. Refresh the private file list before retrying. A reserved deal remains retained for audit review.'});}});
 app.get(path+'/:file',async(req,res)=>{try{
  const scope=await auth(req,res);if(!scope)return;const name=req.params.file;if(!filePattern.test(name))return res.status(404).json({error:'File not found.'});
  const f=await download(scope.path+'/'+name);if(!f)return res.status(404).json({error:'File unavailable.'});
  if(crypto.createHash('sha256').update(f).digest('hex')!==name.match(filePattern)[2])return res.status(409).json({error:'Document checksum verification failed. Contact the broker.'});
  res.set('Content-Disposition','attachment; filename="transaction-'+name.split('-')[0]+'.'+name.split('.').at(-1)+'"');
  res.type('application/octet-stream').send(f);
 }catch{res.status(503).json({error:'Could not retrieve the private document.'});}});
}
module.exports={decode,prefix,metadata,install,bucketUsage,wouldOrphanDocuments};
