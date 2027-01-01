const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const server=fs.readFileSync('server.js','utf8'),start=server.indexOf('function accountSignupLeadId('),end=server.indexOf("app.post('/api/client/signup'",start);
const rows=[],ctx={crypto,quizOriginCampaign:c=>c,agentBySlugFull:async slug=>slug==='shared-agent'?{id:'a',name:'Shared Agent'}:null,routeNewWebsiteLead:async l=>require('./lead-routing').routeNewWebsiteLead(l,[{id:'b',name:'Broker',role:'broker',active:true}]),KV_TABLE:'kv',supabase:{from:()=>({insert:async row=>{if(rows.some(r=>r.key===row.key))return{error:{code:'23505'}};rows.push(row);return{error:null}}})}};
vm.createContext(ctx);vm.runInContext(server.slice(start,end),ctx);
(async()=>{
const c={first:{landedOn:'/discover/community',utm_content:'community-test'}};
const id=await ctx.captureSignupLead('client_123456','Test','test@example.invalid',{phone:'2515550199',choice:'no'},{campaign:c});
assert.equal(id,ctx.accountSignupLeadId('client_123456'));const l=rows[0].value;
assert.equal(l.assignedAgentId,'b');assert.equal(l.clientId,'client_123456');assert.equal(l.phone,'');assert.equal(l.accountPhone,'2515550199');assert.deepEqual(l.campaign,c);assert.equal(l.source,'account-signup');assert.equal(l.firstTouchAt,undefined);assert.equal(l.drip,undefined);
await assert.rejects(ctx.captureSignupLead('client_123456','Test','test@example.invalid',{phone:'2515550199',choice:'yes'},{}));assert.equal(rows.length,1);
await ctx.captureSignupLead('client_123457','Test','other@example.invalid',{phone:'2515550198',choice:'yes'},{intakeSource:'saved-list'});assert.equal(rows[1].value.source,'saved-list');assert.equal(rows[1].value.phone,'2515550198');
assert.match(server,/intakeLeadId=await captureSignupLead\(/);
assert.match(server,/canonical\?\.value\?\.clientId===safeValue.clientId&&String\(canonical.value.email/);
const html=fs.readFileSync('public/index.html','utf8');assert.match(html,/data.intakeLeadId\?true:await storeSet/);assert.match(html,/if\(j.intakeLeadId\)sendLeadNotification/);
console.log('PASS server signup direct linked capture, source campaign, callback separation, deterministic duplicate refusal, legacy fallback guard');
})().catch(e=>{console.error(e);process.exitCode=1});
