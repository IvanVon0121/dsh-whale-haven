import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Exercise the owning source in memory without rebuilding or replacing a package.
const require = createRequire(import.meta.url);
const built = await build({ stdin: { contents: 'export { WhaleEngine } from "./src/host/WhaleEngine.ts"; export { DshWhaleModel } from "./src/host/DshWhaleModel.ts"; export { defaultLifeSettings } from "./src/domain/Life.ts";',
  resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
  plugins: [{ name: 'native-sdk-locations', setup(builder) { builder.onResolve({ filter: /^@deepseek-ai\// }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true })); } }] });
const { WhaleEngine, DshWhaleModel, defaultLifeSettings } = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));
const action = (engine, value) => engine.act(JSON.stringify(value));

async function fixture(t, hooks = {}) {
  const root = await mkdtemp(join(tmpdir(), 'whale-life-priority-'));
  let now = Date.parse('2026-12-01T09:00:00+08:00'), engine; const calls = [];
  const model = new DshWhaleModel({ async *stream(options) {
    calls.push(options); yield { type: 'text-delta', index: 0, text: '{"kind":"read","reason":"翻一会儿书"}' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } }, { currentSelection: () => ({ provider: 'offline-priority-fixture', model: 'no-network' }) }, {
    clock: () => now, estimateInput: () => { hooks.onEstimate?.(engine); return { tokens: 100, method: 'offline-fixture' }; },
  });
  engine = new WhaleEngine(join(root, 'private'), { lease: false, model, clock: () => now,
    weatherFetcher: async () => { throw new Error('TEST_WEATHER_NETWORK_FORBIDDEN'); },
    storageHooks: { beforeWrite: (name, payload) => hooks.beforeWrite?.(engine, name, payload) } });
  await engine.init();
  t.after(async () => { await engine.dispose(); await rm(root, { recursive: true, force: true }); });
  const report = (overrides = {}) => action(engine, { type: 'activity', clientId: 'priority-room', visible: true, roomVisible: true,
    typing: false, lastActiveAt: now, ...overrides });
  await report();
  return { engine, calls, report,
    async enable(modelEnabled = false) { await action(engine, { type: 'life.configure', settings: { ...defaultLifeSettings, enabled: true, modelEnabled } }); },
    async step(ms = 30_000, overrides = {}) { now += ms; await report(overrides); await engine.checkLife(); },
  };
}

async function startObservedReading(f) {
  await f.enable(); await f.engine.checkLife(); await f.step();
  const view = await f.engine.snapshot(); assert.equal(view.life.active?.phase, 'active'); assert.equal(view.life.active.kind, 'read');
}

test('a visible DSH document with the room closed never starts an autonomous activity or model request', async t => {
  const f = await fixture(t); await f.report({ roomVisible: false }); await f.enable(true); await f.engine.checkLife();
  const view = await f.engine.snapshot(); assert.equal(f.calls.length, 0); assert.equal(view.life.active, undefined); assert.equal(view.life.decisionsToday, 0);
});

test('leaving and returning before the next policy tick interrupts continuous observation rather than completing in the background', async t => {
  const f = await fixture(t); await startObservedReading(f);
  await f.report({ roomVisible: false });
  assert.equal((await f.engine.snapshot()).life.active, undefined, 'the visibility event itself interrupts, without waiting 30 seconds');
  await f.report({ roomVisible: true });
  for (let i = 0; i < 6; i++) await f.step();
  const view = await f.engine.snapshot(); assert.equal(view.life.diaries.length, 0); assert.equal(view.life.recent[0].status, 'interrupted');
});

test('typing during an active activity yields immediately on the next observation and cannot become completed memory', async t => {
  const f = await fixture(t); await startObservedReading(f); await f.step(30_000, { typing: true });
  const view = await f.engine.snapshot(); assert.equal(view.life.active, undefined); assert.equal(view.life.recent[0].status, 'interrupted'); assert.equal(view.life.diaries.length, 0);
});

test('host work during an active activity takes priority and cannot become completed memory', async t => {
  const f = await fixture(t); await startObservedReading(f); f.engine.setHostBusy(true); await f.step();
  const view = await f.engine.snapshot(); assert.equal(view.life.active, undefined); assert.equal(view.life.recent[0].status, 'interrupted'); assert.equal(view.life.diaries.length, 0);
});

test('chat establishes its quiet period before its first await, including a concurrent scheduler check', async t => {
  const f = await fixture(t); await f.enable(true);
  await Promise.all([f.engine.chat('这句本地输入优先于自主模型选择。', 'local'), f.engine.checkLife()]);
  let view = await f.engine.snapshot(); assert.equal(f.calls.length, 0); assert.equal(view.life.active, undefined);
  await f.step(119_999); assert.equal(f.calls.length, 0);
  await f.step(1); view = await f.engine.snapshot(); assert.equal(f.calls.length, 1); assert.equal(view.life.active?.phase, 'moving');
});

test('a host becoming busy after context preparation still refuses the autonomous model before reservation and dispatch', async t => {
  const f = await fixture(t, { onEstimate: engine => engine.setHostBusy(true) });
  await f.enable(true); await f.engine.checkLife();
  const view = await f.engine.snapshot(); assert.equal(f.calls.length, 0); assert.equal(view.life.active, undefined);
  assert.equal(view.usage.byScope['autonomous-life'].dispatches, 0);
  assert.deepEqual((await f.engine.store.readRequired('usage/state')).entries, []);
});

test('a host becoming busy after durable preparation is checked again before native model dispatch', async t => {
  let injected = false;
  const f = await fixture(t, { beforeWrite(engine, name, payload) {
    if (!injected && name === 'usage/state' && payload.entries.some(e => e.scope === 'autonomous-life' && e.status === 'reserved')) { injected = true; engine.setHostBusy(true); }
  } });
  await f.enable(true); await f.engine.checkLife();
  const view = await f.engine.snapshot(), rows = (await f.engine.store.readRequired('usage/state')).entries;
  assert.equal(injected, true); assert.equal(f.calls.length, 0); assert.equal(view.life.active, undefined);
  assert.equal(rows.length, 1); assert.equal(rows[0].dispatched, false); assert.ok(['failed', 'cancelled', 'rejected'].includes(rows[0].status));
});
