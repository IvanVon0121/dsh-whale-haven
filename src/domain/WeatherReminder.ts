import { createHash } from 'node:crypto';
import { createWeatherState, nextWeatherDate, shanghaiDate, validateWeatherState, type WeatherForecast } from './Weather.js';

export const WEATHER_REMINDER_MAX_TOKENS = 2500;
export interface WeatherReminderContext { requestId: string; forecast: WeatherForecast; dayLabel: '今天' | '明天'; hints: string[] }
export interface WeatherReminderView {
  text: string; mode: 'local' | 'model'; status: 'ready' | 'generating' | 'fallback';
  forecastDate: string; forecastKey: string; generatedAt?: string; reason?: string;
}
export interface WeatherReminderRecord extends Omit<WeatherReminderView, 'status'> { generatedAt: string }
export interface WeatherReminderAttempt {
  day: string; forecastKey: string; requestId: string; startedAt: string; status: 'pending' | 'completed' | 'failed'; reservedTokens?: number;
}
export interface WeatherReminderState { version: 1; records: WeatherReminderRecord[]; attemptedKeys: string[]; attempt?: WeatherReminderAttempt }
export const createWeatherReminderState = (): WeatherReminderState => ({ version: 1, records: [], attemptedKeys: [] });
const hashPattern = /^[a-f0-9]{64}$/;
const idPattern = /^weather-[a-f0-9-]{36}$/;
function validDay(value: unknown): value is string { try { return typeof value === 'string' && !!nextWeatherDate(value); } catch { return false; } }
function validInstant(value: unknown): value is string { return typeof value === 'string' && Number.isFinite(Date.parse(value)); }
function shortText(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && [...value].length <= 64 && !/[\r\n]/.test(value); }
/** The reminder's source can be a cached forecast for today or tomorrow; it never requests weather. */
export function eligibleReminderForecast(input: WeatherForecast | undefined, at: number): WeatherForecast | undefined {
  if (!input) return undefined;
  const today = shanghaiDate(at);
  if (input.date !== today && input.date !== nextWeatherDate(today)) return undefined;
  return validateWeatherState({ ...createWeatherState(), forecasts: [input] }).forecasts[0];
}
export function weatherReminderKey(forecast: WeatherForecast): string {
  return createHash('sha256').update(JSON.stringify({ date: forecast.date, fetchedAt: forecast.fetchedAt, weatherCode: forecast.weatherCode,
    minC: forecast.minC, maxC: forecast.maxC, precipitationProbability: forecast.precipitationProbability })).digest('hex');
}
export function weatherReminderContext(requestId: string, forecast: WeatherForecast, at: number, hints: readonly string[] = []): WeatherReminderContext {
  const source = eligibleReminderForecast(forecast, at);
  if (!source) throw new Error('WEATHER_REMINDER_STALE: 只使用已缓存的上海今天或明天预报。');
  return { requestId, forecast: source, dayLabel: forecast.date === shanghaiDate(at) ? '今天' : '明天',
    hints: hints.filter(value => typeof value === 'string').slice(0, 4).map(value => value.slice(0, 160)) };
}
export function localWeatherReminder(context: WeatherReminderContext): string {
  const f = context.forecast, day = context.dayLabel;
  if (f.preset === 'thunder') return `${day}可能有雷雨，带把伞，雷电时尽量待在室内。`;
  if (f.preset === 'snow') return `${day}可能下雪，穿暖些，路上留心湿滑。`;
  if (f.preset === 'rain' || (f.precipitationProbability ?? 0) >= 50) return `${day}可能下雨，记得带伞${f.minC <= 8 ? '，也要添件外套' : ''}。`;
  if (f.maxC >= 35) return `${day}比较热，记得补水和防晒。`;
  if (f.minC <= 8) return `${day}早晚偏冷，记得添件外套。`;
  if (context.hints.some(value => /下降|降温/.test(value))) return `${day}可能降温，记得带件外套。`;
  if ([45, 48].includes(f.weatherCode)) return `${day}有雾，出门留心能见度哦。`;
  if (f.maxC - f.minC >= 8) return `${day}早晚温差较大，记得带件薄外套。`;
  if (f.minC <= 15) return `${day}早晚偏凉，带件薄外套更舒服。`;
  if (f.maxC >= 28) return `${day}气温偏暖，记得补水，穿得清爽些。`;
  return `${day}气温较温和，按自己的习惯穿就好。`;
}
/** Bounded task prompt: the model writes tone, while dates and weather remain cached facts. */
export function weatherReminderPrompt(context: WeatherReminderContext): string {
  return '根据给定上海天气预报，只输出一句简短温馨提醒，最多48个汉字，以“' + context.dayLabel + '”开头。不要标题、列表、链接、数字或重复温度。不要声称实时观察或已联网，也不要编造降温、雨雪雷电等情况。缺少前后日比较时不要说“降温”。只给生活建议，不执行任何工具。\n' +
    JSON.stringify({ date: context.forecast.date, dayLabel: context.dayLabel, condition: context.forecast.condition,
      minC: context.forecast.minC, maxC: context.forecast.maxC, precipitationProbability: context.forecast.precipitationProbability,
      hints: context.hints });
}
export function validateGeneratedWeatherReminder(input: unknown, context: WeatherReminderContext): string {
  if (typeof input !== 'string') throw new Error('WEATHER_REMINDER_INVALID: 天气提醒不是文本。');
  const text = input.trim();
  if (!shortText(text) || !text.startsWith(context.dayLabel) || /[\r\n\d<>#*`\[\]]|https?:|www\./i.test(text)
    || text.includes(context.dayLabel === '今天' ? '明天' : '今天') || /实况|实时|正在下|已经下|我(?:查询|联网|搜索)/.test(text)
    || (/降温/.test(text) && !context.hints.some(value => /下降|降温/.test(value)))
    || (/雷|冰雹/.test(text) && context.forecast.preset !== 'thunder')
    || (/下雪|降雪|雪天/.test(text) && context.forecast.preset !== 'snow')
    || (/下雨|雨天|雷雨/.test(text) && !['rain', 'thunder'].includes(context.forecast.preset) && (context.forecast.precipitationProbability ?? 0) < 30)) {
    throw new Error('WEATHER_REMINDER_INVALID: 天气提醒过长、格式不符或超出已知预报。');
  }
  return text;
}
export function validateWeatherReminderState(input: unknown): WeatherReminderState {
  const state = input as WeatherReminderState;
  if (!state || state.version !== 1 || !Array.isArray(state.records) || state.records.length > 2 || !Array.isArray(state.attemptedKeys)
    || state.attemptedKeys.length > 4 || state.attemptedKeys.some(key => !hashPattern.test(key)) || new Set(state.attemptedKeys).size !== state.attemptedKeys.length) throw new Error('WEATHER_REMINDER_STATE: 天气提醒缓存无效。');
  for (const record of state.records) if (!record || !hashPattern.test(record.forecastKey) || !validDay(record.forecastDate)
    || !shortText(record.text) || !['local', 'model'].includes(record.mode) || !validInstant(record.generatedAt)
    || (record.reason !== undefined && (typeof record.reason !== 'string' || record.reason.length > 120))) throw new Error('WEATHER_REMINDER_STATE: 天气提醒缓存条目无效。');
  if (new Set(state.records.map(row => row.forecastKey)).size !== state.records.length) throw new Error('WEATHER_REMINDER_STATE: 天气提醒缓存重复。');
  if (state.attempt) {
    const a = state.attempt;
    if (!validDay(a.day) || !hashPattern.test(a.forecastKey) || !idPattern.test(a.requestId) || !validInstant(a.startedAt)
      || shanghaiDate(Date.parse(a.startedAt)) !== a.day || !state.attemptedKeys.includes(a.forecastKey) || !['pending', 'completed', 'failed'].includes(a.status)
      || (a.reservedTokens !== undefined && (!Number.isSafeInteger(a.reservedTokens) || a.reservedTokens < 1 || a.reservedTokens > WEATHER_REMINDER_MAX_TOKENS))) throw new Error('WEATHER_REMINDER_STATE: 天气提醒额度无效。');
  }
  return structuredClone(state);
}
