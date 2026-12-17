import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import * as Three from 'three';

// Run the actual room, motion and pointer handlers with a renderer boundary;
// no WebGL context, image request, emitted bundle or production export is needed.
const sourceUrl = new URL('../src/client/scene/ThreeRuntime.ts', import.meta.url);
const compiled = await build({ stdin: { contents: `${await readFile(sourceUrl, 'utf8')}\nexport { ThreeRoom };`, resolveDir: fileURLToPath(new URL('.', sourceUrl)), loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', write: false, external: ['three'] });
function pointer(pointerId = 1, x = 100, y = 120) { return { pointerId, clientX: x, clientY: y, button: 0, preventDefault() {} }; }
function fixture(t, { sleeping = true, reducedMotion = false } = {}) {
  let clock = 10000, timerId = 0, frameId = 0;
  const timers = new Map(), frames = new Map(), intersections = [], calls = [];
  class Canvas extends EventTarget {
    style = {}; attributes = {}; captured = new Set(); width = 0; height = 0;
    setAttribute(key, value) { this.attributes[key] = value; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 600 }; }
    getContext() { return { fillText() {}, strokeText() {}, clearRect() {}, drawImage() {} }; }
    setPointerCapture(id) { this.captured.add(id); }
    hasPointerCapture(id) { return this.captured.has(id); }
    releasePointerCapture(id) { this.captured.delete(id); }
    remove() { this.removed = true; }
  }
  class Renderer {
    domElement = new Canvas(); shadowMap = {}; info = { memory: { geometries: 0, textures: 0 }, render: { calls: 0 } }; pixelRatio = 1;
    setPixelRatio(value) { this.pixelRatio = value; } getPixelRatio() { return this.pixelRatio; }
    setSize() {} render() {} dispose() {} forceContextLoss() {}
  }
  const document = new EventTarget(); document.visibilityState = 'visible'; document.createElement = () => new Canvas();
  const module = { exports: {} };
  vm.runInNewContext(compiled.outputFiles[0].text, { module, exports: module.exports, require: createRequire(import.meta.url), console, document,
    window: { devicePixelRatio: 1, matchMedia: () => ({ matches: reducedMotion }) },
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { constructor(callback) { this.callback = callback; intersections.push(this); } observe() {} disconnect() { this.closed = true; } },
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; }, cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(callback, milliseconds) { timers.set(++timerId, { callback, milliseconds }); return timerId; }, clearTimeout(id) { timers.delete(id); },
    Date: class extends Date { static now() { return clock; } },
  });
  let room;
  const props = { room: { revision: 1, lighting: 'day', character: { x: 0, z: 1 }, furniture: [{ id: 'bed', kind: 'bed', x: 3, z: 1, rotation: 0 }] }, reducedMotion,
    ...(sleeping ? { characterActivity: { id: 'rest', kind: 'rest', startedAt: 0, furnitureId: 'bed' } } : {}),
    onWalk: point => calls.push(['walk', point]), onCharacter: () => calls.push(['touch']),
    onCharacterGrab() { calls.push(['grab']); props.characterActivity = undefined; room.update(props); },
    onCharacterDrop: point => calls.push(['drop', point]), onFurnitureSelect() {}, onFurnitureMove() {}, onHotspot() {},
  };
  room = new module.exports.ThreeRoom({ ...Three, WebGLRenderer: Renderer }, { appendChild() {}, getBoundingClientRect: () => ({ width: 900, height: 600 }) }, props);
  // Pointer hit-testing is the renderer boundary. The actual handlers and all
  // recovery/pickup decisions remain the production implementation.
  room.pick = () => ({ kind: 'character' }); room.groundPoint = event => ({ x: event.clientX / 10, z: event.clientY / 10 });
  const canvas = room.renderer.domElement;
  const f = { room, props, calls, timers, canvas, frames, document,
    step(ms = 100) { clock += ms; room.frame(clock, ms / 1000); },
    hold(id = 1) { room.pointerDown(pointer(id)); const timer = [...timers.values()].find(item => item.milliseconds === 450); assert(timer, 'a deliberate character hold starts the pickup timer'); timer.callback(); return timer.callback; },
    move(id = 1, x = 50, y = 20) { room.pointerMove(pointer(id, x, y)); },
    release(id = 1, x = 50, y = 20) { room.pointerUp(pointer(id, x, y)); },
    hide() { document.visibilityState = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); },
    show() { document.visibilityState = 'visible'; document.dispatchEvent(new Event('visibilitychange')); },
    leaveViewport() { intersections[0].callback([{ isIntersecting: false, intersectionRect: { width: 0, height: 0 } }]); },
    cancel(type = 'pointercancel', id = 1) { const event = new Event(type); Object.defineProperty(event, 'pointerId', { value: id }); canvas.dispatchEvent(event); },
  };
  if (sleeping) for (let i = 0; i < 15; i++) f.step();
  t.after(() => room.dispose()); return f;
}

test('releasing during bed uncover cancels the pending pickup without a distant drop or an accidental touch', t => {
  const f = fixture(t); f.hold(); f.move(); f.step(100);
  assert.equal(f.room.gesture.lifted, false); assert(f.room.characterMotion.rest > .5);
  f.release(); for (let i = 0; i < 12; i++) f.step();
  assert.deepEqual(f.calls.map(call => call[0]), ['grab']);
  assert.equal(f.room.actorPoint.x, 0); assert.equal(f.room.actorPoint.z, 1);
  assert.equal(f.canvas.captured.size, 0);
});

