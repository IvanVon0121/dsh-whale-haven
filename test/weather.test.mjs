import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PrivateStore } from '../lib/Storage.js';
import { ShanghaiWeatherService } from '../lib/weatherService.js';
import { createWeatherState, nextWeatherDate, nextWeatherCheckAt, parseShanghaiForecast, shanghaiDate, shanghaiForecastUrl, validateWeatherState, weatherCondition, weatherReminders, weatherView } from '../lib/Weather.js';

const at = date => Date.parse(date);
function response(date = '2026-12-01', code = 61, min = 7, max = 12, probability = 70) {
  return { latitude: 31.23, longitude: 121.47, timezone: 'Asia/Shanghai', utc_offset_seconds: 28800,
    daily_units: { temperature_2m_max: '°C', temperature_2m_min: '°C', precipitation_probability_max: '%' },
    daily: { time: [date], weather_code: [code], temperature_2m_min: [min], temperature_2m_max: [max], precipitation_probability_max: [probability] } };
}
async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'whale-weather-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new PrivateStore(join(root, 'private'), options.storageHooks); await store.init();
  const service = new ShanghaiWeatherService(store, { clock: () => at('2026-11-30T09:00:00+08:00'), ...options });
  t.after(() => service.dispose()); await service.load(); return { root, store, service };
}

