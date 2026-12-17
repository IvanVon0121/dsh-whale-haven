import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WhaleEngine } from '../lib/index.js';

const action = (engine, value) => engine.act(JSON.stringify(value));
const sha = value => createHash('sha256').update(value).digest('hex');
const at = Date.parse('2026-11-30T09:00:00+08:00');
const response = () => ({ latitude: 31.23, longitude: 121.47, timezone: 'Asia/Shanghai', utc_offset_seconds: 28800,
  daily_units: { temperature_2m_max: '°C', temperature_2m_min: '°C', precipitation_probability_max: '%' },
  daily: { time: ['2026-12-01'], weather_code: [71], temperature_2m_min: [3], temperature_2m_max: [8], precipitation_probability_max: [80] } });
const deferred = () => { let resolve; const promise = new Promise(yes => resolve = yes); return { promise, resolve }; };
async function promptOutcome(promise) {
  let timer;
  try { return await Promise.race([promise.then(value => ({ value }), error => ({ error })), new Promise(resolve => timer = setTimeout(() => resolve({ pending: true }), 1000))]); }
  finally { clearTimeout(timer); }
}
async function fixture(t, options = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'whale-weather-engine-'));
  const engines = new Set(); let now = at;
  const make = async () => {
    const engine = new WhaleEngine(join(folder, 'private'), { lease: false, clock: () => now, ...options });
    engines.add(engine); await engine.init(); return engine;
  };
  const close = async engine => { await engine.dispose(); engines.delete(engine); };
  t.after(async () => { for (const engine of engines) await engine.dispose(); await rm(folder, { recursive: true, force: true }); });
  return { engine: await make(), make, close, advance(milliseconds) { now += milliseconds; } };
}

test('engine initialization, snapshots and validated weather settings stay offline until the host policy check', async t => {
  let calls = 0;
  const { engine } = await fixture(t, { weatherFetcher: async () => { calls++; return response(); } });
  assert.equal((await engine.snapshot()).weather.city, '上海'); assert.equal(calls, 0);
  const configured = await action(engine, { type: 'weather.configure', enabled: false, preset: 'snow' });
  assert.equal(configured.weather.enabled, false); assert.equal(configured.weather.activePreset, 'snow');
  await engine.checkWeather(); assert.equal(calls, 0);
  await action(engine, { type: 'weather.configure', enabled: true, preset: 'auto' });
  await engine.snapshot(); assert.equal(calls, 0);
});

test('the native action schema accepts only known scene choices, never caller-provided cities, sources or URLs', async t => {
  let calls = 0;
  const { engine } = await fixture(t, { weatherFetcher: async () => { calls++; return response(); } });
  for (const payload of [
    { type: 'weather.configure', enabled: true, preset: 'auto', city: '北京' },
    { type: 'weather.configure', enabled: true, preset: 'auto', url: 'https://another.example/' },
    { type: 'weather.configure', enabled: true, preset: 'auto', source: 'user-input' },
    { type: 'weather.configure', enabled: true, preset: 'typhoon' },
    { type: 'weather.configure', enabled: 'true', preset: 'auto' },
  ]) await assert.rejects(action(engine, payload), error => Array.isArray(error.issues) && error.issues.length > 0);
  assert.equal(calls, 0); assert.equal((await engine.snapshot()).weather.preset, 'auto');
});

test('one host check publishes Shanghai tomorrow in the view without adding messages, memories or model usage', async t => {
  const urls = [];
  const { engine } = await fixture(t, { weatherFetcher: async url => { urls.push(url); return response(); } });
  const before = await engine.snapshot(), ledger = await engine.store.readRequired('usage/state');
  await Promise.all([engine.checkWeather(), engine.checkWeather()]); await engine.checkWeather();
  const view = await engine.snapshot();
  assert.equal(urls.length, 1); const query = new URL(urls[0]).searchParams;
  assert.equal(query.get('start_date'), '2026-12-01'); assert.equal(query.get('end_date'), '2026-12-01');
  assert.equal(view.weather.status, 'ready'); assert.equal(view.weather.forecast.date, '2026-12-01');
  assert.equal(view.weather.activePreset, 'cloudy'); assert.equal(view.weather.scenery.basis, 'decoration'); assert.ok(view.weather.reminders.some(text => text.includes('下雪')));
  assert.equal(view.chat.total, before.chat.total); assert.deepEqual(view.memories, before.memories);
  assert.deepEqual(await engine.store.list('messages'), []);
  assert.deepEqual(await engine.store.readRequired('usage/state'), ledger); assert.deepEqual(view.usage.recent, []);
});

