import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule, view } from './client-loader.mjs';
import { loadDomain } from './learning-loader.mjs';

const require = createRequire(import.meta.url);
const compiled = await build({ stdin: { contents: 'export { WhaleEngine } from "./src/host/WhaleEngine.ts"; export { DshWhaleModel } from "./src/host/DshWhaleModel.ts";', resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{ name: 'native-sdk-paths', setup(b) { b.onResolve({ filter: /^@deepseek-ai\// }, a => ({ path: pathToFileURL(require.resolve(a.path)).href, external: true })); } }] });
const { WhaleEngine, DshWhaleModel } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const { defaultLifeSettings } = await loadDomain('Life');
const action = (engine, value) => engine.act(JSON.stringify(value));
async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'whale-life-engine-')); let now = Date.parse('2026-12-01T09:00:00+08:00'); const calls = [];
  const model = new DshWhaleModel({ async *stream(options) { calls.push(options); yield { type: 'text-delta', index: 0, text: options.maxTokens === 128 ? '{"kind":"view","reason":"看看窗外"}' : '离线模型测试回复' }; yield { type: 'finish', reason: { kind: 'stop' } }; } },
    { currentSelection: () => ({ provider: 'offline-life-fixture', model: 'no-network' }) }, { clock: () => now, estimateInput: () => ({ tokens: 100, method: 'offline-fixed' }) });
  const engine = new WhaleEngine(join(folder, 'private'), { lease: false, clock: () => now, model }); await engine.init();
  t.after(async () => { await engine.dispose(); await rm(folder, { recursive: true, force: true }); });
  async function visible(roomVisible = true) { await action(engine, { type: 'activity', clientId: 'life-test-page', visible: true, roomVisible, typing: false, lastActiveAt: now }); }
  await visible();
  return { engine, calls, async hideRoom() { await visible(false); await engine.checkLife(); }, async advance(ms = 30_000) { now += ms; await visible(); await engine.checkLife(); }, async start(extra = {}) { await action(engine, { type: 'life.configure', settings: { ...defaultLifeSettings, enabled: true, modelEnabled: true, ...extra } }); await engine.checkLife(); } };
}
test('real model adapter audits autonomous choices separately and sends only the bounded decision context', async t => {
  const f = await fixture(t); await f.engine.chat('这句虚构聊天不应发送给生活决策。', 'local'); await f.advance(120_000); await f.start();
  const v = await f.engine.snapshot(); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].maxTokens, 128);
  assert.equal(f.calls[0].tools, undefined); assert(!JSON.stringify(f.calls[0].messages).includes('这句虚构聊天'));
  assert.equal(v.life.active.kind, 'view'); assert.equal(v.life.recent[0].mode, 'model');
  const usage = v.usage.byScope['autonomous-life']; assert.equal(usage.dispatches, 1); assert.equal(usage.estimatedReservationTokens, 228);
  await f.advance(); for (let i = 0; i < 4; i++) await f.advance();
  assert.equal((await f.engine.snapshot()).life.diaries.length, 1);
});
test('daily life memory reaches a current chat, while checkpoint continuation excludes later life experiences', async t => {
  const f = await fixture(t); await f.engine.chat('虚构的检查点之前原文。', 'local');
  const archived = await action(f.engine, { type: 'chat.archive', title: '生活前', summary: '只保留此前聊天' });
  const checkpointId = archived.chat.checkpoints[0].id;
  await f.advance(120_000); await f.start(); await f.advance(); for (let i = 0; i < 4; i++) await f.advance();
  const diary = (await f.engine.snapshot()).life.diaries[0]; assert(diary);
  await f.engine.chat('今天小屋里做了什么？', 'model'); assert(f.calls.at(-1).system.includes(diary.text));
  await action(f.engine, { type: 'chat.resume', checkpointId }); await f.engine.chat('那时小屋做过什么？', 'model');
  assert(!f.calls.at(-1).system.includes(diary.text), 'future automatic memories must not leak into a frozen checkpoint branch');
});
test('an insufficient life budget refuses dispatch and honestly uses local scheduling', async t => {
  const f = await fixture(t); await f.start({ modelDailyTokenBudget: 100 });
  const v = await f.engine.snapshot(); assert.equal(f.calls.length, 0); assert.equal(v.life.recent[0].mode, 'local');
  assert.equal(v.usage.byScope['autonomous-life'].dispatches, 0);
});
test('leaving the room for the main DSH page interrupts observed life without recording hidden time', async t => {
  const f = await fixture(t); await f.start({ modelEnabled: false }); await f.advance();
  assert.equal((await f.engine.snapshot()).life.active.phase, 'active');
  await f.hideRoom();
  const stopped = await f.engine.snapshot();
  assert.equal(stopped.life.active, undefined); assert.equal(stopped.life.recent[0].status, 'interrupted');
  assert.equal(stopped.life.diaries.length, 0); assert.equal(f.calls.length, 0);
});
test('a manual scene action preempts the autonomous activity at the actual engine dispatch boundary', async t => {
  const f = await fixture(t); await f.start({ modelEnabled: false }); await f.advance();
  const old = (await f.engine.snapshot()).life.active; assert.equal(old.phase, 'active');
  const after = await action(f.engine, { type: 'scene.walk', requestId: 'human-priority-walk', x: -6, z: 0 });
  assert.equal(after.life.active, undefined); assert.equal(after.life.recent[0].id, old.id); assert.equal(after.life.recent[0].status, 'interrupted');
  assert.equal(after.scene.action.requestId, 'human-priority-walk'); assert.equal(after.scene.action.status, 'moving'); assert.equal(after.life.diaries.length, 0);
});
test('autonomy preserves normal memory, and backups include life records only after activities are paused', async t => {
  const f = await fixture(t); const chat = await f.engine.chat('虚构偏好：喜欢海蓝色。', 'local');
  const source = chat.chat.messages.find(m => m.role === 'user'); await action(f.engine, { type: 'memory.remember', text: '虚构偏好：喜欢海蓝色。', sourceIds: [source.id] });
  await f.advance(120_000); await f.start(); await assert.rejects(f.engine.exportBackup(), /LIFE_BUSY|SCENE_BUSY/);
  await f.advance(); for (let i = 0; i < 4; i++) await f.advance();
  await action(f.engine, { type: 'life.configure', settings: { ...defaultLifeSettings, enabled: false } });
  const exported = await f.engine.exportBackup(); assert(JSON.parse(exported).files.some(row => row.name === 'life/state'));
  assert(!JSON.parse(exported).files.some(row => row.name.includes('life-network')));
  const preview = JSON.parse(await f.engine.previewRestore(exported)); const restored = await f.engine.restoreBackup(exported, preview.fingerprint);
  assert.equal(restored.memories[0].text, '虚构偏好：喜欢海蓝色。'); assert.equal(restored.life.diaries.length, 1);
});

const { LifePanel } = await clientModule('export { LifePanel } from "./src/client/LifePanel.tsx";');
test('the actual life panel presents an explicit model option and sends validated settings only on save', async t => {
  const value = view(), calls = []; value.life = { settings: { ...defaultLifeSettings }, active: undefined, notice: '虚构生活设置', decisionsToday: 0, diaries: [], recent: [], nextDecisionAt: 0 };
  let tree; await act(async () => { tree = Renderer.create(React.createElement(LifePanel, { view: value, controller: { act: a => calls.push(a) }, pending: false })); });
  t.after(() => tree.unmount());
  const checkbox = tree.root.findAllByType('input').find(node => node.props.type === 'checkbox');
  assert.equal(checkbox.props.checked, false);
  await act(async () => checkbox.props.onChange({ target: { checked: true } })); assert.equal(calls.length, 0);
  await act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(calls.length, 1); assert.equal(calls[0].type, 'life.configure'); assert.equal(calls[0].settings.modelEnabled, true);
  assert.equal(calls[0].settings.modelDailyLimit, 3); assert.equal(calls[0].settings.modelDailyTokenBudget, 6000);
});
