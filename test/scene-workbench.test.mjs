import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule, deferred, view } from './client-loader.mjs';

const { ChatPanel } = await clientModule('export { ChatPanel } from "./src/client/WhalePanels.tsx";');
const input = tree => tree.root.findByProps({ 'aria-label': '想对鲸团说的话' });
const button = (tree, label) => tree.root.findAllByType('button').find(node => node.children.join('') === label);
function controllerFixture(initial = view()) {
  let state = { view: initial, tab: 'home', pending: 0, loading: false, chatting: false, pageVisible: false, connection: 'live' };
  const listeners = new Set(), calls = [], chats = [];
  const controller = {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot() { return state; },
    setTab(tab) { state = { ...state, tab }; for (const listener of listeners) listener(); },
    setPageVisible(pageVisible) { if (pageVisible === state.pageVisible) return; state = { ...state, pageVisible }; for (const listener of listeners) listener(); },
    async start() {}, async reload() {}, clearNotice() {},
    async act(value) { calls.push(value); },
    async chat(...args) { chats.push(args); return true; },
    cancelChat() {}, clearRestorePreview() {},
  };
  return { controller, calls, chats };
}

test('SceneHome forwards only x and z from character drops, walks and furniture movement', async () => {
  const { SceneHome, RoomScene } = await clientModule('export { SceneHome } from "./src/client/SceneHome.tsx"; export { RoomScene } from "./src/client/scene/RoomScene.tsx";', { crypto: { randomUUID: () => 'scene-point-fixture' } });
  const value = view(); value.scene = { room: { revision: 1, lighting: 'day', character: { x: -3, z: 1, facing: 0.7 }, furniture: [{ id: 'desk-fixture', kind: 'desk', x: -5, z: -3, rotation: 0 }] }, editing: false, dirty: false, canUndo: false, hotspots: [] };
  const f = controllerFixture(value), props = { controller: f.controller, view: value, pending: false, quality: 'low', mode: '2d', onPanel() {}, onScreen() {}, onStatus() {} }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(SceneHome, props)); });
  const point = { x: -3, z: 1, facing: 0.7, futureRendererMetadata: 'must remain local' };
  await act(async () => tree.root.findByType(RoomScene).props.onCharacterDrop(point));
  await act(async () => tree.root.findByType(RoomScene).props.onWalk(point));
  assert.deepEqual({ ...f.calls[0] }, { type: 'scene.drop', x: -3, z: 1, requestId: 'scene-point-fixture' });
  assert.deepEqual({ ...f.calls[1] }, { type: 'scene.walk', x: -3, z: 1, requestId: 'scene-point-fixture' });
  const editing = { ...value, scene: { ...value.scene, editing: true } };
  await act(async () => tree.update(React.createElement(SceneHome, { ...props, view: editing })));
  await act(async () => tree.root.findByType(RoomScene).props.onFurnitureMove('desk-fixture', point));
  assert.deepEqual({ ...f.calls[2] }, { type: 'scene.move', id: 'desk-fixture', x: -3, z: 1 });
  assert.equal(f.chats.length, 0); await act(async () => tree.unmount());
});

test('chat drafts survive panel remounts, are isolated per branch and never cross controllers', async () => {
  const first = view(), second = view(); second.chat.branchId = 'another';
  const f = controllerFixture(first), props = { controller: f.controller, pending: false, chatting: false };
  let tree;
  await act(async () => { tree = Renderer.create(React.createElement(ChatPanel, { ...props, view: first })); });
  await act(async () => input(tree).props.onChange({ target: { value: '主分支尚未发送的想法' } }));
  await act(async () => tree.update(React.createElement(ChatPanel, { ...props, view: second })));
  assert.equal(input(tree).props.value, '');
  await act(async () => input(tree).props.onChange({ target: { value: '另一分支的独立草稿' } }));
  await act(async () => tree.update(React.createElement(ChatPanel, { ...props, view: first })));
  assert.equal(input(tree).props.value, '主分支尚未发送的想法');
  await act(async () => tree.unmount());
  await act(async () => { tree = Renderer.create(React.createElement(ChatPanel, { ...props, view: second })); });
  assert.equal(input(tree).props.value, '另一分支的独立草稿');
  await act(async () => tree.update(React.createElement(ChatPanel, { ...props, controller: controllerFixture().controller, view: first })));
  assert.equal(input(tree).props.value, '');
  assert.equal(f.chats.length, 0);
  await act(async () => tree.unmount());
});

