import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrivateStore } from '../lib/Storage.js';
import { PersonalityRepository } from '../lib/Personality.js';
import { MemoryRepository } from '../lib/Memory.js';

async function fixture(t, hooks = {}) {
  const path = await mkdtemp(join(tmpdir(), 'whale-memory-')); t.after(() => rm(path, { recursive: true, force: true }));
  const store = new PrivateStore(path, hooks); await store.init(); const personality = new PersonalityRepository(store); await personality.init();
  const memory = new MemoryRepository(store); await memory.init(); return { path, store, personality, memory };
}
async function turn(memory, text = '虚构用户喜欢雨声。', version = 1) {
  const user = await memory.append('main', 'user', text, { personalityVersion: version });
  const assistant = await memory.append('main', 'assistant', '根据这条实际记录回应。', { personalityVersion: version, unitId: user.unitId });
  return [user, assistant];
}
test('original history survives restart and pages bounded records without depending on the derived index', async t => {
  const { path, memory } = await fixture(t); const messages = [];
  for (let i = 0; i < 8; i++) messages.push(...await turn(memory, `虚构轮次 ${i}`));
  await writeFile(join(path, 'memory/index.json'), 'broken-derived-index');
  const restarted = new MemoryRepository(new PrivateStore(path));
  const page = await restarted.history('main', 5, 3); assert.equal(page.total, 16); assert.equal(page.messages.length, 3); assert.equal(page.messages[0].id, messages[5].id);
  await assert.rejects(restarted.history('main', 0, 1000), { code: 'INVALID_PAGE' });
  const rebuilt = await restarted.rebuildIndex(); assert.equal(rebuilt.messages, 16); assert.deepEqual(rebuilt.diagnostics, []);
  assert.equal((await restarted.history('main', 15, 1)).messages[0].text, messages[15].text);
});
test('a failure after durable original write keeps the original and reports the uncommitted message during index rebuild', async t => {
  let fail = false;
  const { store, memory } = await fixture(t, { beforeWrite(name) { if (fail && name === 'branches/main') throw new Error('simulated manifest failure'); } });
  fail = true;
  await assert.rejects(memory.append('main', 'user', '虚构未提交原文，不能丢。', { personalityVersion: 1 }), /manifest failure/);
  fail = false;
  assert.equal((await memory.history('main')).total, 0);
  const rebuilt = await memory.rebuildIndex(); assert.equal(rebuilt.orphanMessageIds.length, 1);
  assert.equal((await memory.getMessage(rebuilt.orphanMessageIds[0])).text, '虚构未提交原文，不能丢。');
  assert.equal((await store.list('messages')).length, 1);
});
test('archive is version-bound: concurrent messages reject stale summary without shrinking or losing originals', async t => {
  const { memory } = await fixture(t); await turn(memory);
  const draft = await memory.prepareArchive('main', { personalityVersion: 1, model: { model: 'fixture', maxTokens: 200 } });
  await memory.append('main', 'user', '归档生成期间的新消息。', { personalityVersion: 1 });
  await assert.rejects(memory.archive(draft, '过期摘要'), { code: 'STALE_ARCHIVE' });
  assert.equal((await memory.history('main')).total, 3); assert.equal((await memory.getBranch('main')).archivedMessageCount, 0);
});
test('archive write failure and cancellation preserve raw records and the previously published branch', async t => {
  let failCheckpoint = false;
  const { store, memory } = await fixture(t, { beforeWrite(name) { if (failCheckpoint && name.startsWith('checkpoints/')) throw new Error('checkpoint disk failure'); } });
  await turn(memory); const draft = await memory.prepareArchive('main', { personalityVersion: 1 });
  failCheckpoint = true; await assert.rejects(memory.archive(draft, '应当失败的摘要'), /disk failure/); failCheckpoint = false;
  assert.equal((await memory.getBranch('main')).archivedMessageCount, 0); assert.equal((await memory.history('main')).total, 2);
  const abort = new AbortController(); abort.abort(); await assert.rejects(memory.archive(draft, '取消的摘要', { signal: abort.signal }), { name: 'AbortError' });
  assert.equal((await store.list('messages')).length, 2); assert.equal((await memory.listCheckpoints('main')).length, 0);
});
test('cancelling after the checkpoint file is staged never publishes the new checkpoint or reduces the original range', async t => {
  const abort = new AbortController(); let cancelDuringWrite = false;
  const { store, memory } = await fixture(t, { beforeWrite(name) { if (cancelDuringWrite && name.startsWith('checkpoints/')) abort.abort(); } });
  await turn(memory); const draft = await memory.prepareArchive('main', { personalityVersion: 1 }); cancelDuringWrite = true;
  await assert.rejects(memory.archive(draft, '已写入候选文件但尚未提交的摘要', { signal: abort.signal }), { name: 'AbortError' });
  const branch = await memory.getBranch('main'); assert.equal(branch.archivedMessageCount, 0); assert.deepEqual(branch.checkpointIds, []);
  assert.equal((await store.list('messages')).length, 2); assert.equal((await memory.context('main')).messages.length, 2);
});
test('a checkpoint freezes original ranges, personality, memory, attachments and context assembly metadata', async t => {
  const { memory } = await fixture(t); const [user] = await turn(memory);
  const fact = await memory.remember('main', '虚构偏好：雨声', [user.id]);
  const context = await memory.context('main', { personalityVersion: 1, query: '雨声' }); context.manifest.knowledge = ['external-fiction-card'];
  const draft = await memory.prepareArchive('main', { personalityVersion: 1, contextManifest: context.manifest, model: { provider: 'fixture', model: 'no-network' } });
  const checkpoint = await memory.archive(draft, '用户确认过喜欢雨声。', { title: '第一章', method: 'user-authored' });
  assert.equal(checkpoint.personalityVersion, 1); assert.equal(checkpoint.memoryVersion, 1); assert.equal(checkpoint.memoryRefs[fact.factId], fact.id);
  assert.deepEqual(checkpoint.contextManifest.knowledge, ['external-fiction-card']); assert.equal(checkpoint.model.model, 'no-network');
  assert.equal((await memory.history('main')).total, 2); assert.equal((await memory.context('main')).summaries[0].method, 'user-authored');
});
test('continuing a checkpoint creates a separate branch and excludes future messages and corrected future memory', async t => {
  const { memory } = await fixture(t); const [user] = await turn(memory); const oldFact = await memory.remember('main', '虚构偏好：雨声', [user.id]);
  const checkpoint = await memory.archive(await memory.prepareArchive('main', { personalityVersion: 1 }), '第一章原文摘要');
  await turn(memory, '后来发生：虚构用户改为喜欢雪声。'); await memory.correct('main', oldFact.factId, '虚构偏好：雪声');
  const child = await memory.continueFromCheckpoint(checkpoint.id);
  const context = await memory.context(child.id, { personalityVersion: 9 });
  assert.equal(context.personalityVersion, 1); assert.equal(context.memories[0].text, '虚构偏好：雨声'); assert.equal((await memory.history(child.id)).total, 2);
  assert.equal((await memory.history('main')).total, 4);
  const currentPreferences = await memory.continueFromCheckpoint(checkpoint.id, { adoptCurrentPreferences: true, personalityVersion: 3 });
  assert.equal((await memory.context(currentPreferences.id, { personalityVersion: 3 })).personalityVersion, 3);
  assert.equal((await memory.diary(currentPreferences.id))[0].text, '虚构偏好：雨声');
});
test('successive chapters summarize new originals, preserving prior chapters rather than repeatedly summarizing summaries', async t => {
  const { memory, store } = await fixture(t); const first = await turn(memory, '第一章原文');
  const firstCp = await memory.archive(await memory.prepareArchive('main', { personalityVersion: 1 }), '第一章摘要');
  const second = await turn(memory, '第二章原文'); const draft = await memory.prepareArchive('main', { personalityVersion: 1 });
  assert.deepEqual(draft.sourceMessageIds, second.map(message => message.id));
  const secondCp = await memory.archive(draft, '第二章摘要'); assert.deepEqual(secondCp.summaryIds, [firstCp.summaryId, secondCp.summaryId]);
  const saved = await store.readRequired(`summaries/${secondCp.summaryId}`); assert.deepEqual(saved.sourceMessageIds, second.map(message => message.id));
  assert.equal((await memory.getMessage(first[0].id)).text, '第一章原文');
});
test('forgetting suppresses retrieval across branches, including sourced summaries, while original history remains explicit', async t => {
  const { memory } = await fixture(t); const [user] = await turn(memory, '虚构事实：喜欢蓝灯。'); const fact = await memory.remember('main', '虚构偏好：蓝灯', [user.id]);
  const checkpoint = await memory.archive(await memory.prepareArchive('main', { personalityVersion: 1 }), '虚构用户喜欢蓝灯。'); const child = await memory.continueFromCheckpoint(checkpoint.id);
  await memory.forget('main', fact.factId);
  assert.deepEqual(await memory.diary('main'), []); assert.deepEqual(await memory.diary(child.id), []);
  const context = await memory.context(child.id); assert.deepEqual(context.memories, []); assert.deepEqual(context.summaries, []); assert.deepEqual(context.messages, []);
  assert.match((await memory.history('main')).messages[0].text, /蓝灯/);
  await assert.rejects(memory.correct('main', fact.factId, '试图隐式复活'), { code: 'FORGOTTEN_MEMORY' });
});
test('budget includes fixed prompt and output reserve and never splits a complete recent user/assistant unit', async t => {
  const { memory } = await fixture(t);
  for (let i = 0; i < 6; i++) await turn(memory, '用户正文'.repeat(20));
  const context = await memory.context('main', { maxCharacters: 1000, fixedPromptCharacters: 300, outputReserve: 300 });
  assert(context.manifest.budget.selectedCharacters <= 400); assert.equal(context.messages[0].role, 'user');
  assert.equal(context.messages.at(-1).role, 'assistant'); assert.equal(context.messages.length % 2, 0);
  for (let index = 0; index < context.messages.length; index += 2) assert.equal(context.messages[index].unitId, context.messages[index + 1].unitId);
  await assert.rejects(memory.context('main', { maxCharacters: 1000, fixedPromptCharacters: 800, outputReserve: 300 }), { code: 'CONTEXT_BUDGET' });
});
test('memory facts require real sources, malformed archive ranges are rejected, and checksum corruption is diagnosed without deleting originals', async t => {
  const { memory, path } = await fixture(t); await turn(memory);
  await assert.rejects(memory.remember('main', '无来源断言', ['not-a-real-message']), { code: 'INVALID_MEMORY_SOURCE' });
  const draft = await memory.prepareArchive('main', { personalityVersion: 1 }); draft.sourceMessageIds.reverse();
  await assert.rejects(memory.archive(draft, '伪造范围'), { code: 'STALE_ARCHIVE' });
  const branchPath = join(path, 'branches/main.json'); const corrupted = '{"format":"wrong","payload":{"messageIds":[]}}'; await writeFile(branchPath, corrupted);
  await assert.rejects(memory.history('main'), { code: 'CORRUPT_RECORD' }); assert.equal(await readFile(branchPath, 'utf8'), corrupted);
});
test('private store rejects traversal and symlink paths and serializes concurrent read-modify-write operations', async t => {
  const { store, path } = await fixture(t); await assert.rejects(store.write('../outside', {}), { code: 'UNSAFE_RECORD_PATH' });
  const outside = await mkdtemp(join(tmpdir(), 'whale-outside-')); t.after(() => rm(outside, { recursive: true, force: true }));
  await symlink(outside, join(path, 'escape')); await assert.rejects(store.write('escape/value', {}), { code: 'UNSAFE_RECORD_PATH' });
  await store.write('counter/value', { count: 0 });
  await Promise.all(Array.from({ length: 20 }, () => store.transaction(async tx => { const current = await tx.readRequired('counter/value'); await tx.write('counter/value', { count: current.count + 1 }); })));
  assert.equal((await store.readRequired('counter/value')).count, 20);
});
