'use strict';
// BamaCoast manual logical backup. No restore endpoint, no production writes.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { promisify } = require('util');
const derive = promisify(crypto.pbkdf2);
const MAGIC = Buffer.from('BCBK1');
const ITERATIONS = 600000;
const MAX_PLAINTEXT = 100 * 1024 * 1024;
const MAX_FILE = 14 * 1024 * 1024;
const PAGE = 100;
const TABLES = [
  ['kv_store','key'], ['agents','id'], ['clients','id'],
  ['leads','id'], ['crm_config','key']
];
const omitKV = key => /^(session:|clientSession:|clientReset:)/i.test(key)
  || key === 'settings:adminBypass' || key === 'settings:adminRequests';
const safeRow = (name,row) => {
  if(name==='kv_store' && omitKV(String(row.key))) return null;
  if(name==='agents') {
    const {reset_token, reset_expires, ...account}=row;
    return {...account,reset_token:null,reset_expires:null};
  }
  return row;
};

async function checked(promise) {
  let timer;
  try {
    const result=await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('Backup service timed out')),30000);
    })]);
    if(!result || result.error) throw new Error('Backup source read failed');
    return result;
  } finally { clearTimeout(timer); }
}

async function *rows(db,table,key) {
  let expected=null, seen=0; const identifiers=new Set();
  for(let offset=0;;offset+=PAGE) {
    const r=await checked(db.from(table).select('*',{count:'exact'}).order(key,{ascending:true}).range(offset,offset+PAGE-1));
    if(!Array.isArray(r.data) || !Number.isSafeInteger(r.count) || r.count<0) throw new Error('No exact table count');
    if(expected===null) expected=r.count;
    if(r.count!==expected || r.data.length>PAGE) throw new Error('Table changed while backing up');
    for(const row of r.data) {
      if(typeof row[key]!=='string' || identifiers.has(row[key])) throw new Error('Unexpected primary key');
      identifiers.add(row[key]); seen++; yield row;
    }
    if(r.data.length<PAGE) break;
  }
  if(seen!==expected) throw new Error('Incomplete table export');
}

async function inventory(db,bucket) {
  const result=[], folders=[''], visited=new Set();
  while(folders.length) {
    const prefix=folders.pop();
    if(visited.has(prefix) || visited.size>10000) throw new Error('Unexpected storage paths');
    visited.add(prefix);
    for(let offset=0;;offset+=PAGE) {
      const r=await checked(db.storage.from(bucket).list(prefix,{limit:PAGE,offset,sortBy:{column:'name',order:'asc'}}));
      if(!Array.isArray(r.data) || r.data.length>PAGE) throw new Error('Incomplete storage inventory');
      for(const item of r.data) {
        if(typeof item.name!=='string' || !item.name || item.name.includes('/')) throw new Error('Unexpected object name');
        const name=prefix?prefix+'/'+item.name:item.name;
        if(item.id===null && item.metadata===null) { folders.push(name); continue; }
        const size=Number(item.metadata?.size);
        if(item.metadata?.size==null || !Number.isSafeInteger(size) || size<0 || size>MAX_FILE) throw new Error('Storage file size missing or too large');
        result.push({name,size,id:item.id,updated_at:item.updated_at||null,metadata:item.metadata});
        if(result.length>10000) throw new Error('Too many storage files');
      }
      if(r.data.length<PAGE) break;
    }
  }
  result.sort((a,b)=>a.name.localeCompare(b.name));
  if(new Set(result.map(x=>x.name)).size!==result.length) throw new Error('Duplicate storage objects');
  return result;
}