test('a completed send clears only its captured draft; failed sends and newer edits remain', async () => {
  const f = controllerFixture(), reply = deferred();
  f.controller.chat = () => reply.promise;
  let tree;
  const props = { controller: f.controller, view: view(), pending: false, chatting: false };
  await act(async () => { tree = Renderer.create(React.createElement(ChatPanel, props)); });
  await act(async () => input(tree).props.onChange({ target: { value: '将要发送' } }));
  await act(async () => button(tree, '本地回应').props.onClick());
  await act(async () => input(tree).props.onChange({ target: { value: '发送期间的新草稿' } }));
  await act(async () => reply.resolve(true));
  assert.equal(input(tree).props.value, '发送期间的新草稿');
  f.controller.chat = async () => false;
  await act(async () => button(tree, '本地回应').props.onClick());
  assert.equal(input(tree).props.value, '发送期间的新草稿');
  f.controller.chat = async () => true;
  await act(async () => button(tree, '本地回应').props.onClick());
  assert.equal(input(tree).props.value, '');
  await act(async () => tree.unmount());
});

test('opening and switching drawers retains the chat instance without starting capture or a model', async () => {
  let captures = 0;
  const { WhalePage } = await clientModule('export { WhalePage } from "./src/client/WhalePage.tsx";', { navigator: { mediaDevices: { async getDisplayMedia() { captures++; throw new Error('must be explicit'); } } } });
  const f = controllerFixture(); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(WhalePage, { controller: f.controller })); });
  const originalInput = input(tree);
  await act(async () => tree.root.findByProps({ title: '聊一会儿' }).props.onClick());
  await act(async () => input(tree).props.onChange({ target: { value: '关掉抽屉也保留' } }));
  await act(async () => tree.root.findByProps({ title: '人格与语气' }).props.onClick());
  await act(async () => tree.root.findByProps({ 'aria-label': '关闭面板，回到小屋' }).props.onClick());
  await act(async () => tree.root.findByProps({ title: '聊一会儿' }).props.onClick());
  assert.equal(input(tree), originalInput);
  assert.equal(input(tree).props.value, '关掉抽屉也保留');
  assert.equal(f.chats.length, 0); assert.equal(f.calls.length, 0); assert.equal(captures, 0);
  await act(async () => tree.unmount());
});

test('the corner widget follows actual central-page visibility and recovers after hiding or unmounting', async () => {
  const listeners = new Map(), observers = [];
  const document = { hidden: false, visibilityState: 'visible', addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener); }, removeEventListener(type, listener) { listeners.get(type)?.delete(listener); if (!listeners.get(type)?.size) listeners.delete(type); } };
  class Observer {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.disconnected = true; }
    emit(isIntersecting, intersectionRatio = isIntersecting ? 1 : 0) { this.callback([{ target: this.target, isIntersecting, intersectionRatio }]); }
  }
  const { WhalePage, WhaleWidget } = await clientModule('export { WhalePage } from "./src/client/WhalePage.tsx"; export { WhaleWidget } from "./src/client/WhaleWidget.tsx";', { document, IntersectionObserver: Observer });
  const f = controllerFixture(), element = {}; let page, widget;
  await act(async () => { widget = Renderer.create(React.createElement(WhaleWidget, { controller: f.controller, openPage() {} })); page = Renderer.create(React.createElement(WhalePage, { controller: f.controller }), { createNodeMock: node => node.type === 'main' ? element : null }); });
  assert.equal(observers.length, 1); assert.equal(observers[0].target, element);
  assert.equal(f.controller.getSnapshot().pageVisible, false); assert.notEqual(widget.toJSON(), null);
  await act(async () => observers[0].emit(true));
  assert.equal(f.controller.getSnapshot().pageVisible, true); assert.equal(widget.toJSON(), null);
  await act(async () => observers[0].emit(false)); // DSH retains the hidden page instance.
  assert.equal(f.controller.getSnapshot().pageVisible, false); assert.notEqual(widget.toJSON(), null);
  await act(async () => observers[0].emit(true));
  await act(async () => { document.hidden = true; for (const listener of listeners.get('visibilitychange')) listener(); });
  assert.equal(f.controller.getSnapshot().pageVisible, false); assert.notEqual(widget.toJSON(), null);
  await act(async () => { document.hidden = false; document.visibilityState = 'visible'; for (const listener of listeners.get('visibilitychange')) listener(); });
  assert.equal(widget.toJSON(), null);
  await act(async () => page.unmount());
  assert.equal(observers[0].disconnected, true); assert.equal(listeners.size, 0);
  assert.equal(f.controller.getSnapshot().pageVisible, false); assert.notEqual(widget.toJSON(), null);
  await act(async () => observers[0].emit(true)); // Ignore an already queued callback after cleanup.
  assert.equal(f.controller.getSnapshot().pageVisible, false);
  assert.equal(f.calls.length, 0); assert.equal(f.chats.length, 0);
  await act(async () => widget.unmount());
});

