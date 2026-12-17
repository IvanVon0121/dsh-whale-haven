import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDomain } from './learning-loader.mjs';
const room = await loadDomain('Room3D'), extensions = await loadDomain('RoomHotspotExtensions'), actions = await loadDomain('RoomActions');

test('registered balcony rest extension contributes a reachable local action and completes through the existing action model', () => {
  const state = room.createRoom3D(), before = JSON.stringify(state), extra = extensions.extraRoomHotspots(state);
  assert.equal(extra.length, 1); assert.equal(extra[0].id, 'balcony-shell-rest'); assert.equal(extra[0].interaction, 'rest');
  const requested = actions.requestRoomAction(state, {kind:'interact',hotspotId:extra[0].id}, 'balcony-demo', 1000, undefined, extra);
  assert.equal(requested.status, 'moving');
  const completed = actions.advanceRoomAction(state, requested, 100, 30000, extra);
  assert.equal(completed.status, 'completed'); assert.equal(completed.interaction, 'rest');
  assert.equal(JSON.stringify(state), before);
});
test('removing the balcony shell removes only its extension, leaving the built-in room objects available', () => {
  const state = room.createRoom3D(); state.furniture = state.furniture.filter(item => item.kind !== 'shell');
  assert.equal(extensions.extraRoomHotspots(state).length, 0);
  assert.deepEqual(extensions.collectRoomHotspots(state), room.hotspotsForRoom(state));
});
test('moving a shell into another room does not create a misleading balcony action and blocked approaches are skipped', () => {
  const state = room.createRoom3D(), shell = state.furniture.find(item => item.kind === 'shell');
  shell.x = -4; shell.z = 3; assert.equal(extensions.extraRoomHotspots(state).length, 0);
  shell.x = 5.5; shell.z = 4.5;
  state.furniture.push({id:'fixture-plant',kind:'plant',x:5.5,z:3.8,rotation:0});
  const extra = extensions.extraRoomHotspots(state);
  assert.equal(extra.length, 1); assert(room.isPositionWalkable(state, extra[0]));
  assert.notDeepEqual({x:extra[0].x,z:extra[0].z}, {x:5.5,z:3.8});
});
