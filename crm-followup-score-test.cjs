'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('public/index.html','utf8');
const ctx={Date,Math,Set,Array,Object,String,Number};vm.createContext(ctx);
vm.runInContext(html.slice(html.indexOf('function crmFollowUpScore('),html.indexOf('function renderCrmFollowUpScore(')),ctx);
const now=Date.parse('2026-12-31T20:00:00Z'),day=86400000,at=n=>new Date(now+n*day).toISOString(),scope={agentId:'mine',team:false};
const event=(id,k,outcome,days,note='',by='mine')=>({interactionId:id,k,outcome,at:at(days),note,by});
const base=(id,extra={})=>({id,assignedAgentId:'mine',createdAt:at(-4),stage:'New',callbackRequest:{choice:'yes'},...extra});
const leads=[
 base('good',{events:[event('a','call','voicemail',-3.5,'Tried requested number')],drip:{reminders:[{id:'r',createdAt:at(-4),completedAt:at(-3)}]}}),
 base('late',{events:[event('b','call','connected',-1)],drip:{reminders:[{id:'r2',createdAt:at(-4),completedAt:null}]}}),
 base('fresh',{createdAt:at(-.1)}),
 base('draft',{firstTouchAt:at(-4),stage:'Contacted',events:[event('c','email','draft-only',-3.5,'not sent')]}),
 base('restricted',{doNotContact:true}),
 base('no',{callbackRequest:{choice:'no'}}),
 base('unsub',{unsubscribed:true}),
 base('rep',{quiz:{representation:'working'}}),
 base('compass-hold',{source:'coast-compass'}),
 base('old',{createdAt:at(-31)}),
 base('merged',{relationship:{mergeInto:'good'}}),
 base('other',{assignedAgentId:'other',events:[event('d','call','connected',-3.5,'Done','other')]}),
 base('other-unlogged',{assignedAgentId:'other',firstTouchAt:at(-3)}),
 base('good',{events:[event('z','call','connected',-3.9)]})
];
const callable=l=>l.id!=='compass-hold';
const s=ctx.crmFollowUpScore(leads,scope,now,callable);
assert.equal(s.score,43);assert.deepEqual(Array.from(s.metrics,m=>[m.done,m.total]),[[1,3],[1,2],[1,2]]);
const team=ctx.crmFollowUpScore(leads,{team:true,agentId:'mine'},now,callable);assert.equal(team.metrics[0].total,5);assert.equal(team.metrics[0].done,2);
assert.equal(ctx.crmFollowUpScore([base('fresh',{createdAt:at(-.1)})],scope,now,callable).score,null);
const noNotes=ctx.crmFollowUpScore([base('not-requested',{callbackRequest:{choice:'unanswered'},events:[event('e','email','received',-1)]})],scope,now,callable);assert.equal(noNotes.score,0);assert.equal(noNotes.metrics[0].total,0);
const task=ctx.crmFollowUpScore([base('task',{callbackRequest:{choice:'unanswered'},drip:{reminders:[{id:'r',createdAt:at(-4),completedAt:at(-3)},{id:'r',createdAt:at(-4),completedAt:null},{id:'future',createdAt:at(1)},{id:'new',createdAt:at(-.5)}]}})],scope,now,callable);assert.equal(task.score,100);assert.equal(task.metrics[1].total,1);
assert.equal(ctx.crmFollowUpScore([base('invalid',{events:[event('x','constructor','sent',-1)]})],scope,now,()=>false).score,null);
const documented=ctx.crmFollowUpScore([base('handled',{callbackRequest:{choice:'no'}})],scope,now,()=>false,new Map([['handled',{kind:'alert-configured',at:at(-3.9)}]]));assert.equal(documented.score,100);assert.equal(documented.metrics[0].total,1);
assert.match(html,/id="crm-followup-score" class="followup-score" hidden/);assert.match(html,/renderCrmFollowUpScore\(nciRowsCache,identity,epoch\)/);
console.log('PASS follow-up score: transparent weighted categories; unelapsed deadlines, duplicate/other-owner records, restrictions, unconfirmed calls, drafts and historical stage changes excluded; no-op/no-data baseline.');
