import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, rename, writeFile, access } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrivateStore, digest } from '../lib/Storage.js';
import { PersonalityRepository } from '../lib/Personality.js';
import { MemoryRepository } from '../lib/Memory.js';
import { BackupManager } from '../lib/Backup.js';
import { createRoom } from '../lib/Room.js';

async function fixture(t, hooks = {}) {
  const path = await mkdtemp(join(tmpdir(), 'whale-backup-')); t.after(() => rm(path, { recursive: true, force: true }));
  const store = new PrivateStore(path, hooks); await store.init(); const personality = new PersonalityRepository(store); await personality.init();
  const memory = new MemoryRepository(store); await memory.init(); await store.write('room/state', createRoom());
  return { store, personality, memory, backup: new BackupManager(store) };
}
test('backup manifests enumerate hashed saved records, preview restoration, restore a snapshot and preserve original branch sources', async t => {
  const { store, personality, memory, backup } = await fixture(t);
  const user = await memory.append('main', 'user', '虚构材料：用户提到 password 一词，不是结构化凭据。', { personalityVersion: 1 });
  await memory.append('main', 'assistant', '本地虚构回应', { personalityVersion: 1, unitId: user.unitId });
  await memory.remember('main', '虚构用户偏好雨声', [user.id]);
  const exported = await backup.export(); const parsed = JSON.parse(exported);
  assert.equal(parsed.format, 'whale-haven-backup'); assert.equal(parsed.scope.credentials, false); assert(!parsed.files.some(file => file.name === 'memory/index'));
  assert(parsed.files.every(file => file.sha256 === digest(JSON.stringify(file.payload))));
  await personality.save({ ...await personality.current(), name: '后来的人格' });
  const preview = await backup.preview(exported); assert.equal(preview.counts.messages, 2); assert(preview.files.every(file => file.path.endsWith('.json') && file.bytes > 0));
  assert(preview.warnings.some(warning => warning.includes('旧备份')));
  await backup.restore(exported, preview.fingerprint);
  assert.equal((await new PersonalityRepository(store).current()).version, 1);
  assert.equal((await new MemoryRepository(store).history('main')).total, 2);
  assert.equal((await new MemoryRepository(store).diary('main'))[0].sourceMessageIds[0], user.id);
});
test('restore refuses a stale preview after local changes and refuses a different backup under the same confirmation token', async t => {
  const { backup, memory } = await fixture(t); const exported = await backup.export(); const preview = await backup.preview(exported);
  await memory.append('main', 'user', '预览之后的新原文', { personalityVersion: 1 });
  await assert.rejects(backup.restore(exported, preview.fingerprint), { code: 'STALE_RESTORE' });
  const currentPreview = await backup.preview(exported); const changedBackup = JSON.parse(exported); changedBackup.createdAt = new Date(Date.now() + 1000).toISOString();
  await assert.rejects(backup.restore(JSON.stringify(changedBackup), currentPreview.fingerprint), { code: 'STALE_RESTORE' });
  assert.equal((await memory.history('main')).total, 1);
});
test('restore rolls back a failed directory swap and retains all live data', async t => {
  let failSwap = false; const { store, backup, memory } = await fixture(t, { beforeReplaceCommit() { if (failSwap) throw new Error('simulated crash before rename commit'); } });
  const exported = await backup.export(); await memory.append('main', 'user', '必须保留的当前原文', { personalityVersion: 1 });
  const preview = await backup.preview(exported), before = await store.fingerprint(); failSwap = true;
  await assert.rejects(backup.restore(exported, preview.fingerprint), { code: 'RESTORE_FAILED' }); failSwap = false;
  assert.equal(await store.fingerprint(), before); assert.equal((await memory.history('main')).messages[0].text, '必须保留的当前原文');
});
test('startup recovers an uncommitted restore after a crash between directory renames instead of creating an empty store', async t => {
  for (const installedNew of [false, true]) {
    const path = await mkdtemp(join(tmpdir(), 'whale-crash-'));
    const previous = path + `.previous-${randomUUID()}`, stage = path + `.restore-${randomUUID()}`, journal = path + '.restore-journal.json';
    t.after(async () => { for (const item of [path, previous, stage, journal]) await rm(item, { recursive: true, force: true }); });
    const oldStore = new PrivateStore(path); await oldStore.init(); await oldStore.write('fixture/value', { text: '崩溃前的可靠原文' });
    const newStore = new PrivateStore(stage); await newStore.init(); await newStore.write('fixture/value', { text: '尚未提交的恢复内容' });
    await writeFile(journal, JSON.stringify({ format: 'whale-haven-restore', version: 1, root: path, previous, stage, phase: 'prepared' }));
    await rename(path, previous); if (installedNew) await rename(stage, path);
    const restarted = new PrivateStore(path); await restarted.init();
    assert.equal((await restarted.readRequired('fixture/value')).text, '崩溃前的可靠原文');
    await assert.rejects(access(journal), { code: 'ENOENT' });
  }
});
test('startup completes cleanup of a durably committed restore and rejects a forged recovery path', async t => {
  const path = await mkdtemp(join(tmpdir(), 'whale-committed-'));
  const previous = path + `.previous-${randomUUID()}`, stage = path + `.restore-${randomUUID()}`, journal = path + '.restore-journal.json';
  t.after(async () => { for (const item of [path, previous, stage, journal]) await rm(item, { recursive: true, force: true }); });
  const oldStore = new PrivateStore(path); await oldStore.init(); await oldStore.write('fixture/value', { text: '旧数据' });
  const staged = new PrivateStore(stage); await staged.init(); await staged.write('fixture/value', { text: '已提交的新数据' });
  await rename(path, previous); await rename(stage, path);
  await writeFile(journal, JSON.stringify({ format: 'whale-haven-restore', version: 1, root: path, previous, stage, phase: 'committed' }));
  const restarted = new PrivateStore(path); await restarted.init(); assert.equal((await restarted.readRequired('fixture/value')).text, '已提交的新数据');
  await assert.rejects(access(previous), { code: 'ENOENT' });
  await writeFile(journal, JSON.stringify({ format: 'whale-haven-restore', version: 1, root: path, previous: '/', stage, phase: 'prepared' }));
  await assert.rejects(new PrivateStore(path).init(), { code: 'CORRUPT_RESTORE_JOURNAL' });
  assert.equal((await restarted.readRequired('fixture/value')).text, '已提交的新数据');
});
test('backup rejects corruption, incompatible versions, traversal, duplicates, invalid references and malformed room commands before writing', async t => {
  const { backup, store } = await fixture(t); const original = await backup.export(), before = await store.fingerprint();
  for (const mutate of [
    value => { value.version = 999; },
    value => { value.files[0].sha256 = 'forged'; },
    value => { value.files[0].name = '../outside'; },
    value => { value.files.push(value.files[0]); },
    value => { const file = value.files.find(item => item.name === 'branches/main'); file.payload.messageIds = ['missing-message']; file.sha256 = digest(JSON.stringify(file.payload)); },
    value => { const file = value.files.find(item => item.name === 'room/state'); file.payload.undo = [{ type: 'remove', id: 'does-not-exist' }]; file.sha256 = digest(JSON.stringify(file.payload)); },
  ]) {
    const changed = JSON.parse(original); mutate(changed); await assert.rejects(backup.preview(JSON.stringify(changed)));
    assert.equal(await store.fingerprint(), before);
  }
});
test('backup refuses structured credentials while ordinary conversation words remain valid', async t => {
  const { backup, store, memory } = await fixture(t); await memory.append('main', 'user', '小说里写着 apiKey/password 这样的词。', { personalityVersion: 1 });
  await assert.doesNotReject(backup.export());
  await store.write('app/state', { version: 1, revision: 1, branchId: 'main', apiKey: 'fictional-secret-do-not-export' });
  await assert.rejects(backup.export(), { code: 'CREDENTIALS_IN_BACKUP' });
});
