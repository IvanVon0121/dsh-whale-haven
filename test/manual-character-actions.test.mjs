import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule, deferred, view } from './client-loader.mjs';

const exports = 'export { SceneHome } from "./src/client/SceneHome.tsx"; export { RoomScene } from "./src/client/scene/RoomScene.tsx"; export { LocalHumming } from "./src/client/LocalHumming.ts";';
const module = await clientModule(exports);
function fixture() {
  const value = view(), calls = [], panels = [];
  value.scene = { room: { revision: 1, lighting: 'day', character: { x: -3, z: 1 }, furniture: [
    { id: 'bookshelf-1', kind: 'bookshelf', x: -8, z: -3, rotation: 0 }, { id: 'bed-1', kind: 'bed', x: 5, z: -3.3, rotation: 0 },
  ] }, editing: false, dirty: false, canUndo: false, hotspots: [] };
  let error;
  const controller = { async act(action) { calls.push(action); }, getSnapshot() { return { error }; } };
  return { value, calls, panels, controller, setError(value) { error = value; }, props: { view: value, controller, pending: false, quality: 'low', mode: '2d', visible: true, onPanel(panel) { panels.push(panel); }, onScreen() {}, onStatus() {} } };
}
async function mount(t, f, built = module) {
  let tree; await act(async () => { tree = Renderer.create(React.createElement(built.SceneHome, f.props)); });
  t.after(async () => { await act(async () => tree.unmount()); });
  return { tree, room: () => tree.root.findByType(built.RoomScene), async update(value) { await act(async () => tree.update(React.createElement(built.SceneHome, { ...f.props, view: value }))); } };
}

test('a delayed touch stop acknowledgement cannot override a newer walk, drop, hotspot or editor action', async t => {
  for (const newer of ['onWalk', 'onCharacterDrop', 'onHotspot', 'edit']) {
    const f = fixture(), stopped = deferred();
    f.controller.act = async action => { f.calls.push(action); if (action.type === 'scene.stop') await stopped.promise; };
    const m = await mount(t, f);
    await act(async () => m.room().props.onCharacter());
    assert.equal(m.room().props.characterActivity, undefined);
    await act(async () => newer === 'edit' ? m.tree.root.findAllByType('button').find(node => node.children.join('') === '布置小屋').props.onClick()
      : m.room().props[newer](newer === 'onHotspot' ? 'hotspot-bed-1' : { x: -3, z: 1 }));
    await act(async () => stopped.resolve());
    assert.equal(m.room().props.characterActivity, undefined, newer + ' keeps ownership after the old stop resolves');
    assert.equal(f.panels.length, 0);
  }
});

test('a failed stop never turns into a successful local touch animation', async t => {
  const f = fixture(); f.controller.act = async action => { f.calls.push(action); f.setError('host rejected stop'); };
  const m = await mount(t, f); await act(async () => m.room().props.onCharacter());
  assert.equal(m.room().props.characterActivity, undefined); assert.equal(f.calls.length, 1);
});

test('pickup stops host activity before drop and invalidates a pending touch acknowledgement', async t => {
  const f = fixture(), stopped = deferred();
  f.controller.act = async action => { f.calls.push(action); if (action.type === 'scene.stop') await stopped.promise; };
  const m = await mount(t, f);
  await act(async () => m.room().props.onCharacter());
  await act(async () => m.room().props.onCharacterGrab());
  assert.deepEqual(f.calls.map(action => action.type), ['scene.stop', 'scene.stop']);
  assert.equal(m.room().props.characterActivity, undefined);
  await act(async () => stopped.resolve());
  assert.equal(m.room().props.characterActivity, undefined, 'a held actor must not regain an earlier touch after the host replies');
  await act(async () => m.room().props.onCharacterDrop({ x: -3, z: 1 }));
  assert.equal(f.calls.at(-1).type, 'scene.drop');
  assert.equal(f.panels.length, 0);
});

