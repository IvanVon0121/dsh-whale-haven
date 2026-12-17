import { createWeatherState, nextWeatherDate, nextWeatherCheckAt, parseShanghaiForecast, shanghaiDate, shanghaiForecastUrl, validateWeatherSettings, validateWeatherState, weatherView,
  type WeatherAttempt, type WeatherSettings, type WeatherState, type WeatherView } from '../domain/Weather.js';
import { PrivateStore } from '../domain/Storage.js';

export type WeatherFetcher = (url: string, options: { signal: AbortSignal }) => Promise<unknown>;
/** Fixed public forecast transport. No model, credentials, workspace files or redirects. */
export const fetchShanghaiWeather: WeatherFetcher = async (url, { signal }) => {
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit', headers: { Accept: 'application/json' } });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`天气服务暂不可用（HTTP ${response.status}）`); }
  if (!response.body) throw new Error('天气服务没有返回数据。');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength;
      if (size > 64 * 1024) { await reader.cancel(); throw new Error('天气服务响应过大。'); }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
};
export interface ShanghaiWeatherOptions { clock?: () => number; fetcher?: WeatherFetcher; onChange?: (view: WeatherView) => void; timeoutMs?: number }

/** Owns the durable daily success and bounded retry claims. Network runs outside transactions. */
export class ShanghaiWeatherService {
  private state: WeatherState = createWeatherState();
  private readonly lifetime = new AbortController();
  private active?: AbortController;
  private inFlight?: Promise<void>;
  private loaded = false;
  private closed = false;
  private readonly timeoutMs: number;
  private readonly networkLedger: PrivateStore;
  constructor(private readonly store: PrivateStore, private readonly options: ShanghaiWeatherOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 8000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs < 5 || this.timeoutMs > 30_000) throw new Error('WEATHER_TIMEOUT_INVALID: 天气超时设置无效。');
    // A private-data restore must not roll back the provider request quota. This
    // tiny sidecar stores only the last attempt, not conversations or forecasts.
    this.networkLedger = new PrivateStore(store.root + '-weather-network');
  }
  private now(): number { return (this.options.clock ?? Date.now)(); }
  private assertOpen() { if (this.closed) throw new Error('WEATHER_DISPOSED: 天气服务已关闭。'); }
  private notify() { if (!this.closed) { try { this.options.onChange?.(this.snapshot()); } catch { /* A view observer cannot change request accounting. */ } } }
  /** Loading settings and cached forecasts performs no network request. */
  async load(): Promise<void> {
    this.assertOpen();
    await this.networkLedger.init();
    const saved = validateWeatherState(await this.store.read('weather/state', createWeatherState()));
    const ledger = this.validAttempt(await this.networkLedger.read('weather/attempt', undefined));
    saved.attempt = this.latestAttempt(saved.attempt, ledger, this.state.attempt);
    this.state = saved; this.loaded = true;
    this.notify();
  }
  private validAttempt(value: unknown): WeatherAttempt | undefined {
    if (value === undefined) return undefined;
    return validateWeatherState({ ...createWeatherState(), attempt: value }).attempt;
  }
  private latestAttempt(...values: (WeatherAttempt | undefined)[]): WeatherAttempt | undefined {
    return values.filter((value): value is WeatherAttempt => !!value)
      .sort((a, b) => b.date.localeCompare(a.date) || Number(b.status === 'success') - Number(a.status === 'success')
        || (b.count ?? 1) - (a.count ?? 1) || b.startedAt.localeCompare(a.startedAt)
        || Number(a.status === 'pending') - Number(b.status === 'pending'))[0];
  }
  snapshot(): WeatherView { return weatherView(this.state, this.now(), !!this.active && !this.active.signal.aborted); }
  get busy(): boolean { return !!this.inFlight; }
  async configure(settings: WeatherSettings): Promise<void> {
    this.assertOpen(); if (!this.loaded) throw new Error('WEATHER_NOT_READY: 天气服务尚未读取存档。');
    const next = validateWeatherSettings(settings);
    if (!next.enabled) this.active?.abort(new Error('自动天气已关闭'));
    this.state = await this.store.transaction(async tx => {
      const current = validateWeatherState(await tx.read('weather/state', this.state));
      current.attempt = this.latestAttempt(current.attempt, this.state.attempt);
      current.settings = next; await tx.write('weather/state', current); return current;
    }); this.notify();
  }
  /** A local policy check, normally called by the host's existing timer. */
  tick(): Promise<void> {
    if (this.closed || !this.loaded || !this.state.settings.enabled) return Promise.resolve();
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.queryIfDue().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }
  private async queryIfDue(): Promise<void> {
    const at = this.now(), today = shanghaiDate(at);
    if (nextWeatherCheckAt(this.state.attempt, at) > at) return;
    const targetDate = nextWeatherDate(today);
    let attempt: WeatherAttempt | undefined;
    // The durable claim comes before dispatch. A failed write means no HTTP request.
    const networkClaimed = await this.networkLedger.transaction(async tx => {
      const current = this.latestAttempt(this.validAttempt(await tx.read('weather/attempt', undefined)), this.state.attempt);
      if (nextWeatherCheckAt(current, at) > at) { this.state.attempt = current; return false; }
      attempt = { date: today, targetDate, startedAt: new Date(at).toISOString(), status: 'pending', count: current?.date === today ? (current.count ?? 1) + 1 : 1 };
      await tx.write('weather/attempt', attempt); return true;
    });
    if (!networkClaimed || !attempt) { this.notify(); return; }
    const claimedAttempt = attempt;
    const claimed = await this.store.transaction(async tx => {
      const current = validateWeatherState(await tx.read('weather/state', this.state));
      if (this.closed || !current.settings.enabled || nextWeatherCheckAt(current.attempt, at) > at) { this.state = current; return false; }
      current.attempt = claimedAttempt; await tx.write('weather/state', current); this.state = current; return true;
    });
    if (!claimed || this.closed || shanghaiDate(this.now()) !== today) return;
    const controller = new AbortController(); this.active = controller;
    const signal = AbortSignal.any([this.lifetime.signal, controller.signal]);
    const timeout = setTimeout(() => controller.abort(new Error('天气查询超时')), this.timeoutMs);
    let rejectAbort: ((error: unknown) => void) | undefined;
    const cancelled = () => rejectAbort?.(signal.reason ?? new Error('天气查询已取消'));
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; signal.addEventListener('abort', cancelled, { once: true }); if (signal.aborted) cancelled(); });
    this.notify();
    try {
      const response = await Promise.race([(this.options.fetcher ?? fetchShanghaiWeather)(shanghaiForecastUrl(targetDate), { signal }), aborted]);
      signal.throwIfAborted();
      const forecast = parseShanghaiForecast(response, targetDate, this.now());
      this.state = await this.store.transaction(async tx => {
        const current = validateWeatherState(await tx.read('weather/state', this.state));
        if (current.attempt?.startedAt !== claimedAttempt.startedAt || current.attempt.date !== today || current.attempt.count !== claimedAttempt.count) return current;
        current.forecasts = [...current.forecasts.filter(item => item.date !== targetDate), forecast].sort((a, b) => a.date.localeCompare(b.date)).slice(-2);
        current.attempt = { ...claimedAttempt, status: 'success' }; await tx.write('weather/state', current); return current;
      });
      if (this.state.attempt) await this.networkLedger.write('weather/attempt', this.state.attempt);
    } catch (error) {
      const message = String((error as Error)?.message ?? error).replace(/[\r\n\t]/g, ' ').slice(0, 180) || '天气查询失败';
      // Failed and cancelled requests consume one of three durable daily attempts.
      this.state = await this.store.transaction(async tx => {
        const current = validateWeatherState(await tx.read('weather/state', this.state));
        if (current.attempt?.startedAt !== claimedAttempt.startedAt || current.attempt.date !== today || current.attempt.count !== claimedAttempt.count) return current;
        current.attempt = { ...claimedAttempt, status: 'failed', error: message }; await tx.write('weather/state', current); return current;
      });
      if (this.state.attempt) await this.networkLedger.write('weather/attempt', this.state.attempt);
    } finally {
      clearTimeout(timeout); signal.removeEventListener('abort', cancelled); this.active = undefined; this.notify();
    }
  }
  async dispose(): Promise<void> {
    if (this.closed) return; this.closed = true; this.lifetime.abort(new Error('天气服务已关闭')); this.active?.abort();
    await this.inFlight;
  }
}
