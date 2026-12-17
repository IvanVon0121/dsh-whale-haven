import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WhaleEngine } from '../lib/index.js';
import { DshWhaleModel } from '../lib/model.js';
import { PrivateStore } from '../lib/Storage.js';
import { createWeatherState, parseShanghaiForecast } from '../lib/Weather.js';

// Import the actual built adapter and Engine: no provider or public weather API.
const at = Date.parse('2026-12-02T09:00:00+08:00');
const action = (engine, value) => engine.act(JSON.stringify(value));
const deferred = () => { let resolve; const promise = new Promise(yes => resolve = yes); return { promise, resolve }; };
async function eventually(read, predicate) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) { const value = await read(); if (predicate(value)) return value; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error('WEATHER_TEST_TIMEOUT: expected asynchronous reminder state was not published');
}
async function fixture(t, controls = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'whale-weather-model-engine-')), root = join(folder, 'private');
  const store = new PrivateStore(root); await store.init();
  const source = parseShanghaiForecast({ latitude: 31.23, longitude: 121.47, timezone: 'Asia/Shanghai', utc_offset_seconds: 28800,
    daily: { time: ['2026-12-03'], weather_code: [61], temperature_2m_min: [7], temperature_2m_max: [14], precipitation_probability_max: [80] } }, '2026-12-03', at);
  await store.write('weather/state', { ...createWeatherState(), forecasts: [source], attempt: { date: '2026-12-02', targetDate: '2026-12-03', startedAt: new Date(at).toISOString(), status: 'success', count: 1 } });
  const calls = [], engines = new Set(), entered = deferred(); let weatherCalls = 0;
  const model = new DshWhaleModel({ async *stream(options) {
    calls.push(options); entered.resolve();
    if (controls.pending) await new Promise(() => {});
    yield { type: 'text-delta', index: 0, text: controls.output ?? '明天可能下雨，出门记得带伞呀。' };
    yield { type: 'usage', usage: { inputTokens: 45, outputTokens: 13 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } }, { currentSelection: () => ({ provider: 'offline-weather-fixture', model: 'no-network' }) }, {
    clock: () => at, ...(controls.defaultEstimator ? {} : { estimateInput: () => ({ tokens: controls.inputTokens ?? 100, method: 'offline-weather-fixed' }) }),
  });
  const make = async () => {
    const engine = new WhaleEngine(root, { lease: false, clock: () => at, model: controls.noModel ? undefined : model,
      weatherFetcher: async () => { weatherCalls++; throw new Error('TEST_WEATHER_HTTP_FORBIDDEN'); } });
    engines.add(engine); await engine.init(); return engine;
  };
  t.after(async () => { for (const engine of engines) await engine.dispose(); await rm(folder, { recursive: true, force: true }); });
  return { engine: await make(), make, calls, entered, source, weatherCalls: () => weatherCalls };
}

test('loading cached weather stays offline; an explicit host check asynchronously audits exactly one native short reminder', async t => {
  const f = await fixture(t); const initial = await f.engine.snapshot();
  assert.equal(f.calls.length, 0); assert.equal(f.weatherCalls(), 0); assert.equal(initial.weather.forecast.date, '2026-12-03');
  await Promise.all([f.engine.checkWeather(), f.engine.checkWeather()]);
  const view = await eventually(() => f.engine.snapshot(), value => value.weather.reminder?.mode === 'model');
  await f.engine.checkWeather(); assert.equal(f.calls.length, 1); assert.equal(f.weatherCalls(), 0);
  assert.equal(f.calls[0].maxTokens, 96); assert.equal(f.calls[0].tools, undefined);
  assert.equal(view.weather.reminder.text, '明天可能下雨，出门记得带伞呀。'); assert.equal(view.chat.total, 0);
  assert.equal(view.usage.byScope['weather-reminder'].dispatches, 1); assert.equal(view.usage.byScope['weather-reminder'].actualTokens, 58);
  assert.equal(view.usage.byScope['manual-chat'].dispatches, 0);
});

test('a dedicated bounded weather task uses the current name and version without private role card, chat or book text', async t => {
  const f = await fixture(t, { defaultEstimator: true });
  await action(f.engine, { type: 'personality.save', name: '天气测试鲸', prompt: 'PRIVATE_FULL_ROLE_CARD_MUST_NOT_ENTER_WEATHER_PROMPT_' + 'PRIVATE_ROLE_CARD_SECTION_'.repeat(350), energy: 25, verbosity: 25, memeFrequency: 0 });
  await f.engine.chat('PRIVATE_CHAT_MUST_NOT_ENTER_WEATHER_PROMPT', 'local');
  await action(f.engine, { type: 'learning.import', title: 'Private imported note', kind: 'text', text: 'PRIVATE_BOOK_EXCERPT_MUST_NOT_ENTER_WEATHER_PROMPT' });
  const before = await f.engine.snapshot(); await f.engine.checkWeather();
  await eventually(() => f.engine.snapshot(), value => value.weather.reminder?.mode === 'model');
  const payload = JSON.stringify(f.calls[0]);
  assert.ok(!payload.includes('PRIVATE_CHAT_MUST_NOT_ENTER_WEATHER_PROMPT')); assert.ok(!payload.includes('PRIVATE_BOOK_EXCERPT_MUST_NOT_ENTER_WEATHER_PROMPT'));
  assert.ok(!payload.includes('PRIVATE_FULL_ROLE_CARD_MUST_NOT_ENTER_WEATHER_PROMPT')); assert.ok(!payload.includes('PRIVATE_ROLE_CARD_SECTION_'));
  assert.ok(payload.includes('2026-12-03')); assert.ok(payload.includes('上海'));
  assert.ok(f.calls[0].system.includes('专用天气任务模块')); assert.ok(f.calls[0].system.includes(before.personality.current.name));
  assert.ok(f.calls[0].system.includes(`人格版本：${before.personality.current.version}`));
  assert.ok((await f.engine.snapshot()).usage.byScope['weather-reminder'].estimatedDispatchedReservationTokens <= 2500);
  assert.equal((await f.engine.snapshot()).chat.total, before.chat.total);
});

test('an oversized weather estimate falls back before native dispatch and never retries the same forecast', async t => {
  const f = await fixture(t, { inputTokens: 2500 }); await f.engine.checkWeather();
  const view = await eventually(() => f.engine.snapshot(), value => value.weather.reminder?.reason?.includes('2500'));
  assert.equal(view.weather.reminder.mode, 'local'); assert.equal(f.calls.length, 0); assert.equal(f.weatherCalls(), 0);
  await f.engine.checkWeather(); assert.equal(f.calls.length, 0);
  assert.equal(view.usage.byScope['weather-reminder'].dispatches, 0);
});

test('weather disabled or absent model uses a concise local reminder without native model dispatch', async t => {
  const noModel = await fixture(t, { noModel: true }); await noModel.engine.checkWeather();
  const fallback = await eventually(() => noModel.engine.snapshot(), value => value.weather.reminder?.reason === 'model-unavailable');
  assert.equal(fallback.weather.reminder.mode, 'local'); assert.ok([...fallback.weather.reminder.text].length < 48); assert.equal(noModel.calls.length, 0);
  const disabled = await fixture(t); await action(disabled.engine, { type: 'weather.configure', enabled: false, preset: 'auto' }); await disabled.engine.checkWeather();
  assert.equal(disabled.calls.length, 0); assert.equal(disabled.weatherCalls(), 0);
});

test('disable cancels a pending native weather stream, releases it promptly and preserves the forecast', async t => {
  const f = await fixture(t, { pending: true }); await f.engine.checkWeather(); await f.entered.promise;
  await action(f.engine, { type: 'weather.configure', enabled: false, preset: 'auto' });
  const view = await eventually(() => f.engine.snapshot(), value => value.weather.reminder?.reason && value.weather.reminder.reason !== 'generating' && value.usage.byScope['weather-reminder'].cancelled === 1);
  assert.equal(f.calls[0].signal.aborted, true); assert.equal(view.weather.forecast.date, '2026-12-03'); assert.equal(view.weather.reminder.mode, 'local');
  assert.equal(view.usage.byScope['weather-reminder'].cancelled, 1); assert.equal(f.weatherCalls(), 0);
});

test('user chat cancels a pending background reminder and does not accept its late answer', async t => {
  const f = await fixture(t, { pending: true }); await f.engine.checkWeather(); await f.entered.promise;
  await f.engine.chat('用户正在进行本地聊天。', 'local');
  const view = await eventually(() => f.engine.snapshot(), value => value.weather.reminder?.reason && value.weather.reminder.reason !== 'generating' && value.weather.reminder.status !== 'generating');
  assert.equal(f.calls[0].signal.aborted, true); assert.equal(view.weather.reminder.mode, 'local'); assert.equal(view.chat.total, 2);
  assert.ok(view.chat.messages.every(message => !message.text.includes('出门记得带伞呀')));
});

test('backup restore and restart do not restore the model generation opportunity for an old successful forecast', async t => {
  const f = await fixture(t), old = await f.engine.exportBackup(); await f.engine.checkWeather();
  await eventually(() => f.engine.snapshot(), value => value.weather.reminder?.mode === 'model');
  const preview = JSON.parse(await f.engine.previewRestore(old)); await f.engine.restoreBackup(old, preview.fingerprint); await f.engine.checkWeather();
  assert.equal(f.calls.length, 1); await f.engine.dispose();
  const restarted = await f.make(); await restarted.checkWeather();
  assert.equal(f.calls.length, 1); assert.equal(f.weatherCalls(), 0); assert.equal((await restarted.snapshot()).weather.reminder.mode, 'model');
});
