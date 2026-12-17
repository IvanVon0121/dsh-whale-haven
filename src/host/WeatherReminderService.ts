import { randomUUID } from 'node:crypto';
import { PrivateStore } from '../domain/Storage.js';
import { shanghaiDate, type WeatherForecast } from '../domain/Weather.js';
import { WEATHER_REMINDER_MAX_TOKENS, createWeatherReminderState, eligibleReminderForecast, localWeatherReminder, validateGeneratedWeatherReminder,
  validateWeatherReminderState, weatherReminderContext, weatherReminderKey, type WeatherReminderContext, type WeatherReminderRecord,
  type WeatherReminderState, type WeatherReminderView } from '../domain/WeatherReminder.js';

export interface WeatherReminderOptions {
  clock?: () => number; modelAvailable: () => boolean; blocked?: () => boolean;
  generate: (context: WeatherReminderContext, signal: AbortSignal) => Promise<string>;
  onChange?: () => void; timeoutMs?: number;
}
/** One short model paraphrase per Shanghai day, independent of the weather HTTP/cache transaction. */
export class WeatherReminderService {
  private readonly store: PrivateStore;
  private state = createWeatherReminderState();
  private selected?: { forecast: WeatherForecast; hints: string[] };
  private active?: { context: WeatherReminderContext; key: string; controller: AbortController };
  private inFlight?: Promise<void>;
  private pendingKey?: string;
  private cancellationEpoch = 0;
  private readonly lifetime = new AbortController();
  private loaded = false;
  private closed = false;
  private readonly timeoutMs: number;
  constructor(store: PrivateStore, private readonly options: WeatherReminderOptions) {
    // Request quota and generated ephemera must survive restoration of old chat backups.
    this.store = new PrivateStore(store.root + '-weather-reminder');
    this.timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs < 5 || this.timeoutMs > 30_000) throw new Error('WEATHER_REMINDER_TIMEOUT: 天气提醒超时无效。');
  }
  private now() { return (this.options.clock ?? Date.now)(); }
  private notify() { if (!this.closed) { try { this.options.onChange?.(); } catch { /* Rendering cannot alter quota or cached forecasts. */ } } }
  get busy(): boolean { return !!this.inFlight; }
  async load(): Promise<void> {
    if (this.closed) throw new Error('WEATHER_REMINDER_CLOSED: 天气提醒已关闭。');
    if (this.busy) throw new Error('WEATHER_REMINDER_BUSY: 天气提醒尚未结束。');
    await this.store.init(); this.state = validateWeatherReminderState(await this.store.read('reminder/state', createWeatherReminderState())); this.loaded = true;
  }
  snapshot(forecast = this.selected?.forecast): WeatherReminderView | undefined {
    const source = eligibleReminderForecast(forecast, this.now()); if (!source) return undefined;
    const key = weatherReminderKey(source), hints = this.selected && weatherReminderKey(this.selected.forecast) === key ? this.selected.hints : [];
    const context = weatherReminderContext('snapshot', source, this.now(), hints);
    const record = this.state.records.find(row => row.forecastKey === key);
    // A cached 'tomorrow' reminder must not be replayed as 'today' after midnight.
    const modelRecord = record?.mode === 'model' && record.text.startsWith(context.dayLabel) ? record : undefined;
    // Local advice is derived from this cached forecast on display. This also
    // upgrades an older fallback without retrying or resetting the model quota.
    return { ...(modelRecord ?? { ...(record?.mode === 'local' ? record : {}), text: localWeatherReminder(context), mode: 'local' as const, forecastDate: source.date, forecastKey: key }),
      status: this.active?.key === key && !this.active.controller.signal.aborted ? 'generating' : modelRecord ? 'ready' : 'fallback' };
  }
  cancel(reason = '天气提醒已暂停'): void { this.cancellationEpoch++; this.active?.controller.abort(new Error(reason)); }
  /** Called by native model audit before preparation and immediately before dispatch. */
  assertCurrent(requestId: string, requireReservation = false): void {
    const active = this.active, attempt = this.state.attempt;
    if (this.closed || !active || active.context.requestId !== requestId || active.controller.signal.aborted || this.lifetime.signal.aborted
      || this.options.blocked?.() || !this.options.modelAvailable() || attempt?.requestId !== requestId || attempt.status !== 'pending'
      || attempt.day !== shanghaiDate(this.now()) || !eligibleReminderForecast(active.context.forecast, this.now())
      || !this.selected || weatherReminderKey(this.selected.forecast) !== active.key
      || (requireReservation && !attempt.reservedTokens)) throw new Error('WEATHER_REMINDER_CANCELLED: 天气提醒已过期、被取消或暂不适合生成。');
  }
  /** The external daily claim is already durable; add the adapter's bounded token estimate once. */
  async reserve(requestId: string, tokens: number): Promise<void> {
    this.assertCurrent(requestId);
    if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > WEATHER_REMINDER_MAX_TOKENS) throw new Error('WEATHER_REMINDER_BUDGET: 天气提醒输入与输出预留超过2500 tokens。');
    this.state = await this.store.transaction(async tx => {
      const current = validateWeatherReminderState(await tx.read('reminder/state', this.state));
      if (current.attempt?.requestId !== requestId || current.attempt.status !== 'pending') throw new Error('WEATHER_REMINDER_CANCELLED: 天气提醒预留已失效。');
      if (current.attempt.reservedTokens && current.attempt.reservedTokens !== tokens) throw new Error('WEATHER_REMINDER_BUDGET: 同一提醒不能改写预留。');
      current.attempt.reservedTokens = tokens; await tx.write('reminder/state', current); return current;
    }); this.assertCurrent(requestId, true);
  }
  consider(forecast?: WeatherForecast, hints: readonly string[] = []): Promise<void> {
    if (this.closed || !this.loaded) return Promise.resolve();
    const source = eligibleReminderForecast(forecast, this.now());
    if (!source) { this.selected = undefined; this.cancel('天气预报已过期'); return this.inFlight ?? Promise.resolve(); }
    this.selected = { forecast: source, hints: weatherReminderContext('selected', source, this.now(), hints).hints };
    const key = weatherReminderKey(source);
    if (this.inFlight) { if (this.pendingKey !== key) this.cancel('预报版本已改变'); return this.inFlight; }
    this.pendingKey = key;
    this.inFlight = this.generateIfDue(source, hints).finally(() => { this.inFlight = undefined; this.pendingKey = undefined; }); return this.inFlight;
  }
  private async saveResult(record: WeatherReminderRecord, status?: 'completed' | 'failed'): Promise<void> {
    this.state = await this.store.transaction(async tx => {
      const current = validateWeatherReminderState(await tx.read('reminder/state', this.state));
      current.records = [...current.records.filter(row => row.forecastKey !== record.forecastKey), record].slice(-2);
      if (status && current.attempt?.forecastKey === record.forecastKey) current.attempt.status = status;
      await tx.write('reminder/state', current); return current;
    }); this.notify();
  }
  private async generateIfDue(forecast: WeatherForecast, hints: readonly string[]): Promise<void> {
    const epoch = this.cancellationEpoch, now = this.now(), key = weatherReminderKey(forecast), day = shanghaiDate(now), context = weatherReminderContext('weather-' + randomUUID(), forecast, now, hints);
    const fallback = (reason: string): WeatherReminderRecord => ({ forecastKey: key, forecastDate: forecast.date, text: localWeatherReminder(context), mode: 'local', generatedAt: new Date(this.now()).toISOString(), reason });
    if (this.state.attemptedKeys.includes(key)) return;
    if (!this.options.modelAvailable()) {
      if (!this.state.records.some(row => row.forecastKey === key && row.reason === 'model-unavailable' && row.text.startsWith(context.dayLabel))) await this.saveResult(fallback('model-unavailable'));
      return;
    }
    if (this.options.blocked?.()) return;
    const claimed = await this.store.transaction(async tx => {
      const current = validateWeatherReminderState(await tx.read('reminder/state', this.state));
      if (this.closed || this.options.blocked?.() || current.attemptedKeys.includes(key) || (current.attempt && current.attempt.day >= day)) { this.state = current; return false; }
      current.attempt = { day, forecastKey: key, requestId: context.requestId, startedAt: new Date(now).toISOString(), status: 'pending' };
      current.attemptedKeys = [...current.attemptedKeys.filter(value => value !== key), key].slice(-4);
      current.records = [...current.records.filter(row => row.forecastKey !== key), fallback('generating')].slice(-2);
      await tx.write('reminder/state', current); this.state = current; return true;
    });
    if (!claimed || this.closed) return;
    if (epoch !== this.cancellationEpoch) { await this.saveResult(fallback('天气提醒已取消'), 'failed'); return; }
    const controller = new AbortController(); this.active = { context, key, controller };
    const signal = AbortSignal.any([this.lifetime.signal, controller.signal]);
    const timeout = setTimeout(() => controller.abort(new Error('天气提醒生成超时')), this.timeoutMs);
    let rejectAbort: ((reason: unknown) => void) | undefined;
    const aborted = () => rejectAbort?.(signal.reason ?? new Error('天气提醒已取消'));
    const cancellation = new Promise<never>((_, reject) => { rejectAbort = reject; signal.addEventListener('abort', aborted, { once: true }); if (signal.aborted) aborted(); });
    this.notify();
    try {
      this.assertCurrent(context.requestId);
      const output = await Promise.race([this.options.generate(structuredClone(context), signal), cancellation]);
      signal.throwIfAborted(); this.assertCurrent(context.requestId, true);
      const text = validateGeneratedWeatherReminder(output, context);
      await this.saveResult({ forecastKey: key, forecastDate: forecast.date, text, mode: 'model', generatedAt: new Date(this.now()).toISOString() }, 'completed');
    } catch (error) {
      await this.saveResult(fallback(String((error as Error)?.message ?? error).replace(/[\r\n]/g, ' ').slice(0, 120)), 'failed');
    } finally {
      clearTimeout(timeout); signal.removeEventListener('abort', aborted); this.active = undefined; this.notify();
    }
  }
  async dispose(): Promise<void> { if (this.closed) return; this.closed = true; this.lifetime.abort(new Error('天气提醒已关闭')); this.cancel(); await this.inFlight; }
}
