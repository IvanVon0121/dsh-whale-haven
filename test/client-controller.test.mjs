import test from 'node:test';
import assert from 'node:assert/strict';
import { clientModule, deferred, eventStream, drain, view } from './client-loader.mjs';
const { WhaleController } = await clientModule('export { WhaleController } from "./src/client/WhaleController.ts";');
function fixture() {
  const calls = [], streams = [];
  const remote = {
    async getState() { calls.push(['getState']); return view(); },
    events() { calls.push(['events']); const stream = eventStream(); streams.push(stream); return stream; },
    async act(action) { calls.push(['act', action]); return view(2); },
    async sendChat(text, mode) { calls.push(['sendChat', text, mode]); return view(3); },
    async cancelChat() { calls.push(['cancelChat']); },
    async exportBackup() { calls.push(['exportBackup']); return '{"private":"fixture"}'; },
    async previewRestore(text) { calls.push(['previewRestore', text]); return { fingerprint: 'verified-fingerprint', files: [], warnings: [] }; },
    async restoreBackup(text, fingerprint) { calls.push(['restoreBackup', text, fingerprint]); return view(5); },
  };
  return { controller: new WhaleController(remote), remote, calls, streams };
}
test('a faulty subscriber cannot interrupt startup, other listeners or mutation cleanup', async () => {
  const f = fixture(), updates = [];
  const off = f.controller.subscribe(() => { throw new Error('broken widget'); });
  f.controller.subscribe(() => updates.push(f.controller.getSnapshot()));
  await f.controller.start();
  await f.controller.act({ type: 'scene.edit' });
  assert.equal(updates.at(-1).view.revision, 2);
  assert.equal(updates.at(-1).pending, 0);
  assert.equal(updates.at(-1).connection, 'live');
  assert.equal(updates.at(-1).error, undefined);
  off();
  f.controller.dispose();
  assert.equal(f.streams[0].released, 1);
});
test('mounting once, opening the widget and changing tabs never initiate a model or local chat', async () => {
  const f = fixture(); await Promise.all([f.controller.start(), f.controller.start()]);
  f.controller.setWidgetOpen(true); f.controller.setTab('chat');
  f.controller.reportActivity(true, true, 12345, true); await drain();
  assert.deepEqual(f.calls.filter(call => call[0] !== 'act'), [['getState'], ['events']]);
  assert.equal(f.calls.filter(call => call[0] === 'sendChat').length, 0);
  assert.equal(f.calls.filter(call => call[0] === 'act')[0][1].type, 'activity');
  f.controller.dispose(); await drain(); assert.equal(f.streams[0].released, 1);
});
test('page visibility is a deduplicated local state change with no remote calls', async () => {
  const f = fixture(); await f.controller.start(); const before = f.calls.length; let updates = 0;
  const off = f.controller.subscribe(() => updates++);
  assert.equal(f.controller.getSnapshot().pageVisible, false);
  f.controller.setPageVisible(true); assert.equal(f.controller.getSnapshot().pageVisible, true);
  f.controller.setPageVisible(true); assert.equal(updates, 1);
  f.controller.setPageVisible(false); assert.equal(f.controller.getSnapshot().pageVisible, false);
  assert.equal(updates, 2); assert.equal(f.calls.length, before);
  off(); f.controller.dispose(); await drain();
});
test('newer stream state wins over a slower old mutation response; observers release independently', async () => {
  const f = fixture(), gate = deferred(); let left = 0, right = 0;
  const off = f.controller.subscribe(() => left++); f.controller.subscribe(() => right++);
  await f.controller.start(); assert.equal(left, right); off();
  f.remote.act = async () => gate.promise;
  const pending = f.controller.act({ type: 'room.save' });
  f.streams[0].push(view(20)); await drain(); gate.resolve(view(2)); await pending;
  assert.equal(f.controller.getSnapshot().view.revision, 20); assert(right > left);
  assert.equal(f.controller.getSnapshot().pending, 0);
  f.controller.dispose(); const before = right; f.controller.setTab('journal'); assert.equal(right, before);
});
test('cancelled chat cannot complete or clear the busy state of a newer explicit chat', async () => {
  const f = fixture(), first = deferred(), second = deferred(); await f.controller.start();
  let request = 0; f.remote.sendChat = async () => (++request === 1 ? first.promise : second.promise);
  const old = f.controller.chat('第一轮', 'model'); await f.controller.cancelChat();
  const current = f.controller.chat('第二轮', 'local');
  first.resolve(view(4)); assert.equal(await old, false); assert.equal(f.controller.getSnapshot().chatting, true);
  second.resolve(view(5)); assert.equal(await current, true); assert.equal(f.controller.getSnapshot().chatting, false);
  assert.equal(f.calls.filter(call => call[0] === 'cancelChat').length, 1); f.controller.dispose();
});
test('unconfigured model is rejected before the native call; local reply remains an explicit separate action', async () => {
  const f = fixture(); f.remote.getState = async () => ({ ...view(), model: { available: false, label: '', message: '没有配置模型' } });
  await f.controller.start(); assert.equal(await f.controller.chat('你好', 'model'), false);
  assert.match(f.controller.getSnapshot().error, /没有配置模型/); assert(!f.calls.some(call => call[0] === 'sendChat'));
  assert.equal(await f.controller.chat('你好', 'local'), true); assert.deepEqual(f.calls.find(call => call[0] === 'sendChat'), ['sendChat', '你好', 'local']);
  f.controller.dispose();
});
test('disposing an active page releases its stream, cancels its own chat and ignores late responses', async () => {
  const f = fixture(), gate = deferred(); await f.controller.start();
  f.remote.sendChat = async () => gate.promise; const pending = f.controller.chat('稍长的回复', 'model');
  f.controller.dispose(); f.controller.dispose(); gate.resolve(view(20)); assert.equal(await pending, false); await drain();
  assert.equal(f.streams[0].released, 1); assert.equal(f.calls.filter(call => call[0] === 'cancelChat').length, 1);
  assert.equal(f.controller.getSnapshot().view.revision, 1);
});
test('stream completion releases the native handle and reload creates exactly one fresh subscription', async () => {
  const f = fixture(); await f.controller.start(); f.streams[0].end(); await drain();
  assert.equal(f.controller.getSnapshot().connection, 'closed'); assert.equal(f.streams[0].released, 1);
  await f.controller.reload(); assert.equal(f.streams.length, 2); assert.equal(f.controller.getSnapshot().connection, 'live'); f.controller.dispose();
});
test('a changed backup invalidates an in-flight preview and restoration is bound to the exact previewed text', async () => {
  const f = fixture(), gate = deferred(); await f.controller.start(); f.remote.previewRestore = async () => gate.promise;
  const pending = f.controller.previewRestore('backup A'); f.controller.clearRestorePreview();
  gate.resolve({ fingerprint: 'old-preview', files: [], warnings: [] }); await pending;
  assert.equal(f.controller.getSnapshot().preview, undefined);
  f.remote.previewRestore = async () => ({ fingerprint: 'current-preview', files: [], warnings: [] });
  await f.controller.previewRestore('backup B'); assert.equal(await f.controller.restoreBackup('changed B'), false);
  assert(!f.calls.some(call => call[0] === 'restoreBackup'));
  await f.controller.previewRestore('backup B'); assert.equal(await f.controller.restoreBackup('backup B'), true);
  assert.deepEqual(f.calls.find(call => call[0] === 'restoreBackup'), ['restoreBackup', 'backup B', 'current-preview']);
  assert.equal(f.controller.getSnapshot().preview, undefined); f.controller.dispose();
});
