import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {loadDomain} from './learning-loader.mjs';
const domain=await loadDomain('Room3D'),legacy=await loadDomain('Room'),{PrivateStore}=await loadDomain('Storage');
const result=await build({entryPoints:[fileURLToPath(new URL('../src/host/RoomSceneService.ts',import.meta.url))],bundle:true,platform:'node',format:'esm',write:false,target:'node24',logLevel:'silent'});
const {RoomSceneService,validateRoomSceneRecord}=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'whale-scene-service-'));let now=1000,fail=false,number=0;const timers=new Map(),notices=[];
 const store=new PrivateStore(root,{beforeWrite(name){if(fail&&name==='room3d/state')throw new Error('fixture disk full');}});await store.init();const old=legacy.createRoom();await store.write('room/state',old);
 const options={clock:()=>now,onChange:snapshot=>notices.push(snapshot),timers:{set:(callback,ms)=>{const id=++number;timers.set(id,{callback,ms});return id;},clear:id=>timers.delete(id)}};
 const scene=new RoomSceneService(store,options);await scene.load(old);
 t.after(async()=>{await scene.dispose();await rm(root,{recursive:true,force:true});});
 return{scene,store,old,timers,notices,options,setNow:value=>now=value,fail:value=>fail=value};
}
const doneTime=snapshot=>snapshot.action.updatedAt+snapshot.motion.path.slice(1).reduce((total,p,index)=>total+Math.hypot(p.x-snapshot.motion.path[index].x,p.z-snapshot.motion.path[index].z),0)/snapshot.motion.speed*1000+5;

