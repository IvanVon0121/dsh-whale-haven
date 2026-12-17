import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadDomain } from './learning-loader.mjs';
const b = await loadDomain('BookLibrary');
const now = Date.parse('2026-12-02T02:00:00Z');
const sha = value => createHash('sha256').update(value).digest('hex');
const input = (pages = ['这是真实导入正文。'], name = 'fixture.pdf') => ({ title: '虚构测试书', source: { kind: 'pdf', name, sha256: sha(name), bytes: 200 }, pages });
const imported = pages => b.importBook(b.createBookLibrary(), input(pages), now);

test('book import preserves actual numbered text and provenance without enabling autonomous reading', () => {
  const empty = b.createBookLibrary(), state = b.importBook(empty, input(['第一页\r\n实际文字。', '第二页正文。']), now);
  assert.equal(empty.books.length, 0); assert.equal(state.books[0].pages[0].text, '第一页\n实际文字。');
  assert.equal(state.books[0].pages[1].number, 2); assert.equal(state.books[0].source.sha256, sha('fixture.pdf'));
  assert.equal(state.books[0].autoRead, false); assert.deepEqual(state.books[0].cursor, { page: 1, offset: 0 });
  assert.equal(state.sessions.length, 0); assert.deepEqual(b.validateBookLibrary(JSON.parse(JSON.stringify(state))), state);
});
test('PDF/text library bounds reject blank, excessive pages, excessive page text and oversized input metadata', () => {
  for (const pages of [[], ['', '  '], Array.from({ length: 2001 }, () => 'x'), ['x'.repeat(100001)]]) {
    assert.throws(() => imported(pages), /BOOK_(?:PAGE_LIMIT|NO_TEXT|INVALID_TEXT)/);
  }
  const bad = input(); bad.source.bytes = 40 * 1024 * 1024 + 1;
  assert.throws(() => b.importBook(b.createBookLibrary(), bad, now), /BOOK_SOURCE_INVALID/);
  assert.throws(() => imported(Array(23).fill('汉'.repeat(100000))), /BOOK_TEXT_LIMIT/);
});
test('library aggregate budget counts UTF8 bytes rather than JavaScript string length', () => {
  const pages = Array(15).fill('汉'.repeat(100000));
  const first = b.importBook(b.createBookLibrary(), input(pages, 'first.pdf'), now);
  assert.equal(first.books[0].textBytes, 4_500_000);
  assert.throws(() => b.importBook(first, input(pages, 'second.pdf'), now), /BOOK_LIBRARY_TEXT_LIMIT/);
  assert.equal(first.books.length, 1);
});
test('same source digest cannot create a duplicate book or reset earlier reading progress', () => {
  let state = imported(['第一页。', '第二页。']); const id = state.books[0].id;
  state = b.completeRead(state, b.previewNext(state, id, { maxPages: 1 }), { mode: 'local' }, now);
  const previous = JSON.stringify(state);
  assert.throws(() => b.importBook(state, input(['第一页。', '第二页。']), now), /BOOK_DUPLICATE/);
  assert.equal(JSON.stringify(state), previous);
});
test('reading a long page advances an exact character cursor instead of marking the whole page read', () => {
  let state = imported(['甲'.repeat(10000), '第二页。']); const id = state.books[0].id;
  const first = b.previewNext(state, id);
  assert.deepEqual(first.next, { page: 1, offset: 6000 }); assert.equal(first.parts[0].text.length, 6000);
  assert.equal(first.finished, false); assert.equal(state.books[0].cursor.offset, 0);
  state = b.completeRead(state, first, { mode: 'local', requestId: 'read-first' }, now);
  assert.equal(b.bookProgress(state.books[0]).completedPages, 0); assert.equal(b.bookProgress(state.books[0]).charactersRead, 6000);
  const second = b.previewNext(state, id);
  assert.equal(second.parts[0].start, 6000); assert.equal(second.parts[0].end, 10000); assert.equal(second.parts[1].page, 2);
  state = b.completeRead(state, second, { mode: 'local' }, now + 1);
  assert.equal(b.bookProgress(state.books[0]).finished, true); assert.equal(b.bookProgress(state.books[0]).percent, 100);
});
test('a preview visits at most three source pages and retains exact per-page offsets', () => {
  const state = imported(['一', '二', '三', '四']);
  const value = b.previewNext(state, state.books[0].id);
  assert.deepEqual(value.parts.map(part => part.page), [1, 2, 3]); assert.deepEqual(value.next, { page: 4, offset: 0 });
  assert.throws(() => b.previewNext(state, state.books[0].id, { maxPages: 4 }), /BOOK_READ_LIMIT/);
});
test('Unicode cursor boundaries preserve complete surrogate pairs across excerpts', () => {
  let state = imported(['😀'.repeat(4000)]); const id = state.books[0].id;
  const first = b.previewNext(state, id, { maxCharacters: 5999 });
  assert.equal(first.next.offset, 5998); assert.equal(first.parts[0].text, '😀'.repeat(2999));
  state = b.completeRead(state, first, { mode: 'local' }, now);
  assert.equal(b.previewNext(state, id).parts[0].text, '😀'.repeat(1001));
});
test('stale previews and forged source excerpts cannot advance saved progress', () => {
  let state = imported(['真实第一页', '真实第二页']); const id = state.books[0].id;
  const first = b.previewNext(state, id, { maxPages: 1 }), forged = structuredClone(first);
  forged.parts[0].text = '伪造正文';
  assert.throws(() => b.completeRead(state, forged, { mode: 'local' }, now), /BOOK_READ_EVIDENCE/);
  state = b.completeRead(state, first, { mode: 'local' }, now);
  assert.throws(() => b.completeRead(state, first, { mode: 'local' }, now), /BOOK_READ_STALE/);
  assert.deepEqual(state.books[0].cursor, { page: 2, offset: 0 });
});
test('repeated operation IDs are idempotent and cannot be reused for another excerpt', () => {
  const original = imported(['一', '二']), id = original.books[0].id, p = b.previewNext(original, id, { maxPages: 1 });
  const first = b.completeRead(original, p, { mode: 'local', requestId: 'fixture-request' }, now);
  assert.deepEqual(b.completeRead(first, p, { mode: 'local', requestId: 'fixture-request' }, now + 1), first);
  assert.throws(() => b.completeRead(first, b.previewNext(first, id), { mode: 'local', requestId: 'fixture-request' }, now), /BOOK_READ_REPLAY/);
});
test('local excerpts remain distinct from model notes; blank pages cannot produce learned model content', () => {
  let state = imported(['', '实际第二页']), id = state.books[0].id;
  const empty = b.previewNext(state, id, { maxPages: 1 });
  assert.equal(empty.hasText, false); assert.match(empty.excerpt, /不代表已读图像/);
  assert.throws(() => b.completeRead(state, empty, { mode: 'model', summary: '不能从空页编造总结' }, now), /BOOK_NO_TEXT/);
  state = b.completeRead(state, empty, { mode: 'local' }, now);
  const real = b.previewNext(state, id);
  assert.throws(() => b.completeRead(state, real, { mode: 'model' }, now), /BOOK_INVALID_TEXT/);
  assert.throws(() => b.completeRead(state, real, { mode: 'local', summary: '冒充模型总结' }, now), /BOOK_READ_INVALID/);
  const done = b.completeRead(state, real, { mode: 'model', summary: '仅根据真实第二页形成的测试笔记。' }, now);
  assert.equal(done.sessions.at(-1).mode, 'model'); assert.equal(done.sessions.at(-1).sourceSha256, done.books[0].source.sha256);
  assert.deepEqual(b.validateBookLibrary(done), done);
});
test('reading evidence retention is bounded without resetting the durable book cursor', () => {
  let state = imported(Array(101).fill('字')); const id = state.books[0].id;
  for (let i = 0; i < 101; i++) state = b.completeRead(state, b.previewNext(state, id, { maxPages: 1 }), { mode: 'local', requestId: 'request-' + i }, now + i);
  assert.equal(state.sessions.length, 100); assert.equal(state.sessions[0].requestId, 'request-1');
  assert.equal(b.bookProgress(state.books[0]).finished, true); assert.deepEqual(b.validateBookLibrary(state), state);
});
test('book auto-read needs explicit opt-in and removing a book also removes its retained source-linked sessions', () => {
  const state = imported(['书中正文']), id = state.books[0].id;
  const enabled = b.setBookAutoRead(state, id, true, now); assert.equal(enabled.books[0].autoRead, true); assert.equal(state.books[0].autoRead, false);
  assert.equal(enabled.books[0].autoReadEnabledAt, new Date(now).toISOString());
  const disabled = b.setBookAutoRead(enabled, id, false, now + 1); assert.equal(disabled.books[0].autoReadEnabledAt, undefined);
  const missingPermission = structuredClone(enabled); delete missingPermission.books[0].autoReadEnabledAt;
  assert.throws(() => b.validateBookLibrary(missingPermission), /BOOK_RECORD_INVALID/);
  const read = b.completeRead(enabled, b.previewNext(enabled, id), { mode: 'local' }, now);
  assert.deepEqual(b.removeBook(read, id), b.createBookLibrary());
});
test('restored books verify content digests, cursors, source URLs, dates and evidence references', () => {
  const state = imported(['实际正文']), id = state.books[0].id;
  const changed = structuredClone(state); changed.books[0].pages[0].text = '篡改正文';
  assert.throws(() => b.validateBookLibrary(changed), /BOOK_CONTENT_INVALID/);
  const invalid = structuredClone(state); invalid.books[0].cursor.offset = 999;
  assert.throws(() => b.validateBookLibrary(invalid), /BOOK_CURSOR_INVALID/);
  const url = input(); url.source.url = 'https://127.0.0.1/private';
  assert.throws(() => b.importBook(b.createBookLibrary(), url, now), /SOURCE_URL_REJECTED/);
  const path = input(); path.source.name = '/private/actual-document.pdf';
  assert.throws(() => b.importBook(b.createBookLibrary(), path, now), /BOOK_SOURCE_INVALID/);
  const coerced = structuredClone(state); coerced.books[0].source.kind = ['pdf'];
  assert.throws(() => b.validateBookLibrary(coerced), /BOOK_SOURCE_INVALID/);
  const read = b.completeRead(state, b.previewNext(state, id), { mode: 'local' }, now);
  const forged = structuredClone(read); forged.sessions[0].parts[0].text = '伪造证据';
  assert.throws(() => b.validateBookLibrary(forged), /BOOK_SESSION_EVIDENCE/);
});