test('Shanghai midnight, month/year and leap boundaries use the city calendar rather than the computer timezone', () => {
  assert.equal(shanghaiDate(at('2026-11-30T15:59:59Z')), '2026-11-30');
  assert.equal(shanghaiDate(at('2026-11-30T16:00:00Z')), '2026-12-01');
  assert.equal(nextWeatherDate('2026-12-31'), '2027-01-01');
  assert.equal(nextWeatherDate('2028-02-28'), '2028-02-29');
  assert.equal(nextWeatherDate('2028-02-29'), '2028-03-01');
  assert.throws(() => nextWeatherDate('2026-02-29'), /WEATHER_DATE_INVALID/);
  assert.throws(() => nextWeatherDate('2026-13-01'), /WEATHER_DATE_INVALID/);
  assert.throws(() => shanghaiDate(NaN), /WEATHER_CLOCK_INVALID/);
});
test('the only forecast URL requests exactly Shanghai and one target day with four daily variables', () => {
  const url = new URL(shanghaiForecastUrl('2026-12-01'));
  assert.equal(url.origin + url.pathname, 'https://api.open-meteo.com/v1/forecast');
  assert.deepEqual(Object.fromEntries(url.searchParams), { latitude: '31.2304', longitude: '121.4737',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: 'Asia/Shanghai', start_date: '2026-12-01', end_date: '2026-12-01' });
});
test('weather codes use documented rain/snow/thunder groups, including strong thunder code 97', () => {
  assert.equal(weatherCondition(0).preset, 'clear'); assert.equal(weatherCondition(48).preset, 'cloudy');
  for (const code of [51, 57, 61, 67, 82]) assert.equal(weatherCondition(code).preset, 'rain');
  for (const code of [71, 73, 75, 77, 85, 86]) assert.equal(weatherCondition(code).preset, 'snow');
  for (const code of [95, 96, 97, 99]) assert.equal(weatherCondition(code).preset, 'thunder');
  assert.throws(() => weatherCondition(100), /WEATHER_RESPONSE_INVALID/);
});
test('a parsed forecast has explicit date, source attribution, units and bounded nullable probability', () => {
  const forecast = parseShanghaiForecast(response('2026-12-01', 95, 9, 15, null), '2026-12-01', at('2026-11-30T01:00:00Z'));
  assert.equal(forecast.preset, 'thunder'); assert.equal(forecast.precipitationProbability, null);
  assert.equal(forecast.sourceUrl, 'https://open-meteo.com/');
  assert.equal(forecast.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(forecast.fetchedAt, '2026-11-30T01:00:00.000Z');
});
test('wrong dates, extra days, another city/timezone and malformed data cannot become an apparently valid forecast', () => {
  const cases = [body => body.daily.time = ['2026-11-30'], body => body.daily.time.push('2026-12-02'),
    body => body.daily.temperature_2m_max = [null], body => body.daily.temperature_2m_min = [30],
    body => body.daily.precipitation_probability_max = [101], body => body.daily.weather_code = [999],
    body => body.timezone = 'UTC', body => body.latitude = 51.5, body => body.longitude = 0,
    body => body.daily_units.temperature_2m_min = '°F', body => body.error = true];
  for (const mutate of cases) { const body = response(); mutate(body); assert.throws(() => parseShanghaiForecast(body, '2026-12-01', Date.now()), /WEATHER_/); }
});
test('reminders compare only consecutive cached forecasts and do not invent a current-day temperature', () => {
  const today = parseShanghaiForecast(response('2026-11-30', 0, 15, 23, 10), '2026-11-30', at('2026-11-29T01:00:00Z'));
  const tomorrow = parseShanghaiForecast(response(), '2026-12-01', at('2026-11-30T01:00:00Z'));
  assert.ok(weatherReminders(tomorrow, today).some(text => text.includes('下降约 11℃')));
  assert.ok(weatherReminders(tomorrow).every(text => !text.includes('下降')));
  assert.ok(weatherReminders(tomorrow, { ...today, date: '2026-11-29' }).every(text => !text.includes('下降')));
  assert.ok(weatherReminders(tomorrow).some(text => text.includes('外套')));
  assert.ok(weatherReminders(tomorrow).some(text => text.includes('小伞')));
  const hot = parseShanghaiForecast(response('2026-12-01', 0, 28, 36, 5), '2026-12-01', Date.now());
  assert.ok(weatherReminders(hot).some(text => text.includes('喝水')));
});
test('today cache drives the current scenery but never masquerades as tomorrow or creates tomorrow reminders', () => {
  const state = createWeatherState();
  state.forecasts = [parseShanghaiForecast(response('2026-11-30', 75, -3, 1, 85), '2026-11-30', at('2026-11-29T01:00:00Z'))];
  const view = weatherView(state, at('2026-11-30T09:00:00+08:00'));
  assert.equal(view.stale, true); assert.equal(view.activePreset, 'snow'); assert.equal(view.scenery.basis, 'today-forecast'); assert.deepEqual(view.reminders, []);
  assert.match(view.message, /缓存为 2026-11-30/); assert.equal(view.forecast.date, '2026-11-30');
});
test('loading and manual background choices do not query the internet; invalid settings are rejected', async t => {
  let requests = 0;
  const { service } = await fixture(t, { fetcher: async () => { requests++; return response(); } });
  assert.equal(requests, 0);
  await service.configure({ enabled: false, preset: 'snow' }); await service.tick();
  assert.equal(requests, 0); assert.equal(service.snapshot().activePreset, 'snow'); assert.equal(service.snapshot().status, 'disabled');
  await service.configure({ enabled: true, preset: 'thunder' });
  assert.equal(requests, 0); assert.equal(service.snapshot().activePreset, 'thunder');
  await assert.rejects(service.configure({ enabled: true, preset: 'unknown' }), /WEATHER_SETTINGS_INVALID/);
});
test('concurrent timer checks dispatch once after a durable claim and preserve settings changed during the request', async t => {
  let calls = 0, release; let durableClaim;
  const { service, store } = await fixture(t, { fetcher: async (url, { signal }) => {
    calls++; durableClaim = await store.read('weather/state', null);
    assert.equal(new URL(url).searchParams.get('start_date'), '2026-12-01');
    assert.equal(signal.aborted, false);
    return new Promise(resolve => release = () => resolve(response()));
  } });
  const first = service.tick(), second = service.tick();
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.snapshot().status, 'loading'); assert.equal(durableClaim.attempt.status, 'pending');
  await service.configure({ enabled: true, preset: 'snow' }); release(); await Promise.all([first, second]);
  await Promise.all(Array.from({ length: 8 }, () => service.tick()));
  assert.equal(calls, 1); assert.equal(service.snapshot().status, 'ready'); assert.equal(service.snapshot().activePreset, 'snow');
});
test('a failed request preserves its cooldown across restart and stops retrying after a later success', async t => {
  let calls = 0;
  const { service, store } = await fixture(t, { fetcher: async () => { calls++; throw new Error('offline'); } });
  await service.tick(); await service.tick();
  assert.equal(calls, 1); assert.equal(service.snapshot().status, 'error'); assert.match(service.snapshot().message, /offline/);
  await service.dispose();
  let now = at('2026-11-30T09:14:59+08:00');
  const restarted = new ShanghaiWeatherService(store, { clock: () => now, fetcher: async () => { calls++; return response(); } });
  t.after(() => restarted.dispose()); await restarted.load(); await restarted.tick();
  assert.equal(calls, 1); assert.equal(restarted.snapshot().lastAttemptDate, '2026-11-30');
  now += 1000; await restarted.tick(); assert.equal(calls, 2); assert.equal(restarted.snapshot().status, 'ready');
  now += 10 * 60 * 60_000; await restarted.tick(); assert.equal(calls, 2);
});
test('a corrupt response consumes an attempt and cannot immediately spin on invalid responses', async t => {
  let calls = 0;
  const { service } = await fixture(t, { fetcher: async () => { calls++; return response('2026-11-30'); } });
  await service.tick(); await service.tick(); assert.equal(calls, 1); assert.equal(service.snapshot().status, 'error');
});
test('Shanghai day rollover dispatches exactly the new tomorrow and derives cooling from yesterday cached forecast', async t => {
  let now = at('2026-11-30T23:59:59+08:00'); const urls = [];
  const { service } = await fixture(t, { clock: () => now, fetcher: async url => { urls.push(url); const day = new URL(url).searchParams.get('start_date'); return response(day, 0, 10, urls.length === 1 ? 24 : 15, 5); } });
  await service.tick(); now = at('2026-12-01T00:00:00+08:00'); await service.tick(); await service.tick();
  assert.deepEqual(urls.map(url => new URL(url).searchParams.get('start_date')), ['2026-12-01', '2026-12-02']);
  assert.ok(service.snapshot().reminders.some(text => text.includes('下降约 9℃')));
});
test('rolling the computer clock backwards cannot reuse a previous network opportunity', async t => {
  let now = at('2026-11-30T23:00:00+08:00'), calls = 0;
  const { service } = await fixture(t, { clock: () => now, fetcher: async () => { calls++; return response(); } });
  await service.tick(); now = at('2026-11-29T23:00:00+08:00'); await service.tick(); assert.equal(calls, 1);
});
test('restoring an old or absent weather state cannot roll back the independent network quota, including after restart', async t => {
  let calls = 0;
  const options = { clock: () => at('2026-11-30T09:00:00+08:00'), fetcher: async () => { calls++; return response(); } };
  const { service, store } = await fixture(t, options);
  await service.tick(); await store.remove('weather/state'); await service.load(); await service.tick(); assert.equal(calls, 1);
  await service.dispose(); await store.write('weather/state', createWeatherState());
  const restarted = new ShanghaiWeatherService(store, options); t.after(() => restarted.dispose());
  await restarted.load(); await restarted.tick(); assert.equal(calls, 1); assert.equal(restarted.snapshot().lastAttemptDate, '2026-11-30');
});
test('failure to persist the application claim causes no HTTP request and still cannot be retried past the sidecar claim', async t => {
  let calls = 0;
  const { service } = await fixture(t, { storageHooks: { beforeWrite: name => { if (name === 'weather/state') throw new Error('disk failure'); } }, fetcher: async () => { calls++; return response(); } });
  await assert.rejects(service.tick(), /disk failure/); await service.tick(); assert.equal(calls, 0);
});
test('a persisted pending request after crash is not automatically redispatched', async t => {
  let calls = 0;
  const { service, store } = await fixture(t, { fetcher: async () => { calls++; return response(); } });
  await store.write('weather/state', { ...createWeatherState(), attempt: { date: '2026-11-30', targetDate: '2026-12-01', startedAt: '2026-11-30T01:00:00.000Z', status: 'pending' } });
  await service.load(); await service.tick(); assert.equal(calls, 0); assert.equal(service.snapshot().status, 'error');
});
test('timeout aborts a stalled fetcher once and the next immediate check cannot bypass backoff', async t => {
  let calls = 0, signal;
  const { service } = await fixture(t, { timeoutMs: 10, fetcher: async (_url, options) => { calls++; signal = options.signal; return new Promise(() => {}); } });
  await service.tick(); await service.tick(); assert.equal(calls, 1); assert.equal(signal.aborted, true); assert.match(service.snapshot().message, /超时/);
});
test('disabling automatic weather cancels the in-flight request and does not turn its result into a forecast', async t => {
  let release, signal;
  const { service } = await fixture(t, { fetcher: async (_url, options) => { signal = options.signal; return new Promise(resolve => release = () => resolve(response())); } });
  const pending = service.tick(); while (!release) await new Promise(resolve => setImmediate(resolve));
  await service.configure({ enabled: false, preset: 'rain' }); release(); await pending;
  assert.equal(signal.aborted, true); assert.equal(service.snapshot().status, 'disabled'); assert.equal(service.snapshot().forecast, undefined);
});
test('dispose cancels and settles an in-flight request even if the fetcher ignores abort; no observers fire afterwards', async t => {
  let signal, began; let notifications = 0;
  const { service } = await fixture(t, { onChange: () => notifications++, fetcher: async (_url, options) => { signal = options.signal; began = true; return new Promise(() => {}); } });
  const pending = service.tick(); while (!began) await new Promise(resolve => setImmediate(resolve));
  const before = notifications; await service.dispose(); await pending;
  assert.equal(signal.aborted, true); assert.equal(notifications, before); await service.tick();
});
test('backup validation rejects malformed weather settings, chronology and cached attribution', () => {
  const state = createWeatherState(); assert.deepEqual(validateWeatherState(state), state);
  assert.throws(() => validateWeatherState({ ...state, settings: { enabled: 'true', preset: 'auto' } }), /WEATHER_SETTINGS_INVALID/);
  assert.throws(() => validateWeatherState({ ...state, attempt: { date: '2026-11-30', targetDate: '2026-12-03', startedAt: '2026-11-30T01:00:00Z', status: 'pending' } }), /WEATHER_STATE_INVALID/);
  const forecast = parseShanghaiForecast(response(), '2026-12-01', Date.now());
  assert.throws(() => validateWeatherState({ ...state, forecasts: [{ ...forecast, sourceUrl: 'https://another.example/' }] }), /WEATHER_STATE_INVALID/);
});

