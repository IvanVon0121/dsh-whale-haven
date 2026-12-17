import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WhaleEngine } from '../lib/index.js';

const action = (engine, value) => engine.act(JSON.stringify(value));
const sha = value => createHash('sha256').update(value).digest('hex');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
async function fixture(t, options = {}) {
  const path = await mkdtemp(join(tmpdir(), 'whale-engine-'));
  const engines = []; const make = async additional => { const engine = new WhaleEngine(path, { lease: false, ...options, ...additional }); engines.push(engine); await engine.init(); return engine; };
  t.after(async () => { for (const engine of engines.reverse()) await engine.dispose(); await rm(path, { recursive: true, force: true }); });
  return { engine: await make(), make, path };
}
function controlledModel() {
  const calls = [], waits = []; let selection = { provider: 'offline-fixture', model: 'fixture-model-a' };
  return {
    calls, setSelection(value) { selection = value; },
    waitForCall(count) { if (calls.length >= count) return Promise.resolve(calls[count - 1]); const wait = deferred(); waits.push({ count, wait }); return wait.promise; },
    model: {
      identity() { return { ...selection }; },
      reply(input, signal, onText, maxOutputTokens, identity) {
        const result = deferred(); const call = { input: structuredClone(input), maxOutputTokens, identity: structuredClone(identity),
          text(partial) { onText?.(partial); }, resolve(text = '无网络测试回复') { result.resolve({ text, model: identity?.model ?? selection.model, provider: identity?.provider ?? selection.provider, inputBytes: 123 }); }, reject: result.reject };
        const abort = () => result.reject(signal.reason ?? new Error('aborted')); signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        calls.push(call); for (const waiter of waits) if (calls.length >= waiter.count) waiter.wait.resolve(calls[waiter.count - 1]);
        return result.promise.finally(() => signal.removeEventListener('abort', abort));
      },
    },
  };
}
const configure = (view, overrides = {}) => ({ type: 'greeting.configure', enabled: view.greeting.enabled, minIntervalMinutes: view.greeting.minIntervalMinutes, dailyLimit: view.greeting.dailyLimit,
  quietStart: view.greeting.quietStart, quietEnd: view.greeting.quietEnd, timeZone: view.greeting.timeZone, modelEnabled: false, modelDailyLimit: 0, modelDailyTokenBudget: 0, modelMaxOutputTokens: 512, ...overrides });

