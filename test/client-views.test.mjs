import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule, view } from './client-loader.mjs';
const { ChatPanel, PersonalityPanel, LearningPanel, SettingsPanel } = await clientModule('export { ChatPanel, PersonalityPanel, LearningPanel, SettingsPanel } from "./src/client/WhalePanels.tsx";');
const { nextLocalDay } = await clientModule('export { nextLocalDay } from "./src/client/time.ts";');
function fixture(value = view()) {
  const calls = [], chats = [];
  const controller = { async act(value) { calls.push(value); }, async chat(...args) { chats.push(args); return true; }, getSnapshot() { return { error: undefined }; }, cancelChat() {}, clearRestorePreview() {}, async previewRestore() {}, async exportBackup() {} };
  return { props: { view: value, controller, pending: false }, calls, chats };
}
const button = (tree, label) => tree.root.findAllByType('button').find(node => node.children.join('') === label);

test('chat history uses absolute bounded pages while rendering never starts a model', async () => {
  const value = view(); value.chat.offset = 40; value.chat.total = 120; value.chat.hasMore = true;
  value.chat.messages = Array.from({ length: 40 }, (_, i) => ({ id: 'm'+(i+40), role: i % 2 ? 'assistant' : 'user', text: '原文 '+(i+40), createdAt: '2026-11-28T10:00:00Z', mode: 'local', personalityVersion: 1 }));
  const f = fixture(value); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(ChatPanel, { ...f.props, chatting: false })); });
  assert.equal(f.calls.length, 0); assert.equal(f.chats.length, 0);
  assert.equal(tree.root.findAllByProps({ className: 'wh-msg-text' }).length, 40);
  await act(async () => button(tree, '← 更早原文').props.onClick());
  await act(async () => button(tree, '较新原文 →').props.onClick());
  assert.deepEqual(f.calls.map(call => ({ ...call })), [{ type: 'chat.history', offset: 0 }, { type: 'chat.history', offset: 80 }]);
  assert.equal(f.chats.length, 0);
  await act(async () => tree.unmount());
});
test('local reply and model send are distinct explicit controls and unconfigured model stays disabled', async () => {
  const value = view(); value.model.available = false; const f = fixture(value); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(ChatPanel, { ...f.props, chatting: false })); });
  assert.equal(button(tree, '发送给模型 ↑').props.disabled, true);
  await act(async () => tree.root.findByProps({ 'aria-label': '想对鲸团说的话' }).props.onChange({ target: { value: '你好，鲸团' } }));
  assert.equal(button(tree, '发送给模型 ↑').props.disabled, true);
  await act(async () => button(tree, '本地回应').props.onClick());
  assert.deepEqual(f.chats, [['你好，鲸团', 'local']]);
  await act(async () => tree.unmount());
});
test('limited personality history is disclosed and an older exact version can be restored without calling a model', async () => {
  const value = view(); value.personality.current.version = 100;
  value.personality.versions = Array.from({ length: 50 }, (_, i) => ({ ...value.personality.current, version: i + 51 }));
  const f = fixture(value); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(PersonalityPanel, f.props)); });
  assert.match(JSON.stringify(tree.toJSON()), /最近 50 个版本/);
  await act(async () => tree.root.findByProps({ 'aria-label': '更早的人格版本号' }).props.onChange({ target: { value: '5' } }));
  await act(async () => button(tree, '按版本号恢复').props.onClick());
  assert.equal(f.calls[0].type, 'personality.restore'); assert.equal(f.calls[0].version, 5); assert.equal(f.chats.length, 0);
  await act(async () => tree.unmount());
});
test('disabled learning cards stay visibly disabled and can be explicitly re-enabled; link-only material cannot be collected', async () => {
  const value = view(); value.learning.items = [{ id: 'card', title: '雨声笔记', kind: 'note', status: 'ready', favorite: true, disabled: true, preference: 0, materialType: 'text', summary: '实际正文摘录', fetchedAt: '2026-11-28T10:00:00Z' }, { id: 'link', title: '仅视频链接', kind: 'video-link', status: 'metadata-only', favorite: false, materialType: 'link-only', sourceUrl: 'https://example.org/video' }];
  const f = fixture(value); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(LearningPanel, f.props)); });
  assert.match(JSON.stringify(tree.toJSON()), /检索已停用/);
  await act(async () => button(tree, '重新启用检索').props.onClick());
  assert.equal(f.calls[0].type, 'learning.preference'); assert.equal(f.calls[0].disabled, false);
  assert.equal(button(tree, '预览并收藏').props.disabled, true); assert.equal(f.chats.length, 0);
  await act(async () => tree.unmount());
});
test('greeting configuration retains a disabled model and its independent token budgets', async () => {
  const f = fixture(); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(SettingsPanel, f.props)); });
  assert.equal(f.calls.length, 0); assert.equal(f.chats.length, 0);
  const form = tree.root.findByType('form');
  await act(async () => form.props.onSubmit({ preventDefault() {} }));
  assert.equal(f.calls[0].type, 'greeting.configure'); assert.equal(f.calls[0].modelEnabled, false); assert.equal(f.calls[0].modelDailyLimit, 0); assert.equal(f.calls[0].modelDailyTokenBudget, 0); assert.equal(f.calls[0].greetOnOpen, false); assert.equal(f.calls[0].greetOnTaskEnd, false);
  assert.match(JSON.stringify(tree.toJSON()), /不等于供应商账单金额限制/);
  await act(async () => tree.unmount());
});
test('today pause follows the configured timezone across short and long DST days', () => {
  const spring = Date.parse('2026-03-08T05:00:00Z'); // midnight New York, 23-hour day
  assert.equal(nextLocalDay(spring, 'America/New_York'), Date.parse('2026-03-09T04:00:00Z'));
  const autumn = Date.parse('2026-11-01T04:00:00Z'); // midnight New York, 25-hour day
  assert.equal(nextLocalDay(autumn, 'America/New_York'), Date.parse('2026-11-02T05:00:00Z'));
  assert.equal(nextLocalDay(Date.parse('2026-11-28T17:00:00Z'), 'Asia/Shanghai'), Date.parse('2026-11-29T16:00:00Z'));
});

