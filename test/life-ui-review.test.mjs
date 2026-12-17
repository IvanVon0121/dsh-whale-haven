import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule, drain, view } from './client-loader.mjs';
import { loadDomain } from './learning-loader.mjs';

const { defaultLifeSettings } = await loadDomain('Life');
const { LifePanel, SceneHome, RoomScene, WhaleController } = await clientModule('export { LifePanel } from "./src/client/LifePanel.tsx"; export { SceneHome } from "./src/client/SceneHome.tsx"; export { RoomScene } from "./src/client/scene/RoomScene.tsx"; export { WhaleController } from "./src/client/WhaleController.ts";');
function lifeView() {
  const value = view();
  value.life = { settings: { ...defaultLifeSettings }, notice: '离线界面检查', decisionsToday: 0, nextDecisionAt: 0, diaries: [], recent: [], modelPlanning: false };
  value.scene = { room: { revision: 1, lighting: 'day', character: { x: -3, z: 1 }, furniture: [{ id: 'bookshelf-1', kind: 'bookshelf', x: -7, z: -3, rotation: 0 }] }, editing: false, dirty: false, canUndo: false, hotspots: [] };
  return value;
}

test('life settings drafts survive unrelated live snapshots and only explicit save applies the model option', async t => {
  const initial = lifeView(), calls = [], controller = { act: value => calls.push(value) }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(LifePanel, { view: initial, controller, pending: false })); }); t.after(async () => { await act(async () => tree.unmount()); });
  const checkbox = () => tree.root.findAllByType('input').find(node => node.props.type === 'checkbox');
  assert.equal(checkbox().props.checked, false); assert.equal(initial.life.settings.enabled, false); assert.equal(calls.length, 0);
  await act(async () => checkbox().props.onChange({ target: { checked: true } }));
  await act(async () => tree.root.findByProps({ 'aria-label': '自主生活间隔' }).props.onChange({ target: { value: '60' } }));
  const heartbeat = { ...initial, revision: 2, life: { ...initial.life, notice: '一次无关的实时状态更新', decisionsToday: 1, settings: { ...initial.life.settings } } };
  await act(async () => tree.update(React.createElement(LifePanel, { view: heartbeat, controller, pending: false })));
  assert.equal(checkbox().props.checked, true); assert.equal(tree.root.findByProps({ 'aria-label': '自主生活间隔' }).props.value, 60); assert.equal(calls.length, 0);
  await act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(calls.length, 1); assert.equal(calls[0].type, 'life.configure'); assert.equal(calls[0].settings.enabled, false); assert.equal(calls[0].settings.modelEnabled, true); assert.equal(calls[0].settings.minIntervalMinutes, 60);
  const accepted = { ...heartbeat, life: { ...heartbeat.life, settings: { ...calls[0].settings, minIntervalMinutes: 120 } } };
  await act(async () => tree.update(React.createElement(LifePanel, { view: accepted, controller, pending: false })));
  assert.equal(tree.root.findByProps({ 'aria-label': '自主生活间隔' }).props.value, 120, 'a changed server configuration becomes the new editable baseline');
});

test('enabling local autonomy does not silently apply an unsaved model checkbox', async t => {
  const value = lifeView(), calls = []; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(LifePanel, { view: value, controller: { act: value => calls.push(value) }, pending: false })); }); t.after(async () => { await act(async () => tree.unmount()); });
  await act(async () => tree.root.findAllByType('input').find(node => node.props.type === 'checkbox').props.onChange({ target: { checked: true } }));
  const enable = tree.root.findAllByType('button').find(node => node.children.join('') === '开启自主生活');
  await act(async () => enable.props.onClick());
  assert.equal(calls.length, 1); assert.equal(calls[0].settings.enabled, true); assert.equal(calls[0].settings.modelEnabled, false);
});

test('autonomous rendering waits for arrival and a local click has priority over the automatic pose', async t => {
  const value = lifeView(), calls = [], panels = [];
  value.life.active = { id: 'life-reading', phase: 'moving', kind: 'read', createdAt: 1000, lastObservedAt: 1000, furnitureId: 'bookshelf-1' };
  const props = { view: value, controller: { async act(action) { calls.push(action); } }, pending: false, quality: 'low', mode: '2d', onPanel: panel => panels.push(panel), onScreen() {}, onStatus() {} }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(SceneHome, props)); }); t.after(async () => { await act(async () => tree.unmount()); });
  assert.equal(tree.root.findByType(RoomScene).props.characterActivity, undefined, 'choosing or walking is not yet a reading action');
  const arrived = { ...value, life: { ...value.life, active: { ...value.life.active, phase: 'active', startedAt: 4000, until: 184000 } } };
  await act(async () => tree.update(React.createElement(SceneHome, { ...props, view: arrived })));
  const reading = tree.root.findByType(RoomScene).props.characterActivity; assert.equal(reading.kind, 'read'); assert.equal(reading.startedAt, 4000); assert.equal(reading.furnitureId, 'bookshelf-1');
  await act(async () => tree.root.findByType(RoomScene).props.onCharacter());
  assert.equal(calls[0].type, 'scene.stop'); assert.equal(tree.root.findByType(RoomScene).props.characterActivity.kind, 'touch'); assert.equal(panels.length, 0);
});

test('the actual controller distinguishes a visible DSH document from the currently visible room', async () => {
  const calls = [], remote = { async act(action) { calls.push(action); return view(2); } }, controller = new WhaleController(remote);
  controller.setPageVisible(true); controller.reportActivity(true, false, 1000, true); await drain();
  assert.equal(calls.at(-1).visible, true); assert.equal(calls.at(-1).roomVisible, true);
  const beforeLeaving = calls.length; controller.setPageVisible(false); await drain();
  assert.equal(calls.length, beforeLeaving + 1, 'a room visibility change forces an immediate heartbeat instead of waiting for the next timer');
  assert.equal(calls.at(-1).visible, true, 'the main DSH page may remain visible'); assert.equal(calls.at(-1).roomVisible, false, 'room life must nevertheless pause');
  controller.reportActivity(false, false, 3000, true); await drain(); assert.equal(calls.at(-1).visible, false); assert.equal(calls.at(-1).roomVisible, false);
  controller.dispose();
});

test('home life settings scroll within a bounded panel while the dedicated journal can expand', async t => {
  const value = lifeView(), props = { view: value, controller: { act() {} }, pending: false }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(LifePanel, props)); }); t.after(async () => { await act(async () => tree.unmount()); });
  const home = tree.root.findByProps({ 'aria-label': '小屋自主生活' });
  assert(home.props.style.maxHeight <= 180); assert.equal(home.props.style.boxSizing, 'border-box'); assert.equal(home.props.style.overflowY, 'auto'); assert.equal(home.props.style.flex, 'none');
  assert.equal(home.findAllByType('form').length, 1, 'expanded controls remain reachable inside the scrollable panel');
  await act(async () => tree.update(React.createElement(LifePanel, { ...props, journal: true })));
  const journal = tree.root.findByProps({ 'aria-label': '小屋生活记忆' });
  assert.equal(journal.props.style.maxHeight, undefined); assert.equal(journal.props.style.overflowY, undefined);
});
