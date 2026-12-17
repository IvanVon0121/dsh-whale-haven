import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule, deferred, view } from './client-loader.mjs';
import { loadDomain } from './learning-loader.mjs';

// Compile these owning sources directly: the check does not accidentally exercise an older lib/ build.
const built = await build({ entryPoints: [fileURLToPath(new URL('../src/host/RoomSceneService.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', write: false, target: 'node24', logLevel: 'silent' });
const { RoomSceneService } = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
const { PrivateStore } = await loadDomain('Storage'), { createRoom } = await loadDomain('Room');
async function sceneFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'whale-life-interactions-')); let now = 1000, timerId = 0;
  const store = new PrivateStore(root); await store.init(); const legacy = createRoom(), notices = [], timers = new Map();
  const options = { clock: () => now, onChange: state => notices.push(state), timers: { set: callback => { timers.set(++timerId, callback); return timerId; }, clear: id => timers.delete(id) } };
  const scene = new RoomSceneService(store, options); await scene.load(legacy);
  t.after(async () => { await scene.dispose(); await rm(root, { recursive: true, force: true }); });
  return { scene, store, legacy, options, notices, setNow(value) { now = value; } };
}
function arrivalTime(state) {
  return state.motion.startedAt + state.motion.path.slice(1).reduce((sum, point, index) => sum + Math.hypot(point.x - state.motion.path[index].x, point.z - state.motion.path[index].z), 0) / state.motion.speed * 1000 + 10;
}

for (const [name, hotspotId, kind, furnitureId] of [['bed', 'hotspot-bed-1', 'rest', 'bed-1'], ['window', 'hotspot-window', 'sing', undefined]]) {
  test(`the real ${name} publishes its local action only after arrival, with no replay on finish or restart`, async t => {
    const f = await sceneFixture(t), id = `arrive-${name}`;
    let state = await f.scene.act({ type: 'scene.interact', hotspotId, requestId: id });
    assert.equal(state.action.status, 'moving'); assert.equal(state.lastInteraction, undefined);
    f.setNow(1001); state = await f.scene.act({ type: 'scene.finish', requestId: id });
    assert.equal(state.action.status, 'moving'); assert.equal(state.lastInteraction, undefined, 'a premature renderer callback is not arrival evidence');
    const arrivedAt = arrivalTime(state); f.setNow(arrivedAt); state = await f.scene.act({ type: 'scene.finish', requestId: id });
    assert.equal(state.action.status, 'completed'); assert.equal(state.motion, undefined);
    assert.equal(state.lastInteraction.interaction, kind); assert.equal(state.lastInteraction.furnitureId, furnitureId);
    assert.equal(state.lastInteraction.startedAt, arrivedAt); assert.equal(state.lastInteraction.requestId, id);
    const event = state.lastInteraction, notifications = f.notices.length;
    await f.scene.act({ type: 'scene.finish', requestId: id });
    assert.deepEqual(f.scene.snapshot().lastInteraction, event); assert.equal(f.notices.length, notifications);
    const restarted = new RoomSceneService(f.store, f.options);
    try {
      await restarted.load(f.legacy, false); assert.equal(restarted.snapshot().lastInteraction, undefined);
      state = await restarted.act({ type: 'scene.interact', hotspotId, requestId: id });
      assert.equal(state.lastInteraction, undefined); assert.equal(state.motion, undefined);
    } finally { await restarted.dispose(); }
  });
}

test('stop and entering furniture edit publish the clearing of a completed life interaction', async t => {
  for (const operation of ['scene.stop', 'scene.edit']) {
    const f = await sceneFixture(t), requestId = `before-${operation.replace(".", "-")}`;
    const route = await f.scene.act({ type: 'scene.interact', hotspotId: 'hotspot-bed-1', requestId });
    f.setNow(arrivalTime(route)); await f.scene.act({ type: 'scene.finish', requestId });
    assert.equal(f.notices.at(-1).lastInteraction.interaction, 'rest');
    const state = await f.scene.act({ type: operation });
    assert.equal(state.lastInteraction, undefined); assert.equal(f.notices.at(-1).lastInteraction, undefined, 'remote observers also receive the cleared state');
    assert.equal(state.editing, operation === 'scene.edit');
  }
});

const { SceneHome, RoomScene, RoomEnvironmentPanel } = await clientModule('export { SceneHome } from "./src/client/SceneHome.tsx"; export { RoomScene } from "./src/client/scene/RoomScene.tsx"; export { RoomEnvironmentPanel } from "./src/client/RoomEnvironmentPanel.tsx";', { crypto: { randomUUID: () => 'life-client-fixture' } });
function homeFixture() {
  const value = view();
  value.scene = { room: { revision: 1, lighting: 'day', character: { x: -3, z: 1 }, furniture: [{ id: 'bed-1', kind: 'bed', x: 5, z: -3.3, rotation: 0 }] }, editing: false, dirty: false, canUndo: false, hotspots: [] };
  const calls = [], panels = [], chats = [];
  const controller = { async act(action) { calls.push(action); }, async reload() {}, async chat(...args) { chats.push(args); } };
  return { value, calls, panels, chats, controller, props: { controller, view: value, pending: false, quality: 'low', mode: '2d', visible: true, onPanel: panel => panels.push(panel), onScreen() {}, onStatus() {} } };
}

