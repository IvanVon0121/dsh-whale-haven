import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule } from './client-loader.mjs';

function event(pointerId = 1, x = 120, y = 140) { return { pointerId, clientX: x, clientY: y, button: 0, preventDefault() {}, stopPropagation() { this.stopped = true; } }; }
async function fixture(t, editing = false) {
  const timers = new Map(); let timerId = 0;
  const { FallbackRoom } = await clientModule('export { FallbackRoom } from "./src/client/scene/FallbackRoom.tsx";', {
    setTimeout(callback, milliseconds) { const id = ++timerId; timers.set(id, { callback, milliseconds }); return id; }, clearTimeout(id) { timers.delete(id); },
  });
  const calls = [], captured = new Set(), node = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 360, height: 240 }), setPointerCapture(id) { captured.add(id); }, hasPointerCapture(id) { return captured.has(id); }, releasePointerCapture(id) { captured.delete(id); } };
  const props = { room: { revision: 1, lighting: 'day', character: { x: -3, z: 1 }, furniture: [{ id: 'desk-1', kind: 'desk', x: -5, z: -3, rotation: 0 }] }, editing,
    onWalk(point) { calls.push(['walk', point]); }, onCharacter() { calls.push(['touch']); }, onCharacterDrop(point) { calls.push(['drop', point]); }, onFurnitureSelect(id) { calls.push(['select', id]); }, onFurnitureMove(id, point) { calls.push(['move', id, point]); }, onHotspot(id) { calls.push(['hotspot', id]); } };
  let tree;
  await act(async () => { tree = Renderer.create(React.createElement(FallbackRoom, props), { createNodeMock(element) { return element.type === 'svg' ? node : null; } }); });
  t.after(async () => { if (tree) await act(async () => tree.unmount()); });
  return { calls, timers, captured, props, svg: () => tree.root.findByType('svg'), character: () => tree.root.findByProps({ 'aria-label': '大肥鱼互动，轻点摸摸，长按抓起' }),
    async start(pointerId = 1) { await act(async () => this.character().props.onPointerDown(event(pointerId))); return [...timers.values()].find(timer => timer.milliseconds === 450)?.callback; },
    async update(next) { await act(async () => tree.update(React.createElement(FallbackRoom, { ...props, ...next }))); },
    async unmount() { await act(async () => tree.unmount()); tree = undefined; } };
}

test('a short fallback tap produces only a touch and clears the long-press timer', async t => {
  const f = await fixture(t), stale = await f.start(); assert.equal(f.timers.size, 1);
  await act(async () => f.svg().props.onPointerUp(event())); assert.equal(f.timers.size, 0);
  await act(async () => f.character().props.onClick(event()));
  await act(async () => stale());
  assert.deepEqual(f.calls, [['touch']]); assert.equal(f.captured.size, 0);
});

test('a completed long press drops once at its original logical floor position and never taps afterwards', async t => {
  const f = await fixture(t), timer = await f.start(); await act(async () => timer());
  await act(async () => f.svg().props.onPointerUp(event()));
  await act(async () => f.character().props.onClick(event()));
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0][0], 'drop'); assert.equal(f.calls[0][1].x, -3); assert.equal(f.calls[0][1].z, 1); assert.equal(f.captured.size, 0);
});

test('a valid long press reports manual priority once before release and short or cancelled presses do not', async t => {
  const f = await fixture(t); await f.update({ onCharacterGrab() { f.calls.push(['grab']); } });
  const short = await f.start(); await act(async () => f.svg().props.onPointerUp(event())); await act(async () => short());
  assert.deepEqual(f.calls, []);
  const cancelled = await f.start(2); await act(async () => f.svg().props.onPointerCancel(event(2))); await act(async () => cancelled());
  assert.deepEqual(f.calls, []);
  const held = await f.start(3); await act(async () => held()); await act(async () => held());
  assert.deepEqual(f.calls, [['grab']], 'manual priority is reported at pickup, without waiting for the drop');
  await act(async () => f.svg().props.onPointerUp(event(3)));
  assert.equal(f.calls.length, 2); assert.equal(f.calls[1][0], 'drop');
});

