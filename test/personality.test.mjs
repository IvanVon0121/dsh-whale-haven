import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrivateStore } from '../lib/Storage.js';
import { PersonalityRepository, DEFAULT_PROMPT } from '../lib/Personality.js';

test('personality versions survive restart; restoring appends a version and preserves the original', async t => {
  const path = await mkdtemp(join(tmpdir(), 'whale-personality-')); t.after(() => rm(path, { recursive: true, force: true }));
  const store = new PrivateStore(path); await store.init(); const repository = new PersonalityRepository(store);
  const first = await repository.init();
  const second = await repository.save({ ...first, name: '雨鲸', prompt: '虚构测试人格：简短回应。', energy: 'lively', verbosity: 'chatty', memeFrequency: 2 });
  assert.equal(second.version, 2); assert.equal(first.prompt, DEFAULT_PROMPT);
  const restarted = new PersonalityRepository(new PrivateStore(path));
  assert.equal((await restarted.current()).name, '雨鲸');
  const restored = await restarted.restore(first.version);
  assert.equal(restored.version, 3); assert.equal(restored.restoredFrom, 1); assert.equal(restored.prompt, DEFAULT_PROMPT);
  assert.equal((await restarted.get(2)).name, '雨鲸'); assert.equal((await restarted.list()).length, 3);
});
test('personality validation does not change current state; fixed previews are explicitly local templates', async t => {
  const path = await mkdtemp(join(tmpdir(), 'whale-personality-')); t.after(() => rm(path, { recursive: true, force: true }));
  const store = new PrivateStore(path); await store.init(); const repository = new PersonalityRepository(store); const first = await repository.init();
  await assert.rejects(repository.save({ ...first, prompt: '', memeFrequency: 999 }), { code: 'INVALID_PERSONALITY' });
  assert.equal((await repository.current()).version, 1);
  const preview = await repository.preview(); assert.equal(preview.method, 'local-template'); assert.equal(preview.inputs.length, 3); assert.equal(preview.outputs.length, 3);
  assert.match(preview.outputs[2], /不确定/);
});
