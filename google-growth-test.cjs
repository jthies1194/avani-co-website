const assert=require('node:assert/strict');
const {install,seal,unseal,authURL,dates,validVideo,CHANNEL,SITE,CALLBACK}=require('./google-growth');
const cfg={id:'test',secret:'fake-secret',key:Buffer.alloc(32,7)}, settings=new Map(),routes=new Map(),claims=new Set();let role='broker',badTarget=false,uploadCalls=0,searchCalls=0,priv=false;
const scopeSearch='https://www.googleapis.com/auth/webmasters.readonly';
const scopeYT='https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.upload';
const res=(data,status=200,headers={})=>({ok:status>=200&&status<300,status,json:async()=>data,headers:{get:k=>headers[k]}});
const net=async(url,o)=>{
 if(url.endsWith('/token')){let b=o.body;return res({access_token:'access-foo',refresh_token:'refresh-foo',scope:scopeSearch+' '+scopeYT});}
 if(url.includes('/sites/'+encodeURIComponent(SITE)+'/searchAnalytics/query')){searchCalls++;return res({rows:[{keys:['test query'],clicks:3,impressions:30,ctr:.1,position:4}]});}
 if(url.includes('/sites/'))return res({siteUrl:badTarget?'sc-domain:other.com':SITE,permissionLevel:'siteOwner'});
 if(url.includes('/channels?'))return res({items:[{id:badTarget?'other':CHANNEL}]});
 if(url.includes('uploadType=resumable')){uploadCalls++;return res({},200,{location:'https://youtube.googleapis.com/upload/youtube/v3/videos?upload_id=test'});}
 if(url.includes('upload_id=test'))return res({id:'abcdefghijk',snippet:{channelId:CHANNEL},status:{privacyStatus:'private'}});
 if(url.endsWith('/revoke'))return res({});
 throw Error('Unexpected URL: '+url);
};
const app={get:(p,f)=>routes.set('GET '+p,f),post:(p,f)=>routes.set('POST '+p,f)};
const d=install({app,requireSession:async(req,r)=>role?{role,agentId:'broker1'}:(r.status(401),null),getSetting:async k=>settings.get(k),setSetting:async(k,v)=>(settings.set(k,v),true),growthReserve:async k=>claims.has(k)?false:(claims.add(k),true),growthDay:()=> '2026-12-20',siteIsPrivate:async()=>priv,accuracy:'Accuracy disclaimer.',checkTemplate:t=>!t.includes('guaranteed'),config:()=>cfg,fetch:net});
function reply(){return {code:200,body:null,cookieVal:null,set(){return this},status(c){this.code=c;return this},json(v){this.body=v;return this},sendStatus(c){this.code=c;return this},cookie(k,v){this.cookieVal=v;return this},clearCookie(){},redirect(c,u){this.code=c;this.body=u;return this}};}
function req(body={},query={},cookie=''){return {body,query,headers:{origin:'https://bamacoast.com','content-type':'application/json',cookie}};}
async function call(method,path,rq){const r=reply();await routes.get(method+' '+path)(rq,r);return r;}
async function connect(mode,{bad=false}={}){const r=await call('POST','/api/crm/google/connect',req({mode,consent:true}));assert.equal(r.code,200);const u=new URL(r.body.url),state=u.searchParams.get('state');assert.equal(u.searchParams.get('redirect_uri'),CALLBACK);assert.equal(u.searchParams.get('access_type'),'offline');assert.equal(u.searchParams.get('code_challenge_method'),'S256');const cb=req({}, {state,code:'test-code'},'__Host-bcGoogle='+r.cookieVal);badTarget=bad;const result=await call('GET','/api/social/google/callback',cb);badTarget=false;assert.equal(result.body, '/?googleConnection='+(bad?'failed':'connected')+'#campaign-center');if(!bad){const replay=await call('GET','/api/social/google/callback',cb);assert.equal(replay.body,'/?googleConnection=failed#campaign-center');}}
(async()=>{
 assert.equal(unseal(seal({refresh:'test'},cfg,'search'),cfg,'search').refresh,'test');
 assert.throws(()=>unseal(seal({refresh:'test'},cfg,'search'),cfg,'youtube'));
 assert.equal(dates(new Date('2026-12-20')).startDate,'2026-11-17');
 role='agent';assert.equal((await call('GET','/api/crm/google/status',req())).code,403);role='broker';
 assert.equal((await call('POST','/api/crm/google/connect',req({mode:'youtube'}))).code,400);
 const spoof=req({mode:'search'});spoof.headers.origin='https://evil.test';assert.equal((await call('POST','/api/crm/google/connect',spoof)).code,400);
 await connect('search');await connect('youtube',{bad:true});assert.equal(settings.get('growthControl:google:youtube'),undefined);await connect('youtube');
 const report=await d.report(),again=await d.report();assert.equal(report.total.clicks,3);assert.deepEqual(again,report);assert.equal(searchCalls,3);
 const status=await call('GET','/api/crm/google/status',req());assert.equal(status.body.youtube,'authorized');assert.ok(!JSON.stringify(status.body).includes('refresh-foo'));assert.ok(!JSON.stringify([...settings.values()]).includes('refresh-foo'));
 const mp4=Buffer.alloc(50);mp4.write('ftyp',4);
 const v={title:'Baldwin County new construction',description:'https://bamacoast.com/discover Accuracy disclaimer.',privacy:'private',madeForKids:false,synthetic:false,approved:true,media:mp4.toString('base64')};
 assert.equal(validVideo(v,'Accuracy disclaimer.',()=>true),true);assert.equal(validVideo({...v,approved:false},'Accuracy disclaimer.',()=>true),false);assert.equal(validVideo({...v,description:'no disclaimer'},'Accuracy disclaimer.',()=>true),false);assert.equal(validVideo({...v,privacy:'public',publishAt:new Date(Date.now()+3600000).toISOString()},'Accuracy disclaimer.',()=>true),false);
 priv=true;assert.equal((await call('POST','/api/crm/google/youtube/upload',req(v))).code,409);priv=false;
 assert.equal((await call('POST','/api/crm/google/youtube/upload',req(v))).body.state,'accepted');assert.equal((await call('POST','/api/crm/google/youtube/upload',req(v))).code,409);assert.equal(uploadCalls,1);
 assert.equal((await call('POST','/api/crm/google/disconnect',req({}))).body.ok,true);assert.equal(settings.get('growthControl:googleSearchReport'),null);
 console.log('PASS: broker-only routes, CSRF, consent, PKCE, state replay, wrong-channel rejection, encrypted storage, daily search dedup, video disclaimer, approval, private-site hold, one-time upload, revoke. All provider calls mocked.');
})().catch(e=>{console.error(e);process.exitCode=1});
