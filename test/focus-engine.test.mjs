import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';import {WhaleEngine} from '../lib/index.js';
const action=(engine,a)=>engine.act(JSON.stringify(a));const initial=Date.parse('2026-12-08T09:00:00+08:00');
async function fixture(t,options={}){const folder=await mkdtemp(join(tmpdir(),'whale-focus-engine-'));let now=initial;const engines=new Set();const make=async()=>{const e=new WhaleEngine(join(folder,'private'),{lease:false,clock:()=>now,...options});engines.add(e);await e.init();return e;};t.after(async()=>{for(const e of engines)await e.dispose();await rm(folder,{recursive:true,force:true});});return {engine:await make(),make,async close(e){await e.dispose();engines.delete(e);},advance(ms){now+=ms;}};}
test('focus actions use the real host schema and durable store without adding conversation or model usage',async t=>{
 const {engine}=await fixture(t);const before=await engine.snapshot();const noted=await action(engine,{type:'focus.note',note:'回来比较 ShapeProvider 的两个实现。'});assert.equal(noted.focus.note,'回来比较 ShapeProvider 的两个实现。');
 const running=await action(engine,{type:'focus.start',minutes:15});assert.equal(running.focus.quiet,true);assert.equal(running.chat.total,before.chat.total);assert.deepEqual(running.usage.recent,before.usage.recent);assert.deepEqual(await engine.store.list('messages'),[]);
 for(const bad of [{type:'focus.start',minutes:1},{type:'focus.start',minutes:25,prompt:'send to model'},{type:'focus.note',note:'x'.repeat(601)}])await assert.rejects(action(engine,bad));
});
test('restart retains a deadline and tick settles a due round once',async t=>{
 const f=await fixture(t);let e=f.engine;const running=await action(e,{type:'focus.start',minutes:15});f.advance(4*60000);await f.close(e);e=await f.make();const reloaded=await e.snapshot();assert.equal(reloaded.focus.session.deadline,running.focus.session.deadline);assert.equal(reloaded.focus.session.remainingMs,11*60000);
 f.advance(12*60000);await e.checkLife();const ended=await e.snapshot();assert.equal(ended.focus.session.status,'completed');assert.equal(ended.focus.session.endedEarly,false);const saved=await e.store.readRequired('focus/state');await e.checkLife();assert.deepEqual(await e.store.readRequired('focus/state'),saved);
});
test('focus pauses only whale autonomous work and greetings while leaving explicit local interaction usable',async t=>{
 const f=await fixture(t),e=f.engine;
 await action(e,{type:'activity',clientId:'focus-test',visible:true,roomVisible:true,typing:false,lastActiveAt:initial});
 await action(e,{type:'greeting.configure',enabled:true,minIntervalMinutes:1,dailyLimit:4,quietStart:'22:00',quietEnd:'08:00',timeZone:'Asia/Shanghai',greetOnOpen:true,greetOnTaskEnd:true,modelEnabled:false});
 await action(e,{type:'focus.start',minutes:15});await e.tick({event:'task-ended',eventId:'test-focus-ended'});const quiet=await e.snapshot();assert.equal(quiet.greeting.reason,'任务忙碌中，先安静等待');assert.equal(quiet.focus.quiet,true);
 const paused=await action(e,{type:'focus.pause'});assert.equal(paused.focus.quiet,false);const local=await e.chat('这是明确点击的本地回应。','local');assert.equal(local.chat.total,2);assert.equal(local.usage.recent.length,0);
});
test('focus note joins validated backups and a restored running timer pauses instead of silently restarting',async t=>{
 const f=await fixture(t),e=f.engine;await action(e,{type:'focus.note',note:'下一步从测试失败处继续。'});await action(e,{type:'focus.start',minutes:25});const backup=await e.exportBackup();assert(JSON.parse(backup).files.some(x=>x.name==='focus/state'));
 await action(e,{type:'focus.finish'});const preview=JSON.parse(await e.previewRestore(backup));const restored=await e.restoreBackup(backup,preview.fingerprint);assert.equal(restored.focus.note,'下一步从测试失败处继续。');assert.equal(restored.focus.session.status,'paused');assert.equal(restored.focus.quiet,false);
 const bad=JSON.parse(backup);const item=bad.files.find(x=>x.name==='focus/state');item.payload.note='x'.repeat(601);const {digest}=await import('../lib/Storage.js');item.sha256=digest(JSON.stringify(item.payload));await assert.rejects(e.previewRestore(JSON.stringify(bad)),/FOCUS/);
});