test('scene migration leaves the original layout untouched and only explicit save commits an editing transaction',async t=>{
 const f=await fixture(t);assert.deepEqual(await f.store.readRequired('room/state'),f.old);const baseline=f.scene.snapshot();assert.equal(baseline.room.version,2);assert.deepEqual(baseline.room.legacyLayout,f.old);
 await f.scene.act({type:'scene.edit'});await f.scene.act({type:'scene.move',id:'lamp-1',x:-2,z:-4});assert.equal(f.scene.snapshot().dirty,true);assert.equal((await f.store.readRequired('room3d/state')).furniture.find(x=>x.id==='lamp-1').z,baseline.room.furniture.find(x=>x.id==='lamp-1').z);
 await f.scene.act({type:'scene.undo'});assert.deepEqual(f.scene.snapshot().room.furniture,baseline.room.furniture);await f.scene.act({type:'scene.move',id:'lamp-1',x:-2,z:-4});await f.scene.act({type:'scene.cancel'});assert.deepEqual(f.scene.snapshot().room.furniture,baseline.room.furniture);
 await f.scene.act({type:'scene.edit'});await f.scene.act({type:'scene.move',id:'lamp-1',x:-2,z:-4});await f.scene.act({type:'scene.save'});assert.equal(f.scene.snapshot().editing,false);assert.equal((await f.store.readRequired('room3d/state')).furniture.find(x=>x.id==='lamp-1').z,-4);assert.deepEqual(await f.store.readRequired('room/state'),f.old);
});
test('a new edit cannot undo saved furniture and undoing current changes clears dirty state',async t=>{
 const f=await fixture(t);await f.scene.act({type:'scene.edit'});await f.scene.act({type:'scene.move',id:'lamp-1',x:-2,z:-4});await f.scene.act({type:'scene.save'});
 const saved=await f.store.readRequired('room3d/state');assert.deepEqual(saved.undo,[]);let view=await f.scene.act({type:'scene.edit'});assert.equal(view.dirty,false);assert.equal(view.canUndo,false);
 view=await f.scene.act({type:'scene.undo'});assert.deepEqual(view.room.furniture,saved.furniture);assert.equal(view.dirty,false);assert.equal(view.canUndo,false);
 view=await f.scene.act({type:'scene.move',id:'lamp-1',x:-1.5,z:-4});assert.equal(view.dirty,true);assert.equal(view.canUndo,true);
 view=await f.scene.act({type:'scene.undo'});assert.deepEqual(view.room.furniture,saved.furniture);assert.equal(view.dirty,false);assert.equal(view.canUndo,false);assert(view.room.revision>saved.revision);
 await f.scene.act({type:'scene.move',id:'lamp-1',x:-1.5,z:-4});view=await f.scene.act({type:'scene.cancel'});assert.equal(view.editing,false);assert.deepEqual(view.room.furniture,saved.furniture);assert.deepEqual(await f.store.readRequired('room3d/state'),saved);
});
test('failed save retains the editable draft and never changes the saved room or publishes success',async t=>{
 const f=await fixture(t);const before=await f.store.readRequired('room3d/state');await f.scene.act({type:'scene.edit'});await f.scene.act({type:'scene.move',id:'lamp-1',x:-2,z:-4});const publishedBeforeFailure=f.notices.length;f.fail(true);
 await assert.rejects(f.scene.act({type:'scene.save'}),/disk full/);assert.equal(f.scene.snapshot().dirty,true);assert.equal(f.scene.snapshot().editing,true);assert.deepEqual(await f.store.readRequired('room3d/state'),before);assert(f.notices.slice(publishedBeforeFailure).every(snapshot=>snapshot.editing&&snapshot.dirty),'a failed save must not publish a committed-success snapshot');
 f.fail(false);await f.scene.act({type:'scene.save'});assert.equal(f.scene.snapshot().dirty,false);
});
test('movement interpolates without writes and premature finish cannot complete an interaction',async t=>{
 const f=await fixture(t);const initialPosition=f.scene.snapshot().room.character;let view=await f.scene.act({type:'scene.interact',requestId:'desk-once',hotspotId:'hotspot-desk-1'});const fingerprint=await f.store.fingerprint();assert.equal(view.action.status,'moving');assert.equal(view.lastInteraction,undefined);
 f.setNow(1200);view=f.scene.snapshot();assert.notDeepEqual(view.room.character,initialPosition);assert.equal(await f.store.fingerprint(),fingerprint);view=await f.scene.act({type:'scene.finish',requestId:'desk-once'});assert.equal(view.action.status,'moving');assert.equal(view.lastInteraction,undefined);
 f.setNow(doneTime(view));view=await f.scene.act({type:'scene.finish',requestId:'desk-once'});assert.equal(view.action.status,'completed');assert.equal(view.lastInteraction.interaction,'chat');const eventId=view.lastInteraction.eventId,noticeCount=f.notices.length;
 await f.scene.act({type:'scene.finish',requestId:'desk-once'});assert.equal(f.scene.snapshot().lastInteraction.eventId,eventId);assert.equal(f.notices.length,noticeCount);assert.equal(f.timers.size,0);
 const restarted=new RoomSceneService(f.store,f.options);await restarted.load(f.old,false);assert.equal(restarted.snapshot().lastInteraction,undefined);const replay=await restarted.act({type:'scene.interact',requestId:'desk-once',hotspotId:'hotspot-desk-1'});assert.equal(replay.lastInteraction,undefined);assert.notEqual(replay.action?.status,'moving');await restarted.dispose();
});
test('motion describes only active movement while terminal action facts remain auditable',async t=>{
 const f=await fixture(t);let view=await f.scene.act({type:'scene.interact',requestId:'motion-completes',hotspotId:'hotspot-desk-1'});
 assert.equal(view.action.status,'moving');assert.equal(view.motion.id,'motion-completes');assert.equal(view.motion.status,'moving');
 f.setNow(doneTime(view));view=await f.scene.act({type:'scene.finish',requestId:'motion-completes'});
 assert.equal(view.action.status,'completed');assert.equal(view.action.requestId,'motion-completes');assert.equal(view.motion,undefined);assert.equal(f.scene.snapshot().motion,undefined);
 view=await f.scene.act({type:'scene.walk',requestId:'motion-cancels',x:-6,z:0});assert.equal(view.action.status,'moving');assert(view.motion);
 view=await f.scene.act({type:'scene.stop'});assert.equal(view.action.status,'cancelled');assert.equal(view.action.requestId,'motion-cancels');assert.equal(view.motion,undefined);assert.equal(f.scene.snapshot().motion,undefined);
 view=await f.scene.act({type:'scene.drop',requestId:'motion-fails',x:99,z:0});assert.equal(view.action.status,'failed');assert.equal(view.action.requestId,'motion-fails');assert.equal(view.motion,undefined);assert.equal(f.scene.snapshot().motion,undefined);
});
test('stopping settles the actual partial position, and reopening cancels receipts rather than restarting old movement',async t=>{
 const f=await fixture(t);const initial=f.scene.snapshot().room.character;await f.scene.act({type:'scene.walk',requestId:'partial-walk',x:-6,z:0});f.setNow(1400);let view=await f.scene.act({type:'scene.stop'});assert.equal(view.action.status,'cancelled');assert.notDeepEqual(view.room.character,initial);assert.equal(f.timers.size,0);const saved=view.room.character;
 await f.scene.act({type:'scene.walk',requestId:'in-flight-on-close',x:0,z:0});await f.scene.dispose();const restarted=new RoomSceneService(f.store,f.options);await restarted.load(f.old,false);view=restarted.snapshot();assert.deepEqual(view.room.character,saved);assert.equal(view.action.status,'cancelled');assert.equal(f.timers.size,0);
 const replay=await restarted.act({type:'scene.walk',requestId:'in-flight-on-close',x:0,z:0});assert.equal(replay.action.status,'cancelled');assert.deepEqual(replay.room.character,saved);await restarted.dispose();
});
test('operation receipts reject ID reuse and keep failed drops from moving the avatar',async t=>{
 const f=await fixture(t);const initial=f.scene.snapshot().room.character;const failed=await f.scene.act({type:'scene.drop',requestId:'bad-drop',x:99,z:0});assert.equal(failed.action.status,'failed');assert.deepEqual(failed.room.character,initial);
 await assert.rejects(f.scene.act({type:'scene.drop',requestId:'bad-drop',x:4,z:4}),/ID_CONFLICT/);const good=await f.scene.act({type:'scene.drop',requestId:'good-drop',x:6,z:4});assert.equal(good.action.status,'completed');assert.equal(good.room.character.x,6);
 const missing=await f.scene.act({type:'scene.interact',requestId:'missing-hotspot',hotspotId:'does-not-exist'});assert.equal(missing.action.status,'failed');assert.equal(missing.lastInteraction,undefined);
});
test('completion write failure cannot publish an interaction or erase the durable starting position',async t=>{
 const f=await fixture(t);const view=await f.scene.act({type:'scene.interact',requestId:'no-fake-completion',hotspotId:'hotspot-desk-1'}),before=(await f.store.readRequired('room3d/state')).character;f.setNow(doneTime(view));f.fail(true);
 await assert.rejects(f.scene.act({type:'scene.finish',requestId:'no-fake-completion'}),/disk full/);assert.equal(f.scene.snapshot().lastInteraction,undefined);assert.deepEqual((await f.store.readRequired('room3d/state')).character,before);assert.notEqual(f.scene.snapshot().action.status,'completed');
});
test('timer completion persists once and flush is a barrier without starting or finishing actions',async t=>{
 const f=await fixture(t);let view=await f.scene.act({type:'scene.interact',requestId:'timer-desk',hotspotId:'hotspot-desk-1'});const timer=[...f.timers.values()][0];f.setNow(doneTime(view));await f.scene.flush();assert.equal(f.scene.snapshot().action.status,'moving');
 timer.callback();await f.scene.flush();view=f.scene.snapshot();assert.equal(view.action.status,'completed');assert.equal(view.lastInteraction.interaction,'chat');const current=await f.store.fingerprint();timer.callback();await f.scene.flush();assert.equal(await f.store.fingerprint(),current);
});
test('reload invalidates stale timer callbacks and clears unsaved editor state without overwriting restored data',async t=>{
 const f=await fixture(t);const view=await f.scene.act({type:'scene.walk',requestId:'obsolete-timer',x:-6,z:0}),stale=[...f.timers.values()][0].callback;f.setNow(doneTime(view));
 const restored=domain.markRoom3DSaved(domain.placeRoomCharacter(domain.createRoom3D(),{x:6,z:4}));await f.store.write('room3d/state',restored);const loading=f.scene.load(f.old,false);stale();await loading;await f.scene.flush();assert.equal(f.scene.snapshot().room.character.x,6);assert.equal((await f.store.readRequired('room3d/state')).character.x,6);assert.equal(f.scene.snapshot().motion,undefined);
 await f.scene.act({type:'scene.edit'});await f.scene.act({type:'scene.move',id:'lamp-1',x:-2,z:-4});await f.scene.load(f.old,false);assert.equal(f.scene.snapshot().editing,false);assert.equal(f.scene.snapshot().dirty,false);assert.equal(f.scene.snapshot().room.character.x,6);
});
test('scene records accept old pure v2 but reject malformed receipt paths and duplicate operations',async t=>{
 const f=await fixture(t);assert.deepEqual(validateRoomSceneRecord(domain.createRoom3D()).operationReceipts,[]);await f.scene.act({type:'scene.walk',requestId:'receipt-test',x:-6,z:0});const record=await f.store.readRequired('room3d/state');assert.equal(record.operationReceipts.length,1);
 assert.throws(()=>validateRoomSceneRecord({...record,operationReceipts:[record.operationReceipts[0],record.operationReceipts[0]]}),/RECEIPTS_INVALID/);
 const malformed=structuredClone(record);malformed.operationReceipts[0].action.path[0].x=NaN;assert.throws(()=>validateRoomSceneRecord(malformed),/RECEIPT_INVALID/);
 const mismatched=structuredClone(record);mismatched.operationReceipts[0].key='wrong';assert.throws(()=>validateRoomSceneRecord(mismatched),/RECEIPT_INVALID/);
});


