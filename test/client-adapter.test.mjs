import test from 'node:test';
import assert from 'node:assert/strict';
import { clientModule, eventStream, view } from './client-loader.mjs';
const { adaptNativeRemote, WhaleRemoteError } = await clientModule('export { adaptNativeRemote, WhaleRemoteError } from "./src/client/RemoteAdapter.ts";');

test('native JSON methods preserve receiver, exact parameters, false settings and backup fingerprint', async () => {
  const calls = [], handle = eventStream();
  const native = {};
  const results = { getState: JSON.stringify(view()), act: JSON.stringify(view(2)), sendChat: JSON.stringify(view(3)), cancelChat: null, exportBackup: '{"private":"fixture"}', previewRestore: JSON.stringify({ fingerprint: 'fp', files: [], warnings: [] }), restoreBackup: JSON.stringify(view(5)) };
  for (const [name, result] of Object.entries(results)) native[name] = async function(...args) { assert.equal(this, native); calls.push([name, ...args]); return { ok: true, value: result }; };
  native.events = function() { assert.equal(this, native); return handle; };
  const remote = adaptNativeRemote(native);
  assert.equal((await remote.getState()).revision, 1);
  const action = { type: 'greeting.configure', enabled: false, minIntervalMinutes: 45, dailyLimit: 0, quietStart: '22:00', quietEnd: '08:00', timeZone: 'Asia/Shanghai', modelEnabled: false };
  assert.equal((await remote.act(action)).revision, 2); await remote.sendChat('文字', 'local'); await remote.cancelChat();
  assert.equal(await remote.exportBackup(), results.exportBackup); assert.equal((await remote.previewRestore('backup')).fingerprint, 'fp');
  assert.equal((await remote.restoreBackup('backup', 'fp')).revision, 5);
  assert.equal(remote.events(), handle); assert.equal(handle.released, 0); handle.dispose(); assert.equal(handle.released, 1);
  assert.deepEqual(calls, [['getState'], ['act', JSON.stringify(action)], ['sendChat', '文字', 'local'], ['cancelChat'], ['exportBackup'], ['previewRestore', 'backup'], ['restoreBackup', 'backup', 'fp']]);
});
test('machine failure details and transport errors survive; malformed native carriers are rejected', async () => {
  const details = { expected: 9, actual: 10 };
  const adapter = adaptNativeRemote({ async act() { return { ok: false, error: { code: 'STALE_PREVIEW', message: '预览已过期', details } }; } });
  await assert.rejects(adapter.act({ type: 'room.save' }), error => error instanceof WhaleRemoteError && error.code === 'STALE_PREVIEW' && error.details === details);
  const failure = new Error('transport closed');
  await assert.rejects(adaptNativeRemote({ async getState() { throw failure; } }).getState(), error => error === failure);
  await assert.rejects(adaptNativeRemote({ async getState() { return 'raw'; } }).getState(), error => error.code === 'REMOTE_FORMAT');
  await assert.rejects(adaptNativeRemote({ async getState() { return { ok: true, value: '{"revision":1}' }; } }).getState(), error => error.code === 'VIEW_FORMAT');
});
