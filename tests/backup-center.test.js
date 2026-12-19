'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {webcrypto}=require('node:crypto');
const fs=require('node:fs/promises');
const express=require('express');
const {registerBackupCenter,makeBackup}=require('../backup-center');
const phrase='a completely synthetic backup phrase';
const pwd='synthetic broker password';
const ts=new Date(Date.now()+3600000).toISOString();
function fixtures(){
 const data={kv_store:[
  {key:'session:broker',value:{agentId:'B',role:'broker',expiresAt:ts}},
  {key:'session:agent',value:{agentId:'A',role:'agent',expiresAt:ts}},
  {key:'session:admin',value:{agentId:'D',role:'admin',expiresAt:ts}},
  {key:'session:expired',value:{agentId:'B',role:'broker',expiresAt:'2000-01-01'}},
  {key:'clientSession:secret',value:{id:'C'}},{key:'clientReset:secret',value:123},
  {key:'settings:adminBypass',value:'secret'},{key:'lead:synthetic',value:{name:'Fixture'}}],
  agents:[{id:'B',active:true,role:'broker',password_hash:'fixture-hash',reset_token:'temporary',reset_expires:ts},{id:'A',active:true,role:'agent'},{id:'D',active:true,role:'admin'}],
  clients:[{id:'C',email:'fixture@example.com'}],
  leads:Array.from({length:101},(_,i)=>({id:String(i).padStart(3,'0')})),crm_config:[]};
 const calls=[];
 const db={data,calls,failTable:null,failFile:false,from(table){
  calls.push(table); let key,val,skip=0,end=0;
  const api={select(){return api},order(k){key=k;return api},
   eq(k,v){key=k;val=v;return api}, maybeSingle(){return Promise.resolve({data:(data[table]||[]).find(r=>r[key]===val)||null,error:null})},
   range(a,b){skip=a;end=b; const rows=[...(data[table]||[])].sort((a,b)=>a[key].localeCompare(b[key]));
    return Promise.resolve(db.failTable===table?{error:'synthetic fault'}:{data:rows.slice(skip,end+1),count:rows.length,error:null})}};
  return api;
 },storage:{listBuckets:async()=>({data:[{name:'uploads',public:false}],error:null}),from(){return {
   list:async prefix=>({data:prefix==='docs'?[{name:'synthetic.pdf',id:'1',metadata:{size:3},updated_at:ts}]:[{name:'docs',id:null,metadata:null}],error:null}),
   download:async()=>db.failFile?{error:'synthetic error'}:{data:new Blob(['abc']),error:null}
 };}}};
 return db;
}
async function decode(bytes,pass){
 const header=bytes.subarray(0,33);
 assert.equal(header.subarray(0,5).toString(),'BCBK1');
 const material=await webcrypto.subtle.importKey('raw',Buffer.from(pass),'PBKDF2',false,['deriveKey']);
 const key=await webcrypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:header.subarray(5,21),iterations:600000},material,{name:'AES-GCM',length:256},false,['decrypt']);
 const plaintext=await webcrypto.subtle.decrypt({name:'AES-GCM',iv:header.subarray(21),additionalData:header,tagLength:128},key,bytes.subarray(33));
 return JSON.parse(Buffer.from(plaintext));
}
test('encrypted export decrypts in browser-compatible WebCrypto; paginates, excludes sessions, includes files',async()=>{
 const db=fixtures(), result=await makeBackup(db,'uploads',phrase);
 try{
  const bytes=await fs.readFile(result.filename);
  assert(!bytes.includes(Buffer.from('Fixture')));
  let data=await decode(bytes,phrase);
  assert.equal(data.complete,true);
  assert.equal(data.tables.leads.length,101);
  assert.equal(data.tables.kv_store.length,1);
  assert.equal(data.tables.agents[0].role,'agent');
  assert.equal(data.tables.agents.find(a=>a.id==='B').reset_token,null);
  assert.equal(data.tables.clients[0].email,'fixture@example.com');
  assert.equal(Buffer.from(data.storage.files[0].dataBase64,'base64').toString(),'abc');
  await assert.rejects(()=>decode(bytes,'incorrect passphrase'));
  const tampered=Buffer.from(bytes);tampered[40]^=1;
  await assert.rejects(()=>decode(tampered,phrase));
 }finally{await result.cleanup();}
 await assert.rejects(()=>fs.access(result.filename));
});
test('fails closed on table or storage read errors',async()=>{
 const db=fixtures();db.failTable='clients';
 await assert.rejects(()=>makeBackup(db,'uploads',phrase));
 db.failTable=null;db.failFile=true;
 await assert.rejects(()=>makeBackup(db,'uploads',phrase));
});
async function withServer(enabled,fn){
 const db=fixtures(), app=express(); app.use(express.json());
 registerBackupCenter(app,{db,bucket:'uploads',verifyPassword:(p,h)=>p===pwd&&h==='fixture-hash',enabled});
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 const url='http://127.0.0.1:'+server.address().port+'/api/backup-center/download';
 const post=(token,body={password:pwd,passphrase:phrase})=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
 try{await fn(post,db);}finally{await new Promise(resolve=>server.close(resolve));}
}
test('feature is off by default and denied while disabled',async()=>withServer(false,async(post,db)=>{
 assert.equal((await post('broker')).status,404);assert.equal(db.calls.length,0);
}));
test('requires broker, live session, fresh active role, password and distinct passphrase; downloads encrypted file',async()=>withServer(true,async(post,db)=>{
 assert.equal((await post()).status,401);
 for(const t of ['agent','admin','expired','unknown']) assert.equal((await post(t)).status,403);
 db.data.agents.find(a=>a.id==='B').active=false;
 assert.equal((await post('broker')).status,403);
 db.data.agents.find(a=>a.id==='B').active=true;
 assert.equal((await post('broker',{password:pwd,passphrase:pwd})).status,400);
 assert.equal((await post('broker',{password:'wrong',passphrase:phrase})).status,403);
 const response=await post('broker');
 assert.equal(response.status,200);
 assert.match(response.headers.get('cache-control'),/no-store/);
 assert.match(response.headers.get('content-disposition'),/\.bcbackup/);
 assert.equal((await decode(Buffer.from(await response.arrayBuffer()),phrase)).complete,true);
}));
