import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDomain } from './learning-loader.mjs';
const room=await loadDomain('Room3D');const old=await loadDomain('Room');

test('v1 migration preserves its complete rollback layout and uses an explicit invertible floor mapping',()=>{
 const legacy=old.applyRoomCommand(old.createRoom(),{type:'add',id:'desk-1',kind:'lamp',x:450,y:300});const before=JSON.stringify(legacy);
 const migrated=room.migrateRoomV1(legacy);assert.equal(migrated.version,2);assert.equal(migrated.coordinateSystem,'meters-xz');assert.deepEqual(migrated.legacyLayout,legacy);assert.equal(JSON.stringify(legacy),before);
 assert.equal(migrated.furniture.find(f=>f.id==='desk-1').kind,'desk','old coincident IDs must not replace new interaction anchors');assert(migrated.furniture.some(f=>f.id==='legacy-desk-1')||migrated.migrationNotes.some(n=>n.includes('desk-1')));
 for(const point of [{x:0,y:210},{x:420,y:300},{x:840,y:420}]){const back=room.worldToLegacy(room.legacyToWorld(point));assert(Math.abs(back.x-point.x)<1e-9);assert(Math.abs(back.y-point.y)<1e-9);}
 room.validateRoom3D(migrated);assert.throws(()=>room.migrateRoomV1({...legacy,version:99}));
});
test('furniture edits use rotated footprints and leave room truth unchanged on overlap, wall or actor collision',()=>{
 const initial=room.createRoom3D(),before=JSON.stringify(initial);
 for(const cmd of [{type:'move',id:'desk-1',x:1,z:-3},{type:'move',id:'lamp-1',x:-5,z:-3},{type:'move',id:'bed-1',x:8.8,z:-3},{type:'move',id:'lamp-1',x:-3,z:1},{type:'rotate',id:'desk-1',rotation:45}])assert.throws(()=>room.applyRoom3DCommand(initial,cmd));
 assert.equal(JSON.stringify(initial),before);
 const moved=room.applyRoom3DCommand(initial,{type:'move',id:'desk-1',x:-5,z:-3.5});const rotated=room.applyRoom3DCommand(moved,{type:'rotate',id:'desk-1',rotation:90});const box=room.furnitureBounds(rotated.furniture.find(f=>f.id==='desk-1'));
 assert(Math.abs(box.maxX-box.minX-1.1)<1e-9);assert(Math.abs(box.maxZ-box.minZ-2.2)<1e-9);
 assert.deepEqual(room.undoRoom3D(room.undoRoom3D(rotated)).furniture,initial.furniture);
});
test('layout edit cancellation restores baseline, commit checks its revision and saved edits survive serialization',()=>{
 const initial=room.createRoom3D();let edit=room.beginRoomEdit(initial);edit=room.applyRoomEdit(edit,{type:'move',id:'lamp-1',x:-2,z:-4});
 assert.deepEqual(room.cancelRoomEdit(edit),initial);assert.equal(initial.furniture.find(f=>f.id==='lamp-1').x,-2.5);
 const changed=room.setRoom3DLighting(initial,'evening');assert.throws(()=>room.commitRoomEdit(edit,changed),/EDIT_STALE/);
 const saved=room.commitRoomEdit(edit,initial);assert.equal(saved.revision,saved.savedRevision);assert.equal(room.validateRoom3D(JSON.parse(JSON.stringify(saved))).furniture.find(f=>f.id==='lamp-1').x,-2);
 const undone=room.undoRoomEdit(edit);assert.deepEqual(undone.draft.furniture,initial.furniture);
});
test('editing undo is confined to its baseline and committing discards transaction history',()=>{
 const savedWithOldHistory=room.markRoom3DSaved(room.applyRoom3DCommand(room.createRoom3D(),{type:'move',id:'lamp-1',x:-2,z:-4}));assert.equal(savedWithOldHistory.undo.length,1);
 let edit=room.beginRoomEdit(savedWithOldHistory);assert.deepEqual(edit.baseline,savedWithOldHistory);assert.deepEqual(edit.draft.undo,[]);
 edit=room.undoRoomEdit(edit);assert.deepEqual(edit.draft.furniture,savedWithOldHistory.furniture);assert.deepEqual(room.cancelRoomEdit(edit),savedWithOldHistory);
 edit=room.applyRoomEdit(edit,{type:'move',id:'lamp-1',x:-1.5,z:-4});const committed=room.commitRoomEdit(edit,savedWithOldHistory);assert.deepEqual(committed.undo,[]);
 const reopened=room.undoRoomEdit(room.beginRoomEdit(committed));assert.deepEqual(reopened.draft.furniture,committed.furniture);assert.deepEqual(reopened.draft.undo,[]);assert.deepEqual(room.cancelRoomEdit(reopened),committed);
});
test('imported layout and undo data cannot bypass geometry checks, and history remains bounded',()=>{
 let state=room.createRoom3D();for(let i=0;i<45;i++)state=room.applyRoom3DCommand(state,{type:'move',id:'shell-1',x:5.5+(i%2)*0.1,z:4.5});assert.equal(state.undo.length,40);
 assert.throws(()=>room.validateRoom3D({...state,character:{x:99,z:0,facing:0}}));assert.throws(()=>room.validateRoom3D({...state,undo:[[{id:'bad',kind:'unknown',x:0,z:0,rotation:0}]]}));
 assert.throws(()=>room.placeRoomCharacter(state,{x:5,z:-3.3}));assert.throws(()=>room.setRoom3DLighting(state,'real-weather'));
 assert(room.isPositionWalkable(state,{x:-4,z:2.5}),'rugs are visual floor cover, not invisible blocking boxes');
});
