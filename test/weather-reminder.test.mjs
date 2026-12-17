import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const compiled = await build({ stdin: { contents: `
export { WeatherReminderService } from './src/host/WeatherReminderService.ts';
export * from './src/domain/WeatherReminder.ts';
export { parseShanghaiForecast, createWeatherState } from './src/domain/Weather.ts';
export { PrivateStore } from './src/domain/Storage.ts';
export { createUsageLedger, reserveUsage, markUsageDispatched, settleUsage, summarizeUsage } from './src/domain/UsageLedger.ts';
`, resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', target: 'node24', write: false, logLevel: 'silent' });
const { WeatherReminderService, parseShanghaiForecast, createWeatherState, PrivateStore, weatherReminderContext, weatherReminderKey,
  weatherReminderPrompt, localWeatherReminder, validateGeneratedWeatherReminder, createUsageLedger, reserveUsage, markUsageDispatched, settleUsage, summarizeUsage } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const start = Date.parse('2026-12-02T09:00:00+08:00');
const deferred = () => { let resolve; const promise = new Promise(yes => resolve = yes); return { promise, resolve }; };
function forecast(date = '2026-12-03', at = start, weatherCode = 61) {
  return parseShanghaiForecast({ latitude: 31.23, longitude: 121.47, timezone: 'Asia/Shanghai', utc_offset_seconds: 28800,
    daily: { time: [date], weather_code: [weatherCode], temperature_2m_min: [7], temperature_2m_max: [15], precipitation_probability_max: [80] } }, date, at);
}
async function fixture(t, controls = {}) {
  const root = await mkdtemp(join(tmpdir(), 'whale-weather-reminder-'));
  const store = new PrivateStore(join(root, 'private')); await store.init();
  let now = start, modelAvailable = controls.modelAvailable ?? true, blocked = false; const services = new Set(), calls = [];
  const ledger = new PrivateStore(join(root, 'private-weather-reminder'));
  const make = async () => {
    let service;
    service = new WeatherReminderService(store, { clock: () => now, modelAvailable: () => modelAvailable, blocked: () => blocked,
      timeoutMs: controls.timeoutMs, onChange: controls.onChange,
      generate: async (context, signal) => {
        calls.push({ context, signal });
        const claim = await ledger.readRequired('reminder/state');
        assert.equal(claim.attempt.requestId, context.requestId); assert.equal(claim.attempt.status, 'pending');
        await service.reserve(context.requestId, controls.tokens ?? 200); service.assertCurrent(context.requestId, true);
        return controls.generate ? controls.generate(context, signal, service) : context.dayLabel + '可能下雨，记得带伞呀。';
      } });
    services.add(service); await service.load(); return service;
  };
  t.after(async () => { for (const service of services) await service.dispose(); await rm(root, { recursive: true, force: true }); });
  return { store, ledger, calls, make, service: await make(), setNow(value) { now = value; }, model(value) { modelAvailable = value; }, block(value) { blocked = value; } };
}

test('loading performs no model call; one cached forecast uses one durable claim and one short reminder', async t => {
  const f = await fixture(t), source = forecast(); assert.equal(f.calls.length, 0);
  const before = await f.store.fingerprint();
  await Promise.all([f.service.consider(source), f.service.consider(source)]); await f.service.consider(source);
  const view = f.service.snapshot(source), ledger = await f.ledger.readRequired('reminder/state');
  assert.equal(f.calls.length, 1); assert.equal(view.text, '明天可能下雨，记得带伞呀。'); assert.equal(view.mode, 'model'); assert.equal(view.status, 'ready');
  assert.equal(ledger.attempt.status, 'completed'); assert.equal(ledger.attempt.reservedTokens, 200);
  assert.deepEqual(Object.keys(f.calls[0].context).sort(), ['dayLabel', 'forecast', 'hints', 'requestId']);
  assert.equal(await f.store.fingerprint(), before, 'derived generation must not edit the weather cache, chats or private backup records');
});

test('no model has a concise local fallback without consuming the later model opportunity', async t => {
  const f = await fixture(t, { modelAvailable: false }), source = forecast();
  await f.service.consider(source); await f.service.consider(source); assert.equal(f.calls.length, 0);
  const local = f.service.snapshot(source); assert.equal(local.mode, 'local'); assert.ok([...local.text].length < 48);
  assert.equal((await f.ledger.readRequired('reminder/state')).attempt, undefined);
  f.model(true); await f.service.consider(source); assert.equal(f.calls.length, 1); assert.equal(f.service.snapshot(source).mode, 'model');
});

test('successful generation survives restart and restoring old weather cache does not create another opportunity', async t => {
  const f = await fixture(t), source = forecast();
  await f.store.write('weather/state', { ...createWeatherState(), forecasts: [source] });
  await f.service.consider(source); await f.service.dispose();
  await f.store.remove('weather/state'); const restarted = await f.make(); await restarted.consider(source);
  assert.equal(f.calls.length, 1); assert.equal(restarted.snapshot(source).mode, 'model');
  const changed = { ...source, fetchedAt: new Date(start + 1000).toISOString() }; await restarted.consider(changed);
  assert.equal(f.calls.length, 1, 'a changed cache fingerprint cannot spend another model call in the same Shanghai day');
});

test('the same forecast is never generated twice across midnight and yesterday/tomorrow wording is not replayed', async t => {
  const f = await fixture(t), source = forecast(); await f.service.consider(source);
  f.setNow(Date.parse('2026-12-03T09:00:00+08:00')); await f.service.consider(source);
  assert.equal(f.calls.length, 1); const today = f.service.snapshot(source);
  assert.equal(today.mode, 'local'); assert.ok(today.text.startsWith('今天'));
  await f.service.consider(forecast('2026-12-04', Date.parse('2026-12-03T08:00:00+08:00')));
  assert.equal(f.calls.length, 2);
});

test('blocked generation and stale dates stay local without weather or model requests', async t => {
  const f = await fixture(t); f.block(true); await f.service.consider(forecast()); assert.equal(f.calls.length, 0);
  assert.equal((await f.ledger.read('reminder/state', null)), null);
  assert.equal(f.service.snapshot(forecast('2026-12-01')), undefined);
  assert.equal(f.service.snapshot(forecast('2026-12-05')), undefined);
  f.block(false); await f.service.consider(forecast('2026-12-02'));
  assert.equal(f.calls.length, 1); assert.ok(f.service.snapshot().text.startsWith('今天'));
});

test('a failed model attempt preserves the cached forecast and short fallback without retrying that day or forecast', async t => {
  const f = await fixture(t, { generate: async () => { throw new Error('offline-model'); } }), source = forecast();
  await f.service.consider(source); await f.service.consider(source); assert.equal(f.calls.length, 1);
  const result = f.service.snapshot(source); assert.equal(result.mode, 'local'); assert.equal(result.status, 'fallback'); assert.match(result.reason, /offline-model/);
  const restarted = await f.make(); await restarted.consider(source); assert.equal(f.calls.length, 1);
  assert.equal((await f.ledger.readRequired('reminder/state')).attempt.status, 'failed');
});

test('local advice uses the same-day forecast temperature range without inventing day-over-day cooling', () => {
  const base = { ...forecast('2026-12-02'), weatherCode: 3, condition: '阴', preset: 'cloudy', precipitationProbability: 0, minC: 13.8, maxC: 21.9 };
  const context = weatherReminderContext('test', base, start);
  assert.equal(localWeatherReminder(context), '今天早晚温差较大，记得带件薄外套。');
  assert.ok(!localWeatherReminder(context).includes('降温'));
  assert.equal(localWeatherReminder({ ...context, forecast: { ...base, minC: 14, maxC: 19 } }), '今天早晚偏凉，带件薄外套更舒服。');
});

test('an old failed fallback is upgraded on display without changing its spent model quota or generating again', async t => {
  const f = await fixture(t, { generate: async () => { throw new Error('old-budget-failure'); } });
  const source = { ...forecast(), weatherCode: 3, condition: '阴', preset: 'cloudy', precipitationProbability: 0, minC: 13.8, maxC: 21.9 };
  await f.service.consider(source);
  const persisted = await f.ledger.readRequired('reminder/state'), attempt = structuredClone(persisted.attempt);
  persisted.records[0].text = '明天出门前再留意一下天气，照顾好自己呀。'; await f.ledger.write('reminder/state', persisted); await f.service.load();
  assert.equal(f.service.snapshot(source).text, '明天早晚温差较大，记得带件薄外套。');
  await f.service.consider(source); assert.equal(f.calls.length, 1);
  assert.deepEqual((await f.ledger.readRequired('reminder/state')).attempt, attempt);
});

test('invalid long, formatted, invented or incorrectly dated text cannot replace the factual local reminder', () => {
  const source = forecast(), context = weatherReminderContext('test', source, start);
  assert.equal(validateGeneratedWeatherReminder('明天可能下雨，记得带伞。', context), '明天可能下雨，记得带伞。');
  for (const text of ['今天带伞。', '明天会降温，添衣。', '明天有实时雨雪。', '明天气温十度，请看https://example.com。', '明天七点下雨\n记得带伞。', '明天' + '请多喝水'.repeat(30), '明天低温7℃，穿暖些。']) assert.throws(() => validateGeneratedWeatherReminder(text, context), /WEATHER_REMINDER_INVALID/);
  const clear = weatherReminderContext('test', { ...source, preset: 'clear', weatherCode: 0, condition: '晴', precipitationProbability: 0 }, start);
  assert.throws(() => validateGeneratedWeatherReminder('明天有雷雨，带伞。', clear), /WEATHER_REMINDER_INVALID/);
  const prompt = weatherReminderPrompt(context); assert.ok(prompt.includes('48个汉字')); assert.ok(prompt.includes(source.date)); assert.ok(!prompt.includes('聊天原文'));
});

test('bounded native token reservation is idempotent and an over-budget estimate never becomes a model reminder', async t => {
  const f = await fixture(t, { tokens: 2501 }); await f.service.consider(forecast());
  assert.equal(f.service.snapshot().mode, 'local'); assert.match(f.service.snapshot().reason, /2500/);
  const valid = await fixture(t, { generate: async (context, _signal, service) => {
    await service.reserve(context.requestId, 200); await assert.rejects(service.reserve(context.requestId, 201), /WEATHER_REMINDER_BUDGET/);
    return '明天可能下雨，带把伞哦。';
  } }); await valid.service.consider(forecast()); assert.equal(valid.service.snapshot().mode, 'model');
});

test('cancellation settles a noncompliant generator and rejects a late response without another model attempt', async t => {
  const began = deferred(), late = deferred(); let observed;
  const f = await fixture(t, { generate: async (_context, signal) => { observed = signal; began.resolve(); return late.promise; } });
  const task = f.service.consider(forecast()); await began.promise;
  assert.equal(f.service.snapshot().status, 'generating'); assert.equal(f.service.snapshot().mode, 'local');
  f.service.cancel('用户开始聊天'); await task; late.resolve('明天可能下雨，带伞哦。'); await f.service.consider(forecast());
  assert.equal(observed.aborted, true); assert.equal(f.calls.length, 1); assert.equal(f.service.snapshot().mode, 'local');
});

test('cancelling while the durable claim is still being written prevents later model dispatch', async t => {
  const f = await fixture(t), pending = f.service.consider(forecast());
  f.service.cancel('用户在生成前接管'); await pending;
  assert.equal(f.calls.length, 0); assert.equal(f.service.snapshot().mode, 'local'); assert.match(f.service.snapshot().reason, /取消/);
});

test('timeout and disposal terminate ignored signals promptly and release observers', async t => {
  const began = deferred(); let notifications = 0;
  const f = await fixture(t, { timeoutMs: 100, onChange: () => notifications++, generate: async () => new Promise(() => {}) });
  await f.service.consider(forecast()); assert.equal(f.calls[0].signal.aborted, true); assert.match(f.service.snapshot().reason, /超时/);
  const g = await fixture(t, { onChange: () => notifications++, generate: async () => { began.resolve(); return new Promise(() => {}); } });
  const pending = g.service.consider(forecast()); await began.promise;
  const before = notifications; await g.service.dispose(); await pending; assert.equal(notifications, before);
});

test('a blocking change after preparation is enforced again by the dispatch assertion', async t => {
  const f = await fixture(t, { generate: async (context, _signal, service) => {
    f.block(true); assert.throws(() => service.assertCurrent(context.requestId, true), /WEATHER_REMINDER_CANCELLED/);
    return '明天记得带伞。';
  } }); await f.service.consider(forecast()); assert.equal(f.service.snapshot().mode, 'local');
});

test('weather reminders have a separately audited native usage scope and no invented currency charge', () => {
  let ledger = reserveUsage(createUsageLedger(), { requestId: 'weather-test', scope: 'weather-reminder', at: start, provider: 'offline', model: 'fixture',
    estimate: { method: 'offline', inputTokens: 100, outputReserveTokens: 96, transportBytes: 500 } }, { dailyCalls: 1, dailyTokenReservation: 2500 });
  ledger = markUsageDispatched(ledger, 'weather-test', start); ledger = settleUsage(ledger, 'weather-test', { status: 'completed', at: start + 1, actual: { inputTokens: 80, outputTokens: 15 } });
  const summary = summarizeUsage(ledger, { at: start });
  assert.equal(summary.byScope['weather-reminder'].dispatches, 1); assert.equal(summary.byScope['weather-reminder'].actualTokens, 95);
  assert.equal(summary.byScope['manual-chat'].dispatches, 0); assert.equal(summary.currencyCost, null);
});
