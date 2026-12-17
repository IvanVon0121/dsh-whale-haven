import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// Compile these sources in memory so concurrent feature work does not share lib outputs.
const built = await build({ stdin: { contents: "export * from './src/domain/Focus.ts'; export * from './src/host/FocusService.ts';",
  resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} };
new Function('module', 'exports', 'require', built.outputFiles[0].text)(module, module.exports, createRequire(import.meta.url));
const { createFocusState, validateFocusState, focusView, applyFocusAction, advanceFocus, FocusService } = module.exports;
const minute = 60_000, startAt = 1_800_000_000_000;
const start = (minutes = 25, at = startAt) => applyFocusAction(createFocusState(), { type: 'focus.start', minutes }, at);

class MemoryStore {
  value; writes = []; failure; delay;
  async read(name, fallback) { assert.equal(name, 'focus/state'); return structuredClone(this.value ?? fallback); }
  async write(name, value) {
    assert.equal(name, 'focus/state');
    if (this.delay) await this.delay();
    if (this.failure) { const error = this.failure; this.failure = undefined; throw error; }
    this.value = structuredClone(value); this.writes.push(structuredClone(value));
  }
}
async function fixture(at = startAt) {
  let now = at; const store = new MemoryStore(), service = new FocusService(store, { clock: () => now });
  await service.load(); return { store, service, set: value => { now = value; } };
}

test('focus starts only an explicit local round and exposes the fixed view contract', () => {
  assert.deepEqual(focusView(createFocusState(), startAt), { version: 1, note: '', quiet: false });
  for (const minutes of [15, 25, 45]) {
    const state = start(minutes), view = focusView(state, startAt);
    assert.equal(view.quiet, true); assert.equal(view.session.status, 'running');
    assert.equal(view.session.deadline, startAt + minutes * minute);
    assert.equal(view.session.remainingMs, minutes * minute);
    assert.deepEqual(Object.keys(view).sort(), ['note', 'quiet', 'session', 'version']);
    assert.equal('sequence' in view, false); assert.equal('updatedAt' in view, false);
  }
});

test('absolute deadlines survive delayed ticks and views do not mutate saved time', () => {
  const state = start(15), original = structuredClone(state);
  assert.equal(focusView(state, startAt + 4 * minute).session.remainingMs, 11 * minute);
  assert.deepEqual(advanceFocus(state, startAt + 4 * minute), original);
  const expired = focusView(state, startAt + 20 * minute);
  assert.equal(expired.session.status, 'running'); assert.equal(expired.session.remainingMs, 0); assert.equal(expired.quiet, false);
  const completed = advanceFocus(state, startAt + 20 * minute);
  assert.equal(completed.session.status, 'completed'); assert.equal(completed.session.endedAt, startAt + 15 * minute);
  assert.equal(completed.session.endedEarly, false); assert.equal(completed.session.deadline, undefined);
  assert.deepEqual(state, original);
  expired.session.id = 'outside-edit'; assert.equal(state.session.id, original.session.id);
});

test('pause preserves the remainder and resume creates a new absolute deadline', () => {
  let state = start(25);
  state = applyFocusAction(state, { type: 'focus.pause' }, startAt + 5 * minute);
  assert.equal(state.session.remainingMs, 20 * minute); assert.equal(state.session.deadline, undefined);
  assert.equal(focusView(state, startAt + 8 * 60 * minute).quiet, false);
  assert.equal(focusView(state, startAt + 8 * 60 * minute).session.remainingMs, 20 * minute);
  const resumeAt = startAt + 8 * 60 * minute;
  state = applyFocusAction(state, { type: 'focus.resume' }, resumeAt);
  assert.equal(state.session.deadline, resumeAt + 20 * minute); assert.equal(state.session.startedAt, startAt);
  assert.equal(focusView(state, resumeAt + minute).session.remainingMs, 19 * minute);
});

test('finish distinguishes an early ending from reaching the deadline', () => {
  const early = applyFocusAction(start(15), { type: 'focus.finish' }, startAt + minute);
  assert.equal(early.session.status, 'completed'); assert.equal(early.session.endedEarly, true);
  assert.equal(early.session.remainingMs, 0); assert.equal(early.session.endedAt, startAt + minute);
  const natural = applyFocusAction(start(15), { type: 'focus.finish' }, startAt + 15 * minute);
  assert.equal(natural.session.endedEarly, false); assert.equal(natural.session.endedAt, startAt + 15 * minute);
  const paused = applyFocusAction(start(15), { type: 'focus.pause' }, startAt + minute);
  assert.equal(applyFocusAction(paused, { type: 'focus.finish' }, startAt + 30 * minute).session.endedEarly, true);
});

test('cancellation retains the user note and a new round replaces only the current round', () => {
  let state = applyFocusAction(start(15), { type: 'focus.note', note: '下次从阅读笔记第二段继续。' }, startAt);
  const first = state.session.id;
  state = applyFocusAction(state, { type: 'focus.cancel' }, startAt);
  assert.equal(state.session.status, 'cancelled'); assert.equal(state.session.remainingMs, 15 * minute);
  assert.equal(focusView(state, startAt).quiet, false);
  state = applyFocusAction(state, { type: 'focus.start', minutes: 45 }, startAt);
  assert.notEqual(state.session.id, first); assert.equal(state.note, '下次从阅读笔记第二段继续。');
  assert.equal('history' in state, false);
});

test('duplicate controls are harmless but a running or paused round cannot be overwritten', () => {
  for (const type of ['focus.pause', 'focus.resume', 'focus.finish', 'focus.cancel'])
    assert.deepEqual(applyFocusAction(createFocusState(), { type }, startAt), createFocusState());
  assert.throws(() => applyFocusAction(start(), { type: 'focus.start', minutes: 15 }, startAt), /FOCUS_ALREADY_ACTIVE/);
  const paused = applyFocusAction(start(), { type: 'focus.pause' }, startAt + minute);
  assert.throws(() => applyFocusAction(paused, { type: 'focus.start', minutes: 15 }, startAt + minute), /FOCUS_ALREADY_ACTIVE/);
  assert.deepEqual(applyFocusAction(paused, { type: 'focus.pause' }, startAt + minute), paused);
  const completed = advanceFocus(start(15), startAt + 15 * minute);
  assert.deepEqual(applyFocusAction(completed, { type: 'focus.cancel' }, startAt + 16 * minute), completed);
});

test('notes remain user text with a 600-character limit and malformed actions are rejected', () => {
  const note = '继续'.repeat(300), state = applyFocusAction(createFocusState(), { type: 'focus.note', note }, startAt);
  assert.equal(state.note, note);
  for (const action of [null, [], { type: 'execute', command: 'anything' }, { type: 'focus.pause', extra: true },
    { type: 'focus.start', minutes: 20 }, { type: 'focus.start', minutes: '25' }, { type: 'focus.note', note: 'a'.repeat(601) },
    { type: 'focus.note', note: 42 }]) assert.throws(() => applyFocusAction(state, action, startAt), /FOCUS_/);
});

test('validation rejects corrupt sessions, future records and invalid or reversed clocks', () => {
  const state = start(25);
  for (const change of [s => { s.session.deadline++; }, s => { s.session.remainingMs = -1; }, s => { s.session.id = 'wrong'; },
    s => { s.session.startedAt = startAt + 1; }, s => { s.session.endedAt = startAt; }, s => { delete s.session.deadline; },
    s => { s.note = 'a'.repeat(601); }, s => { s.sequence = -1; }, s => { s.session.minutes = 10; },
    s => { s.session.status = 'paused'; }, s => { s.session.status = 'completed'; }, s => { s.quiet = true; }]) {
    const corrupt = structuredClone(state); change(corrupt); assert.throws(() => validateFocusState(corrupt), /FOCUS_/);
  }
  assert.throws(() => validateFocusState(state, startAt - 1), /FOCUS_CLOCK_REWIND/);
  for (const at of [NaN, Infinity, -1, 1.5, 8e15 + 1]) assert.throws(() => advanceFocus(state, at), /FOCUS_CLOCK_INVALID/);
  assert.throws(() => start(45, 8e15), /FOCUS_CLOCK_INVALID/);
  assert.equal(validateFocusState(state, startAt + 40 * minute).session.status, 'running');
});

test('service reload preserves running deadlines and settles an expired round durably once', async () => {
  const f = await fixture(); await f.service.act({ type: 'focus.start', minutes: 15 });
  const deadline = f.service.snapshot().session.deadline; f.set(startAt + 4 * minute);
  const restarted = new FocusService(f.store, { clock: () => startAt + 4 * minute }); await restarted.load();
  assert.equal(restarted.snapshot().session.deadline, deadline); assert.equal(restarted.snapshot().session.remainingMs, 11 * minute);
  f.set(deadline + 30_000); assert.equal(await f.service.tick(), true); assert.equal(await f.service.tick(), false);
  assert.equal(f.store.value.session.endedAt, deadline); assert.equal(f.service.snapshot().session.status, 'completed');
  const expiredStore = new MemoryStore(); expiredStore.value = start(15);
  const expired = new FocusService(expiredStore, { clock: () => deadline + minute }); await expired.load();
  assert.equal(expired.snapshot().session.status, 'completed'); assert.equal(expiredStore.writes.length, 1);
  assert.equal(await expired.tick(), false); await Promise.all([f.service.dispose(), restarted.dispose(), expired.dispose()]);
});

test('service reload preserves a paused remainder without treating offline time as progress', async () => {
  const f = await fixture(); await f.service.act({ type: 'focus.start', minutes: 25 });
  f.set(startAt + 5 * minute); await f.service.act({ type: 'focus.pause' });
  const resumeAt = startAt + 24 * 60 * minute;
  const restarted = new FocusService(f.store, { clock: () => resumeAt }); await restarted.load();
  assert.equal(restarted.snapshot().session.remainingMs, 20 * minute); assert.equal(restarted.quiet, false);
  await restarted.act({ type: 'focus.resume' }); assert.equal(restarted.snapshot().session.deadline, resumeAt + 20 * minute);
  await Promise.all([f.service.dispose(), restarted.dispose()]);
});

test('failed writes do not publish a changed note, pause, or successful completion', async () => {
  const f = await fixture(); await f.service.act({ type: 'focus.start', minutes: 15 });
  f.store.failure = new Error('disk unavailable'); await assert.rejects(f.service.act({ type: 'focus.note', note: '未保存' }), /disk unavailable/);
  assert.equal(f.service.snapshot().note, '');
  f.set(startAt + minute); f.store.failure = new Error('disk unavailable');
  await assert.rejects(f.service.act({ type: 'focus.pause' }), /disk unavailable/);
  assert.equal(f.service.snapshot().session.status, 'running'); assert.equal(f.service.quiet, true);
  f.set(startAt + 15 * minute); f.store.failure = new Error('disk unavailable');
  await assert.rejects(f.service.tick(), /disk unavailable/);
  assert.equal(f.service.snapshot().session.status, 'running'); assert.equal(f.store.value.session.status, 'running');
  assert.equal(await f.service.tick(), true); assert.equal(f.service.snapshot().session.status, 'completed'); await f.service.dispose();
});

test('service serializes overlapping actions and does not write or create independent timers on idle ticks', async () => {
  const f = await fixture(); assert.equal(await f.service.tick(), false); assert.equal(f.store.writes.length, 0);
  await Promise.all([f.service.act({ type: 'focus.start', minutes: 15 }), f.service.act({ type: 'focus.note', note: '接着做这一小步' }), f.service.act({ type: 'focus.pause' })]);
  assert.equal(f.service.snapshot().session.status, 'paused'); assert.equal(f.service.snapshot().note, '接着做这一小步');
  assert.equal(f.store.writes.length, 3); assert.equal(await f.service.tick(), false);
  await f.service.dispose(); await assert.rejects(f.service.act({ type: 'focus.resume' }), /FOCUS_CLOSED/);
});

test('service refuses future saved records and failed expiry settlement before publishing a loaded state', async () => {
  const store = new MemoryStore(); store.value = start(15);
  const future = new FocusService(store, { clock: () => startAt - 1 });
  await assert.rejects(future.load(), /FOCUS_CLOCK_REWIND/); assert.throws(() => future.snapshot(), /FOCUS_NOT_READY/);
  store.failure = new Error('cannot persist expiry');
  const expired = new FocusService(store, { clock: () => startAt + 20 * minute });
  await assert.rejects(expired.load(), /cannot persist expiry/); assert.throws(() => expired.snapshot(), /FOCUS_NOT_READY/);
  await Promise.all([future.dispose(), expired.dispose()]);
});
