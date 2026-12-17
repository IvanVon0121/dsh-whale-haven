import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const compiled = await build({ stdin: { contents: 'export * from "./src/client/scene/CharacterMotion.ts";', resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} }; vm.runInNewContext(compiled.outputFiles[0].text, { module, exports: module.exports });
const { CharacterMotion } = module.exports;
const bed = { id: 'bed', kind: 'bed', x: 5, z: -3.3, rotation: 0 };
const input = (now, activity, patch = {}) => ({ now, delta: .016, moving: false, grabbed: false, editing: false, furniture: [bed], activity, ...patch });
function frames(motion, event, begin, end, patch = {}) { let pose; for (let now = begin; now <= end; now += 16) pose = motion.step(input(now, event, patch)); return pose; }
const rest = { id: 'bed-action', kind: 'rest', startedAt: 1000, furnitureId: 'bed' };

// A pat is a brief response, not a jump renamed in the UI.
test('a fresh touch changes expression and leans gently without jumping, then finishes once', () => {
  const motion = new CharacterMotion(), event = { id: 'pat', kind: 'touch', startedAt: 1000, side: -1 };
  let maxLift = 0, minScale = 1, mostTilt = 0, maxAffection = 0;
  for (let now = 1000; now < 2600; now += 16) {
    const pose = motion.step(input(now, event));
    maxLift = Math.max(maxLift, pose.lift); minScale = Math.min(minScale, pose.scaleY); mostTilt = Math.min(mostTilt, pose.tilt); maxAffection = Math.max(maxAffection, pose.affection);
    assert(pose.artBlend >= 0 && pose.artBlend <= 1);
  }
  assert(maxLift < .03, 'touch stays near the floor rather than using the old jump');
  assert(minScale >= .979 && minScale < .995); assert(mostTilt < -.04 && mostTilt > -.06); assert(maxAffection > .99);
  assert.equal(motion.step(input(2700, { ...event })).mode, 'idle');
  assert.equal(new CharacterMotion().step(input(5000, event)).mode, 'idle', 'an old tap must not replay on renderer recreation');
});

test('a bed touch fully uncovers and rises before its complete finite friendly response begins', () => {
  const motion = new CharacterMotion(); frames(motion, rest, 1000, 4000);
  const touch = { id: 'pat-after-bed', kind: 'touch', startedAt: 4016 };
  for (let now = 4016; now < 4816; now += 16) {
    const pose = motion.step(input(now, { ...touch }, { furniture: [{ ...bed }] }));
    assert.notEqual(pose.mode, 'touch', 'a pat must wait until the mattress recovery has finished');
    assert.notEqual(pose.art, 'touch'); assert.equal(pose.affection, 0);
    if (pose.rest > .01) assert.equal(pose.art, 'sleep');
  }
  const begins = motion.step(input(4816, touch)); assert.equal(begins.rest, 0); assert.equal(begins.cover, 0); assert.equal(begins.bed, undefined); assert.equal(begins.mode, 'touch'); assert.equal(begins.ageMs, 0);
  const happy = frames(motion, touch, 4832, 5056); assert.equal(happy.art, 'touch'); assert(happy.affection > .99);
  assert.equal(motion.step(input(5600, { ...touch })).mode, 'touch', 'the original 1.5 second wall-clock limit must not truncate the delayed response');
  assert.equal(motion.step(input(6316, touch)).mode, 'idle');
  assert.equal(motion.step(input(6400, { ...touch, startedAt: 6400 })).mode, 'idle', 'the consumed event id cannot restart after expiry');
});

test('a touch arriving during an existing bed recovery waits only its remaining phase and is cancellable', () => {
  const motion = new CharacterMotion(); frames(motion, rest, 1000, 4000);
  frames(motion, undefined, 4016, 4304);
  const touch = { id: 'pat-mid-rise', kind: 'touch', startedAt: 4320 };
  const pending = frames(motion, touch, 4320, 4784); assert.equal(pending.affection, 0); assert.notEqual(pending.mode, 'touch');
  const happy = motion.step(input(4944, { ...touch })); assert.equal(happy.mode, 'touch'); assert(happy.affection > .99, 'an unrelated snapshot must not add another 800 ms wait'); assert.equal(happy.rest, 0);
  const interrupted = new CharacterMotion(); frames(interrupted, rest, 1000, 4000);
  interrupted.step(input(4016, { ...touch, id: 'cancelled', startedAt: 4016 }));
  const cancel = { ...touch, id: 'cancelled', startedAt: 4016 };
  interrupted.step(input(4200, cancel, { moving: true }));
  const settled = frames(interrupted, cancel, 4216, 6400); assert.notEqual(settled.mode, 'touch'); assert.equal(settled.affection, 0);
});

test('reading has one right-to-left page-turn window per cycle and keeps the face pose stable', () => {
  const motion = new CharacterMotion(), event = { id: 'reading', kind: 'read', startedAt: 1000 };
  const settled = frames(motion, event, 1000, 3000); assert.equal(settled.art, 'read'); assert(settled.artBlend > .99); assert.equal(settled.pageTurn, 0);
  const turns = [3250, 3400, 3615, 3830, 3980].map(now => motion.step(input(now, event)).pageTurn);
  assert.equal(turns[0], 0); assert(turns[1] > 0); assert(turns[2] > turns[1]); assert(turns[3] > turns[2]); assert.equal(turns[4], 1);
  assert.equal(motion.step(input(3996, event)).pageTurn, 0, 'the finished leaf disappears instead of rotating endlessly');
  const quiet = new CharacterMotion().step(input(3700, event, { reducedMotion: true })); assert.equal(quiet.pageTurn, 0); assert.equal(quiet.art, 'read');
  assert.equal(motion.step(input(4012, event, { moving: true })).art, 'still'); assert.equal(motion.step(input(4028, event)).mode, 'idle');
});

test('sleeping pulls the blanket up, then lowers it before rising from the captured pillow anchor', () => {
  const motion = new CharacterMotion();
  const early = frames(motion, rest, 1000, 1700); assert.equal(early.cover, 0); assert(early.rest > 0);
  const covered = frames(motion, rest, 1716, 4000); assert(covered.rest > .99); assert.equal(covered.cover, 1); assert.equal(covered.art, 'sleep');
  const first = motion.step(input(4016, rest, { moving: true })); assert(first.cover < covered.cover); assert(first.rest < covered.rest && first.rest > .98);
  const uncovered = frames(motion, rest, 4032, 4464, { moving: true }); assert.equal(uncovered.cover, 0); assert(uncovered.rest > .5); assert.equal(uncovered.bed.id, bed.id);
  const upright = frames(motion, rest, 4480, 4850, { moving: true }); assert.equal(upright.rest, 0); assert.equal(upright.bed, undefined);
  assert.equal(motion.step(input(4900, rest)).art, 'still', 'the consumed sleep event does not re-cover the character');
});

test('grabbing from under the blanket waits for recovery, and an early release never creates an airborne pose', () => {
  const motion = new CharacterMotion(); frames(motion, rest, 1000, 4000);
  const early = frames(motion, rest, 4016, 4300, { grabbed: true }); assert.equal(early.grab, 0); assert(early.lift < .02); assert.equal(early.art, 'sleep');
  const released = frames(motion, rest, 4316, 5000); assert.equal(released.grab, 0); assert.equal(released.art, 'still'); assert(Math.abs(released.lift) < .01);
  const held = new CharacterMotion(); frames(held, rest, 1000, 4000);
  const raised = frames(held, rest, 4016, 5400, { grabbed: true }); assert(raised.lift > .75); assert.equal(raised.rest, 0); assert.equal(raised.art, 'grab'); assert(raised.grab > .99);
});

test('release descends, absorbs the landing and keeps the teary expression only briefly', () => {
  const motion = new CharacterMotion(); const held = frames(motion, undefined, 1000, 2500, { grabbed: true }); assert(held.lift > .79);
  const dropping = motion.step(input(2516)); assert.equal(dropping.art, 'grab'); assert(dropping.lift > .6);
  const landed = frames(motion, undefined, 2532, 2900); assert(landed.lift < .05); assert(landed.scaleX <= 1.036 && landed.scaleY >= .964);
  const settled = frames(motion, undefined, 2916, 3400); assert.equal(settled.grab, 0); assert.equal(settled.art, 'still'); assert(Math.abs(settled.lift) < .01);
});

test('a pending touch is consumed while dragging and reduced motion keeps a static friendly response', () => {
  const event = { id: 'pat-during-grab', kind: 'touch', startedAt: 1000 }, motion = new CharacterMotion();
  motion.step(input(1000, event, { grabbed: true })); assert.notEqual(motion.step(input(1016, event)).mode, 'touch');
  const quiet = frames(new CharacterMotion(), { ...event, id: 'quiet' }, 1000, 1500, { reducedMotion: true });
  assert.equal(quiet.mode, 'touch'); assert.equal(quiet.art, 'touch'); assert(quiet.affection > .99); assert.equal(quiet.lift, 0); assert.equal(quiet.tilt, 0); assert.equal(quiet.wave, 0); assert.equal(quiet.scaleX, 1); assert.equal(quiet.scaleY, 1);
});

test('a removed or reoriented bed uncovers safely without moving the saved recovery anchor', () => {
  for (const patch of [{ furniture: [] }, { furniture: [{ ...bed, rotation: 90 }] }]) {
    const motion = new CharacterMotion(); frames(motion, rest, 1000, 4000);
    const first = motion.step(input(4016, rest, patch)); assert.equal(first.bed.rotation, 0); assert(first.cover < 1); assert(first.rest > .98);
    const done = frames(motion, rest, 4032, 5000, patch); assert.equal(done.rest, 0); assert.equal(done.bed, undefined); assert.equal(done.cover, 0);
  }
});