test('engine local chat works without a model and restart restores original history, personality and saved room', async t => {
  const { engine, make } = await fixture(t); const initial = await engine.snapshot(); assert.equal(initial.model.available, false);
  await action(engine, { type: 'room.add', kind: 'shell' }); await action(engine, { type: 'room.save' });
  const completed = await engine.chat('虚构测试：今天想听雨。', 'local');
  assert.equal(completed.chat.total, 2); assert.match(completed.chat.messages.at(-1).text, /本地演示，无模型调用/);
  await engine.dispose(); const restarted = await make(); const restored = await restarted.snapshot();
  assert.equal(restored.chat.total, 2); assert.equal(restored.room.furniture.length, initial.room.furniture.length + 1); assert.equal(restored.room.dirty, false);
  assert.equal(restored.personality.current.version, initial.personality.current.version); assert.equal(restored.model.available, false);
});
test('an in-flight reply retains its personality and model selection; a saved personality takes effect on the next turn', async t => {
  const fake = controlledModel(); const { engine } = await fixture(t, { model: fake.model }); const initial = await engine.snapshot();
  const firstReply = engine.chat('第一轮虚构输入', 'model'); const first = await fake.waitForCall(1);
  await action(engine, { type: 'personality.save', name: '雨鲸', prompt: '虚构第二版人格：简短自然。', energy: 75, verbosity: 25, memeFrequency: 0 });
  fake.setSelection({ provider: 'offline-fixture', model: 'fixture-model-b' }); first.resolve('第一轮固定版本回复');
  const firstDone = await firstReply; assert.equal(first.input.personality.version, initial.personality.current.version); assert.equal(first.identity.model, 'fixture-model-a');
  assert(firstDone.chat.messages.every(message => message.personalityVersion === 1)); assert.equal(firstDone.personality.current.version, 2);
  const secondReply = engine.chat('第二轮虚构输入', 'model'); const second = await fake.waitForCall(2); second.resolve('第二轮新版本回复');
  const secondDone = await secondReply; assert.equal(second.input.personality.version, 2); assert.equal(second.identity.model, 'fixture-model-b');
  assert(secondDone.chat.messages.slice(-2).every(message => message.personalityVersion === 2));
});
test('cancelled streaming replies keep user originals and a cancellation record without persisting the partial assistant as complete', async t => {
  const fake = controlledModel(); const { engine, make } = await fixture(t, { model: fake.model });
  const reply = engine.chat('需要保留的虚构原文', 'model'); const rejected = assert.rejects(reply, /CHAT_CANCELLED/); const call = await fake.waitForCall(1);
  call.text('尚未完成的片段'); engine.cancel(); await rejected;
  const cancelled = await engine.snapshot(); assert.equal(cancelled.status, 'resting'); assert.equal(cancelled.chat.messages.filter(message => message.role === 'assistant').length, 0);
  assert.equal(cancelled.chat.messages[0].text, '需要保留的虚构原文'); assert.match(cancelled.chat.messages.at(-1).text, /停止.*原文已保留/);
  await engine.dispose(); const restarted = await make({ model: undefined }); assert.equal((await restarted.snapshot()).chat.messages[0].text, '需要保留的虚构原文');
});
test('an interrupted model stream leaves an error record and never presents its partial text as a completed reply', async t => {
  const fake = controlledModel(); const { engine } = await fixture(t, { model: fake.model });
  const reply = engine.chat('中断前已落盘的虚构输入', 'model'); const rejected = assert.rejects(reply, /MODEL_INTERRUPTED/); const call = await fake.waitForCall(1);
  call.text('流中断之前的候选片段'); call.reject(new Error('MODEL_INTERRUPTED: offline fixture interrupted'));
  await rejected; const view = await engine.snapshot(); assert.equal(view.status, 'error');
  assert.equal(view.chat.messages.filter(message => message.role === 'assistant').length, 0); assert.equal(view.chat.messages[0].text, '中断前已落盘的虚构输入');
  assert.match(view.chat.messages.at(-1).text, /未完成.*MODEL_INTERRUPTED/);
});
test('missing model configuration and exhausted prompt budget reject before a model request', async t => {
  const plain = await fixture(t); await assert.rejects(plain.engine.chat('无模型测试', 'model'), /MODEL_UNAVAILABLE/); assert.equal((await plain.engine.snapshot()).chat.total, 0);
  const fake = controlledModel(); const { engine } = await fixture(t, { model: fake.model });
  await action(engine, { type: 'personality.save', name: '预算测试鲸', prompt: '虚构长人格'.repeat(2300), energy: 25, verbosity: 25, memeFrequency: 0 });
  await assert.rejects(engine.chat('这条原文应保留，但不能发出超预算请求。', 'model'), /CONTEXT_BUDGET|预算/);
  assert.equal(fake.calls.length, 0); const view = await engine.snapshot(); assert.equal(view.chat.messages[0].role, 'user'); assert.equal(view.chat.messages.filter(message => message.role === 'assistant').length, 0);
});
test('local chapter excerpts quote only their fixed source range when history extends beyond one archive chapter', { timeout: 60000 }, async t => {
  const { engine } = await fixture(t); const branchId = (await engine.snapshot()).chat.branchId;
  for (let index = 0; index < 1002; index++) await engine.memory.append(branchId, index % 2 ? 'assistant' : 'user', index < 1000 ? `SOURCE_${String(index).padStart(4, '0')}` : `OUTSIDE_FIXED_CHAPTER_${index}`, { personalityVersion: 1 });
  const draft = await engine.memory.prepareArchive(branchId, { personalityVersion: 1 }); assert.equal(draft.sourceMessageIds.length, 1000);
  const result = await action(engine, { type: 'chat.archive', title: '固定原文章节', summary: '' });
  assert.match(result.notice, /本地原文摘录.*未调用模型/); const checkpoint = await engine.memory.getCheckpoint(result.chat.checkpoints.at(-1).id);
  const summary = await engine.store.readRequired(`summaries/${checkpoint.summaryId}`);
  assert.deepEqual(summary.sourceMessageIds, draft.sourceMessageIds); assert.equal(summary.method, 'local-extract'); assert.doesNotMatch(summary.text, /OUTSIDE_FIXED_CHAPTER/);
  const allowedBodies = new Set(await Promise.all(draft.sourceMessageIds.map(async id => (await engine.memory.getMessage(id)).text)));
  for (const line of summary.text.split('\n')) assert(allowedBodies.has(line.replace(/^(?:user|assistant|system)：/, '')), 'Every quoted body must have a real original inside this chapter.');
  assert.equal((await engine.memory.history(branchId)).total, 1002);
});
test('restoring an older backup restores saved content while observable revisions remain strictly increasing', async t => {
  const { engine, make } = await fixture(t); await engine.chat('备份时的虚构原文', 'local'); const exported = await engine.exportBackup();
  await engine.chat('备份之后的第二轮虚构原文', 'local'); await action(engine, { type: 'pet', interaction: 'wave' });
  const before = await engine.snapshot(), preview = JSON.parse(await engine.previewRestore(exported)); const restored = await engine.restoreBackup(exported, preview.fingerprint);
  assert(restored.revision > before.revision); assert.equal(restored.chat.total, 2); assert.equal(restored.chat.messages[0].text, '备份时的虚构原文');
  const next = await action(engine, { type: 'pet', interaction: 'rest' }); assert(next.revision > restored.revision);
  await engine.dispose(); assert.equal((await (await make()).snapshot()).revision, next.revision);
});
test('backup preview rejects invalid app budget values before applying any data', async t => {
  const { engine } = await fixture(t); const exported = JSON.parse(await engine.exportBackup()); const before = await engine.snapshot();
  const app = exported.files.find(file => file.name === 'app/state'); app.payload.modelMaxOutputTokens = -1; app.sha256 = sha(JSON.stringify(app.payload));
  await assert.rejects(engine.previewRestore(JSON.stringify(exported)), /CORRUPT_APP|预算|设置损坏/);
  const after = await engine.snapshot(); assert.equal(after.revision, before.revision); assert.equal(after.greeting.modelMaxOutputTokens, before.greeting.modelMaxOutputTokens);
});
test('room-save disk failures retain an unsaved draft and never announce successful saving', async t => {
  let failedName; const { engine, make } = await fixture(t, { storageHooks: { beforeWrite(name) { if (name === failedName) throw new Error(`DISK_FIXTURE: ${name}`); } } });
  const initial = await engine.snapshot(); await action(engine, { type: 'room.add', kind: 'shell' }); const observed = []; const off = engine.subscribe(view => observed.push(view)); t.after(off);
  failedName = 'room/state'; await assert.rejects(action(engine, { type: 'room.save' }), /DISK_FIXTURE/);
  const failed = await engine.snapshot(); assert.equal(failed.room.dirty, true); assert.equal(failed.room.furniture.length, initial.room.furniture.length + 1);
  assert(!observed.some(view => /可靠保存/.test(view.notice ?? ''))); failedName = undefined;
  const saved = await action(engine, { type: 'room.save' }); assert.equal(saved.room.dirty, false); await engine.dispose(); assert.equal((await (await make()).snapshot()).room.furniture.length, saved.room.furniture.length);
});
test('learning and greeting write failures retain the previously visible values and publish no success notification', async t => {
  let failedName; const { engine } = await fixture(t, { storageHooks: { beforeWrite(name) { if (name === failedName) throw new Error(`DISK_FIXTURE: ${name}`); } } });
  const initial = await engine.snapshot(), observed = []; const off = engine.subscribe(view => observed.push(view)); t.after(off);
  failedName = 'learning/state'; await assert.rejects(action(engine, { type: 'learning.import', title: '不应假成功的虚构材料', kind: 'text', text: '虚构来源正文。' }), /DISK_FIXTURE/);
  assert.equal((await engine.snapshot()).learning.items.length, initial.learning.items.length); assert(!observed.some(view => /实际导入材料/.test(view.notice ?? '')));
  failedName = 'greeting/settings'; await assert.rejects(action(engine, configure(initial, { enabled: false, minIntervalMinutes: 6, dailyLimit: 2 })), /DISK_FIXTURE/);
  const after = await engine.snapshot(); assert.equal(after.greeting.enabled, initial.greeting.enabled); assert.equal(after.greeting.minIntervalMinutes, initial.greeting.minIntervalMinutes);
  assert(!observed.some(view => /设置已保存/.test(view.notice ?? ''))); failedName = undefined;
  assert.equal((await action(engine, { type: 'learning.import', title: '正常虚构材料', kind: 'text', text: '虚构来源正文。' })).learning.items.length, 1);
});
test('a stale restore preview cannot overwrite chat that arrived after preview', async t => {
  const { engine } = await fixture(t); const exported = await engine.exportBackup(), preview = JSON.parse(await engine.previewRestore(exported));
  await engine.chat('预览以后新保存的虚构对话', 'local'); const before = await engine.snapshot();
  await assert.rejects(engine.restoreBackup(exported, preview.fingerprint), /STALE_RESTORE|预览后变化/); const after = await engine.snapshot();
  assert.equal(after.chat.total, before.chat.total); assert.equal(after.chat.messages[0].text, '预览以后新保存的虚构对话'); assert.equal(after.revision, before.revision);
});
test('restore refuses an active chat without cancelling it, and the reply can still finish', async t => {
  const fake = controlledModel(); const { engine } = await fixture(t, { model: fake.model }); const exported = await engine.exportBackup(), preview = JSON.parse(await engine.previewRestore(exported));
  const reply = engine.chat('不能被恢复操作偷偷取消的虚构输入', 'model'); const call = await fake.waitForCall(1);
  await assert.rejects(engine.restoreBackup(exported, preview.fingerprint), /CHAT_BUSY/); call.resolve('原聊天照常完成');
  const completed = await reply; assert.equal(completed.chat.messages.at(-1).text, '原聊天照常完成'); assert.equal(completed.status, 'done');
});
test('a short restore preview pause keeps background lease ticks from invalidating human review immediately', async t => {
  let clock = Date.UTC(2026, 10, 29, 4, 0); const { engine } = await fixture(t, { clock: () => clock });
  const exported = await engine.exportBackup(), preview = JSON.parse(await engine.previewRestore(exported)); clock += 60000;
  await engine.tick(); const restored = await engine.restoreBackup(exported, preview.fingerprint);
  assert.equal(restored.chat.total, 0); assert.match(restored.notice, /备份已恢复/);
});
test('post-commit revision write failure reports the committed restore truthfully and restored history survives restart', async t => {
  let failureEnabled = false, backupRevision = Infinity; const failedWrites = [];
  const { engine, make } = await fixture(t, { storageHooks: { beforeWrite(name, payload) {
    // The backup's old app document must stage successfully. Fail only the newer
    // revision notification written after the replacement generation is committed.
    if (failureEnabled && name === 'app/state' && payload.revision > backupRevision) { failedWrites.push(payload.revision); throw new Error('DISK_FULL_FIXTURE: post-commit revision'); }
  } } });
  await engine.chat('旧备份中确实存在的虚构对话', 'local'); const exported = await engine.exportBackup();
  backupRevision = JSON.parse(exported).files.find(file => file.name === 'app/state').payload.revision;
  await engine.chat('恢复后不应继续显示的后续虚构对话', 'local'); await action(engine, { type: 'pet', interaction: 'wave' });
  const before = await engine.snapshot(), preview = JSON.parse(await engine.previewRestore(exported)); assert.equal(before.chat.total, 4);
  failureEnabled = true; const restored = await engine.restoreBackup(exported, preview.fingerprint);
  assert(failedWrites.length > 0, 'The injected failure must hit the post-commit app write.'); assert.equal(restored.chat.total, 2);
  assert.equal(restored.chat.messages[0].text, '旧备份中确实存在的虚构对话'); assert(restored.revision > before.revision);
  assert.match(restored.notice, /恢复已提交.*版本提示未能落盘/); assert.doesNotMatch(restored.notice, /已回滚|回滚成功|原数据.*保留|数据全保留/);
  failureEnabled = false; await engine.dispose(); const restarted = await make(); const reopened = await restarted.snapshot();
  assert.equal(reopened.chat.total, 2); assert.equal(reopened.chat.messages[0].text, '旧备份中确实存在的虚构对话');
  assert(!reopened.chat.messages.some(message => message.text.includes('恢复后不应继续显示的后续虚构对话')));
});
