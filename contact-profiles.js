'use strict';
const crypto=require('node:crypto');
const fail=(status,message)=>Object.assign(Error(message),{status});
const PLATFORMS=['facebook','linkedin','instagram'];
const forbidden=new Set(['search','login','logout','help','groups','events','marketplace','watch','reels','reel','share','sharer','settings','pages','privacy','explore','accounts','stories','p','post','posts','notifications','messages','direct','about','feed','company','in']);
function profileURL(platform,input){
 if(!PLATFORMS.includes(platform)||typeof input!=='string'||input.length>500)return null;
 let u;try{u=new URL(input.trim());}catch{return null;}
 if(u.protocol!=='https:'||u.username||u.password||u.port)return null;
 const host=u.hostname.toLowerCase(),parts=u.pathname.split('/').filter(Boolean);
 const slug=v=>typeof v==='string'&&/^[a-zA-Z0-9._-]{1,150}$/.test(v)&&!forbidden.has(v.toLowerCase())&&!/^\.+$/.test(v);
 if(platform==='facebook'&&['facebook.com','www.facebook.com','m.facebook.com'].includes(host)){
  if(parts.length===1&&parts[0].toLowerCase()==='profile.php'){
   const id=u.searchParams.get('id');return /^\d{1,30}$/.test(id||'')?'https://www.facebook.com/profile.php?id='+id:null;
  }
  if(parts.length===1&&slug(parts[0])&&!/\.php$/i.test(parts[0]))return 'https://www.facebook.com/'+parts[0];
  if(parts.length===3&&parts[0]==='people'&&slug(parts[1])&&/^\d{1,30}$/.test(parts[2]))return 'https://www.facebook.com/people/'+parts[1]+'/'+parts[2];
 }
 if(platform==='linkedin'&&['linkedin.com','www.linkedin.com'].includes(host)&&parts.length===2&&parts[0]==='in'&&slug(parts[1]))return 'https://www.linkedin.com/in/'+parts[1]+'/';
 if(platform==='instagram'&&['instagram.com','www.instagram.com'].includes(host)&&parts.length===1&&slug(parts[0])&&parts[0].length<=30)return 'https://www.instagram.com/'+parts[0]+'/';
 return null;
}
const keyOf=id=>'contactProfile:'+crypto.createHash('sha256').update(id).digest('hex');
function shape(record){
 const profiles=[];
 for(const platform of PLATFORMS){
  const row=record?.profiles?.find(x=>x.platform===platform),url=profileURL(platform,row?.url);
  if(url&&row?.matchedByAgent===true&&Number.isFinite(Date.parse(row.at)))profiles.push({platform,url,at:row.at});
 }
 return {version:typeof record?.version==='string'?record.version:'',profiles};
}
function install({app,requireSession,contact,read,insert,cas}){
 const wrap=fn=>async(req,res)=>{
  const sess=await requireSession(req,res);if(!sess)return;
  if(!['broker','agent'].includes(sess.role))return res.status(403).json({error:'Not permitted.'});
  try{
   const row=await contact(sess,req.params.id);if(!row)throw fail(404,'Contact not available.');
   if(row.value.relationship?.mergeInto)throw fail(409,'Open the primary contact instead.');
   const key=keyOf(String(row.value.id)),record=await read(key);
   const result=await fn(req,sess,row,key,record);
   // Recheck after reading or saving; an owner change cannot expose the record.
   if(!await contact(sess,req.params.id))throw fail(404,'Contact not available.');
   res.set('Cache-Control','no-store');res.json({ok:true,...result});
  }catch(e){res.status(e.status||503).json({error:e.status?e.message:'Could not verify the profile record. Try again.'});}
 };
 app.get('/api/crm/lead/:id/public-profiles',wrap(async(req,sess,row,key,record)=>shape(record)));
 app.post('/api/crm/lead/:id/public-profiles',wrap(async(req,sess,row,key,record)=>{
  const b=req.body||{},previous=shape(record);
  if(b.expected!==previous.version)throw fail(409,'Saved profiles changed. Refresh before editing.');
  if(!PLATFORMS.includes(b.platform)||!['save','remove'].includes(b.action))throw fail(400,'Choose a platform and action.');
  const profiles=previous.profiles.filter(x=>x.platform!==b.platform).map(x=>({...x,matchedByAgent:true}));
  if(b.action==='save'){
   const url=profileURL(b.platform,b.url);
   if(!url||b.matchedByAgent!==true)throw fail(400,'Enter a direct HTTPS profile URL and confirm you matched it to this contact.');
   profiles.push({platform:b.platform,url,at:new Date().toISOString(),matchedByAgent:true});
  }
  const next={version:crypto.randomUUID(),profiles};
  if(!await contact(sess,req.params.id))throw fail(404,'Contact not available.');
  if(!await (record===null?insert(key,next):cas(key,record,next)))throw fail(409,'Saved profiles changed. Refresh before editing.');
  return shape(next);
 }));
}
module.exports={profileURL,keyOf,shape,install};
