import type { WeatherView, WeatherPreset } from '../domain/Weather.js';

export const weatherLabels: Record<WeatherPreset, string> = { clear: '晴光', cloudy: '云影', rain: '细雨', snow: '雪景', thunder: '雷雨' };
function WeatherDetails({ weather }: { weather?: WeatherView }) {
  const forecast = weather?.forecast;
  return <details className="wh-weather-details"><summary>天气来源与更新详情</summary>
    <div className="wh-small-stack" style={{ marginTop: 9 }}>
      <p>天气数据：<a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>。窗景优先依据昨天保存的当天预报，不代表实时观测；明日提醒使用另一份明日预报。</p>
      <p>提醒依据这份预报整理，可能来自模型或预设短句。</p>
      <p>只查上海明日预报，每天成功获取一次。失败后分别等待 15 分钟、1 小时，最多补查两次。小屋未运行时不查询。</p>
      {weather && <p>{weather.message}</p>}
      {forecast && <p>{forecast.date} · {forecast.condition} · {forecast.minC}–{forecast.maxC}°C<br />降水概率 {forecast.precipitationProbability === null ? '暂缺' : `${forecast.precipitationProbability}%`} · 获取于 {new Date(forecast.fetchedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}{weather?.stale && <><br />这是上次缓存，不能作为明日预报。</>}</p>}
      {weather && weather.reminders.length > 1 && <ul>{weather.reminders.map(note => <li key={note}>{note}</li>)}</ul>}
    </div>
  </details>;
}
/** Preset selection changes local scenery; it never bypasses the daily forecast quota. */
export function RoomEnvironmentPanel({ weather, pending, onConfigure, onClose, lighting, onLighting, sound, onSound }: {
  weather?: WeatherView; pending: boolean;
  onConfigure: (enabled: boolean, preset: 'auto' | WeatherPreset) => void;
  onClose: () => void; lighting: 'day' | 'evening'; onLighting: (value: 'day' | 'evening') => void;
  sound: boolean; onSound: () => void;
}) {
  return <aside className="wh-room-lighting wh-scene-card wh-environment-panel" aria-label="窗外与小屋设置">
    <div className="wh-row wh-spread"><h3>窗外与小屋</h3><button className="wh-icon-button" aria-label="收起窗外设置" onClick={onClose}>×</button></div>
    <label className="wh-check"><input type="checkbox" checked={weather?.enabled ?? true} disabled={pending || !weather} onChange={event => onConfigure(event.target.checked, weather?.preset ?? 'auto')} />每天看看上海明天的天气</label>
    <label className="wh-form-label">窗外布景<select aria-label="窗外布景" value={weather?.preset ?? 'auto'} disabled={pending || !weather} onChange={event => onConfigure(weather?.enabled ?? true, event.target.value as 'auto' | WeatherPreset)}>
      <option value="auto">跟随今日预报缓存</option>{Object.entries(weatherLabels).map(([key, label]) => <option key={key} value={key}>{label} · 预览</option>)}
    </select></label>
    <small>没有今日缓存时使用普通布景。手动预览只改变画面，不查询天气。</small>
    <div className="wh-row">{(['day', 'evening'] as const).map(value => <button key={value} disabled={pending} aria-pressed={lighting === value} onClick={() => onLighting(value)}>{value === 'day' ? '暖白日光' : '深蓝傍晚'}</button>)}</div>
    <button className="wh-room-quiet" aria-pressed={sound} onClick={onSound}>{sound ? '轻声哼唱：开' : '轻声哼唱：关'}</button><small>开启后，它会在窗边轻轻哼一段旋律。</small>
    <WeatherDetails weather={weather} />
  </aside>;
}

export function WeatherNote({ weather }: { weather?: WeatherView }) {
  if (!weather) return null;
  const forecast = weather.forecast;
  const ready = !!forecast && !weather.stale;
  const result = ready ? `上海明天 ${forecast.condition}，${forecast.minC}–${forecast.maxC}°C。`
    : !weather.enabled ? '自动天气已暂停。'
    : weather.status === 'loading' ? '正在看看上海明天的天气…'
    : weather.status === 'error' ? '明日天气暂时没取到，稍后再看看。'
    : '明日天气稍后更新。';
  const reminder = ready ? (weather.reminder?.text ?? weather.reminders[0])?.replace(/^按两次预报比较，/, '') : undefined;
  return <div className="wh-weather-note" aria-label="上海明日天气">
    <p role="status">{ready ? <a className="wh-weather-result" href="https://open-meteo.com/" target="_blank" rel="noreferrer" title="天气数据：Open-Meteo · CC BY 4.0" aria-label={`${result} 天气数据来自 Open-Meteo，CC BY 4.0`}>{result}</a> : <span>{result}</span>}{reminder && <span className="wh-weather-reminder">{reminder}</span>}</p>
    {weather.preset !== 'auto' && <small className="wh-weather-preview">窗外：{weatherLabels[weather.activePreset]}预览</small>}
  </div>;
}
