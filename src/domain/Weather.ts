import type { WeatherReminderView } from './WeatherReminder.js';
import { roomAtmosphere, type RoomAtmosphere } from './RoomAtmosphere.js';
/** Weather is a dated forecast, never a claim about the current room or live sky. */
export const SHANGHAI_WEATHER = {
  city: '上海', latitude: 31.2304, longitude: 121.4737, timeZone: 'Asia/Shanghai',
  source: 'Open-Meteo', sourceUrl: 'https://open-meteo.com/',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
} as const;
export const weatherPresets = ['clear', 'cloudy', 'rain', 'snow', 'thunder'] as const;
export type WeatherPreset = typeof weatherPresets[number];
export type WeatherSelection = 'auto' | WeatherPreset;
export interface WeatherSettings { enabled: boolean; preset: WeatherSelection }
export interface WeatherForecast {
  date: string; fetchedAt: string; weatherCode: number; condition: string;
  minC: number; maxC: number; precipitationProbability: number | null; preset: WeatherPreset;
  source: 'Open-Meteo'; sourceUrl: string; licenseUrl: string;
}
export interface WeatherAttempt { date: string; targetDate: string; startedAt: string; status: 'pending' | 'success' | 'failed'; error?: string; count?: number }
export const WEATHER_MAX_ATTEMPTS = 3;
const WEATHER_RETRY_DELAYS = [15 * 60_000, 60 * 60_000] as const;
export interface WeatherState { version: 1; settings: WeatherSettings; forecasts: WeatherForecast[]; attempt?: WeatherAttempt }
export interface WeatherView extends WeatherSettings {
  city: '上海'; timeZone: 'Asia/Shanghai'; activePreset: WeatherPreset;
  scenery?: RoomAtmosphere;
  status: 'disabled' | 'idle' | 'loading' | 'ready' | 'error'; stale: boolean;
  forecast?: WeatherForecast; message: string; reminders: string[];
  reminder?: WeatherReminderView;
  lastAttemptDate?: string; nextCheckAt?: number;
}
const conditions: Readonly<Record<number, readonly [string, WeatherPreset]>> = {
  0: ['晴', 'clear'], 1: ['晴间多云', 'clear'], 2: ['多云', 'cloudy'], 3: ['阴', 'cloudy'],
  45: ['雾', 'cloudy'], 48: ['雾凇', 'cloudy'],
  51: ['小毛毛雨', 'rain'], 53: ['毛毛雨', 'rain'], 55: ['较强毛毛雨', 'rain'],
  56: ['轻冻毛毛雨', 'rain'], 57: ['冻毛毛雨', 'rain'],
  61: ['小雨', 'rain'], 63: ['中雨', 'rain'], 65: ['大雨', 'rain'], 66: ['轻冻雨', 'rain'], 67: ['冻雨', 'rain'],
  71: ['小雪', 'snow'], 73: ['中雪', 'snow'], 75: ['大雪', 'snow'], 77: ['雪粒', 'snow'],
  80: ['小阵雨', 'rain'], 81: ['阵雨', 'rain'], 82: ['强阵雨', 'rain'], 85: ['小阵雪', 'snow'], 86: ['阵雪', 'snow'],
  95: ['雷暴', 'thunder'], 96: ['雷暴伴小冰雹', 'thunder'], 97: ['强雷暴', 'thunder'], 99: ['雷暴伴冰雹', 'thunder'],
};
const clone = <T>(value: T): T => structuredClone(value);
const validDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
};
const finite = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
export function shanghaiDate(at: number): string {
  if (!Number.isFinite(at) || Math.abs(at) > 8e15) throw new Error('WEATHER_CLOCK_INVALID: 天气时钟不可用。');
  // Shanghai has used UTC+8 without daylight-saving transitions since 1991.
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: SHANGHAI_WEATHER.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at);
  const part = (type: string) => parts.find(value => value.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function nextWeatherDate(date: string): string {
  if (!validDate(date)) throw new Error('WEATHER_DATE_INVALID: 天气日期无效。');
  return new Date(Date.parse(date + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
}
export const tomorrowInShanghai = (at: number): string => nextWeatherDate(shanghaiDate(at));
export function createWeatherState(): WeatherState { return { version: 1, settings: { enabled: true, preset: 'auto' }, forecasts: [] }; }
export function validateWeatherSettings(input: unknown): WeatherSettings {
  const value = input as WeatherSettings;
  if (!value || typeof value.enabled !== 'boolean' || !['auto', ...weatherPresets].includes(value.preset)) throw new Error('WEATHER_SETTINGS_INVALID: 天气设置无效。');
  return { enabled: value.enabled, preset: value.preset };
}
export function weatherCondition(code: number): { condition: string; preset: WeatherPreset } {
  const entry = conditions[code];
  if (!Number.isInteger(code) || !entry) throw new Error('WEATHER_RESPONSE_INVALID: 未识别的天气代码。');
  return { condition: entry[0], preset: entry[1] };
}
function validateForecast(input: unknown): WeatherForecast {
  const f = input as WeatherForecast;
  if (!f || !validDate(f.date) || typeof f.fetchedAt !== 'string' || !Number.isFinite(Date.parse(f.fetchedAt))
    || !finite(f.minC, -80, 65) || !finite(f.maxC, -80, 65) || f.maxC < f.minC
    || !(f.precipitationProbability === null || finite(f.precipitationProbability, 0, 100))
    || f.source !== SHANGHAI_WEATHER.source || f.sourceUrl !== SHANGHAI_WEATHER.sourceUrl || f.licenseUrl !== SHANGHAI_WEATHER.licenseUrl) throw new Error('WEATHER_STATE_INVALID: 天气缓存无效。');
  const mapped = weatherCondition(f.weatherCode);
  if (f.condition !== mapped.condition || f.preset !== mapped.preset) throw new Error('WEATHER_STATE_INVALID: 天气缓存映射无效。');
  return clone(f);
}
export function validateWeatherState(input: unknown): WeatherState {
  const s = input as WeatherState;
  if (!s || s.version !== 1 || !Array.isArray(s.forecasts) || s.forecasts.length > 2) throw new Error('WEATHER_STATE_INVALID: 天气存档无效。');
  const result: WeatherState = { version: 1, settings: validateWeatherSettings(s.settings), forecasts: s.forecasts.map(validateForecast) };
  if (new Set(result.forecasts.map(f => f.date)).size !== result.forecasts.length) throw new Error('WEATHER_STATE_INVALID: 天气缓存日期重复。');
  if (s.attempt !== undefined) {
    const a = s.attempt;
    if (!a || !validDate(a.date) || a.targetDate !== nextWeatherDate(a.date) || typeof a.startedAt !== 'string'
      || !Number.isFinite(Date.parse(a.startedAt)) || shanghaiDate(Date.parse(a.startedAt)) !== a.date
      || !['pending', 'success', 'failed'].includes(a.status) || (a.error !== undefined && (typeof a.error !== 'string' || a.error.length > 240))
      || (a.count !== undefined && (!Number.isInteger(a.count) || a.count < 1 || a.count > WEATHER_MAX_ATTEMPTS))) throw new Error('WEATHER_STATE_INVALID: 天气查询记录无效。');
    result.attempt = { ...clone(a), count: a.count ?? 1 };
  }
  return result;
}
/** This one-day URL cannot request current, hourly, historical or another-city data. */
export function shanghaiForecastUrl(targetDate: string): string {
  if (!validDate(targetDate)) throw new Error('WEATHER_DATE_INVALID: 天气日期无效。');
  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.search = new URLSearchParams({ latitude: String(SHANGHAI_WEATHER.latitude), longitude: String(SHANGHAI_WEATHER.longitude),
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
    timezone: SHANGHAI_WEATHER.timeZone, start_date: targetDate, end_date: targetDate }).toString();
  return url.href;
}
export function parseShanghaiForecast(input: unknown, targetDate: string, fetchedAt: number): WeatherForecast {
  const body = input as { error?: unknown; timezone?: unknown; utc_offset_seconds?: unknown; latitude?: unknown; longitude?: unknown; daily?: Record<string, unknown>; daily_units?: Record<string, unknown> };
  if (!validDate(targetDate) || !body || body.error || body.timezone !== SHANGHAI_WEATHER.timeZone || body.utc_offset_seconds !== 28_800
    || !finite(body.latitude, 30.23, 32.23) || !finite(body.longitude, 120.47, 122.47) || !body.daily) throw new Error('WEATHER_RESPONSE_INVALID: 天气来源、地区或时区无效。');
  const field = (key: string): unknown => {
    const values = body.daily![key];
    if (!Array.isArray(values) || values.length !== 1) throw new Error('WEATHER_RESPONSE_INVALID: 天气响应必须只包含目标一天。');
    return values[0];
  };
  if (field('time') !== targetDate) throw new Error('WEATHER_RESPONSE_INVALID: 返回日期不是查询的上海明天。');
  if (body.daily_units && (body.daily_units.temperature_2m_min !== '°C' || body.daily_units.temperature_2m_max !== '°C'
    || body.daily_units.precipitation_probability_max !== '%')) throw new Error('WEATHER_RESPONSE_INVALID: 天气单位不是摄氏度和百分比。');
  const weatherCode = field('weather_code');
  if (typeof weatherCode !== 'number') throw new Error('WEATHER_RESPONSE_INVALID: 天气代码缺失。');
  const forecast = { date: targetDate, fetchedAt: new Date(fetchedAt).toISOString(), weatherCode, ...weatherCondition(weatherCode),
    minC: field('temperature_2m_min'), maxC: field('temperature_2m_max'), precipitationProbability: field('precipitation_probability_max'),
    source: SHANGHAI_WEATHER.source, sourceUrl: SHANGHAI_WEATHER.sourceUrl, licenseUrl: SHANGHAI_WEATHER.licenseUrl };
  return validateForecast(forecast);
}
export function weatherReminders(forecast: WeatherForecast, previous?: WeatherForecast): string[] {
  const notes: string[] = [];
  if (previous && nextWeatherDate(previous.date) === forecast.date && previous.maxC - forecast.maxC >= 5) notes.push(`按两次预报比较，明天最高温将下降约 ${Math.round((previous.maxC - forecast.maxC) * 10) / 10}℃，出门带件外套哦。`);
  if (forecast.maxC >= 35) notes.push('明天上海比较热，记得喝水，外出带好遮阳用品。');
  if (forecast.minC <= 8) notes.push('明天早晚有些冷，厚外套和热饮都准备好啦。');
  if (forecast.preset === 'thunder') notes.push('明天可能有雷雨，带把伞，雷电时尽量待在室内。');
  else if (forecast.preset === 'snow') notes.push('明天可能下雪，出门穿暖些，留心湿滑路面。');
  else if (forecast.preset === 'rain' || (forecast.precipitationProbability ?? 0) >= 50) notes.push('明天可能下雨，小伞放在包里就不容易忘啦。');
  if ([48, 56, 57, 66, 67].includes(forecast.weatherCode)) notes.push('明天有结冰相关天气的预报，出门留心路面。');
  if (!notes.length) notes.push('明天的上海天气已经看过啦，出门前再留意当地最新预报。');
  return notes;
}
/** Success closes the day; two bounded backoffs survive restart and backup restore. */
export function nextWeatherCheckAt(attempt: WeatherAttempt | undefined, at: number): number {
  const today = shanghaiDate(at);
  if (!attempt || attempt.date < today) return at;
  const nextDay = Date.parse(nextWeatherDate(attempt.date) + 'T00:00:00+08:00');
  if (attempt.date > today || attempt.status !== 'failed' || (attempt.count ?? 1) >= WEATHER_MAX_ATTEMPTS) return nextDay;
  return Math.min(nextDay, Date.parse(attempt.startedAt) + WEATHER_RETRY_DELAYS[(attempt.count ?? 1) - 1]!);
}
export function weatherView(state: WeatherState, at: number, loading = false): WeatherView {
  const today = shanghaiDate(at), tomorrow = nextWeatherDate(today);
  const scenery = roomAtmosphere(state.settings, state.forecasts, today);
  const forecast = state.forecasts.find(f => f.date === tomorrow) ?? state.forecasts.at(-1);
  const stale = !forecast || forecast.date !== tomorrow;
  const attemptedToday = !!state.attempt && state.attempt.date >= today;
  const nextCheck = nextWeatherCheckAt(state.attempt, at);
  const retrying = state.attempt?.date === today && state.attempt.status === 'failed' && (state.attempt.count ?? 1) < WEATHER_MAX_ATTEMPTS;
  const status: WeatherView['status'] = !state.settings.enabled ? 'disabled' : loading ? 'loading'
    : !stale ? 'ready' : attemptedToday ? 'error' : 'idle';
  let message = !state.settings.enabled ? '自动天气已关闭；手动布景仍可使用。' : loading ? `正在查询上海明天的预报（第 ${state.attempt?.count ?? 1}/${WEATHER_MAX_ATTEMPTS} 次尝试），成功后今天不再查询。`
    : !stale ? `上海 ${forecast!.date}（明天）：${forecast!.condition}，${forecast!.minC}–${forecast!.maxC}℃。`
    : retrying ? `${state.attempt?.error || '天气查询失败'}；${nextCheck <= at ? '小屋运行时将进行有限重试' : `下次尝试 ${new Date(nextCheck).toLocaleTimeString('zh-CN', { timeZone: SHANGHAI_WEATHER.timeZone, hour: '2-digit', minute: '2-digit' })}（上海时间）`}，今天剩余 ${WEATHER_MAX_ATTEMPTS - (state.attempt?.count ?? 1)} 次。`
    : attemptedToday ? `${state.attempt?.error || '今天的查询未完成或已占额'}；今天不再查询，下一上海自然日再检查。`
    : '还没有上海明天的预报；每天成功获取一次，失败后最多补查两次。';
  if (stale && forecast) message += ` 缓存为 ${forecast.date}，不作为明天预报。`;
  return { ...state.settings, city: SHANGHAI_WEATHER.city, timeZone: SHANGHAI_WEATHER.timeZone,
    activePreset: scenery.preset, scenery,
    status, stale, forecast: forecast ? clone(forecast) : undefined, message,
    reminders: !stale && state.settings.enabled ? weatherReminders(forecast!, state.forecasts.find(f => f.date === today)) : [],
    lastAttemptDate: state.attempt?.date,
    nextCheckAt: state.settings.enabled ? nextCheck : undefined };
}
