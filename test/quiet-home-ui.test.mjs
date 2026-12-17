import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule, view } from './client-loader.mjs';
import { loadDomain } from './learning-loader.mjs';

const { WeatherNote, RoomEnvironmentPanel, LifePanel } = await clientModule('export { WeatherNote, RoomEnvironmentPanel } from "./src/client/RoomEnvironmentPanel.tsx"; export { LifePanel } from "./src/client/LifePanel.tsx";');
const { defaultLifeSettings } = await loadDomain('Life');
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : (node?.children ?? []).map(text).join('');
function forecast() {
  return { enabled: true, preset: 'auto', city: '上海', timeZone: 'Asia/Shanghai', activePreset: 'rain', status: 'ready', stale: false,
    forecast: { date: '2026-12-03', fetchedAt: '2026-12-02T01:00:00Z', weatherCode: 61, condition: '小雨', minC: 9, maxC: 15, precipitationProbability: 80, preset: 'rain', source: 'Open-Meteo', sourceUrl: 'https://open-meteo.com/', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/' },
    message: '内部更新与额度状态不应占据主界面。', reminders: ['备用预设短句。', '第二条备用提醒。'], reminder: { text: '明天记得带伞，我会在小屋里等你。', mode: 'model' } };
}
test('the primary weather shows one useful reminder and credits the linked result without a source paragraph', async t => {
  let tree; await act(async () => { tree = Renderer.create(React.createElement(WeatherNote, { weather: forecast() })); }); t.after(async () => { await act(async () => tree.unmount()); });
  const visible = text(tree.toJSON()); assert.match(visible, /上海明天 小雨，9–15°C/); assert.match(visible, /明天记得带伞，我会在小屋里等你/);
  assert(!visible.includes('备用')); assert(!visible.includes('Open-Meteo')); assert(!visible.includes('额度')); assert.equal(tree.root.findAllByType('p').length, 1);
  const result = tree.root.findByType('a'); assert.equal(result.props.href, 'https://open-meteo.com/'); assert.match(result.props.title, /Open-Meteo/); assert.match(result.props['aria-label'], /CC BY 4.0/);
});
test('stale or failed weather never displays an old forecast as tomorrow, while diagnostics remain available in settings', async t => {
  const weather = { ...forecast(), stale: true, status: 'error', message: 'HTTP 502 WEATHER_RESPONSE_INVALID，已保留缓存诊断。' }; let note, panel;
  await act(async () => { note = Renderer.create(React.createElement(WeatherNote, { weather })); panel = Renderer.create(React.createElement(RoomEnvironmentPanel, { weather, pending: false, onConfigure() {}, onClose() {}, lighting: 'day', onLighting() {}, sound: false, onSound() {} })); });
  t.after(async () => { await act(async () => { note.unmount(); panel.unmount(); }); });
  const visible = text(note.toJSON()); assert.match(visible, /暂时没取到/); assert(!visible.includes('9–15')); assert(!visible.includes('带伞')); assert(!visible.includes('HTTP'));
  assert.equal(note.root.findAllByType('a').length, 0);
  const details = panel.root.findByType('details'); assert(!details.props.open); assert.match(text(details.toJSON?.() ?? details), /HTTP 502/);
  const links = details.findAllByType('a'); assert(links.some(link => link.props.href === 'https://creativecommons.org/licenses/by/4.0/'));
});
test('manual scenery keeps the actual forecast result and fallback reminder, rather than presenting a preview as real weather', async t => {
  const weather = { ...forecast(), reminder: undefined, preset: 'snow', activePreset: 'snow' }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(WeatherNote, { weather })); }); t.after(async () => { await act(async () => tree.unmount()); });
  const visible = text(tree.toJSON()); assert.match(visible, /上海明天 小雨/); assert.match(visible, /雪景预览/); assert.match(visible, /备用预设短句/); assert(!visible.includes('第二条'));
});
test('home life retains the current action and controls while keeping counters and implementation diagnostics out of its status line', async t => {
  const value = view(); value.life = { settings: { ...defaultLifeSettings, enabled: true }, active: { id: 'quiet-home-read', phase: 'active', kind: 'read', startedAt: 1000 }, decisionsToday: 5, recent: [], diaries: [], notice: '本地节律/AI 选择/次数额度等内部记录。' }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(LifePanel, { view: value, controller: { act() {} }, pending: false })); }); t.after(async () => { await act(async () => tree.unmount()); });
  const status = tree.root.findByProps({ role: 'status' }); assert.match(text(status), /正在书架边翻书/); assert(!text(status).includes('额度')); assert(!text(status).includes('本地节律')); assert(!text(status).includes('5/'));
  assert(tree.root.findAllByType('button').some(button => text(button) === '暂停自主生活')); assert.equal(tree.root.findAllByType('form').length, 1);
});
