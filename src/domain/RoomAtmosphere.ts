import type { WeatherForecast, WeatherPreset, WeatherSettings } from './Weather.js';

/** A dated forecast and a decorative choice have different meanings, even if they share a palette. */
export interface RoomAtmosphere {
  preset: WeatherPreset;
  basis: 'today-forecast' | 'decoration' | 'preview' | 'paused';
  date?: string;
  condition?: string;
  label: string;
}
const names: Record<WeatherPreset, string> = { clear: '晴光', cloudy: '云影', rain: '细雨', snow: '雪景', thunder: '雷雨' };

/** Pure selection: tomorrow's forecast must never masquerade as today's sky. No fetching or persistence. */
export function roomAtmosphere(settings: WeatherSettings, forecasts: readonly WeatherForecast[], today: string): RoomAtmosphere {
  if (settings.preset !== 'auto') return { preset: settings.preset, basis: 'preview', label: `${names[settings.preset]} · 预览` };
  if (!settings.enabled) return { preset: 'cloudy', basis: 'paused', label: '窗外 · 静景' };
  const forecast = forecasts.find(item => item.date === today);
  if (!forecast) return { preset: 'cloudy', basis: 'decoration', label: '窗外 · 布景' };
  return { preset: forecast.preset, basis: 'today-forecast', date: today, condition: forecast.condition, label: `今日窗景 · ${forecast.condition}` };
}