test('weather settings and dated cache export, preview and restore through the production backup validators', async t => {
  let calls = 0;
  const { engine } = await fixture(t, { weatherFetcher: async () => { calls++; return response(); } });
  await action(engine, { type: 'weather.configure', enabled: true, preset: 'cloudy' });
  await engine.checkWeather(); await engine.snapshot();
  const exported = await engine.exportBackup(), backup = JSON.parse(exported);
  const saved = backup.files.find(file => file.name === 'weather/state');
  assert.equal(saved.payload.settings.preset, 'cloudy'); assert.equal(saved.payload.forecasts[0].date, '2026-12-01');
  assert.equal(saved.sha256, sha(JSON.stringify(saved.payload)));
  assert.ok(backup.files.every(file => !file.name.includes('network')));
  await action(engine, { type: 'weather.configure', enabled: false, preset: 'rain' });
  const preview = JSON.parse(await engine.previewRestore(exported));
  assert.ok(preview.files.some(file => file.path === 'weather/state.json'));
  const restored = await engine.restoreBackup(exported, preview.fingerprint);
  assert.equal(restored.weather.preset, 'cloudy'); assert.equal(restored.weather.forecast.date, '2026-12-01');
  await engine.checkWeather(); assert.equal(calls, 1);
});

test('restoring a pre-weather backup and restarting cannot repeat the daily provider request', async t => {
  let calls = 0;
  const f = await fixture(t, { weatherFetcher: async () => { calls++; return response(); } });
  const older = await f.engine.exportBackup();
  assert.ok(JSON.parse(older).files.every(file => file.name !== 'weather/state'));
  await f.engine.checkWeather(); await f.engine.snapshot(); assert.equal(calls, 1);
  const preview = JSON.parse(await f.engine.previewRestore(older));
  const restored = await f.engine.restoreBackup(older, preview.fingerprint);
  assert.equal(restored.weather.lastAttemptDate, '2026-11-30'); assert.equal(restored.weather.forecast, undefined);
  await f.engine.checkWeather(); assert.equal(calls, 1);
  await f.close(f.engine); const restarted = await f.make(); await restarted.checkWeather();
  const view = await restarted.snapshot(); assert.equal(calls, 1); assert.equal(view.weather.lastAttemptDate, '2026-11-30');
  assert.equal(view.chat.total, 0); assert.deepEqual(view.usage.recent, []);
});

test('malformed weather records are rejected during backup preview before any restore writes', async t => {
  const { engine } = await fixture(t, { weatherFetcher: async () => response() });
  await action(engine, { type: 'weather.configure', enabled: true, preset: 'auto' });
  const backup = JSON.parse(await engine.exportBackup()), weather = backup.files.find(file => file.name === 'weather/state');
  const before = await engine.store.fingerprint();
  weather.payload.settings.preset = 'caller-invented'; weather.sha256 = sha(JSON.stringify(weather.payload));
  await assert.rejects(engine.previewRestore(JSON.stringify(backup)), /WEATHER_SETTINGS_INVALID/);
  assert.equal(await engine.store.fingerprint(), before);
});

test('restore preview temporarily suppresses a due weather query until its local preview window expires', async t => {
  let calls = 0;
  const f = await fixture(t, { weatherFetcher: async () => { calls++; return response(); } });
  const backup = await f.engine.exportBackup(); await f.engine.previewRestore(backup);
  await f.engine.checkWeather(); assert.equal(calls, 0);
  f.advance(120001); await f.engine.checkWeather(); assert.equal(calls, 1);
});