test('status shows front/back version mismatch and keeps the twelve newest usage records in supplied order', async () => {
  const { WhalePage } = await clientModule('export { WhalePage } from "./src/client/WhalePage.tsx";');
  const value = view(); value.environment = { pluginVersion: 'backend-fixture', threeVersion: 'fixture', nodeVersion: 'fixture', profile: 'test-profile', storage: 'local-fixture', localCharacterAssets: false, modelRequestActive: false };
  value.usage = { day: '2026-11-30', timeZone: 'Asia/Shanghai', byScope: {}, currencyCost: null, notice: 'Fixture; no request.', recent: Array.from({ length: 13 }, (_, index) => ({ requestId: `audit-${String(index).padStart(3, '0')}`, scope: 'manual-chat', status: 'completed', at: 10_000 - index, provider: 'fixture', model: 'fixture', estimate: { inputTokens: 200, outputReserveTokens: 100, transportBytes: 900 } })) };
  const f = controllerFixture(value); let tree;
  await act(async () => { tree = Renderer.create(React.createElement(WhalePage, { controller: f.controller })); });
  await act(async () => tree.root.findByProps({ 'aria-label': '打开小屋状态' }).props.onClick());
  const rendered = JSON.stringify(tree.toJSON());
  assert.match(rendered, /前后端版本不同/); assert.match(rendered, /backend-fixture/);
  const ids = tree.root.findAllByType('code').map(node => node.children.join(''));
  assert.deepEqual(ids, Array.from({ length: 12 }, (_, index) => `audit-${String(index).padStart(3, '0')}`));
  assert(!rendered.includes('audit-012')); assert.equal(f.calls.length, 0); assert.equal(f.chats.length, 0);
  await act(async () => tree.unmount());
});

function captureFixture(result) {
  const tracks = [{ stopCount: 0, onended: null, stop() { this.stopCount++; } }];
  const stream = { getTracks: () => tracks, getVideoTracks: () => tracks };
  const video = { srcObject: null, async play() {} };
  const listeners = new Map();
  const document = { visibilityState: 'visible', addEventListener(type, handler) { listeners.set(type, handler); }, removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); } };
  const requests = [], statuses = [];
  const globals = { document, navigator: { mediaDevices: { async getDisplayMedia(options) { requests.push(options); return result ? await result : stream; } } } };
  return { stream, tracks, video, listeners, document, requests, statuses, globals };
}
async function mountCapture(f, active = true) {
  const { ScreenCompanion } = await clientModule('export { ScreenCompanion } from "./src/client/ScreenCompanion.tsx";', f.globals);
  const props = { active, onOpenLearning() {}, onStatus(value) { f.statuses.push(value); } };
  let tree;
  await act(async () => { tree = Renderer.create(React.createElement(ScreenCompanion, props), { createNodeMock: node => node.type === 'video' ? f.video : null }); });
  return { tree, ScreenCompanion, props };
}

test('an initially closed screen drawer stays idle until a real capture request', async () => {
  const f = captureFixture(), { tree, ScreenCompanion, props } = await mountCapture(f, false);
  assert.equal(f.statuses.at(-1).state, 'idle'); assert.match(f.statuses.at(-1).message, /尚未请求屏幕共享/);
  await act(async () => tree.update(React.createElement(ScreenCompanion, { ...props, active: true })));
  await act(async () => tree.update(React.createElement(ScreenCompanion, { ...props, active: false })));
  await act(async () => { f.document.visibilityState = 'hidden'; f.listeners.get('visibilitychange')(); });
  assert(f.statuses.every(status => status.state === 'idle'));
  assert.equal(f.requests.length, 0); assert.equal(f.tracks[0].stopCount, 0);
  await act(async () => tree.unmount());
});