test('clicking the character waits for stop before a local touch response and never opens chat or invokes a model', async t => {
  const f = homeFixture(), stopped = deferred(); f.controller.act = action => { f.calls.push(action); return stopped.promise; }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(SceneHome, f.props)); }); t.after(async () => { await act(async () => tree.unmount()); });
  await act(async () => tree.root.findByType(RoomScene).props.onCharacter());
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].type, 'scene.stop');
  assert.equal(tree.root.findByType(RoomScene).props.characterActivity, undefined, 'no touch response while the stop request is still pending');
  await act(async () => stopped.resolve());
  const activity = tree.root.findByType(RoomScene).props.characterActivity;
  assert.equal(activity.kind, 'touch'); assert(Number.isFinite(activity.startedAt));
  assert.equal(f.panels.length, 0); assert.equal(f.chats.length, 0);
});

test('completed life events reach the renderer once, while walk/drop clear them without opening a panel', async t => {
  const f = homeFixture(); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(SceneHome, f.props)); }); t.after(async () => { await act(async () => tree.unmount()); });
  for (const [kind, eventId, clear] of [['rest', 'rest-event', 'onWalk'], ['sing', 'sing-event', 'onCharacterDrop']]) {
    const next = { ...f.value, scene: { ...f.value.scene, lastInteraction: { eventId, requestId: eventId, interaction: kind, hotspotId: kind === 'rest' ? 'hotspot-bed-1' : 'hotspot-window', furnitureId: kind === 'rest' ? 'bed-1' : undefined, startedAt: 2000 } } };
    await act(async () => tree.update(React.createElement(SceneHome, { ...f.props, view: next })));
    const activity = tree.root.findByType(RoomScene).props.characterActivity;
    assert.equal(activity.kind, kind); assert.equal(activity.id, eventId); assert.equal(activity.startedAt, 2000);
    assert.equal(activity.furnitureId, kind === 'rest' ? 'bed-1' : undefined);
    await act(async () => tree.update(React.createElement(SceneHome, { ...f.props, view: { ...next } })));
    assert.equal(tree.root.findByType(RoomScene).props.characterActivity, activity, 'ordinary rerenders retain the existing event');
    await act(async () => tree.root.findByType(RoomScene).props[clear]({ x: -3, z: 0, futureMetadata: 'must remain local' }));
    assert.equal(tree.root.findByType(RoomScene).props.characterActivity, undefined);
    assert.equal(f.calls.at(-1).type, clear === 'onWalk' ? 'scene.walk' : 'scene.drop');
    assert.equal(f.calls.at(-1).futureMetadata, undefined);
  }
  assert.equal(f.panels.length, 0); assert.equal(f.chats.length, 0);
});

test('humming allocates no audio by default and stops active tones when the page becomes hidden', async t => {
  let constructed = 0, resumed = 0, closed = 0, disconnected = 0; const tones = [];
  class AudioContext {
    state = 'running'; currentTime = 0; destination = {};
    constructor() { constructed++; }
    async resume() { resumed++; }
    async close() { this.state = 'closed'; closed++; }
    createOscillator() { const tone = { frequency: { value: 0 }, startCount: 0, stopCount: 0, connect() {}, disconnect() { disconnected++; }, start() { this.startCount++; }, stop() { this.stopCount++; } }; tones.push(tone); return tone; }
    createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() { disconnected++; } }; }
  }
  const module = await clientModule('export { SceneHome } from "./src/client/SceneHome.tsx"; export { RoomEnvironmentPanel } from "./src/client/RoomEnvironmentPanel.tsx";', { AudioContext });
  const f = homeFixture(); f.value.scene.lastInteraction = { eventId: 'sound-song', requestId: 'sound-song', interaction: 'sing', hotspotId: 'hotspot-window', startedAt: 2000 };
  let tree; await act(async () => { tree = Renderer.create(React.createElement(module.SceneHome, f.props)); });
  t.after(async () => { if (tree) await act(async () => tree.unmount()); });
  assert.equal(constructed, 0); assert.equal(tones.length, 0);
  const environment = tree.root.findAllByType('button').find(node => node.children.join('') === '窗外与光线');
  await act(async () => environment.props.onClick());
  await act(async () => tree.root.findByType(module.RoomEnvironmentPanel).props.onSound());
  assert.equal(constructed, 1); assert.equal(resumed, 1); assert.equal(tones.length, 6); assert(tones.every(tone => tone.startCount === 1));
  const before = tones.reduce((sum, tone) => sum + tone.stopCount, 0);
  await act(async () => tree.update(React.createElement(module.SceneHome, { ...f.props, visible: false })));
  assert.equal(tones.length, 6); assert(tones.reduce((sum, tone) => sum + tone.stopCount, 0) > before); assert(disconnected >= 12);
  await act(async () => tree.unmount()); tree = undefined;
  assert.equal(closed, 1); assert.equal(f.chats.length, 0);
});
