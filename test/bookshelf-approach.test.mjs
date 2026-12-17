import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const compiled = await build({ stdin: { contents: `
export { createRoom3D, validateRoom3D, hotspotsForRoom, furnitureBounds, furniture3DCatalog, isInsideBounds, isPositionWalkable, ROOM_BOUNDS } from './src/domain/Room3D.ts';
export { findRoute, validateRoute } from './src/domain/Navigation.ts';
`, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent' });
const { createRoom3D, validateRoom3D, hotspotsForRoom, furnitureBounds, furniture3DCatalog, isInsideBounds, isPositionWalkable, ROOM_BOUNDS, findRoute, validateRoute } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const readingPoint = (room, id = 'bookshelf-1') => {
  const point = hotspotsForRoom(room).find(hotspot => hotspot.furnitureId === id);
  assert.ok(point, 'an accessible shelf must retain its reading interaction');
  assert.equal(point.interaction, 'journal');
  return point;
};
const assertReachable = (room, point) => {
  const route = findRoute(room, room.character, point);
  assert.equal(route.ok, true, route.reason);
  assert.ok(validateRoute(room, route.path), 'the real host route must avoid walls and all furniture');
};
const assertReadingSpace = (room, point) => {
  assert.ok(isInsideBounds(point, ROOM_BOUNDS, 1.4), 'the seated head stays away from exterior walls');
  assert.ok(isPositionWalkable(room, point, 0.7), 'the seated pose has at least 0.7m clearance from every obstacle');
  assertReachable(room, point);
};

test('the default shelf reads inward with head/book space without changing the room or other hotspots', () => {
  const room = createRoom3D(), before = structuredClone(room), point = readingPoint(room);
  assert.ok(point.x > -7.6, 'reading must move away from the left wall instead of sitting at x=-8');
  assert.ok(point.z > -2.125, 'reading must sit farther out than the old walking approach');
  assertReadingSpace(room, point);
  assert.deepEqual(room, before, 'calculating approaches must not move furniture or the saved character');
  for (const item of room.furniture.filter(item => item.kind !== 'bookshelf')) {
    const spec = furniture3DCatalog[item.kind];
    if (!spec.interaction) continue;
    const box = furnitureBounds(item);
    const expected = [{ x: item.x, z: box.maxZ + .6 }, { x: box.maxX + .6, z: item.z }, { x: box.minX - .6, z: item.z }, { x: item.x, z: box.minZ - .6 }].find(point => isPositionWalkable(room, point));
    const actual = hotspotsForRoom(room).find(hotspot => hotspot.furnitureId === item.id);
    assert.deepEqual(actual && { x: actual.x, z: actual.z }, expected, `${item.kind} keeps its existing approach`);
  }
  assert.deepEqual(hotspotsForRoom(room).at(-1), { id: 'hotspot-window', interaction: 'sing', label: '窗边哼歌', x: -4, z: -4.7, radius: .45 });
});

test('all four rotations prefer the rendered shelf front when there is room', async t => {
  for (const rotation of [0, 90, 180, 270]) await t.test(`${rotation} degrees`, () => {
    const shelf = { id: 'reading-shelf', kind: 'bookshelf', x: -5, z: -2, rotation };
    const room = validateRoom3D({ ...createRoom3D(), furniture: [shelf] });
    const point = readingPoint(room, shelf.id), angle = -rotation * Math.PI / 180;
    const distance = furniture3DCatalog.bookshelf.depth / 2 + 1.35;
    assert.ok(Math.abs(point.x - (shelf.x + Math.sin(angle) * distance)) < 1e-8);
    assert.ok(Math.abs(point.z - (shelf.z + Math.cos(angle) * distance)) < 1e-8);
    assertReadingSpace(room, point);
  });
});

test('wall-side default shelves still find a roomy route after any quarter-turn', async t => {
  for (const rotation of [0, 90, 180, 270]) await t.test(`${rotation} degrees`, () => {
    const room = createRoom3D(); room.furniture.find(item => item.id === 'bookshelf-1').rotation = rotation;
    validateRoom3D(room); assertReadingSpace(room, readingPoint(room));
  });
});

test('a user-placed plant blocking the preferred seat selects a different collision-free approach', async t => {
  for (const rotation of [0, 90, 180, 270]) await t.test(`${rotation} degrees`, () => {
    const shelf = { id: 'reading-shelf', kind: 'bookshelf', x: -5, z: -2, rotation };
    const room = validateRoom3D({ ...createRoom3D(), furniture: [shelf] });
    const previous = readingPoint(room, shelf.id);
    room.furniture.push({ id: 'user-plant', kind: 'plant', rotation: 0, x: previous.x, z: previous.z });
    validateRoom3D(room);
    const point = readingPoint(room, shelf.id);
    assert.ok(Math.hypot(point.x - previous.x, point.z - previous.z) > .7);
    assertReadingSpace(room, point);
  });
});

test('a compact user layout falls back to a reachable walking-sized seat instead of losing reading', () => {
  const room = validateRoom3D({ ...createRoom3D(), character: { x: -5, z: -1.1, facing: 0 }, furniture: [
    { id: 'reading-shelf', kind: 'bookshelf', x: -5, z: -2, rotation: 0 },
    { id: 'front-sofa', kind: 'sofa', x: -5, z: 0, rotation: 0 },
    { id: 'back-sofa', kind: 'sofa', x: -5, z: -4, rotation: 0 },
    { id: 'left-sofa', kind: 'sofa', x: -7, z: -2, rotation: 90 },
    { id: 'right-sofa', kind: 'sofa', x: -3, z: -2, rotation: 90 },
  ] });
  const point = readingPoint(room, 'reading-shelf');
  assert.ok(isPositionWalkable(room, point));
  assert.equal(isPositionWalkable(room, point, .7), false, 'this fixture requires the compact-layout fallback');
  assertReachable(room, point);
});
