import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import * as Three from 'three';

const compiled = await build({ stdin: { contents: 'export * from "./src/client/scene/CharacterMotion.ts"; export { CharacterRig } from "./src/client/scene/CharacterRig.ts"; export { SceneLifetime } from "./src/client/scene/SceneLifecycle.ts";', resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} }; vm.runInNewContext(compiled.outputFiles[0].text, { module, exports: module.exports, document: { createElement: () => { const canvas = { width: 96, height: 96, glyph: '', getContext: () => ({ fillText(glyph) { canvas.glyph = glyph; } }) }; return canvas; } } });
const { CharacterMotion, CharacterRig, SceneLifetime, restingFeet, deformCharacterVertex } = module.exports;
const bed = { id: 'bed-test', kind: 'bed', x: 5, z: -3.3, rotation: 0 };
const input = (now, activity, patch = {}) => ({ now, delta: .016, moving: false, grabbed: false, editing: false, furniture: [bed], activity, ...patch });
const advance = (motion, activity, until, patch = {}, from = 1000) => { let pose; for (let now = from; now <= until; now += 16) pose = motion.step(input(now, activity, patch)); return pose; };

test('a click has anticipation, airborne height and landing, then the same event cannot replay', () => {
  const motion = new CharacterMotion(), event = { id: 'click-1', kind: 'jump', startedAt: 1000 };
  let maximum = 0, minimumScale = 1, pose;
  for (let now = 1000; now < 2600; now += 16) { pose = motion.step(input(now, event)); maximum = Math.max(maximum, pose.lift); minimumScale = Math.min(minimumScale, pose.scaleY); }
  assert(maximum > .7 && maximum < 1.05, 'one modest jump, not an unbounded lift');
  assert(minimumScale < .96, 'the body crouches and absorbs the landing');
  assert.equal(pose.mode, 'idle'); assert(Math.abs(pose.lift) < .01);
  for (let now = 2700; now < 4000; now += 16) assert.equal(motion.step(input(now, { ...event })).mode, 'idle');
  assert.equal(new CharacterMotion().step(input(6000, event)).mode, 'idle', 'recreated renderer must not replay an old click');
});

test('bed rest eases onto a real mattress and movement interrupts without reviving the old event', () => {
  const motion = new CharacterMotion(), event = { id: 'rest-1', kind: 'rest', startedAt: 1000, furnitureId: bed.id };
  let pose = advance(motion, event, 4000); assert(pose.rest > .99); assert.equal(pose.bed.id, bed.id);
  const before = pose.rest;
  pose = motion.step(input(4016, event, { moving: true })); assert.equal(pose.mode, 'walk'); assert(pose.rest < before && pose.rest > .5, 'getting up blends rather than snaps');
  pose = advance(motion, event, 5500, { moving: true }, 4032); assert(pose.rest < .001);
  pose = motion.step(input(5516, event)); assert.equal(pose.mode, 'idle'); assert.equal(pose.rest, 0);
  assert.equal(new CharacterMotion().step(input(1200, { ...event, furnitureId: 'missing' })).mode, 'idle');
});

test('editing, grabbing or a changed/removed bed safely cancel sleeping and keep the captured anchor only during recovery', () => {
  for (const blocker of [{ editing: true }, { grabbed: true }, { furniture: [] }, { furniture: [{ ...bed, rotation: 90 }] }]) {
    const motion = new CharacterMotion(), event = { id: 'rest', kind: 'rest', startedAt: 1000, furnitureId: bed.id };
    const sleeping = advance(motion, event, 4000); assert(sleeping.rest > .99);
    const interrupted = motion.step(input(4016, event, blocker)); assert(interrupted.rest < sleeping.rest); assert.equal(interrupted.bed.rotation, 0);
    const recovered = advance(motion, event, 6000, blocker, 4032); assert.equal(recovered.rest, 0); assert.equal(recovered.bed, undefined);
    assert.equal(motion.step(input(6016, event)).rest, 0);
  }
});

test('singing is local and lasts until interrupted, while reduced motion keeps a readable static pose', () => {
  const event = { id: 'song', kind: 'sing', startedAt: 1000 }, motion = new CharacterMotion();
  const singing = advance(motion, event, 30000); assert.equal(singing.mode, 'sing'); assert(singing.notes > .99);
  const quiet = new CharacterMotion(); let reduced = advance(quiet, event, 5000, { reducedMotion: true });
  assert.equal(reduced.mode, 'sing'); assert.equal(reduced.lift, 0); assert.equal(reduced.tilt, 0); assert.equal(reduced.wave, 0); assert.equal(reduced.reducedMotion, true);
  motion.step(input(30016, event, { grabbed: true })); assert.equal(motion.step(input(30032, event)).mode, 'idle');
  reduced = advance(new CharacterMotion(), { id: 'jump-reduced', kind: 'jump', startedAt: 1000 }, 1800, { reducedMotion: true }); assert.equal(reduced.lift, 0);
});

test('bed feet follow each legal orientation and original face stays substantially still while tail moves', () => {
  const feet = [0, 90, 180, 270].map(rotation => restingFeet({ ...bed, rotation }));
  assert(Math.abs(feet[0].z - (bed.z + 1.03)) < 1e-9); assert(Math.abs(feet[1].x - (bed.x - 1.03)) < 1e-9);
  assert(Math.abs(feet[2].z - (bed.z - 1.03)) < 1e-9); assert(Math.abs(feet[3].x - (bed.x + 1.03)) < 1e-9);
  for (const point of feet) assert.equal(point.y, .77);
  const pose = { wave: .08, breath: .008, rest: 0 };
  const tail = deformCharacterVertex(0, 0, .33, .28, pose), face = deformCharacterVertex(0, 0, .65, .50, pose);
  assert(Math.abs(tail.x) > .1); assert(Math.abs(face.x) < .02, 'tail and hair deformation must preserve the recognizable face');
  const still = deformCharacterVertex(1, 2, .33, .28, { wave: 0, breath: 0, rest: 0 }); assert.equal(still.x, 1); assert.equal(still.y, 2);
});

test('a fresh walk or edit consumes an arriving event instead of playing it when the blocker ends', () => {
  for (const patch of [{ moving: true }, { grabbed: true }, { editing: true }]) {
    const motion = new CharacterMotion(), event = { id: 'late-while-busy', kind: 'sing', startedAt: 1000 };
    motion.step(input(1000, event, patch));
    assert.equal(motion.step(input(1016, event)).mode, 'idle');
  }
});

test('the real Three surface lies on the mattress with the original head toward the rotated pillow, and closes all scene objects', () => {
  const scene = new Three.Scene(), lifetime = new SceneLifetime(), camera = new Three.PerspectiveCamera();
  const rig = new CharacterRig(Three, scene, lifetime), texture = new Three.Texture(); rig.setTexture(texture);
  const pose = { mode: 'rest', lift: 0, scaleX: 1, scaleY: 1, tilt: 0, rest: 1, notes: 0, breath: 0, wave: 0, reducedMotion: false, bed: { ...bed, rotation: 90 } };
  rig.update(pose, { x: 7, z: 0 }, camera, 1, 3000); rig.mesh.updateMatrixWorld(true);
  const foot = new Three.Vector3(0, 0, 0).applyMatrix4(rig.mesh.matrixWorld), head = new Three.Vector3(0, 2, 0).applyMatrix4(rig.mesh.matrixWorld);
  assert(Math.abs(foot.y - .77) < 1e-8); assert(Math.abs(head.y - .77) < 1e-8, 'head and feet share the horizontal mattress plane');
  assert(head.x > foot.x, 'a quarter-turned bed also turns the sleeping head toward its pillow');
  assert.equal(scene.children.length, 7, 'one deformable character plus three notes and three sleep signs');
  let released = 0; rig.mesh.geometry.addEventListener('dispose', () => released++); rig.mesh.material.addEventListener('dispose', () => released++);
  lifetime.dispose(); lifetime.dispose(); assert.equal(scene.children.length, 0); assert.equal(released, 2); texture.dispose();
});

test('active song indicators project above the transformed head for rotated cameras and disappear immediately on stop', () => {
  const scene = new Three.Scene(), lifetime = new SceneLifetime(), rig = new CharacterRig(Three, scene, lifetime), texture = new Three.Texture(); rig.setTexture(texture);
  const point = { x: -4, z: -4.7 }, pose = { mode: 'sing', lift: .02, scaleX: 1, scaleY: 1, tilt: .04, rest: 0, notes: 1, breath: 0, wave: 0, reducedMotion: false };
  const notes = scene.children.filter(object => object.isSprite && object.material.map.image.glyph === '♪'); assert.equal(notes.length, 3);
  for (const [x, y, z] of [[14, 18, 14], [-14, 18, 14], [14, 25, 2]]) {
    const camera = new Three.OrthographicCamera(-10, 10, 8, -8, .1, 100); camera.position.set(x, y, z); camera.lookAt(point.x, 0, point.z); camera.updateMatrixWorld(true);
    rig.update(pose, point, camera, 1, 3200); rig.mesh.updateMatrixWorld(true);
    const head = new Three.Vector3(0, 2.12, 0).applyMatrix4(rig.mesh.matrixWorld).project(camera);
    for (const note of notes) {
      const screen = note.position.clone().project(camera);
      assert(note.visible && note.material.opacity > 0); assert(screen.y > head.y + .02, 'note sits above the recognizable head, not in front of the face');
      assert(screen.y - head.y < .13, 'small speech-bubble spacing does not fly far above the character');
      assert.equal(note.material.depthTest, false); assert(note.renderOrder > rig.mesh.renderOrder);
    }
    rig.update({ ...pose, notes: 0, mode: 'idle' }, point, camera, 1, 3216); assert(notes.every(note => !note.visible));
  }
  lifetime.dispose(); texture.dispose();
});

test('sleep indicators remain beside the pillow when the bed turns in either direction', () => {
  const scene = new Three.Scene(), lifetime = new SceneLifetime(), rig = new CharacterRig(Three, scene, lifetime), texture = new Three.Texture(); rig.setTexture(texture);
  const camera = new Three.PerspectiveCamera(); camera.position.set(14, 18, 14); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  const signs = scene.children.filter(object => object.isSprite && object.material.map.image.glyph === 'z');
  for (const rotation of [90, 270]) {
    rig.update({ mode: 'rest', lift: 0, scaleX: 1, scaleY: 1, tilt: 0, rest: 1, notes: 0, breath: 0, wave: 0, reducedMotion: false, bed: { ...bed, rotation } }, { x: 7, z: 0 }, camera, 1, 3000);
    assert(signs.every(sign => sign.visible));
    const averageX = signs.reduce((sum, sign) => sum + sign.position.x, 0) / signs.length;
    assert(rotation === 90 ? averageX > bed.x : averageX < bed.x, 'sleeping marker follows the rotated pillow side');
  }
  lifetime.dispose(); texture.dispose();
});
test('reading and viewing remain stable beyond jump age, and movement interrupts their visual state', () => {
  for (const kind of ['read', 'view']) {
    const motion = new CharacterMotion(), event = { id: 'life-' + kind, kind, startedAt: 1000 };
    const pose = advance(motion, event, 5000); assert.equal(pose.mode, kind); assert.equal(pose.notes, 0);
    assert.equal(motion.step(input(5016, event, { moving: true })).mode, 'walk');
    assert.equal(motion.step(input(5032, event)).mode, 'idle');
  }
});
test('the original portrait gains a local book only while reading, and all book resources share scene cleanup', () => {
  const scene = new Three.Scene(), lifetime = new SceneLifetime(), rig = new CharacterRig(Three, scene, lifetime), texture = new Three.Texture(); rig.setTexture(texture);
  const camera = new Three.PerspectiveCamera(); camera.position.set(14, 18, 14); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  const motion = new CharacterMotion(), pose = advance(motion, { id: 'read-book', kind: 'read', startedAt: 1000 }, 3500);
  rig.update(pose, { x: 0, z: 0 }, camera, 1, 3500); const book = rig.mesh.getObjectByName('life-reading-book');
  assert(book && book.visible && book.children.length >= 4); assert.equal(rig.mesh.material.map, texture);
  rig.update({ ...pose, mode: 'view' }, { x: 0, z: 0 }, camera, 1, 4000); assert.equal(book.visible, false);
  lifetime.dispose(); texture.dispose(); assert.equal(scene.children.length, 0);
});

test('the held book stays below the original face in both facing directions and moves with the reading pose', () => {
  const scene = new Three.Scene(), lifetime = new SceneLifetime(), rig = new CharacterRig(Three, scene, lifetime), texture = new Three.Texture(); rig.setTexture(texture);
  const camera = new Three.PerspectiveCamera(45, 1.5, .1, 100); camera.position.set(14, 18, 14); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true);
  const motion = new CharacterMotion(), pose = advance(motion, { id: 'face-clear-reading', kind: 'read', startedAt: 1000 }, 3500);
  const book = rig.mesh.getObjectByName('life-reading-book');
  for (const facing of [-1, 1]) {
    rig.update(pose, { x: 0, z: 0 }, camera, facing, 3500); rig.mesh.updateMatrixWorld(true);
    // The lower-face landmark comes from the original 640px portrait. All page
    // corners, including the currently turning page, must remain below it.
    const chin = new Three.Vector3(.42, 1.05, 0).applyMatrix4(rig.mesh.matrixWorld).project(camera);
    let bookTop = -Infinity;
    book.traverse(object => { if (!object.isMesh) return; const positions = object.geometry.attributes.position;
      for (let index = 0; index < positions.count; index++) bookTop = Math.max(bookTop, new Three.Vector3().fromBufferAttribute(positions, index).applyMatrix4(object.matrixWorld).project(camera).y);
    });
    assert(book.visible && bookTop < chin.y - .004, 'a book at hand height must not cover the mouth, chin or eyes');
  }
  const original = book.getWorldPosition(new Three.Vector3());
  rig.update({ ...pose, lift: .08 }, { x: 2, z: 3 }, camera, 1, 3600); rig.mesh.updateMatrixWorld(true);
  const moved = book.getWorldPosition(new Three.Vector3());
  assert(Math.abs(moved.x - original.x - 2) < 1e-8); assert(Math.abs(moved.z - original.z - 3) < 1e-8); assert(Math.abs(moved.y - original.y - .08) < 1e-8);
  lifetime.dispose(); texture.dispose();
});
