import test from 'node:test';
import assert from 'node:assert/strict';
import {loadDomain} from './learning-loader.mjs';
const room=await loadDomain('Room3D'),nav=await loadDomain('Navigation'),actions=await loadDomain('RoomActions');

test('all three areas are reachable through real door gaps and routes cannot cut partition corners',()=>{
 const state=room.createRoom3D();for(const target of [{x:7,z:-5},{x:6,z:4.5},{x:-4,z:-4.7}]){const route=nav.findRoute(state,state.character,target);assert.equal(route.ok,true);assert(nav.validateRoute(state,route.path));assert.deepEqual(route.path.at(-1),target);assert(route.length>=nav.distanceXZ(state.character,target));}
 assert.equal(nav.isSegmentWalkable(state,{x:0.4,z:0.4},{x:1.6,z:1.6}),false);
 assert.equal(nav.findRoute(state,state.character,{x:5,z:-3.3}).code,'TARGET_BLOCKED');assert.equal(nav.findRoute(state,state.character,{x:99,z:0}).code,'TARGET_BLOCKED');assert.equal(nav.findRoute(state,{x:5,z:-3.3},{x:0,z:0}).code,'START_BLOCKED');
});
test('narrow routes blocked by valid furniture fail rather than teleport or clip through door sides',()=>{
 let state=room.createRoom3D();state=room.applyRoom3DCommand(state,{type:'add',item:{id:'door-blocker-a',kind:'bookshelf',x:1,z:0,rotation:90}});state=room.applyRoom3DCommand(state,{type:'add',item:{id:'door-blocker-b',kind:'bookshelf',x:5.75,z:1,rotation:0}});
 const route=nav.findRoute(state,state.character,{x:4,z:0});assert.equal(route.ok,false);assert.equal(route.code,'NO_ROUTE');assert.deepEqual(route.path,[]);
 const budget=nav.findRoute(room.createRoom3D(),{x:-3,z:1},{x:7,z:-5},{maxVisited:1});assert.equal(budget.ok,false);assert.match(budget.reason,/预算/);
});
test('stable operation ids are idempotent and an interaction completes only after actual movement',()=>{
 const state=room.createRoom3D();let action=actions.requestRoomAction(state,{kind:'interact',hotspotId:'hotspot-bed-1'},'request-bed',1000);assert.equal(action.status,'moving');assert.equal(action.interaction,'rest');
 assert.deepEqual(actions.requestRoomAction(state,{kind:'interact',hotspotId:'hotspot-bed-1'},'request-bed',5000,action),action);assert.throws(()=>actions.requestRoomAction(state,{kind:'move',target:{x:0,z:0}},'request-bed',5000,action),/ID_CONFLICT/);
 action=actions.advanceRoomAction(state,action,0.5,1500);assert.equal(action.status,'moving');assert(nav.distanceXZ(action.position,state.character)>0);const stopped=actions.cancelRoomAction(action,1600);assert.equal(stopped.status,'cancelled');assert.deepEqual(actions.advanceRoomAction(state,stopped,100,9000),stopped);
 const completed=actions.advanceRoomAction(state,action,100,9000);assert.equal(completed.status,'completed');assert.deepEqual(completed.position,completed.target);assert.equal(completed.completedAt,9000);
 const badDrop=actions.dropCharacter(state,{x:5,z:-3},'bad-drop',2000);assert.equal(badDrop.status,'failed');assert.deepEqual(state.character,{x:-3,z:1,facing:0});const goodDrop=actions.dropCharacter(state,{x:6,z:4},'good-drop',2000);assert.equal(goodDrop.status,'completed');assert.deepEqual(goodDrop.position,{x:6,z:4});
 assert.throws(()=>actions.requestRoomAction(state,{kind:'move',target:{x:NaN,z:0}},'nan',2000),/TARGET_INVALID/);
});
test('a layout change invalidates a route, replans around the new obstacle and removal cancels the old hotspot',()=>{
 const original=room.createRoom3D();const moving=actions.requestRoomAction(original,{kind:'move',target:{x:-6,z:1}},'walk',1000);assert.equal(moving.status,'moving');
 const changed=room.applyRoom3DCommand(original,{type:'add',item:{id:'new-table',kind:'table',x:-4.5,z:1,rotation:0}});const replanned=actions.advanceRoomAction(changed,moving,0.5,1500);assert.equal(replanned.status,'moving');assert.equal(replanned.roomRevision,changed.revision);assert(nav.validateRoute(changed,replanned.path));assert(room.isPositionWalkable(changed,replanned.position));assert(replanned.path.length>2);
 const rest=actions.requestRoomAction(original,{kind:'interact',hotspotId:'hotspot-bed-1'},'rest',1000);const noBed=room.applyRoom3DCommand(original,{type:'remove',id:'bed-1'});const failed=actions.replanRoomAction(noBed,rest,1100);assert.equal(failed.status,'failed');assert.match(failed.reason,/移除/);assert.deepEqual(failed.position,rest.position);
 assert.throws(()=>actions.actionPositionAt(original,rest,999),/CLOCK_REWIND/);
});


test('continuous collision rejects a barely grazed wall corner even when both endpoints are clear',()=>{
 const state=room.createRoom3D(),radius=room.CHARACTER_RADIUS,s=(radius-0.000001)/Math.sqrt(2),corner={x:0.9,z:-1},centre={x:corner.x-s,z:corner.z+s},u=1/Math.sqrt(2),length=0.25;
 const from={x:centre.x-u*length*0.43,z:centre.z-u*length*0.43},to={x:centre.x+u*length*0.57,z:centre.z+u*length*0.57};
 assert(room.isPositionWalkable(state,from));assert(room.isPositionWalkable(state,to));assert.equal(nav.isSegmentWalkable(state,from,to),false);
});
