import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Vector3 } from 'three';

// In-memory source fixture: real scene navigation, collision checks and receipts.
const compiled = await build({ stdin: { contents: `
export { WhaleLifeService } from './src/host/WhaleLifeService.ts';
export { RoomSceneService } from './src/host/RoomSceneService.ts';
export { PrivateStore } from './src/domain/Storage.ts';
export { createRoom } from './src/domain/Room.ts';
export { createRoom3D, validateRoom3D, isPositionWalkable, furniture3DCatalog } from './src/domain/Room3D.ts';
export { isSegmentWalkable } from './src/domain/Navigation.ts';
export { defaultLifeSettings } from './src/domain/Life.ts';
`, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', target: 'node24' });
const { WhaleLifeService, RoomSceneService, PrivateStore, createRoom, createRoom3D, validateRoom3D, isPositionWalkable,
  furniture3DCatalog, isSegmentWalkable, defaultLifeSettings } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const conditions = { visible: true, typing: false, busy: false, lastManualAt: 0 };
const closePoint = (actual, expected) => {
  assert.ok(Math.abs(actual.x - expected.x) < 1e-8, `x ${actual.x} should equal ${expected.x}`);
  assert.ok(Math.abs(actual.z - expected.z) < 1e-8, `z ${actual.z} should equal ${expected.z}`);
};
const frontDistance = furniture3DCatalog.bookshelf.depth / 2 + 1.35;

async function fixture(t, { rotation = 0, blocked = false, beforeWalk, roomState } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'whale-life-target-'));
  const shelf = roomState?.furniture.find(item => item.kind === 'bookshelf') ?? { id: 'reading-shelf', kind: 'bookshelf', x: -5, z: -2, rotation };
  // ThreeRuntime renders the open face along local +Z and rotates around Y by
  // -rotation. Use Three's own transform to check the world-space front.
  const normal = new Vector3(0, 0, 1).applyAxisAngle(new Vector3(0, 1, 0), -shelf.rotation * Math.PI / 180);
  const front = { x: shelf.x + normal.x * frontDistance, z: shelf.z + normal.z * frontDistance };
  const room = validateRoom3D(roomState ?? { ...createRoom3D(), character: { x: -3, z: 2, facing: 0 },
    furniture: [shelf, ...(blocked ? [{ id: 'front-plant', kind: 'plant', rotation: 0, ...front }] : [])] });
  let now = Date.parse('2026-12-01T09:00:00+08:00');
  const store = new PrivateStore(join(root, 'private')); await store.init();
  await store.write('room3d/state', { ...room, operationReceipts: [] });
  const scene = new RoomSceneService(store, { clock: () => now, timers: { set: () => 1, clear() {} } }); await scene.load(createRoom());
  const scenePort = { snapshot: () => scene.snapshot(), async act(action) { if (action.type === 'scene.walk') await beforeWalk?.(scene, action); return scene.act(action); } };
  const life = new WhaleLifeService(store, scenePort, { clock: () => now }); await life.load();
  t.after(async () => { await life.dispose(); await scene.dispose(); await rm(root, { recursive: true, force: true }); });
  await life.configure({ ...defaultLifeSettings, enabled: true, modelEnabled: false });
  return { scene, life, store, room, shelf, front, normal,
    async begin() { await life.tick(conditions); },
    async arrive() { now += 30_000; await life.tick(conditions); },
  };
}
function assertHostRoute(scene, expected) {
  const view = scene.snapshot(), action = view.action;
  assert.equal(action.kind, 'move'); assert.equal(action.status, 'moving'); closePoint(action.target, expected);
  assert.ok(isPositionWalkable(view.room, action.target)); assert.ok(action.path.length >= 2);
  closePoint(action.path.at(-1), expected);
  for (let i = 1; i < action.path.length; i++) assert.ok(isSegmentWalkable(view.room, action.path[i - 1], action.path[i]), `segment ${i} must remain collision-free`);
}

test('autonomous reading uses the same roomy hotspot as manual interaction and begins only after a real route arrives', async t => {
  const f = await fixture(t);
  const hotspot = f.scene.snapshot().hotspots.find(h => h.furnitureId === f.shelf.id);
  closePoint(hotspot, f.front);
  await f.begin(); assertHostRoute(f.scene, hotspot);
  assert.equal(f.life.snapshot().active.furnitureId, f.shelf.id); assert.equal(f.life.snapshot().active.phase, 'moving');
  await f.arrive();
  const saved = await f.store.readRequired('room3d/state');
  closePoint(saved.character, f.front); assert.equal(saved.operationReceipts.at(-1).action.status, 'completed');
  assert.equal(f.life.snapshot().active.phase, 'active'); assert.equal(f.life.snapshot().active.kind, 'read');
  assert.equal(f.life.snapshot().diaries.length, 0, 'reaching a shelf is not yet a completed reading session');
});

test('autonomous reading keeps the default shelf inward seat instead of overriding it with an old wall-side front', async t => {
  const f = await fixture(t, { roomState: createRoom3D() });
  const hotspot = f.scene.snapshot().hotspots.find(h => h.furnitureId === f.shelf.id);
  assert.ok(hotspot.x > -7.6, 'manual reading has moved inward from the left wall');
  assert.ok(isPositionWalkable(f.room, hotspot, .7));
  await f.begin(); assertHostRoute(f.scene, hotspot);
  await f.arrive(); closePoint(f.scene.snapshot().room.character, hotspot);
  assert.equal(f.life.snapshot().active.phase, 'active');
});

test('all quarter-turn shelf fronts agree with ThreeRuntime rotation and retain valid host paths', async t => {
  const directions = [{ rotation: 0, x: 0, z: 1 }, { rotation: 90, x: -1, z: 0 }, { rotation: 180, x: 0, z: -1 }, { rotation: 270, x: 1, z: 0 }];
  for (const direction of directions) await t.test(`${direction.rotation} degrees`, async t => {
    const f = await fixture(t, direction); assert.ok(Math.abs(f.normal.x - direction.x) < 1e-8); assert.ok(Math.abs(f.normal.z - direction.z) < 1e-8);
    closePoint(f.scene.snapshot().hotspots.find(h => h.furnitureId === f.shelf.id), f.front);
    await f.begin(); assertHostRoute(f.scene, { x: f.shelf.x + direction.x * frontDistance, z: f.shelf.z + direction.z * frontDistance });
    await f.arrive(); closePoint(f.scene.snapshot().room.character, f.front); assert.equal(f.life.snapshot().active.phase, 'active');
  });
});

test('an obstructed front falls back to an existing reachable hotspot for each rotation', async t => {
  for (const rotation of [0, 90, 180, 270]) await t.test(`${rotation} degrees`, async t => {
    const f = await fixture(t, { rotation, blocked: true });
    assert.equal(isPositionWalkable(f.room, f.front), false);
    const fallback = f.scene.snapshot().hotspots.find(h => h.furnitureId === f.shelf.id); assert.ok(fallback);
    assert.ok(isPositionWalkable(f.room, fallback));
    await f.begin(); assertHostRoute(f.scene, fallback);
    await f.arrive(); closePoint(f.scene.snapshot().room.character, fallback); assert.equal(f.life.snapshot().active.phase, 'active');
  });
});

test('a newly blocked chosen front is rejected by the host rather than bypassing collision validation', async t => {
  const f = await fixture(t, { beforeWalk: async (scene, action) => {
    await scene.act({ type: 'scene.edit' });
    await scene.act({ type: 'scene.add', kind: 'plant', x: action.x, z: action.z });
    await scene.act({ type: 'scene.save' });
  } });
  const original = { ...f.scene.snapshot().room.character }; await f.begin();
  const view = f.scene.snapshot(); assert.equal(view.action.status, 'failed'); assert.equal(isPositionWalkable(view.room, view.action.target), false);
  closePoint(view.room.character, original); assert.equal(f.life.snapshot().active, undefined);
  assert.equal(f.life.snapshot().recent[0].status, 'interrupted'); assert.equal(f.life.snapshot().diaries.length, 0);
});