test('three failures use 15 minute then one hour backoff and cannot exceed three daily attempts', async t => {
  let now = at('2026-11-30T09:00:00+08:00'), calls = 0;
  const { service, store } = await fixture(t, { clock: () => now, fetcher: async () => { calls++; throw new Error('天气服务暂不可用（HTTP 502）'); } });
  await service.tick(); assert.equal(calls, 1);
  assert.equal(service.snapshot().nextCheckAt, now + 15 * 60_000);
  assert.match(service.snapshot().message, /09:15.*剩余 2 次/);
  now += 15 * 60_000 - 1; await service.tick(); assert.equal(calls, 1);
  now++; await Promise.all([service.tick(), service.tick(), service.tick()]); assert.equal(calls, 2);
  assert.equal((await store.readRequired('weather/state')).attempt.count, 2);
  assert.equal(service.snapshot().nextCheckAt, now + 60 * 60_000);
  now += 60 * 60_000 - 1; await service.tick(); assert.equal(calls, 2);
  now++; await service.tick(); assert.equal(calls, 3);
  now += 10 * 60 * 60_000; await service.tick(); assert.equal(calls, 3);
  assert.match(service.snapshot().message, /今天不再查询/);
  assert.equal((await store.readRequired('weather/state')).attempt.count, 3);
});

