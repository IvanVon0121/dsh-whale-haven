import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Bundle the real adapter and engine together: their shared error identity and audit
// callbacks must cross the same production boundary; no model or accounting fake.
const require = createRequire(import.meta.url);
const compiled = await build({ stdin: { contents: 'export { WhaleEngine } from "./src/host/WhaleEngine.ts"; export { DshWhaleModel } from "./src/host/DshWhaleModel.ts";', resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{ name: 'native-sdk-file-boundary', setup(builder) { builder.onResolve({ filter: /^@deepseek-ai\// }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true })); } }] });
const { WhaleEngine, DshWhaleModel } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const action = (engine, payload) => engine.act(JSON.stringify(payload));
const actual = { inputTokens: 30, outputTokens: 10, cacheReadTokens: 5, totalTokens: 45, reasoningTokens: 3 };

/** Local native-stream substitute only: it cannot contact a provider. */
function offlineLlm(automatic = false) {
  const calls = [], waiters = [];
  return {
    calls,
    setAutomatic(value) { automatic = value; },
    waitForCall(count) { if (calls.length >= count) return Promise.resolve(calls[count - 1]); const gate = deferred(); waiters.push({ count, gate }); return gate.promise; },
    stream(options) {
      const queued = [], pending = []; let ended = false, returned = 0;
      const deliver = item => { const next = pending.shift(); if (next) next(item); else queued.push(item); };
      const call = { options, get returned() { return returned; }, push(chunk) { deliver({ value: chunk, done: false }); }, end() { ended = true; deliver({ value: undefined, done: true }); }, complete(text = '离线测试回复', measured = actual) { call.push({ type: 'text-delta', index: 0, text }); call.push({ type: 'usage', usage: measured }); call.push({ type: 'finish', reason: { kind: 'stop' } }); call.end(); } };
      calls.push(call); for (const waiter of waiters) if (calls.length >= waiter.count) waiter.gate.resolve(calls[waiter.count - 1]);
      if (automatic) call.complete();
      return { [Symbol.asyncIterator]() { return this; }, next() { if (queued.length) return Promise.resolve(queued.shift()); if (ended) return Promise.resolve({ done: true }); return new Promise(resolve => pending.push(resolve)); }, return() { returned++; ended = true; return Promise.resolve({ done: true }); } };
    },
  };
}
async function fixture(t, { automatic = false, at = Date.UTC(2026, 10, 29, 4), storageHooks } = {}) {
  const path = await mkdtemp(join(tmpdir(), 'whale-engine-usage-')), active = new Set(), llm = offlineLlm(automatic); let now = at;
  const model = new DshWhaleModel(llm, { currentSelection: () => ({ provider: 'offline-native-fixture', model: 'never-networked' }) }, { clock: () => now, estimateInput: () => ({ tokens: 100, method: 'offline-fixture-token-estimate' }) });
  const make = async () => { const engine = new WhaleEngine(path, { lease: false, model, clock: () => now, storageHooks }); active.add(engine); await engine.init(); return engine; };
  const close = async engine => { await engine.dispose(); active.delete(engine); };
  t.after(async () => { for (const engine of active) await engine.dispose(); await rm(path, { recursive: true, force: true }); });
  return { engine: await make(), llm, make, close, get now() { return now; }, set now(value) { now = value; } };
}
async function configure(engine, overrides = {}) {
  return action(engine, { type: 'greeting.configure', enabled: true, minIntervalMinutes: 1, dailyLimit: 24, quietStart: '00:00', quietEnd: '00:00', timeZone: 'UTC', greetOnOpen: false, greetOnTaskEnd: true, modelEnabled: true, modelDailyLimit: 3, modelDailyTokenBudget: 2000, modelMaxOutputTokens: 512, ...overrides });
}
async function proactive(f, engine, eventId) {
  await action(engine, { type: 'activity', clientId: 'offline-usage-client', visible: true, typing: false, lastActiveAt: f.now });
  await engine.tick({ event: 'task-ended', eventId });
}

test('real native adapter persists reservation and dispatch before streaming, without blocking the engine queue', { timeout: 10000 }, async t => {
  const f = await fixture(t), reply = f.engine.chat('必须经过真实审计回调的离线输入', 'model');
  const call = await f.llm.waitForCall(1), pending = await f.engine.snapshot(), ledger = await f.engine.store.readRequired('usage/state');
  assert.equal(pending.status, 'thinking'); assert.equal(ledger.entries[0].status, 'running'); assert.equal(ledger.entries[0].dispatched, true);
  assert.equal(ledger.entries[0].estimate.inputTokens, 100); assert.equal(ledger.entries[0].estimate.outputReserveTokens, 800); assert.equal(call.options.tools, undefined);
  await action(f.engine, { type: 'personality.save', name: '下一轮版本', prompt: '简短离线人格。', energy: 25, verbosity: 25, memeFrequency: 0 });
  call.complete(); const finished = await reply, saved = await f.engine.store.readRequired('usage/state');
  assert.equal(saved.entries[0].status, 'completed'); assert.deepEqual(saved.entries[0].actual, actual);
  assert.equal(finished.usage.byScope['manual-chat'].actualTokens, 45); assert.equal(finished.usage.byScope['manual-chat'].estimatedReservationTokens, 900);
  assert.equal(finished.contextReceipt.context.personalityVersion, 1); assert.equal(finished.personality.current.version, 2);
  assert.match(finished.contextReceipt.context.systemHash, /^[a-f0-9]{64}$/); assert.equal(finished.chat.messages.at(-1).text, '离线测试回复');
});

test('cancellation retains reported actual usage and releases a stalled native iterator without saving its partial answer', { timeout: 10000 }, async t => {
  const f = await fixture(t), reply = f.engine.chat('取消也要保留审计', 'model'), rejected = assert.rejects(reply, /MODEL_CANCELLED/);
  const call = await f.llm.waitForCall(1); call.push({ type: 'usage', usage: actual }); call.push({ type: 'text-delta', index: 0, text: '不能保存成完整回复的片段' });
  // Snapshot is an engine queue barrier, while one event-loop turn lets native stream deltas drain.
  await new Promise(resolve => setImmediate(resolve)); await f.engine.snapshot(); f.engine.cancel(); await rejected;
  const view = await f.engine.snapshot(), ledger = await f.engine.store.readRequired('usage/state');
  assert.equal(ledger.entries[0].status, 'cancelled'); assert.deepEqual(ledger.entries[0].actual, actual); assert.equal(ledger.entries[0].dispatched, true); assert.equal(call.returned, 1);
  assert.equal(view.usage.byScope['manual-chat'].actualTokens, 45); assert.equal(view.chat.messages.filter(m => m.role === 'assistant').length, 0);
});

test('native stream failure settles its actual usage once and does not promote incomplete text', { timeout: 10000 }, async t => {
  const f = await fixture(t), reply = f.engine.chat('中断流的实际计量', 'model'), rejected = assert.rejects(reply, /MODEL_INTERRUPTED/);
  const call = await f.llm.waitForCall(1); call.push({ type: 'usage', usage: actual }); call.push({ type: 'text-delta', index: 0, text: '中断片段' }); call.end(); await rejected;
  const view = await f.engine.snapshot(), entry = (await f.engine.store.readRequired('usage/state')).entries[0];
  assert.equal(entry.status, 'failed'); assert.equal(entry.failureCode, 'MODEL_INTERRUPTED'); assert.deepEqual(entry.actual, actual); assert.equal(view.usage.byScope['manual-chat'].failed, 1);
  assert.equal(view.chat.messages.filter(m => m.role === 'assistant').length, 0); assert.equal(f.llm.calls.length, 1);
});

test('reservation persistence failure refuses native dispatch and keeps the user original', { timeout: 10000 }, async t => {
  const f = await fixture(t, { storageHooks: { beforeWrite(name, payload) { if (name === 'usage/state' && payload.entries.some(e => e.status === 'reserved')) throw new Error('DISK_USAGE_FIXTURE: cannot reserve'); } } });
  await assert.rejects(f.engine.chat('不能在预留未落盘时分发', 'model'), /DISK_USAGE_FIXTURE/);
  assert.equal(f.llm.calls.length, 0); assert.equal((await f.engine.store.readRequired('usage/state')).entries.length, 0);
  assert.equal((await f.engine.snapshot()).chat.messages[0].text, '不能在预留未落盘时分发');
});

test('cancellation while reservation is persisting settles an undispatched reservation and never calls native stream', { timeout: 10000 }, async t => {
  const writing = deferred(), release = deferred();
  const f = await fixture(t, { storageHooks: { async beforeWrite(name, payload) { if (name === 'usage/state' && payload.entries.some(e => e.status === 'reserved')) { writing.resolve(); await release.promise; } } } });
  const reply = f.engine.chat('预留期间取消', 'model'), rejected = assert.rejects(reply, /MODEL_CANCELLED/); await writing.promise; f.engine.cancel(); release.resolve(); await rejected;
  const entry = (await f.engine.store.readRequired('usage/state')).entries[0]; assert.equal(entry.status, 'cancelled'); assert.equal(entry.dispatched, false); assert.equal(f.llm.calls.length, 0);
  assert.equal((await f.engine.snapshot()).usage.byScope['manual-chat'].estimatedReservationTokens, 0);
});

test('proactive token reservations reject a second request before native dispatch while manual chat stays separately accounted', { timeout: 10000 }, async t => {
  const f = await fixture(t, { automatic: true }); await configure(f.engine, { modelDailyLimit: 3, modelDailyTokenBudget: 1100 });
  f.now += 120000; await proactive(f, f.engine, 'token-first'); assert.equal(f.llm.calls.length, 1); await action(f.engine, { type: 'greeting.ack', ignored: false });
  f.now += 120000; await proactive(f, f.engine, 'token-second'); assert.equal(f.llm.calls.length, 1);
  let view = await f.engine.snapshot(); assert.equal(view.greeting.lastMode, 'local'); assert.match(view.notice, /USAGE_BUDGET/); assert.equal(view.usage.byScope.proactive.dispatches, 1);
  view = await f.engine.chat('主动预算耗尽不阻止我主动聊天', 'model'); assert.equal(f.llm.calls.length, 2); assert.equal(view.usage.byScope.proactive.actualTokens, 45); assert.equal(view.usage.byScope['manual-chat'].actualTokens, 45);
});

test('proactive daily limits follow the configured UTC day across midnight rather than a fixed Shanghai day', { timeout: 10000 }, async t => {
  const f = await fixture(t, { automatic: true, at: Date.UTC(2026, 10, 29, 23, 54) }); await configure(f.engine, { modelDailyLimit: 1, modelDailyTokenBudget: 1000 });
  f.now += 120000; await proactive(f, f.engine, 'utc-first'); assert.equal(f.llm.calls.length, 1); await action(f.engine, { type: 'greeting.ack', ignored: false });
  f.now = Date.UTC(2026, 10, 30, 0, 2); await proactive(f, f.engine, 'utc-next-day'); assert.equal(f.llm.calls.length, 2);
  const view = await f.engine.snapshot(); assert.equal(view.usage.day, '2026-11-30'); assert.equal(view.usage.timeZone, 'UTC'); assert.equal(view.usage.byScope.proactive.dispatches, 1);
  const ledger = await f.engine.store.readRequired('usage/state'); assert.deepEqual(ledger.entries.map(e => e.day), ['2026-11-29', '2026-11-30']); assert(ledger.entries.every(e => e.timeZone === 'UTC'));
  await action(f.engine, { type: 'greeting.ack', ignored: false }); f.now += 120000; await proactive(f, f.engine, 'utc-same-day'); assert.equal(f.llm.calls.length, 2);
});

test('legacy proactive counters consume the remaining daily allowance without double-counting new ledger entries', { timeout: 10000 }, async t => {
  const f = await fixture(t, { automatic: true }); await configure(f.engine, { modelDailyLimit: 2, modelDailyTokenBudget: 1500 });
  const greeting = await f.engine.store.readRequired('greeting/state'); await f.engine.store.write('greeting/state', { ...greeting, day: '2026-11-29', modelCallsToday: 1, modelSpentToday: 500 });
  await f.close(f.engine); const restarted = await f.make(); f.now += 120000; await proactive(f, restarted, 'legacy-one'); assert.equal(f.llm.calls.length, 1);
  await action(restarted, { type: 'greeting.ack', ignored: false }); f.now += 120000; await proactive(f, restarted, 'legacy-exhausted'); assert.equal(f.llm.calls.length, 1);
  const ledger = await restarted.store.readRequired('usage/state'); assert.equal(ledger.entries.length, 1); assert.equal(ledger.entries[0].status, 'completed');
  assert.equal((await restarted.snapshot()).greeting.lastMode, 'local');
});

test('provider actual usage above its reservation cannot erase legacy proactive token consumption', { timeout: 10000 }, async t => {
  const f = await fixture(t); await configure(f.engine, { modelDailyLimit: 3, modelDailyTokenBudget: 2000 });
  const greeting = await f.engine.store.readRequired('greeting/state'); await f.engine.store.write('greeting/state', { ...greeting, day: '2026-11-29', modelCallsToday: 1, modelSpentToday: 500 });
  await f.close(f.engine); const restarted = await f.make(); f.now += 120000;
  const first = proactive(f, restarted, 'legacy-high-actual-first'), call = await f.llm.waitForCall(1); call.complete('供应方实际用量高于预留的离线回复', { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 }); await first;
  f.llm.setAutomatic(true); await action(restarted, { type: 'greeting.ack', ignored: false }); f.now += 120000; await proactive(f, restarted, 'legacy-high-actual-second');
  // 500 legacy + 1100 measured + 612 new reservation exceeds 2000.
  assert.equal(f.llm.calls.length, 1); const view = await restarted.snapshot(); assert.equal(view.greeting.lastMode, 'local'); assert.match(view.notice, /USAGE_BUDGET/);
});

test('restart cancels persisted running requests without retrying a model and preserves their conservative reservation', { timeout: 10000 }, async t => {
  const f = await fixture(t), reply = f.engine.chat('重启不重发', 'model'), rejected = assert.rejects(reply, /MODEL_CANCELLED/); await f.llm.waitForCall(1);
  await f.close(f.engine); await rejected; const restarted = await f.make(), view = await restarted.snapshot(), entry = (await restarted.store.readRequired('usage/state')).entries[0];
  assert.equal(f.llm.calls.length, 1); assert.equal(entry.status, 'cancelled'); assert.equal(entry.failureCode, 'HOST_RESTART'); assert.equal(entry.dispatched, true);
  assert.equal(view.usage.byScope['manual-chat'].pending, 0); assert.equal(view.usage.byScope['manual-chat'].estimatedUnmeasuredTokens, 900); assert.equal(view.chat.messages.filter(m => m.role === 'assistant').length, 0);
});
