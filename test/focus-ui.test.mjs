import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule } from './client-loader.mjs';

const entry = 'export { FocusCorner } from "./src/client/FocusCorner.tsx";';
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : (node?.children ?? []).map(text).join('');
const initial = () => ({ version: 1, note: '回来从第 18 页继续。', quiet: false });
const button = (tree, label) => tree.root.findAllByType('button').find(node => text(node) === label);
function clock() {
  let now = 1_000_000, sequence = 0;
  const intervals = new Map(), listeners = new Map();
  const document = { visibilityState: 'visible', addEventListener(name, callback) { listeners.set(name, callback); }, removeEventListener(name, callback) { if (listeners.get(name) === callback) listeners.delete(name); } };
  const globals = {
    document, Date: class extends Date { static now() { return now; } },
    setInterval(callback, milliseconds) { assert.equal(milliseconds, 1000); const id = ++sequence; intervals.set(id, callback); return id; },
    clearInterval(id) { intervals.delete(id); },
  };
  return { globals, document, intervals, listeners, now: () => now, advance(milliseconds) { now += milliseconds; }, tick() { for (const callback of [...intervals.values()]) callback(); }, visibility(value) { document.visibilityState = value; listeners.get('visibilitychange')?.(); } };
}

test('saved-note snapshots and late save acknowledgements preserve newer typing', async t => {
  const { FocusCorner } = await clientModule(entry), calls = [];
  let focus = initial(), tree;
  const props = () => ({ focus, pending: false, onAct: action => calls.push(action) });
  await act(async () => { tree = Renderer.create(React.createElement(FocusCorner, props())); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const note = () => tree.root.findByProps({ 'aria-label': '接续便笺' });
  const edit = async value => act(async () => note().props.onChange({ target: { value } }));
  const save = async () => act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(tree.root.findByType('details').props.open, undefined, 'the note starts folded');
  assert.equal(note().props.maxLength, 600);
  await edit('先看新的例子。');
  focus = { ...focus, quiet: true };
  await act(async () => tree.update(React.createElement(FocusCorner, props())));
  assert.equal(note().props.value, '先看新的例子。');
  await save(); assert.equal(calls[0].type, 'focus.note'); assert.equal(calls[0].note, '先看新的例子。');
  await edit('再补一句自己的问题。');
  focus = { ...focus, note: calls[0].note };
  await act(async () => tree.update(React.createElement(FocusCorner, props())));
  assert.equal(note().props.value, '再补一句自己的问题。', 'late acknowledgement must not discard typing after Save');
  await save(); assert.equal(calls[1].note, '再补一句自己的问题。');
  focus = { ...focus, note: calls[1].note };
  await act(async () => tree.update(React.createElement(FocusCorner, props())));
  assert.equal(button(tree, '保存便笺').props.disabled, true);
  focus = { ...focus, note: '另一个窗口明确保存的便笺。' };
  await act(async () => tree.update(React.createElement(FocusCorner, props())));
  assert.equal(note().props.value, focus.note, 'a clean editor follows the current saved value');
  assert.equal(calls.length, 2, 'snapshots never save notes implicitly');
});

test('focus controls emit only explicit, bounded local actions and respect pending state', async t => {
  const { FocusCorner } = await clientModule(entry), calls = [];
  const props = { focus: initial(), pending: false, onAct: action => calls.push(action) }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(FocusCorner, props)); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const select = tree.root.findByProps({ 'aria-label': '共伴时长' });
  assert.deepEqual(select.findAllByType('option').map(option => option.props.value), [15, 25, 45]);
  await act(async () => select.props.onChange({ target: { value: '45' } }));
  await act(async () => button(tree, '开始共伴').props.onClick());
  assert.equal(calls[0].type, 'focus.start'); assert.equal(calls[0].minutes, 45);
  const paused = { ...props.focus, session: { id: 'focus-controls', status: 'paused', minutes: 45, startedAt: Date.now(), remainingMs: 123_000 } };
  await act(async () => tree.update(React.createElement(FocusCorner, { ...props, focus: paused })));
  await act(async () => button(tree, '继续共伴').props.onClick());
  await act(async () => button(tree, '结束这一轮').props.onClick());
  await act(async () => button(tree, '先离开').props.onClick());
  assert.deepEqual(calls.map(action => action.type), ['focus.start', 'focus.resume', 'focus.finish', 'focus.cancel']);
  await act(async () => tree.update(React.createElement(FocusCorner, { ...props, focus: paused, pending: true })));
  assert(tree.root.findAllByType('button').every(node => node.props.disabled));
  assert(!text(tree.toJSON()).includes('模型')); assert(!text(tree.toJSON()).includes('Token'));
});

test('absolute deadlines survive delayed ticks, pause stays frozen, and expiry does not dispatch a model or completion action', async t => {
  const time = clock(), { FocusCorner } = await clientModule(entry, time.globals), calls = [];
  let focus = { ...initial(), quiet: true, session: { id: 'focus-time', status: 'running', minutes: 15, startedAt: time.now(), deadline: time.now() + 120_000, remainingMs: 120_000 } }, tree;
  const render = () => React.createElement(FocusCorner, { focus, pending: false, onAct: action => calls.push(action) });
  await act(async () => { tree = Renderer.create(render()); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const remaining = () => text(tree.root.findByProps({ 'aria-label': '共伴剩余时间' }));
  assert.equal(remaining(), '02:00'); assert.equal(time.intervals.size, 1);
  time.advance(75_000); await act(async () => time.tick()); assert.equal(remaining(), '00:45');
  await act(async () => button(tree, '暂停一下').props.onClick()); assert.equal(calls[0].type, 'focus.pause');
  focus = { ...focus, session: { ...focus.session, status: 'paused', deadline: undefined, remainingMs: 45_000 } };
  await act(async () => tree.update(render())); assert.equal(time.intervals.size, 0); assert.equal(time.listeners.size, 0);
  time.advance(600_000); await act(async () => time.tick()); assert.equal(remaining(), '00:45');
  focus = { ...focus, session: { ...focus.session, status: 'running', deadline: time.now() + 45_000 } };
  await act(async () => tree.update(render())); assert.equal(remaining(), '00:45');
  time.advance(47_000); await act(async () => time.tick()); assert.equal(remaining(), '00:00');
  assert.match(text(tree.root.findByProps({ role: 'status' })), /时间到了/);
  assert.deepEqual(calls.map(action => action.type), ['focus.pause'], 'UI ticks never dispatch work, automatic completion, or model requests');
});

test('hidden documents stop UI timers, visible documents recalculate once, and unmount releases subscriptions', async () => {
  const time = clock(), { FocusCorner } = await clientModule(entry, time.globals), calls = [];
  const focus = { ...initial(), session: { id: 'focus-hidden', status: 'running', minutes: 15, startedAt: time.now(), deadline: time.now() + 90_000, remainingMs: 90_000 } }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(FocusCorner, { focus, pending: false, onAct: action => calls.push(action) })); });
  assert.equal(time.intervals.size, 1); assert.equal(time.listeners.size, 1);
  await act(async () => time.visibility('hidden')); assert.equal(time.intervals.size, 0);
  time.advance(60_000); await act(async () => time.visibility('visible'));
  assert.equal(text(tree.root.findByProps({ 'aria-label': '共伴剩余时间' })), '00:30'); assert.equal(time.intervals.size, 1);
  await act(async () => tree.unmount()); assert.equal(time.intervals.size, 0); assert.equal(time.listeners.size, 0); assert.equal(calls.length, 0);
});

test('completed sessions make no claim about productivity and unavailable snapshots render no controls', async t => {
  const { FocusCorner } = await clientModule(entry), calls = [];
  const focus = { ...initial(), session: { id: 'focus-done', status: 'completed', minutes: 25, startedAt: 1000, remainingMs: 0, endedAt: 1_501_000 } }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(FocusCorner, { focus, pending: false, onAct: action => calls.push(action) })); });
  t.after(async () => { await act(async () => tree.unmount()); });
  assert.equal(text(tree.root.findByProps({ role: 'status' })), '这一轮到这儿，回来从这句继续。');
  assert.equal(tree.root.findAllByProps({ role: 'timer' }).length, 0); assert(!text(tree.toJSON()).includes('完成了 25')); assert.equal(calls.length, 0);
  await act(async () => tree.update(React.createElement(FocusCorner, { pending: false, onAct: action => calls.push(action) })));
  assert.equal(tree.toJSON(), null); assert.equal(calls.length, 0);
});
