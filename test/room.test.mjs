import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import * as room from '../lib/Room.js';
test('furniture commands undo positions and removal order after a serialized restart', () => {
  const original = room.createRoom();
  let state = room.applyRoomCommand(original, { type: 'move', id: 'lamp-1', x: 600, y: 270 });
  state = room.applyRoomCommand(state, { type: 'remove', id: 'plant-1' });
  state = room.validateRoom(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(room.undoRoom(room.undoRoom(state)).furniture, original.furniture);
  assert.equal(original.furniture[0].x, 640);
  const saved = room.markRoomSaved(state); assert.equal(saved.savedRevision, saved.revision);
});
test('invalid furniture commands never partially modify the source layout', () => {
  const original = room.createRoom(), before = JSON.stringify(original);
  for (const command of [{ type: 'add', id: 'lamp-1', kind: 'lamp', x: 500, y: 300 }, { type: 'move', id: 'lamp-1', x: -1, y: 300 }, { type: 'move', id: 'missing', x: 400, y: 300 }, { type: 'add', id: 'new', kind: 'unknown', x: 300, y: 300 }]) assert.throws(() => room.applyRoomCommand(original, command));
  assert.equal(JSON.stringify(original), before);
  assert.throws(() => room.validateRoom({ ...original, undo: [{ type: 'move', id: 'missing', x: 200, y: 300 }] }));
});
test('bounded undo history and public SVG serialization preserve valid room geometry', async () => {
  let state = room.createRoom();
  for (let i = 0; i < 50; i++) state = room.applyRoomCommand(state, { type: 'move', id: 'lamp-1', x: 500 + i, y: 280 });
  assert.equal(state.undo.length, 40);
  const svg = await room.roomSvg(state), doc = new DOMParser({ onError: () => { throw new Error('invalid XML'); } }).parseFromString(svg, 'application/xml');
  assert.equal(doc.documentElement.getAttribute('viewBox'), '0 0 840 420');
  assert(doc.getElementsByTagName('ellipse').length >= 3);
  assert.match(svg, /台灯/);
});