test('backup rollback and restart preserve the retry high-water mark and its cooldown', async t => {
  let now = at('2026-11-30T09:00:00+08:00'), calls = 0;
  const options = { clock: () => now, fetcher: async () => { calls++; throw new Error('upstream unavailable'); } };
  const { service, store } = await fixture(t, options);
  await service.tick(); const older = await store.readRequired('weather/state');
  now += 15 * 60_000; await service.tick(); assert.equal(calls, 2);
  await service.dispose(); await store.write('weather/state', older);
  const restarted = new ShanghaiWeatherService(store, options); t.after(() => restarted.dispose()); await restarted.load();
  await restarted.tick(); assert.equal(calls, 2);
  assert.equal(restarted.snapshot().nextCheckAt, now + 60 * 60_000);
  now += 60 * 60_000; await restarted.tick(); assert.equal(calls, 3);
  await store.remove('weather/state'); await restarted.load(); now += 120 * 60_000;
  await restarted.tick(); assert.equal(calls, 3);
});

test('crossing Shanghai midnight resets attempts and only queries the newly current tomorrow', async t => {
  let now = at('2026-11-30T23:55:00+08:00'); const urls = [];
  const { service } = await fixture(t, { clock: () => now, fetcher: async url => { urls.push(url); throw new Error('502'); } });
  await service.tick(); assert.equal(urls.length, 1);
  assert.equal(service.snapshot().nextCheckAt, at('2026-12-01T00:00:00+08:00'));
  now = at('2026-12-01T00:00:00+08:00'); await service.tick();
  assert.deepEqual(urls.map(url => new URL(url).searchParams.get('start_date')), ['2026-12-01', '2026-12-02']);
  assert.match(service.snapshot().message, /剩余 2 次/);
});

test('legacy failed records migrate to attempt one, while invalid retry counters are rejected', () => {
  const attempt = { date: '2026-11-30', targetDate: '2026-12-01', startedAt: '2026-11-30T01:00:00Z', status: 'failed', error: '502' };
  const migrated = validateWeatherState({ ...createWeatherState(), attempt });
  assert.equal(migrated.attempt.count, 1);
  assert.equal(nextWeatherCheckAt(migrated.attempt, at('2026-11-30T09:05:00+08:00')), at('2026-11-30T09:15:00+08:00'));
  for (const count of [0, 4, 1.5, '2', null]) assert.throws(() => validateWeatherState({ ...createWeatherState(), attempt: { ...attempt, count } }), /WEATHER_STATE_INVALID/);
});