test('screen capture begins only after an explicit click and closing the drawer releases all tracks', async () => {
  const f = captureFixture(), { tree, ScreenCompanion, props } = await mountCapture(f);
  assert.equal(f.requests.length, 0); assert.equal(f.video.srcObject, null);
  await act(async () => button(tree, '选择共享窗口').props.onClick());
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].video, true); assert.equal(f.requests[0].audio, false);
  assert.equal(f.video.srcObject, f.stream); assert.equal(f.statuses.at(-1).state, 'sharing');
  await act(async () => tree.update(React.createElement(ScreenCompanion, { ...props, active: false })));
  assert.equal(f.statuses.at(-1).state, 'stopped');
  assert.equal(f.video.srcObject, null); assert.equal(f.tracks[0].stopCount, 1); assert.equal(f.tracks[0].onended, null);
  await act(async () => tree.unmount());
  assert.equal(f.listeners.size, 0); assert.equal(f.tracks[0].stopCount, 1);
});

test('a system chooser resolving after the drawer closes cannot attach a late capture', async () => {
  const choosing = deferred(), f = captureFixture(choosing.promise);
  const { tree, ScreenCompanion, props } = await mountCapture(f);
  await act(async () => button(tree, '选择共享窗口').props.onClick());
  assert.equal(f.statuses.at(-1).state, 'choosing');
  await act(async () => tree.update(React.createElement(ScreenCompanion, { ...props, active: false })));
  assert.equal(f.statuses.at(-1).state, 'stopped');
  await act(async () => choosing.resolve(f.stream));
  assert.equal(f.tracks[0].stopCount, 1); assert.equal(f.video.srcObject, null);
  assert(!f.statuses.some(status => status.state === 'sharing'));
  await act(async () => tree.unmount());
});

test('unmounting during the system chooser releases its eventual result and never updates UI', async () => {
  const choosing = deferred(), f = captureFixture(choosing.promise), { tree } = await mountCapture(f);
  await act(async () => button(tree, '选择共享窗口').props.onClick());
  await act(async () => tree.unmount());
  const count = f.statuses.length;
  await act(async () => choosing.resolve(f.stream));
  assert.equal(f.tracks[0].stopCount, 1); assert.equal(f.video.srcObject, null); assert.equal(f.statuses.length, count);
});

test('hiding the page stops sharing, and native permission failures stay visible', async () => {
  const f = captureFixture(), { tree } = await mountCapture(f);
  await act(async () => button(tree, '选择共享窗口').props.onClick());
  await act(async () => { f.document.visibilityState = 'hidden'; f.listeners.get('visibilitychange')(); });
  assert.equal(f.tracks[0].stopCount, 1); assert.equal(f.video.srcObject, null);
  await act(async () => tree.unmount());
  const denied = captureFixture(); denied.globals.navigator.mediaDevices.getDisplayMedia = async () => { throw { name: 'NotAllowedError', message: 'Denied by user' }; };
  const failed = await mountCapture(denied);
  await act(async () => button(failed.tree, '选择共享窗口').props.onClick());
  assert.equal(denied.statuses.at(-1).state, 'failed'); assert.match(denied.statuses.at(-1).message, /未获得屏幕共享授权/);
  assert.equal(denied.video.srcObject, null);
  const failure = denied.statuses.at(-1);
  await act(async () => failed.tree.update(React.createElement(failed.ScreenCompanion, { ...failed.props, active: false })));
  await act(async () => { denied.document.visibilityState = 'hidden'; denied.listeners.get('visibilitychange')(); });
  await act(async () => failed.tree.update(React.createElement(failed.ScreenCompanion, { ...failed.props, active: true })));
  assert.equal(denied.statuses.at(-1), failure);
  await act(async () => failed.tree.unmount());
});

test('unsupported screen capture exposes the honest text path without a fake share button', async () => {
  const { ScreenCompanion } = await clientModule('export { ScreenCompanion } from "./src/client/ScreenCompanion.tsx";', { navigator: {} });
  let opened = 0, tree;
  await act(async () => { tree = Renderer.create(React.createElement(ScreenCompanion, { active: true, onOpenLearning() { opened++; } })); });
  assert.equal(button(tree, '选择共享窗口'), undefined); assert.match(JSON.stringify(tree.toJSON()), /没有提供系统屏幕共享能力/);
  await act(async () => button(tree, '打开学习收件箱 →').props.onClick());
  assert.equal(opened, 1);
  await act(async () => tree.unmount());
});