test('touch survives an unrelated snapshot and stale expiry cannot erase a new reading action', async t => {
  const callbacks = new Map(); let nextId = 0;
  const built = await clientModule(exports, { setTimeout(callback, milliseconds) { callbacks.set(++nextId, { callback, milliseconds }); return nextId; }, clearTimeout() {} });
  const f = fixture(), m = await mount(t, f, built);
  await act(async () => m.room().props.onCharacter());
  const touch = m.room().props.characterActivity, expiry = [...callbacks.values()].find(timer => timer.milliseconds === 2400);
  assert.equal(touch.kind, 'touch'); assert(expiry);
  await m.update({ ...f.value, revision: 2 }); assert.equal(m.room().props.characterActivity.id, touch.id);
  assert.equal([...callbacks.values()].filter(timer => timer.milliseconds === 2400).length, 1, 'unrelated snapshots do not restart the bed-recovery allowance');
  const reading = { ...f.value, scene: { ...f.value.scene, lastInteraction: { eventId: 'manual-book-arrived', requestId: 'book-route', interaction: 'journal', hotspotId: 'hotspot-bookshelf-1', furnitureId: 'bookshelf-1', startedAt: 4000 } } };
  await m.update(reading); assert.equal(m.room().props.characterActivity.kind, 'read');
  await act(async () => expiry.callback()); assert.equal(m.room().props.characterActivity.id, 'manual-book-arrived');
  assert.equal(f.panels.length, 0);
});

test('manual bookshelf reading starts after its actual arrival event and does not open the journal panel', async t => {
  const f = fixture(), m = await mount(t, f);
  await act(async () => m.room().props.onHotspot('hotspot-bookshelf-1'));
  assert.equal(f.calls.at(-1).type, 'scene.interact'); assert.equal(m.room().props.characterActivity, undefined);
  const event = { eventId: 'book-arrival', requestId: 'book-route', interaction: 'journal', hotspotId: 'hotspot-bookshelf-1', furnitureId: 'bookshelf-1', startedAt: 4500 };
  await m.update({ ...f.value, scene: { ...f.value.scene, lastInteraction: event } });
  const reading = m.room().props.characterActivity;
  assert.equal(reading.kind, 'read'); assert.equal(reading.startedAt, 4500); assert.equal(reading.furnitureId, 'bookshelf-1'); assert.equal(f.panels.length, 0);
  await m.update({ ...f.value, scene: { ...f.value.scene, lastInteraction: { ...event } } });
  assert.equal(m.room().props.characterActivity.id, reading.id, 'a snapshot does not restart the page cycle');
});

test('other journal, learning and bed interactions keep their existing responsibilities', async t => {
  const f = fixture(), m = await mount(t, f);
  for (const kind of ['journal', 'learning', 'rest']) {
    const event = { eventId: 'arrived-' + kind, requestId: kind, interaction: kind, hotspotId: 'custom-' + kind, furnitureId: kind === 'rest' ? 'bed-1' : undefined, startedAt: 1000 };
    await m.update({ ...f.value, scene: { ...f.value.scene, lastInteraction: event } });
    if (kind === 'rest') assert.equal(m.room().props.characterActivity.kind, 'rest');
    else assert.equal(f.panels.at(-1), kind);
  }
});

test('touch humming allocates nothing by default and emits exactly two finite tones after explicit enable', async () => {
  let constructed = 0, closed = 0, disconnected = 0; const tones = [], timers = [];
  class AudioContext {
    state = 'running'; currentTime = 5; destination = {};
    constructor() { constructed++; }
    async resume() {}
    async close() { closed++; this.state = 'closed'; }
    createOscillator() { const tone = { frequency: { value: 0 }, starts: [], stops: [], connect() {}, disconnect() { disconnected++; }, start(at) { this.starts.push(at); }, stop(at) { this.stops.push(at); } }; tones.push(tone); return tone; }
    createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() { disconnected++; } }; }
  }
  const built = await clientModule(exports, { AudioContext, setTimeout(callback, milliseconds) { timers.push(milliseconds); return timers.length; }, clearTimeout() {} });
  const sound = new built.LocalHumming(); sound.playTouch(); assert.equal(constructed, 0); assert.equal(tones.length, 0);
  assert.equal(await sound.enable(), true); sound.playTouch(); assert.equal(constructed, 1); assert.equal(tones.length, 2); assert.deepEqual(timers, []);
  assert(tones.every(tone => tone.starts.length === 1 && tone.stops[0] > tone.starts[0] && tone.stops[0] <= 5.5));
  sound.stop(); assert(tones.every(tone => tone.stops.length === 2)); assert(disconnected >= 4);
  await sound.dispose(); assert.equal(closed, 1);
});