test('a confirmed memory needs a saved source and cannot cite an in-progress streamed fragment', async () => {
  const { JournalPanel } = await clientModule('export { JournalPanel } from "./src/client/WhalePanels.tsx";');
  const value = view(); value.chat.messages = [{ id: 'saved', role: 'user', text: '我喜欢安静。', mode: 'local', createdAt: '2026-11-28T10:00:00Z' }, { id: 'pending-stream', role: 'assistant', text: '尚未保存的片段', mode: 'streaming', createdAt: '2026-11-28T10:01:00Z' }];
  const f = fixture(value); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(JournalPanel, f.props)); });
  await act(async () => tree.root.findByProps({ 'aria-label': '新的共同记忆' }).props.onChange({ target: { value: '我更喜欢安静。' } }));
  assert.equal(button(tree, '确认记住').props.disabled, true);
  const choices = tree.root.findAll(node => node.type === 'input' && node.props.type === 'checkbox');
  assert.equal(choices.length, 1);
  await act(async () => choices[0].props.onChange({ target: { checked: true } }));
  assert.equal(button(tree, '确认记住').props.disabled, false);
  await act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(f.calls[0].type, 'memory.remember'); assert.equal(f.calls[0].sourceIds[0], 'saved');
  await act(async () => tree.unmount());
});
test('room keyboard movement honors host-supplied per-furniture bounds', async () => {
  const { WhaleHouse } = await clientModule('export { WhaleHouse } from "./src/client/WhaleArt.tsx";');
  const movements = []; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(WhaleHouse, { editable: true, furniture: [{ id: 'rug', type: 'rug', label: '地毯', x: 116, y: 375, bounds: { minX: 115, maxX: 725, minY: 210, maxY: 393 } }], onMove: (...args) => movements.push(args) })); });
  const furniture = tree.root.findByProps({ 'aria-label': '摆放地毯' });
  await act(async () => furniture.props.onKeyDown({ key: 'ArrowLeft', preventDefault() {} }));
  assert.deepEqual(movements[0], ['rug', 115, 375]);
  await act(async () => tree.unmount());
});


test('real event greeting options default off and only save when the user explicitly submits', async () => {
  const f = fixture(); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(SettingsPanel, f.props)); });
  const open = tree.root.findByProps({ 'aria-label': '打开应用时尝试问候' });
  const task = tree.root.findByProps({ 'aria-label': '宿主任务结束时尝试问候' });
  assert.equal(open.props.checked, false); assert.equal(task.props.checked, false);
  await act(async () => open.props.onChange({ target: { checked: true } }));
  await act(async () => task.props.onChange({ target: { checked: true } }));
  assert.equal(f.calls.length, 0); assert.equal(f.chats.length, 0);
  await act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(f.calls[0].greetOnOpen, true); assert.equal(f.calls[0].greetOnTaskEnd, true); assert.equal(f.calls[0].modelEnabled, false);
  assert.equal(f.chats.length, 0);
  await act(async () => tree.unmount());
});