test('a pending weather request does not block snapshots or local actions, protects backups and is cancelled by engine disposal', async t => {
  const started = deferred(); let signal;
  const { engine } = await fixture(t, { weatherFetcher: async (_url, options) => { signal = options.signal; started.resolve(); return new Promise(() => {}); } });
  const pending = engine.checkWeather(); await started.promise;
  assert.equal((await engine.snapshot()).weather.status, 'loading');
  const local = await action(engine, { type: 'pet', interaction: 'wave' }); assert.equal(local.chat.total, 0);
  await assert.rejects(engine.exportBackup(), /WEATHER_BUSY/);
  await engine.dispose(); await pending; assert.equal(signal.aborted, true);
});

test('a weather claim being persisted already excludes backups before the HTTP loading indicator exists', async t => {
  const claimed = deferred(), release = deferred(); let calls = 0;
  const { engine } = await fixture(t, { storageHooks: { async beforeWrite(name, payload) {
    if (name === 'weather/state' && payload.attempt?.status === 'pending') { claimed.resolve(); await release.promise; }
  } }, weatherFetcher: async () => { calls++; return response(); } });
  const pending = engine.checkWeather(); await claimed.promise;
  const backup = engine.exportBackup();
  try {
    const result = await promptOutcome(backup);
    assert.equal(result.pending, undefined, 'backup must reject instead of waiting behind an uncommitted weather claim');
    assert.match(result.error?.message ?? '', /WEATHER_BUSY/);
    assert.equal(calls, 0, 'the fixture is paused before network dispatch');
  } finally { release.resolve(); await pending; await backup.catch(() => {}); }
});

test('export, preview and restore exclude timer dispatch for the entire asynchronous maintenance operation', async t => {
  for (const kind of ['export', 'preview', 'restore']) await t.test(kind, async t => {
    let calls = 0; const entered = deferred(), release = deferred();
    const f = await fixture(t, { weatherFetcher: async () => { calls++; return response(); } });
    const engine = f.engine, backup = await engine.exportBackup();
    const preview = kind === 'restore' ? await engine.backup.preview(backup) : undefined;
    const original = engine.backup[kind].bind(engine.backup);
    engine.backup[kind] = async (...args) => { entered.resolve(); await release.promise; return original(...args); };
    const maintenance = kind === 'export' ? engine.exportBackup() : kind === 'preview' ? engine.previewRestore(backup) : engine.restoreBackup(backup, preview.fingerprint);
    await entered.promise;
    try { await engine.checkWeather(); assert.equal(calls, 0, `${kind} holds the weather policy gate while asynchronous storage is suspended`); }
    finally { release.resolve(); await maintenance; }
    // A successful preview deliberately keeps its separate two-minute pause.
    if (kind === 'preview') f.advance(120001);
    await engine.checkWeather(); assert.equal(calls, 1, `${kind} releases the maintenance gate when finished`);
  });
});

test('a rejected maintenance operation releases the weather gate and does not consume the daily request', async t => {
  let calls = 0;
  const { engine } = await fixture(t, { weatherFetcher: async () => { calls++; return response(); } });
  await assert.rejects(engine.previewRestore('not-json'), /INVALID_BACKUP|JSON/);
  await engine.checkWeather(); assert.equal(calls, 1);
});

test('shutdown waits for an already-started restore to load its committed state before closing the weather service', async t => {
  const entered = deferred(), release = deferred(); let calls = 0;
  const { engine } = await fixture(t, { weatherFetcher: async () => { calls++; return response(); } });
  await action(engine, { type: 'weather.configure', enabled: false, preset: 'snow' });
  const backup = await engine.exportBackup();
  await action(engine, { type: 'weather.configure', enabled: false, preset: 'rain' });
  const preview = await engine.backup.preview(backup), original = engine.backup.restore.bind(engine.backup);
  engine.backup.restore = async (...args) => { entered.resolve(); await release.promise; return original(...args); };
  const restoring = engine.restoreBackup(backup, preview.fingerprint); await entered.promise;
  const disposal = engine.dispose();
  release.resolve();
  const restored = await restoring; await disposal;
  assert.equal(restored.weather.preset, 'snow'); assert.equal(calls, 0);
  assert.equal((await engine.store.readRequired('weather/state')).settings.preset, 'snow');
});