test('moving before the hold threshold cancels pickup and does not become an accidental tap', async t => {
  const f = await fixture(t), stale = await f.start();
  await act(async () => f.svg().props.onPointerMove(event(1, 145, 140))); assert.equal(f.timers.size, 0);
  await act(async () => stale()); await act(async () => f.svg().props.onPointerUp(event(1, 145, 140)));
  await act(async () => f.character().props.onClick(event(1, 145, 140))); assert.deepEqual(f.calls, []);
});

test('held dragging translates to floor coordinates and emits a single checked drop intent', async t => {
  const f = await fixture(t), timer = await f.start(); await act(async () => timer());
  await act(async () => f.svg().props.onPointerMove(event(1, 240, 160)));
  await act(async () => f.svg().props.onPointerUp(event(1, 240, 160)));
  await act(async () => f.character().props.onClick(event(1, 240, 160)));
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0][0], 'drop'); assert.equal(f.calls[0][1].x, 3); assert.equal(f.calls[0][1].z, 2);
});

test('pointer cancellation or lost capture prevents both a drop and the synthetic follow-up click', async t => {
  for (const type of ['onPointerCancel', 'onLostPointerCapture']) {
    const f = await fixture(t), timer = await f.start(); await act(async () => timer());
    await act(async () => f.svg().props[type](event())); await act(async () => f.svg().props.onPointerUp(event()));
    await act(async () => f.character().props.onClick(event())); assert.deepEqual(f.calls, [], type);
    await f.start(2); await act(async () => f.svg().props.onPointerUp(event(2))); await act(async () => f.character().props.onClick(event(2)));
    assert.deepEqual(f.calls, [['touch']], 'a fresh deliberate tap remains usable');
  }
});

test('secondary pointers cannot move, cancel or release the primary held character', async t => {
  const f = await fixture(t), timer = await f.start(11);
  await act(async () => f.svg().props.onPointerCancel(event(12))); await act(async () => f.svg().props.onPointerUp(event(12)));
  await act(async () => timer()); await act(async () => f.svg().props.onPointerMove(event(12, 240, 160)));
  await act(async () => f.svg().props.onPointerUp(event(11))); assert.equal(f.calls.length, 1); assert.equal(f.calls[0][1].x, -3);
});

test('cancelling a character gesture does not swallow the next deliberate floor tap', async t => {
  const f = await fixture(t); await f.start(); await act(async () => f.svg().props.onPointerCancel(event()));
  await act(async () => f.svg().props.onPointerDown(event(2, 180, 120)));
  await act(async () => f.svg().props.onClick(event(2, 180, 120)));
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0][0], 'walk'); assert.equal(f.calls[0][1].x, 0); assert.equal(f.calls[0][1].z, 0);
});

test('editing disables character gestures and entering edit cancels an already held character', async t => {
  const blocked = await fixture(t, true); assert.equal(await blocked.start(), undefined);
  await act(async () => blocked.character().props.onClick(event())); await act(async () => blocked.character().props.onKeyDown({ key: 'Enter', preventDefault() {} }));
  assert.deepEqual(blocked.calls, []);
  const f = await fixture(t), timer = await f.start(); await act(async () => timer()); await f.update({ editing: true });
  await act(async () => f.svg().props.onPointerUp(event())); await act(async () => f.character().props.onClick(event())); assert.deepEqual(f.calls, []);
});

test('unmount clears the pending hold and a late scheduler callback cannot dispatch a gesture', async t => {
  const f = await fixture(t), stale = await f.start(); await f.unmount(); assert.equal(f.timers.size, 0);
  await act(async () => stale()); assert.deepEqual(f.calls, []);
});