test('home and widget label greeting provenance from the saved mode instead of calling every greeting local', async () => {
  const { WhalePage, WhaleWidget } = await clientModule('export { WhalePage } from "./src/client/WhalePage.tsx"; export { WhaleWidget } from "./src/client/WhaleWidget.tsx";');
  for (const mode of ['model', 'local', undefined]) {
    const value = view(); value.greeting.lastText = '这是一条已保存问候'; value.greeting.lastMode = mode;
    const client = { view: value, tab: 'home', loading: false, pending: 0, chatting: false, widgetOpen: true, connection: 'live' };
    const controller = { subscribe: () => () => {}, getSnapshot: () => client, async start() {}, setTab() {}, setWidgetOpen() {} };
    let home, widget;
    await act(async () => { home = Renderer.create(React.createElement(WhalePage, { controller })); widget = Renderer.create(React.createElement(WhaleWidget, { controller, openPage() {} })); });
    const label = mode === 'model' ? '模型问候' : '本地问候';
    assert(JSON.stringify(home.toJSON()).includes(label)); assert(JSON.stringify(widget.toJSON()).includes(label));
    await act(async () => { home.unmount(); widget.unmount(); });
  }
});


test('chat metadata distinguishes local-demo replies, real model replies, user originals and system records', async () => {
  const value = view(); value.chat.messages = [
    { id: 'u', role: 'user', text: '原始输入', mode: 'local-demo' },
    { id: 'l', role: 'assistant', text: '本地回应', mode: 'local-demo' },
    { id: 's', role: 'system', text: '已取消的状态', mode: 'local-demo' },
    { id: 'm', role: 'assistant', text: '模型回应', mode: 'deepseek-flash' },
  ].map(message => ({ ...message, createdAt: '2026-11-28T10:00:00Z' }));
  const f = fixture(value); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(ChatPanel, { ...f.props, chatting: false })); });
  const metadata = tree.root.findAllByProps({ className: 'wh-msg-meta' }).map(node => node.findByType('span').children.join(''));
  assert(metadata[0].includes('原文')); assert(metadata[1].includes('本地模板')); assert(!metadata[1].includes('模型'));
  assert(metadata[2].includes('状态记录')); assert(metadata[3].includes('模型 · deepseek-flash'));
  assert.equal(f.chats.length, 0); await act(async () => tree.unmount());
});
test('personality controls offer only real supported preference levels and save the selected levels', async () => {
  const value = view(); value.personality.current.verbosity = 25; value.personality.current.memeFrequency = 33;
  const f = fixture(value); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(PersonalityPanel, f.props)); });
  const energy = tree.root.findByProps({ 'aria-label': '活泼程度' });
  const verbosity = tree.root.findByProps({ 'aria-label': '表达长度' });
  const memes = tree.root.findByProps({ 'aria-label': '用梗频率' });
  assert.equal(energy.type, 'select'); assert.equal(verbosity.type, 'select');
  assert.deepEqual(energy.findAllByType('option').map(node => node.props.value), [25, 75]);
  assert.deepEqual(memes.findAllByType('option').map(node => node.props.value), [0, 33, 67, 100]);
  await act(async () => energy.props.onChange({ target: { value: '75' } }));
  await act(async () => verbosity.props.onChange({ target: { value: '75' } }));
  await act(async () => memes.props.onChange({ target: { value: '67' } }));
  await act(async () => button(tree, '保存为新版本').props.onClick());
  assert.equal(f.calls[0].energy, 75); assert.equal(f.calls[0].verbosity, 75); assert.equal(f.calls[0].memeFrequency, 67);
  assert.equal(f.chats.length, 0); await act(async () => tree.unmount());
});
test('a checkpoint branch shows its pinned next-turn personality while the header identifies the global version', async () => {
  const { WhalePage } = await clientModule('export { WhalePage } from "./src/client/WhalePage.tsx";');
  const value = view(); value.personality.current.version = 9; value.chat.personalityVersion = 2;
  const client = { view: value, tab: 'chat', loading: false, pending: 0, chatting: false, widgetOpen: false, connection: 'live' };
  const controller = { subscribe: () => () => {}, getSnapshot: () => client, async start() {}, setTab() {}, setWidgetOpen() {} };
  let tree; await act(async () => { tree = Renderer.create(React.createElement(WhalePage, { controller })); });
  const header = tree.root.findByProps({ className: 'wh-status' }).children.join('');
  const composer = tree.root.findByProps({ className: 'wh-compose-foot' }).findAllByType('small')[0].children.join('');
  assert(header.includes('全局人格 v9')); assert(composer.includes('本分支下轮人格 v2')); assert(!composer.includes('v9'));
  const rendered = JSON.stringify(tree.toJSON()); assert(rendered.includes('主动模型由独立设置控制'));
  await act(async () => tree.unmount());
});
