import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { loadDomain } from './learning-loader.mjs';

async function owningSource(file) { const result = await build({ entryPoints: [fileURLToPath(new URL('../src/' + file, import.meta.url))], bundle: true, platform: 'node', format: 'esm', target: 'node24', write: false, logLevel: 'silent' }); return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64')); }
const { WhaleLifeService } = await owningSource('host/WhaleLifeService.ts');
const { RoomSceneService } = await owningSource('host/RoomSceneService.ts');
const { PrivateStore } = await loadDomain('Storage'), { createRoom } = await loadDomain('Room');
const { createLifeState, compactLife, summarizeLifeDay, validateLifeState, parseLifeChoice, localLifeChoice, defaultLifeSettings } = await loadDomain('Life');
const start = Date.parse('2026-12-01T09:00:00+08:00');
const conditions = { visible: true, typing: false, busy: false, lastManualAt: 0 };
async function fixture(t, options = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'whale-life-autonomy-')); let now = start;
  const store = new PrivateStore(join(folder, 'private'), options.storageHooks); await store.init();
  const scene = new RoomSceneService(store, { clock: () => now, timers: { set: () => 1, clear() {} } }); await scene.load(createRoom());
  const lifeOptions = { clock: () => now, ...options }, life = new WhaleLifeService(store, scene, lifeOptions); await life.load();
  t.after(async () => { await life.dispose(); await scene.dispose(); await rm(folder, { recursive: true, force: true }); });
  return { store, scene, life, lifeOptions, get now() { return now; }, setNow(value) { now = value; }, async step(ms = 30_000, state = conditions) { now += ms; await life.tick(state); }, async enable(modelEnabled = false) { await life.configure({ ...defaultLifeSettings, enabled: true, modelEnabled }); } };
}
test('initialization and disabled life perform no scene or model operations and materialize no life record', async t => {
  let calls = 0; const f = await fixture(t, { modelAvailable: () => true, decide: async () => { calls++; return ''; } });
  await f.life.tick(conditions); assert.equal(calls, 0); assert.equal(f.scene.snapshot().action, undefined); assert.deepEqual(await f.store.list('life'), []);
});
test('a real route arrives before activity starts; only a full observed duration enters one dated diary', async t => {
  const f = await fixture(t); await f.enable(); await f.life.tick(conditions);
  assert.equal(f.life.snapshot().active.phase, 'moving'); assert.equal(f.life.snapshot().diaries.length, 0);
  await f.step(); assert.equal(f.life.snapshot().active.phase, 'active'); assert.equal(f.life.snapshot().active.kind, 'read');
  for (let i = 0; i < 5; i++) await f.step(); assert.equal(f.life.snapshot().diaries.length, 0);
  await f.step(); const view = f.life.snapshot(); assert.equal(view.active, undefined); assert.equal(view.diaries.length, 1);
  assert.match(view.diaries[0].text, /书架边翻书 1 次/); assert.equal(view.diaries[0].evidence[0].durationMs, 180_000);
  await f.life.summarize(); await f.life.summarize(); assert.equal(f.life.snapshot().diaries[0].evidence.length, 1);
});
test('manual interruption stops only its own route and never creates completed memory', async t => {
  const f = await fixture(t); await f.enable(); await f.life.tick(conditions);
  await f.life.interrupt(); assert.equal(f.life.snapshot().active, undefined); assert.equal(f.scene.snapshot().motion, undefined);
  assert.equal(f.life.snapshot().recent[0].status, 'interrupted'); assert.equal(f.life.snapshot().diaries.length, 0);
  await f.scene.act({ type: 'scene.walk', requestId: 'human-walk', x: -6, z: 0 }); await f.life.interrupt();
  assert.equal(f.scene.snapshot().action.requestId, 'human-walk'); assert.equal(f.scene.snapshot().action.status, 'moving');
});
test('typing, host work, recent manual movement and a hidden page prevent autonomous planning', async t => {
  const f = await fixture(t); await f.enable();
  for (const changed of [{ typing: true }, { busy: true }, { visible: false }, { lastManualAt: f.now }]) { await f.life.tick({ ...conditions, ...changed }); assert.equal(f.life.snapshot().active, undefined); }
  assert.equal(f.life.snapshot().decisionsToday, 0);
});
test('closing or a large timer gap cannot turn offline time into a completed activity', async t => {
  const f = await fixture(t); await f.enable(); await f.life.tick(conditions); await f.step();
  await f.step(5 * 60_000); assert.equal(f.life.snapshot().active, undefined); assert.equal(f.life.snapshot().diaries.length, 0);
  f.setNow(f.now + 30 * 60_000); await f.life.tick(conditions); await f.step(); await f.life.dispose();
  const recovered = new WhaleLifeService(f.store, f.scene, f.lifeOptions); f.setNow(f.now + 86_400_000); await recovered.load();
  assert.equal(recovered.snapshot().active, undefined); assert.equal(recovered.snapshot().diaries.length, 0); await recovered.dispose();
});
test('strict model choices cannot request commands, unsupported activities or claim completion', () => {
  assert.deepEqual(parseLifeChoice('{"kind":"view","reason":"看一下窗外"}', ['read', 'view']), { kind: 'view', reason: '看一下窗外' });
  for (const text of ['{"kind":"run_shell","reason":"x"}', '{"kind":"sleep","reason":"x"}', '{"kind":"read","reason":"x","completed":true}', '不是JSON']) assert.throws(() => parseLifeChoice(text, ['read']));
  assert.equal(localLifeChoice(['read', 'sleep', 'view'], Date.parse('2026-12-01T23:00:00+08:00'), []), 'sleep');
});
test('explicit model selection chooses an available activity; an invalid response falls back with an honest mode', async t => {
  let calls = 0;
  const f = await fixture(t, { modelAvailable: () => true, decide: async () => { calls++; return '{"kind":"view","reason":"看看天色"}'; } });
  await f.enable(true); await f.life.tick(conditions); assert.equal(calls, 1); assert.equal(f.life.snapshot().active.kind, 'view'); assert.equal(f.life.snapshot().recent[0].mode, 'model');
  const bad = await fixture(t, { modelAvailable: () => true, decide: async () => '{"kind":"delete_files","reason":"x"}' });
  await bad.enable(true); await bad.life.tick(conditions); assert.equal(bad.life.snapshot().recent[0].mode, 'local'); assert.match(bad.life.snapshot().recent[0].reason, /AI 决策未采用/);
});
test('pausing during a noncompliant model request settles promptly and prevents a late move', async t => {
  let began = false;
  const f = await fixture(t, { modelAvailable: () => true, decide: async () => { began = true; return new Promise(() => {}); } });
  await f.enable(true); const pending = f.life.tick(conditions); while (!began) await new Promise(resolve => setImmediate(resolve));
  await f.life.configure({ ...defaultLifeSettings, enabled: false }); await pending;
  assert.equal(f.life.snapshot().active, undefined); assert.equal(f.scene.snapshot().action, undefined);
});
test('changed host conditions after a model response prevent starting a route', async t => {
  let blocked = false;
  const f = await fixture(t, { blocked: () => blocked, modelAvailable: () => true, decide: async () => { blocked = true; return '{"kind":"view","reason":"x"}'; } });
  await f.enable(true); await f.life.tick(conditions); assert.equal(f.scene.snapshot().action, undefined); assert.equal(f.life.snapshot().active, undefined);
});
test('daily choice limits and the persistent model quota cannot be reset by restoring old private state', async t => {
  let life; let calls = 0;
  const f = await fixture(t, { modelAvailable: () => true, decide: async context => { await life.reserveModel(context.requestId, 1000); calls++; return '{"kind":"view","reason":"x"}'; } }); life = f.life;
  await f.life.configure({ ...defaultLifeSettings, enabled: true, modelEnabled: true, minIntervalMinutes: 15, modelDailyLimit: 1 });
  const earlier = await f.store.readRequired('life/state'); await f.life.tick(conditions); assert.equal(calls, 1); await f.life.interrupt();
  await f.store.write('life/state', earlier); await f.life.load(); f.setNow(f.now + 20 * 60_000); await f.life.tick(conditions);
  assert.equal(calls, 1); assert.equal(f.life.snapshot().recent[0].mode, 'local'); assert.match(f.life.snapshot().recent[0].reason, /额度|次数|预算/);
});
test('daily compaction keeps evidence and pins but removes only expired automatic life data', () => {
  const old = Date.parse('2026-08-01T09:00:00+08:00'), fresh = start;
  const event = (id, at) => ({ id, kind: 'read', selectedAt: at, startedAt: at, endedAt: at + 180_000, durationMs: 180_000, mode: 'local', status: 'completed', reason: '规则' });
  const state = { ...createLifeState(), settings: { ...defaultLifeSettings, retentionDays: 30 }, events: [event('old', old), event('new', fresh)] };
  const pinned = summarizeLifeDay(state, '2026-08-01', fresh); pinned.pinned = true; state.diaries = [pinned];
  const next = compactLife(state, fresh + 240_000); assert.equal(next.events.length, 1); assert.equal(next.events[0].id, 'new'); assert.equal(next.diaries.length, 2);
  assert.equal(next.diaries[0].evidence[0].id, 'old'); assert.match(next.diaries[0].text, /书架边翻书/);
  next.diaries[0].pinned = false; assert.equal(compactLife(next, fresh + 240_000).diaries.length, 1);
});
test('life validators reject invented completion and duplicate dates before restoring records', () => {
  const base = createLifeState();
  assert.throws(() => validateLifeState({ ...base, events: [{ id: 'invented', kind: 'read', selectedAt: start, durationMs: 180_000, status: 'completed', mode: 'model', reason: 'AI said so' }] }));
  const diary = { day: '2026-12-01', text: 'x', evidence: [], pinned: false, updatedAt: start };
  assert.throws(() => validateLifeState({ ...base, diaries: [diary, diary] }));
});
test('a failure to save the chosen intent cannot dispatch an unrecorded scene walk', async t => {
  const f = await fixture(t, { storageHooks: { beforeWrite(name, payload) { if (name === 'life/state' && payload.active?.phase === 'moving') throw new Error('life disk failure'); } } });
  await f.enable(); await f.life.tick(conditions); assert.equal(f.scene.snapshot().action, undefined); assert.equal(f.life.snapshot().diaries.length, 0); assert.match(f.life.snapshot().notice, /life disk failure/);
});
test('a day can retain one activity that crossed midnight plus its twelve newly selected activities', () => {
  const state = createLifeState();
  state.events = Array.from({ length: 13 }, (_, i) => ({ id: 'cross-' + i, kind: 'view', selectedAt: start + i * 120_000, startedAt: start + i * 120_000, endedAt: start + (i + 1) * 120_000, durationMs: 120_000, mode: 'local', status: 'completed', reason: 'fixture' }));
  assert.equal(compactLife(state, start + 30 * 60_000).diaries[0].evidence.length, 13);
});
