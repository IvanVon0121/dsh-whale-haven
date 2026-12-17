import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { WhaleEngine } from '../lib/index.js';
import { clientModule, deferred } from './client-loader.mjs';

const { actionGroups, ActionRouter, drawFurniture, furniture3DCatalog } = await clientModule(`
  export * from './src/actions.ts';
  export * from './src/host/actions/ActionRouter.ts';
  export * from './src/client/scene/FurniturePainters.ts';
  export * from './src/domain/Room3D.ts';
`, { structuredClone, TextEncoder, TextDecoder });

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'whale-extensions-'));
  const engine = new WhaleEngine(dir, options);
  t.after(async () => {
    try { await engine.dispose(); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  await engine.init();
  const act = (type, fields = {}) => engine.act(JSON.stringify({ type, ...fields }));
  return { engine, act };
}

test('the router detects incomplete modules at startup and only invokes validated, exact actions', async () => {
  const calls = [];
  const modules = Object.fromEntries(Object.keys(actionGroups).map(key =>
    [key, async action => calls.push([key, action.type])]));
  assert.throws(() => new ActionRouter({ ...modules, learning: {} }), /missing action handler: learning\./);
  assert.throws(() => new ActionRouter({ ...modules, room: undefined }), /missing action handler: room\./);
  const router = new ActionRouter(modules);
  for (const bad of [
    { type: 'scene.save.extra' }, { type: 'scene.save', extra: 1 }, { type: 'constructor' },
    { type: 'scene.add', kind: 'constructor' }, { type: 'room.add', kind: '__proto__' },
    { type: 'focus.start', minutes: -5 }, { type: 'book.read', id: '', mode: 'model' },
  ]) await assert.rejects(router.dispatch(JSON.stringify(bad)));
  await assert.rejects(router.dispatch(' '.repeat(300001)), /ACTION_LIMIT/);
  await router.dispatch('{"type":"scene.save"}');
  await router.dispatch('{"type":"learning.search","query":"abc"}');
  assert.deepEqual(calls, [['scene', 'scene.save'], ['learning', 'learning.search']]);
});

test('injected room and hotspot providers receive copies and invalid batches do not remove siblings', async t => {
  const hotspot = { id: 'hotspot-ok', label: '测试', x: -5, z: 4, radius: 0.45, interaction: 'rest' };
  const { engine } = await fixture(t, {
    roomRenderer: { async render(state) { state.furniture.length = 0; return '<svg id="fixture"/>'; } },
    hotspotProviders: [
      { id: 'before', provide: room => { room.character.x = 99; return [hotspot]; } },
      { id: 'broken', provide: () => [{ ...hotspot, id: 'discard' }, { ...hotspot, id: 'bad', radius: -1 }] },
      { id: 'after', provide: () => [{ ...hotspot, id: 'hotspot-after' }] },
    ],
  });
  for (let i = 0; i < 2; i++) {
    const { room, scene } = await engine.snapshot();
    assert.equal(room.svg, '<svg id="fixture"/>');
    assert.ok(room.furniture.length > 0);
    assert.notEqual(scene.room.character.x, 99);
    const ids = scene.hotspots.map(h => h.id);
    assert.ok(ids.includes('hotspot-ok') && ids.includes('hotspot-after'));
    assert.ok(!ids.includes('discard') && !ids.includes('bad'));
    assert.match(scene.error, /ROOM_HOTSPOT_INVALID/);
  }
});

test('a rejected app write preserves the last published query and revision and does not poison the queue', async t => {
  let fail = false;
  const { engine, act } = await fixture(t, { storageHooks: {
    beforeWrite(name) { if (fail && name === 'app/state') throw new Error('storage failure'); },
  } });
  const before = await act('learning.search', { query: 'saved' });
  const events = [];
  const unsubscribe = engine.subscribe(view => events.push(view.learning.query));
  fail = true;
  await assert.rejects(act('learning.search', { query: 'lost' }), /storage failure/);
  const after = await engine.snapshot();
  assert.equal(after.revision, before.revision);
  assert.equal(after.learning.query, 'saved');
  assert.deepEqual(events, []);
  fail = false;
  await act('learning.search', { query: 'next' });
  assert.deepEqual(events, ['next']);
  unsubscribe();
});

test('a slow injected PDF parser leaves cancellation available and its late answer is discarded', { timeout: 5000 }, async t => {
  const started = deferred(), release = deferred();
  const { engine, act } = await fixture(t, { pdf: {
    async extract(bytes, signal) { started.resolve(signal); await release.promise; return { pages: ['late'] }; },
    async dispose() { release.resolve(); },
  } });
  const raw = Buffer.from('%PDF-1.4\nplaceholder');
  const start = await act('book.upload.start', {
    name: 'sample.pdf', bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex'),
  });
  const { uploadId } = start.books.upload;
  await act('book.upload.chunk', { uploadId, offset: 0, base64: raw.toString('base64') });
  const finish = act('book.upload.finish', { uploadId, title: 'fixture' });
  const signal = await started.promise;
  const cancelled = await act('book.upload.cancel', { uploadId });
  assert.equal(signal.aborted, true);
  assert.equal(cancelled.books.upload, undefined);
  release.resolve();
  await assert.rejects(finish, { name: 'AbortError' });
  assert.equal((await engine.snapshot()).books.items.length, 0);
});

test('model identity failure cannot leave the chat locked or disable offline tools', async t => {
  const { engine, act } = await fixture(t);
  engine.setModel({ identity() { throw new Error('no identity'); } });
  await assert.rejects(engine.chat('test', 'model'), /no identity/);
  const snapshot = await act('learning.search', { query: 'local' });
  assert.equal(snapshot.environment.modelRequestActive, false);
  assert.equal(snapshot.model.available, false);
  assert.equal(snapshot.chat.messages.length, 0);
  assert.equal((await engine.chat('离线', 'local')).status, 'done');
});

test('every furniture kind supports both quality modes and new kinds have a size-aware fallback', () => {
  for (const lowQuality of [false, true]) {
    for (const [kind, spec] of Object.entries(furniture3DCatalog)) {
      const shapes = [];
      const primitive = (color, ...args) => { assert.ok(args.every(Number.isFinite)); shapes.push(color); };
      drawFurniture(kind, spec, { lowQuality, box: primitive, round: primitive, ball: primitive });
      assert.ok(shapes.length, kind);
      if (kind === 'desk') assert.equal(shapes.length, 8);
      if (kind === 'plant') assert.equal(shapes.length, lowQuality ? 5 : 8);
    }
  }
  const boxes = [];
  drawFurniture('sample-new-kind', { color: '#123456', width: 3, height: 2, depth: 4 }, {
    box: (...args) => boxes.push(args),
  });
  assert.deepEqual(boxes, [['#123456', 3, 2, 4, 0, 1, 0]]);
});

test('browser and host runtime imports stay separate and local dependency graphs are acyclic', async () => {
  for (const [platform, entry] of [['browser', 'src/client/index.tsx'], ['node', 'src/index.ts']]) {
    const { metafile: { inputs } } = await build({
      absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
      entryPoints: [entry], bundle: true, write: false, platform, format: 'esm', packages: 'external',
      loader: { '.png': 'dataurl', '.webp': 'dataurl' }, jsx: 'automatic', metafile: true,
    });
    const visited = new Set(), active = new Set();
    function visit(path) {
      if (visited.has(path)) return;
      assert.ok(!active.has(path), [...active, path].join(' -> '));
      active.add(path);
      for (const dep of inputs[path].imports) {
        if (dep.external) continue;
        if (path.startsWith('src/') && dep.path.startsWith('../')) {
          assert.equal(path, 'src/host/SvgRoomRenderer.ts');
          assert.match(dep.path, /^\.\.\/\.\.\/src\/api\//);
        }
        if (dep.path === 'src/host/DshWhaleModel.ts') assert.equal(path, 'src/host/WhaleHavenService.ts');
        if (path.startsWith('src/domain/')) assert.doesNotMatch(dep.path, /^(?:\.\.\/|src\/(?:host|client)\/)/);
        visit(dep.path);
      }
      active.delete(path);
      visited.add(path);
    }
    for (const file of Object.keys(inputs)) {
      if (platform === 'browser') assert.doesNotMatch(file, /^(?:\.\.\/|src\/host\/|src\/actions\.ts$)/);
      else assert.doesNotMatch(file, /^src\/client\//);
      visit(file);
    }
  }
});

test('one faulty adapter cannot prevent lease release or trigger repeated disposal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'whale-cleanup-'));
  let closed = 0;
  const first = new WhaleEngine(dir, { pdf: {
    async extract() { throw new Error('unexpected read'); },
    async dispose() { closed++; throw new Error('adapter close failed'); },
  } });
  const next = new WhaleEngine(dir);
  try {
    await first.init();
    const closing = first.dispose();
    assert.equal(first.dispose(), closing);
    await assert.rejects(closing, error => error instanceof AggregateError && error.errors[0].message === 'adapter close failed');
    assert.equal(closed, 1);
    await next.init();
    assert.equal((await next.snapshot()).chat.branchId, 'main');
  } finally {
    await first.dispose().catch(() => {});
    await next.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('late replies from a model ignoring abort are charged according to reported usage and never saved as answers', { timeout: 5000 }, async t => {
  const started = deferred(), release = deferred();
  const { engine } = await fixture(t, { model: {
    identity: () => ({ provider: 'fixture', model: 'offline' }),
    async reply(input, signal, onText, maxOutput, identity, audit) {
      const receipt = {
        ...identity, requestId: audit.requestId, startedAt: Date.now(),
        estimate: { method: 'fixture', inputTokens: 8, outputReserveTokens: 30, transportBytes: 18 },
        context: { personalityVersion: 1, messageCount: 1, summaryCount: 0, memoryCount: 0, knowledgeCount: 0 },
        sources: { memorySourceIds: [], summarySourceIds: [], knowledgeSources: [] },
      };
      await audit.onPrepared(receipt);
      await audit.onDispatch(receipt);
      started.resolve();
      await release.promise;
      return { ...identity, text: 'late reply', inputBytes: 18, metering: { actual: { inputTokens: 8, outputTokens: 4 } } };
    },
  } });
  const pending = engine.chat('测试取消', 'model');
  await Promise.race([started.promise, pending]);
  engine.cancel();
  release.resolve();
  await assert.rejects(pending, /CHAT_CANCELLED/);
  const { chat, usage } = await engine.snapshot();
  assert.equal(usage.recent[0].status, 'cancelled');
  assert.equal(usage.recent[0].actual.outputTokens, 4);
  assert.ok(!chat.messages.some(m => m.role === 'assistant'));
});

test('the native backup transfer limit uses UTF-8 byte size on preview and restore', async t => {
  const { engine } = await fixture(t);
  const oversized = '鲸'.repeat(8_000_001);
  await assert.rejects(engine.previewRestore(oversized), /BACKUP_TRANSFER_LIMIT/);
  await assert.rejects(engine.restoreBackup(oversized, 'unused'), /BACKUP_TRANSFER_LIMIT/);
  assert.ok((await engine.exportBackup()).length > 0);
});

test('separately bundled model adapters preserve failure details and usage across the engine boundary', async t => {
  const { DshWhaleModel } = await import('../lib/model.js');
  const model = new DshWhaleModel({
    async *stream() {
      yield { type: 'usage', usage: { inputTokens: 4, outputTokens: 2, totalTokens: 6 } };
      yield { type: 'text-delta', index: 0, text: '中断的回复' };
    },
  }, { currentSelection: () => ({ provider: 'local-fixture', model: 'offline' }) });
  const { engine } = await fixture(t, { model });
  await assert.rejects(engine.chat('测试', 'model'), /MODEL_INTERRUPTED/);
  const entry = (await engine.snapshot()).usage.recent[0];
  assert.equal(entry.status, 'failed');
  assert.equal(entry.failureCode, 'MODEL_INTERRUPTED');
  assert.equal(entry.actual.totalTokens, 6);
});
