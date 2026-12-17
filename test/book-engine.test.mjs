import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WhaleEngine } from '../lib/index.js';
import { DshWhaleModel } from '../lib/model.js';
import { defaultLifeSettings } from '../lib/Life.js';

const action = (engine, value) => engine.act(JSON.stringify(value));
const sha = value => createHash('sha256').update(value).digest('hex');
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const measured = { inputTokens: 11, outputTokens: 7, totalTokens: 18 };

/** Small valid PDFs exercise the actual packaged parser, not filename-based text fixtures. */
function pdf(pages, padding = 0) {
  const objects = [null, '', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'], children = [];
  for (const body of pages) {
    const page = objects.length, content = page + 1; children.push(`${page} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`);
    const stream = `BT /F1 12 Tf 40 720 Td (${body.replace(/[\\()]/g, '\\$&')}) Tj ET`;
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>'; objects[2] = `<< /Type /Pages /Kids [${children.join(' ')}] /Count ${pages.length} >>`;
  let output = '%PDF-1.4\n' + (padding ? '%' + 'x'.repeat(padding) + '\n' : ''); const offsets = [];
  for (let i = 1; i < objects.length; i++) { offsets.push(Buffer.byteLength(output)); output += `${i} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length}\n0000000000 65535 f \n` + offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  return Buffer.from(output + `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
function offlineLlm(automatic = false) {
  const calls = [], waiters = [];
  return { calls,
    waitForCall(count) { if (calls.length >= count) return Promise.resolve(calls[count - 1]); const wait = deferred(); waiters.push({ count, wait }); return wait.promise; },
    stream(options) {
      const values = [], pending = []; let ended = false;
      const deliver = value => { const waiting = pending.shift(); if (waiting) waiting(value); else values.push(value); };
      const call = { options, push(chunk) { deliver({ value: chunk, done: false }); }, end() { ended = true; deliver({ done: true }); },
        complete(body = '仅依据本次真实摘录形成的离线阅读笔记。') { call.push({ type: 'text-delta', index: 0, text: body }); call.push({ type: 'usage', usage: measured }); call.push({ type: 'finish', reason: { kind: 'stop' } }); call.end(); } };
      calls.push(call); for (const waiter of waiters) if (calls.length >= waiter.count) waiter.wait.resolve(calls[waiter.count - 1]);
      if (automatic) call.complete();
      return { [Symbol.asyncIterator]() { return this; }, next() { if (values.length) return Promise.resolve(values.shift()); if (ended) return Promise.resolve({ done: true }); return new Promise(resolve => pending.push(resolve)); }, return() { ended = true; return Promise.resolve({ done: true }); } };
    } };
}
async function fixture(t, { withModel = false, automatic = false, storageHooks } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'whale-book-engine-')), engines = new Set(), llm = offlineLlm(automatic);
  let now = Date.parse('2026-12-02T09:00:00+08:00');
  const model = withModel ? new DshWhaleModel(llm, { currentSelection: () => ({ provider: 'offline-book-fixture', model: 'no-network' }) },
    { clock: () => now, estimateInput: () => ({ tokens: 100, method: 'offline-fixed-estimate' }) }) : undefined;
  const make = async () => { const engine = new WhaleEngine(join(folder, 'private'), { lease: false, clock: () => now, model, storageHooks }); engines.add(engine); await engine.init(); return engine; };
  t.after(async () => { for (const engine of engines) await engine.dispose(); await rm(folder, { recursive: true, force: true }); });
  return { engine: await make(), make, llm, get now() { return now; }, set now(value) { now = value; }, async close(engine) { await engine.dispose(); engines.delete(engine); } };
}
async function upload(engine, bytes, { finish = true } = {}) {
  let view = await action(engine, { type: 'book.upload.start', name: 'actual-fixture.pdf', bytes: bytes.length, sha256: sha(bytes) });
  const ticket = view.books.upload;
  for (let offset = 0; offset < bytes.length; offset += ticket.chunkBytes) {
    view = await action(engine, { type: 'book.upload.chunk', uploadId: ticket.uploadId, offset, base64: bytes.subarray(offset, offset + ticket.chunkBytes).toString('base64') });
    assert.equal(view.books.upload.received, Math.min(bytes.length, offset + ticket.chunkBytes));
  }
  return finish ? action(engine, { type: 'book.upload.finish', uploadId: ticket.uploadId, title: '真实测试 PDF' }) : ticket;
}
async function addText(engine, body = '实际外部材料。'.repeat(1800), title = '文字材料测试') {
  const inbox = await action(engine, { type: 'learning.import', title, kind: 'text', text: body });
  const item = inbox.learning.items.find(item => item.title === title && !item.favorite);
  const view = await action(engine, { type: 'book.fromMaterial', id: item.id }); return view.books.items.at(-1);
}
async function visible(f, engine = f.engine) { await action(engine, { type: 'activity', clientId: 'book-engine-page', visible: true, roomVisible: true, typing: false, lastActiveAt: f.now }); }
async function finishReadActivity(f, onStarted) {
  await visible(f); await action(f.engine, { type: 'life.configure', settings: { ...defaultLifeSettings, enabled: true, modelEnabled: false } });
  await f.engine.checkLife(); const first = (await f.engine.snapshot()).life.active; assert.equal(first.kind, 'read');
  if (onStarted) await onStarted(first);
  for (let i = 0; i < 20; i++) {
    f.now += 30_000; await visible(f); await f.engine.checkLife();
    const event = (await f.engine.snapshot()).life.recent.find(item => item.id === first.id);
    if (event?.status === 'completed') return event;
  }
  assert.fail('The fixture reading activity did not finish within its observed interval.');
}

test('actual engine imports a multi-block PDF, reads source pages and restores exact book progress without raw PDF backups', { timeout: 15000 }, async t => {
  const f = await fixture(t), bytes = pdf(['First actual page.', 'Second actual page.', 'Third actual page.', 'Fourth actual page.'], 150000);
  assert(bytes.length > 128 * 1024);
  const imported = await upload(f.engine, bytes), book = imported.books.items[0];
  assert.equal(book.pageCount, 4); assert.equal(book.autoRead, false); assert.match(book.next.text, /First actual page/); assert.equal('pages' in book, false);
  const read = await action(f.engine, { type: 'book.read', id: book.id, mode: 'local' });
  assert.equal(read.books.items[0].page, 4); assert.equal(read.books.items[0].lastRead.mode, 'local'); assert.equal(f.llm.calls.length, 0);
  const backup = await f.engine.exportBackup(), parsed = JSON.parse(backup), stored = parsed.files.find(file => file.name === 'books/state');
  assert.equal(stored.payload.books[0].pages[3].text, 'Fourth actual page.'); assert.deepEqual(stored.payload.books[0].cursor, { page: 4, offset: 0 });
  assert(!parsed.files.some(file => /upload|raw-pdf|binary/.test(file.name))); assert(backup.length < bytes.length, 'Only extracted text/provenance, not the padded PDF binary, enters saved documents.');
  await action(f.engine, { type: 'book.remove', id: book.id });
  const preview = JSON.parse(await f.engine.previewRestore(backup)), restored = await f.engine.restoreBackup(backup, preview.fingerprint);
  assert.equal(restored.books.items[0].id, book.id); assert.equal(restored.books.items[0].page, 4);
  await f.close(f.engine); const restarted = await f.make(); assert.equal((await restarted.snapshot()).books.items[0].page, 4);
});
test('invalid PDF, cancelled parsing and excessive upload size never create a pretend book', { timeout: 15000 }, async t => {
  const f = await fixture(t);
  await assert.rejects(action(f.engine, { type: 'book.upload.start', name: 'large.pdf', bytes: 40 * 1024 * 1024 + 1, sha256: sha('large') }),
    error => /BOOK_UPLOAD_SIZE/.test(error.message) || error.issues?.some(issue => issue.code === 'too_big' && issue.path.join('.') === 'bytes' && issue.maximum === 40 * 1024 * 1024));
  await assert.rejects(upload(f.engine, Buffer.from('%PDF-1.4\nnot a valid document')), /PDF_CORRUPT/);
  assert.equal((await f.engine.snapshot()).books.items.length, 0);
  const ticket = await upload(f.engine, pdf(['This valid file will be cancelled.']), { finish: false });
  const parsing = action(f.engine, { type: 'book.upload.finish', uploadId: ticket.uploadId, title: '取消测试' });
  const rejected = assert.rejects(parsing, /PDF_CANCELLED|abort|取消/i);
  await action(f.engine, { type: 'book.upload.cancel', uploadId: ticket.uploadId }); await rejected;
  const view = await f.engine.snapshot(); assert.equal(view.books.items.length, 0); assert.equal(view.books.upload, undefined);
});
test('upload transactions block backup and metadata-only links cannot become book contents', async t => {
  const f = await fixture(t), bytes = pdf(['actual']);
  const ticket = await upload(f.engine, bytes, { finish: false });
  await assert.rejects(f.engine.exportBackup(), /BOOK_IMPORT_BUSY/);
  await action(f.engine, { type: 'book.upload.cancel', uploadId: ticket.uploadId });
  const inbox = await action(f.engine, { type: 'learning.import', title: '只是一条链接', kind: 'video-link', url: 'https://example.com/watch' });
  await assert.rejects(action(f.engine, { type: 'book.fromMaterial', id: inbox.learning.items[0].id }), /BOOK_NO_TEXT/);
  assert.equal((await f.engine.snapshot()).books.items.length, 0);
});
test('conversion of real imported text never splits a Unicode character between book paragraphs', async t => {
  const f = await fixture(t), body = 'a'.repeat(2999) + '😀' + 'b'.repeat(20);
  await addText(f.engine, body, 'Unicode原文');
  const saved = (await f.engine.store.readRequired('books/state')).books[0];
  assert.equal(saved.pages.map(page => page.text).join(''), body);
  assert(saved.pages.every(page => page.text.isWellFormed())); assert.equal(saved.source.sha256, sha(body));
});
test('real model adapter receives only the selected excerpt and records learning usage separately from chat', { timeout: 10000 }, async t => {
  const f = await fixture(t, { withModel: true, automatic: true });
  await f.engine.chat('PRIVATE_CHAT_EXCLUDED_FROM_BOOK_PROMPT', 'local');
  const book = await addText(f.engine, 'FIRST_SOURCE_EXCERPT '.repeat(400) + 'LATER_CHAPTER_EXCLUDED '.repeat(200));
  const before = await f.engine.snapshot(), done = await action(f.engine, { type: 'book.read', id: book.id, mode: 'model' });
  assert.equal(f.llm.calls.length, 1); const options = f.llm.calls[0].options;
  assert.equal(options.maxTokens, 400); assert.equal(options.tools, undefined); assert.match(options.system, /FIRST_SOURCE_EXCERPT/);
  assert.doesNotMatch(options.system, /PRIVATE_CHAT_EXCLUDED_FROM_BOOK_PROMPT|LATER_CHAPTER_EXCLUDED/);
  assert.match(options.system, /SHA256|外部/); assert.equal(done.chat.total, before.chat.total);
  assert.equal(done.books.items[0].lastRead.mode, 'model'); assert.equal(done.usage.byScope.learning.dispatches, 1);
  assert.equal(done.usage.byScope.learning.actualTokens, 18); assert.equal(done.usage.byScope.learning.estimatedReservationTokens, 500);
  assert.equal(done.usage.byScope['manual-chat'].dispatches, 0); assert.equal(done.contextReceipt.context.knowledgeCount, 1);
});
test('cancelled or interrupted model notes leave the previous cursor and no completed reading session', { timeout: 10000 }, async t => {
  const f = await fixture(t, { withModel: true }); const book = await addText(f.engine);
  const first = action(f.engine, { type: 'book.read', id: book.id, mode: 'model' }), cancelled = assert.rejects(first, /MODEL_CANCELLED|CHAT_CANCELLED/);
  const call = await f.llm.waitForCall(1); call.push({ type: 'text-delta', index: 0, text: '尚未完成的候选笔记' }); f.engine.cancel(); await cancelled;
  let view = await f.engine.snapshot(); assert.equal(view.books.items[0].offset, 0); assert.equal(view.books.items[0].page, 1); assert.equal(view.books.items[0].lastRead, undefined);
  const second = action(f.engine, { type: 'book.read', id: book.id, mode: 'model' }), failed = assert.rejects(second, /MODEL_INTERRUPTED/);
  const interrupted = await f.llm.waitForCall(2); interrupted.push({ type: 'text-delta', index: 0, text: '流中断片段' }); interrupted.end(); await failed;
  view = await f.engine.snapshot(); assert.equal(view.books.items[0].lastRead, undefined); assert.equal(view.books.items[0].page, 1);
  assert.equal((await f.engine.store.readRequired('books/state')).sessions.length, 0);
  assert.equal(view.usage.byScope.learning.cancelled, 1); assert.equal(view.usage.byScope.learning.failed, 1);
});
test('book document write failure keeps the prior visible cursor and allows a later successful retry', async t => {
  let fail = false; const f = await fixture(t, { storageHooks: { beforeWrite(name) { if (fail && name === 'books/state') throw new Error('BOOK_DISK_FIXTURE'); } } });
  const book = await addText(f.engine); fail = true;
  await assert.rejects(action(f.engine, { type: 'book.read', id: book.id, mode: 'local' }), /BOOK_DISK_FIXTURE/);
  assert.equal((await f.engine.snapshot()).books.items[0].page, 1); assert.equal((await f.engine.store.readRequired('books/state')).sessions.length, 0);
  fail = false; const done = await action(f.engine, { type: 'book.read', id: book.id, mode: 'local' }); assert(done.books.items[0].page > 1);
});
test('a pre-dispatch app write failure releases reading ownership and never strands the engine in CHAT_BUSY', { timeout: 10000 }, async t => {
  let fail = false; const f = await fixture(t, { withModel: true, storageHooks: { beforeWrite(name) { if (fail && name === 'app/state') throw new Error('BOOK_APP_DISK_FIXTURE'); } } });
  const book = await addText(f.engine); fail = true;
  await assert.rejects(action(f.engine, { type: 'book.read', id: book.id, mode: 'model' }), /BOOK_APP_DISK_FIXTURE/);
  assert.equal(f.llm.calls.length, 0); assert.equal((await f.engine.snapshot()).books.items[0].page, 1);
  fail = false; const retry = await action(f.engine, { type: 'book.read', id: book.id, mode: 'local' }); assert(retry.books.items[0].page > 1);
});
test('old backups without books remain restorable and malformed book cursors are rejected before replacement', async t => {
  const f = await fixture(t), book = await addText(f.engine), backup = JSON.parse(await f.engine.exportBackup());
  const bad = structuredClone(backup), file = bad.files.find(file => file.name === 'books/state');
  file.payload.books[0].cursor.offset = 999999; file.sha256 = sha(JSON.stringify(file.payload));
  await assert.rejects(f.engine.previewRestore(JSON.stringify(bad)), /BOOK_CURSOR_INVALID/);
  assert.equal((await f.engine.snapshot()).books.items[0].id, book.id);
  const legacy = JSON.stringify({ ...backup, files: backup.files.filter(file => file.name !== 'books/state') });
  const preview = JSON.parse(await f.engine.previewRestore(legacy)), restored = await f.engine.restoreBackup(legacy, preview.fingerprint);
  assert.equal(restored.books.items.length, 0);
});
test('a room reading animation does not consume book text without that book explicit auto-read opt-in', { timeout: 10000 }, async t => {
  const f = await fixture(t), book = await addText(f.engine); await finishReadActivity(f);
  const view = await f.engine.snapshot(); assert.equal(view.books.items[0].id, book.id); assert.equal(view.books.items[0].page, 1);
  assert.equal((await f.engine.store.readRequired('books/state')).sessions.length, 0); assert.equal(f.llm.calls.length, 0);
});
test('observed autonomous reading advances only an opted-in book once per completed activity, including after restart', { timeout: 10000 }, async t => {
  const f = await fixture(t), book = await addText(f.engine);
  await action(f.engine, { type: 'book.configure', id: book.id, autoRead: true }); const event = await finishReadActivity(f);
  const state = await f.engine.store.readRequired('books/state'); assert.equal(state.sessions.length, 1); assert.equal(state.sessions[0].requestId, event.id);
  const savedCursor = structuredClone(state.books[0].cursor); assert(savedCursor.page > 1);
  await f.engine.checkLife(); assert.deepEqual((await f.engine.store.readRequired('books/state')).books[0].cursor, savedCursor);
  await f.close(f.engine); const restarted = await f.make(); await visible(f, restarted); await restarted.checkLife();
  assert.deepEqual((await restarted.store.readRequired('books/state')).books[0].cursor, savedCursor);
  assert.equal((await restarted.store.readRequired('books/state')).sessions.length, 1); assert.equal(f.llm.calls.length, 0);
});
test('permission enabled after a reading activity started cannot retroactively consume that activity', { timeout: 10000 }, async t => {
  const f = await fixture(t), book = await addText(f.engine);
  await finishReadActivity(f, async () => {
    f.now += 1; await action(f.engine, { type: 'book.configure', id: book.id, autoRead: true });
  });
  const saved = await f.engine.store.readRequired('books/state'); assert.equal(saved.books[0].autoRead, true);
  assert.equal(saved.books[0].cursor.page, 1); assert.equal(saved.sessions.length, 0);
});

test('a model confirmation is bound to the exact preview and stale consent never dispatches different pages', async t => {
  const f = await fixture(t, { withModel: true, automatic: true });
  const initial = await upload(f.engine, pdf(['one', 'two', 'three', 'four', 'five']));
  const book = initial.books.items[0], digest = book.next.digest;
  assert.match(digest, /^[a-f0-9]{64}$/);
  await action(f.engine, { type: 'book.read', id: book.id, mode: 'local', expectedDigest: digest });
  await assert.rejects(action(f.engine, { type: 'book.read', id: book.id, mode: 'model', expectedDigest: digest }), /BOOK_READ_CHANGED/);
  assert.equal(f.llm.calls.length, 0);
  const view = await f.engine.snapshot(); assert.equal(view.books.items[0].page, 4); assert.equal(view.usage.byScope.learning.dispatches, 0);
});