async function makeBackup(db,bucket,passphrase) {
  const salt=crypto.randomBytes(16), iv=crypto.randomBytes(12);
  const header=Buffer.concat([MAGIC,salt,iv]);
  const key=await derive(passphrase,salt,ITERATIONS,32,'sha256');
  let dir, file;
  try {
    const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);
    cipher.setAAD(header);
    dir=await fs.promises.mkdtemp(path.join(os.tmpdir(),'bamacoast-backup-'));
    const filename=path.join(dir,'backup.bcbackup');
    file=await fs.promises.open(filename,'wx',0o600);
    await file.writeFile(header);
    let bytes=0;
    const write=async text=>{
      const buf=Buffer.from(text,'utf8');
      bytes+=buf.length;
      if(bytes>MAX_PLAINTEXT) throw new Error('Backup exceeded safe size limit');
      await file.writeFile(cipher.update(buf));
    };
    const date=new Date().toISOString();
    await write(JSON.stringify({format:'BamaCoast logical export',version:1,createdAt:date}).slice(0,-1)+',"tables":{');
    let firstTable=true;
    for(const [name,pk] of TABLES) {
      await write((firstTable?'':',')+JSON.stringify(name)+':[');
      firstTable=false;
      let first=true;
      for await(const row of rows(db,name,pk)) {
        const data=safeRow(name,row);
        if(data===null) continue;
        await write((first?'':',')+JSON.stringify(data)); first=false;
      }
      await write(']');
    }
    const buckets=(await checked(db.storage.listBuckets())).data;
    if(!Array.isArray(buckets)) throw new Error('Storage list unavailable');
    const selected=buckets.find(x=>x.name===bucket || x.id===bucket);
    if(buckets.some(x=>x.name!==bucket && x.id!==bucket)) throw new Error('Unexpected storage buckets; review export scope');
    if(!selected) throw new Error('Expected storage bucket unavailable');
    if(selected.public!==false) throw new Error('Expected private storage bucket');
    const items=await inventory(db,bucket);
    if(items.reduce((n,i)=>n+i.size,0)>MAX_PLAINTEXT) throw new Error('Storage size exceeds safe limit');
    await write('},"storage":{"bucket":'+JSON.stringify({name:bucket,public:false})+',"files":[');
    let firstFile=true;
    for(const item of items) {
      // Refuse large objects before download and verify exact bytes.
      const {data}=await checked(db.storage.from(bucket).download(item.name));
      if(!data || data.size!==item.size) throw new Error('Storage download size mismatch');
      const buffer=Buffer.from(await data.arrayBuffer());
      if(buffer.length!==item.size) throw new Error('Storage download incomplete');
      await write((firstFile?'':',')+JSON.stringify({...item,dataBase64:buffer.toString('base64')}));
      firstFile=false;
    }
    if(JSON.stringify(items)!==JSON.stringify(await inventory(db,bucket))) throw new Error('Storage changed while backing up');
    await write(']},"complete":true}');
    await file.writeFile(cipher.final()); await file.writeFile(cipher.getAuthTag());
    await file.sync(); await file.close(); file=null;
    return {filename,cleanup:()=>fs.promises.rm(dir,{recursive:true,force:true})};
  } catch(e) {
    if(file) await file.close().catch(()=>{});
    if(dir) await fs.promises.rm(dir,{recursive:true,force:true}).catch(()=>{});
    throw e;
  } finally { key.fill(0); }
}

function registerBackupCenter(app,{db,bucket,verifyPassword,enabled}) {
  let busy=false, failWindow={at:0,count:0};
  const noCache = res => res.set({'Cache-Control':'no-store, private','Pragma':'no-cache','X-Content-Type-Options':'nosniff'});
  app.post('/api/backup-center/download',async(req,res)=>{
    noCache(res);
    if(!enabled) return res.status(404).json({error:'Backup Center is not enabled.'});
    if(!db) return res.status(503).json({error:'Database unavailable.'});
    const header=req.get('authorization')||'';
    const session=header.startsWith('Bearer ')?header.slice(7):'';
    if(!session || session.length>256) return res.status(401).json({error:'Sign in again.'});
    const {password,passphrase}=req.body||{};
    if(typeof password!=='string' || password.length<1 || password.length>256 ||
       typeof passphrase!=='string' || passphrase.length<20 || passphrase.length>256 || passphrase===password)
      return res.status(400).json({error:'Enter your broker password and a separate backup passphrase of 20–256 characters.'});
    let broker;
    try {
      // Direct DB re-check. Do not trust cached role/session or client hints.
      const sr=await checked(db.from('kv_store').select('value').eq('key','session:'+session).maybeSingle());
      const s=sr.data?.value;
      if(!s || s.role!=='broker' || typeof s.agentId!=='string' || !Number.isFinite(Date.parse(s.expiresAt)) || Date.parse(s.expiresAt)<=Date.now())
        return res.status(403).json({error:'Active broker sign-in required.'});
      const ar=await checked(db.from('agents').select('id,role,active,password_hash').eq('id',s.agentId).maybeSingle());
      broker=ar.data;
      if(!broker || broker.role!=='broker' || broker.active!==true)
        return res.status(403).json({error:'Active broker account required.'});
    } catch(e){return res.status(503).json({error:'Could not verify the broker account.'});}
    if(Date.now()-failWindow.at>600000) failWindow={at:Date.now(),count:0};
    if(failWindow.count>=5) return res.status(429).json({error:'Too many password attempts. Try again later.'});
    try {
      if(!verifyPassword(password,broker.password_hash)) {
        failWindow.count++;
        return res.status(403).json({error:'Incorrect broker password.'});
      }
    } catch(e){return res.status(403).json({error:'Could not verify the broker password.'});}
    if(busy) return res.status(409).json({error:'A backup is already being prepared.'});
    busy=true;
    let backup;
    try {
      backup=await makeBackup(db,bucket,passphrase);
      if(res.destroyed) { await backup.cleanup(); busy=false; return; }
      const filename='BamaCoast-'+new Date().toISOString().replace(/[:.]/g,'-')+'.bcbackup';
      res.type('application/octet-stream');
      res.download(backup.filename,filename,{cacheControl:false},async err=>{
        await backup.cleanup().catch(()=>{});
        busy=false;
        if(err && !res.headersSent && !res.destroyed) res.status(500).json({error:'Backup download interrupted.'});
      });
    } catch(e){
      if(backup) await backup.cleanup().catch(()=>{});
      busy=false;
      if(!res.headersSent && !res.destroyed) res.status(500).json({error:'Backup incomplete. No verified backup was created. Contact support.'});
    }
  });
}
module.exports={registerBackupCenter,makeBackup, MAGIC, ITERATIONS};