test('operation receipts are bounded without changing the room or chat stores outside their own record',async t=>{
 const f=await fixture(t),oldBefore=await f.store.readRequired('room/state');
 for(let i=0;i<103;i++)await f.scene.act({type:'scene.drop',requestId:`bounded-${i}`,x:6,z:i%2?3:4});
 const record=await f.store.readRequired('room3d/state');assert.equal(record.operationReceipts.length,100);assert.equal(record.operationReceipts[0].requestId,'bounded-3');assert.equal(record.operationReceipts.at(-1).requestId,'bounded-102');assert.deepEqual(await f.store.readRequired('room/state'),oldBefore);
 assert.deepEqual((await f.store.list()).sort(),['room/state','room3d/state']);
});


test('a broken extra hotspot cannot blank the room or execute an unvalidated interaction',async t=>{
 const f=await fixture(t);const invalid=new RoomSceneService(f.store,{...f.options,hotspotProviders:[{id:'blocked-fixture',provide:()=>[{id:'blocked-point',label:'坏热点',x:1,z:-3,radius:0.45,interaction:'rest'}]}]});await invalid.load(f.old,false);let view=invalid.snapshot();assert(view.room.furniture.length>0);assert(view.hotspots.some(h=>h.id==='hotspot-desk-1'));assert(!view.hotspots.some(h=>h.id==='blocked-point'));assert.match(view.error,/扩展互动/);
 view=await invalid.act({type:'scene.interact',requestId:'bad-provider-not-executed',hotspotId:'blocked-point'});assert.equal(view.action.status,'failed');assert.equal(view.lastInteraction,undefined);await invalid.dispose();
});
