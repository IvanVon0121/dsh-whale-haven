import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WhaleEngine } from '../lib/index.js';
import { DshWhaleModel } from '../lib/model.js';
async function setup(t,options={}){const root=await mkdtemp(join(tmpdir(),'whale-policy-'));let now=Date.parse('2026-11-29T10:00:00Z');const e=new WhaleEngine(join(root,'private'),{clock:()=>now,...options});await e.init();t.after(async()=>{await e.dispose();await rm(root,{recursive:true,force:true});});return{e,setTime:x=>now=x,getTime:()=>now,act:a=>e.act(JSON.stringify(a)),root};}
const configure=(g,more={})=>({type:'greeting.configure',...g,enabled:true,minIntervalMinutes:1,dailyLimit:4,quietStart:'00:00',quietEnd:'00:00',timeZone:'UTC',...more});
test('ordinary activity never creates model requests; an ignored local greeting backs off only while visible and eligible',async t=>{
  let calls=0;const h=await setup(t,{model:{identity:()=>({provider:'fake',model:'offline'}),async reply(){calls++;return{text:'model',model:'offline',inputBytes:1};}}});
  await h.act(configure({}));h.setTime(h.getTime()+61000);await h.act({type:'activity',clientId:'one',visible:true,typing:false,lastActiveAt:h.getTime()});await h.e.tick();const first=await h.e.snapshot();assert.equal(first.greeting.dailyCount,1);assert.equal(calls,0);
  h.setTime(h.getTime()+61000);await h.act({type:'activity',clientId:'two',visible:true,typing:false,lastActiveAt:h.getTime()});await h.e.tick();const ignored=await h.e.snapshot();assert.equal(ignored.greeting.dailyCount,1);assert.match(ignored.greeting.reason,/降低|间隔/);assert.equal(calls,0);
  await h.e.chat('我看到了','local');h.setTime(h.getTime()+61000);await h.act({type:'activity',clientId:'one',visible:true,typing:false,lastActiveAt:h.getTime()});await h.e.tick();assert.equal((await h.e.snapshot()).greeting.dailyCount,2);assert.equal(calls,0);
});
test('proactive model is opt-in, frozen and bounded; a successful greeting does not generate another turn',async t=>{
  const requests=[];const model=new DshWhaleModel({async *stream(options){requests.push(options);options.signal.throwIfAborted();yield{type:'text-delta',index:0,text:'【离线流】台灯亮着。'};yield{type:'finish',reason:{kind:'stop'}};}},{currentSelection:()=>({provider:'fake',model:'offline-proactive'})},{clock:()=>h.getTime()});
  const h=await setup(t,{model});await h.act(configure({}, {modelEnabled:true,modelDailyLimit:1,modelDailyTokenBudget:28000,modelMaxOutputTokens:128}));h.setTime(h.getTime()+61000);await h.act({type:'activity',clientId:'one',visible:true,typing:false,lastActiveAt:h.getTime()});await h.e.tick();
  assert.equal(requests.length,1);assert.equal(requests[0].maxTokens,128);assert.equal(requests[0].provider,'fake');const view=await h.e.snapshot();assert.equal(view.greeting.lastMode,'model');assert.equal(view.chat.messages.at(-1).mode,'offline-proactive');
  await h.e.tick();assert.equal(requests.length,1);h.setTime(h.getTime()+4*60000);await h.act({type:'greeting.ack',ignored:false});await h.act({type:'activity',clientId:'one',visible:true,typing:false,lastActiveAt:h.getTime()});await h.e.tick();assert.equal(requests.length,1,'daily request/token reservation must block a second request');
});
test('a second host cannot own the same data and releasing the first allows a fresh instance',async t=>{
  const h=await setup(t);const other=new WhaleEngine(join(h.root,'private'));await assert.rejects(other.init(),/STORE_IN_USE/);await h.e.dispose();await other.init();await other.dispose();
});