test('a bed pickup may commit exactly one drop only after recovery and an observed lift', t => {
  const f = fixture(t); f.hold(); f.move();
  for (let i = 0; i < 10; i++) f.step();
  assert.equal(f.room.gesture.lifted, true); assert(f.room.characterMotion.lift > .1);
  f.release(); f.release();
  const drops = f.calls.filter(call => call[0] === 'drop'); assert.equal(drops.length, 1);
  assert.equal(drops[0][1].x, 5); assert.equal(drops[0][1].z, 2);
  assert.equal(f.calls.some(call => call[0] === 'touch'), false);
});

test('reduced motion still permits a deliberate pickup without requiring vertical animation', t => {
  const f = fixture(t, { sleeping: false, reducedMotion: true }); f.hold(); f.step();
  assert.equal(f.room.characterMotion.lift, 0); assert.equal(f.room.gesture.lifted, true);
  f.move(); f.release(); assert.equal(f.calls.filter(call => call[0] === 'drop').length, 1);
  assert.match(f.canvas.attributes['aria-label'], /轻点角色摸摸/); assert.doesNotMatch(f.canvas.attributes['aria-label'], /点击角色跳跃/);
});

test('a released hold before its first pickup frame never falls through to a touch or drop', t => {
  const f = fixture(t, { sleeping: false }); f.hold(); f.release(1, 100, 120);
  assert.deepEqual(f.calls.map(call => call[0]), ['grab']);
});

test('cancel, lost capture, hidden page, hidden viewport, editing and unmount cannot commit a held drop', t => {
  for (const cancel of [f => f.cancel(), f => f.cancel('lostpointercapture'), f => f.hide(), f => f.leaveViewport(), f => f.room.update({ ...f.props, editing: true }), f => f.room.dispose()]) {
    const f = fixture(t, { sleeping: false }); const stale = f.hold(); f.step(); f.move();
    assert.equal(f.room.gesture.lifted, true); cancel(f); f.release(); stale();
    assert.deepEqual(f.calls.map(call => call[0]), ['grab']); assert.equal(f.canvas.captured.size, 0); assert.equal(f.timers.size, 0);
  }
});

test('secondary pointer cancellation cannot cancel the primary held character, and hiding clears a pending hold', t => {
  const f = fixture(t, { sleeping: false }); f.hold(11); f.step(); f.cancel('pointercancel', 12); f.cancel('lostpointercapture', 12); f.release(12);
  assert.equal(f.room.gesture.id, 11); f.release(11); assert.equal(f.calls.filter(call => call[0] === 'drop').length, 1);
  f.room.pointerDown(pointer(21)); const stale = [...f.timers.values()].find(item => item.milliseconds === 450).callback;
  f.hide(); stale(); f.release(21); assert.equal(f.calls.filter(call => call[0] === 'grab').length, 1);
  f.show(); f.room.pointerDown(pointer(22)); f.release(22); assert.equal(f.calls.filter(call => call[0] === 'touch').length, 1);
});

test('looking through the window and returning restores the exact previous camera without room writes', t => {
 const f=fixture(t,{sleeping:false});f.room.rotate(-1);f.room.zoom(1);f.room.focusCharacter();
 const before={position:f.room.camera.position.toArray(),quaternion:f.room.camera.quaternion.toArray(),projection:f.room.camera.projectionMatrix.toArray()};
 const room=JSON.stringify(f.props.room);f.room.setWindowView(true);
 const target=new Three.Vector3(-4.2,1.55,-5.932).project(f.room.camera);assert(Math.abs(target.x)<1e-9&&Math.abs(target.y)<1e-9);
 f.room.setWindowView(true);f.room.zoom(1);f.room.rotate(1);f.room.setWindowView(false);
 assert.deepEqual(f.room.camera.position.toArray(),before.position);assert.deepEqual(f.room.camera.quaternion.toArray(),before.quaternion);assert.deepEqual(f.room.camera.projectionMatrix.toArray(),before.projection);
 assert.equal(JSON.stringify(f.props.room),room);assert.deepEqual(f.calls,[]);
});
test('editing exits the window close-up and explicit focus/reset do not retain a stale return camera',t=>{
 const f=fixture(t,{sleeping:false});f.room.setWindowView(true);f.props.editing=true;f.room.update(f.props);assert.equal(f.room.windowCamera,undefined);
 const camera=f.room.camera.position.toArray();f.room.setWindowView(true);assert.deepEqual(f.room.camera.position.toArray(),camera);
 f.props.editing=false;f.room.update(f.props);f.room.setWindowView(true);f.room.focusCharacter();assert.equal(f.room.windowCamera,undefined);f.room.setWindowView(true);f.room.resetCamera();assert.equal(f.room.windowCamera,undefined);
});
test('low-quality skipped frames retain elapsed weather time',t=>{
 const f=fixture(t,{sleeping:false});f.props.quality='low';f.room.update(f.props);
 for(let i=0;i<64;i++)f.step(16);
 assert(f.room.weather.elapsed>.98&&f.room.weather.elapsed<1.04,'weather advances with wall duration rather than half-speed discarded deltas');
});
