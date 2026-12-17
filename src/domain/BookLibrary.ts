import { createHash, randomUUID } from 'node:crypto';
import { validateSourceUrl } from './Learning.js';

import { BOOK_LIMITS, BOOK_UPLOAD_MAX_BYTES, bookTextSizeLabel, libraryTextSizeLabel } from './BookLimits.js';
export { BOOK_LIMITS } from './BookLimits.js';

export interface BookSource { kind: 'pdf' | 'article' | 'text'; sha256: string; name?: string; url?: string; bytes?: number }
export interface BookPage { number: number; text: string }
/** Page numbers are one-based. Offset counts UTF-16 code units in the saved extracted text. */
export interface BookCursor { page: number; offset: number }
export interface BookRecord {
  id: string; title: string; source: BookSource; pages: BookPage[]; contentDigest: string; textBytes: number;
  cursor: BookCursor; autoRead: boolean; autoReadEnabledAt?: string; createdAt: string; updatedAt: string; lastReadAt?: string;
}
export interface BookReadPart { page: number; start: number; end: number; text: string }
export interface BookReadPreview {
  bookId: string; bookDigest: string; sourceSha256: string; start: BookCursor; next: BookCursor;
  limits: { maxPages: number; maxCharacters: number }; parts: BookReadPart[];
  excerpt: string; digest: string; hasText: boolean; finished: boolean;
}
export interface BookReadSession {
  id: string; bookId: string; bookDigest: string; sourceSha256: string; start: BookCursor; next: BookCursor;
  limits: BookReadPreview['limits']; parts: BookReadPart[]; excerpt: string; excerptDigest: string;
  mode: 'local' | 'model'; summary?: string; requestId?: string; createdAt: string; hasText: boolean;
}
export interface BookLibrary { version: 1; books: BookRecord[]; sessions: BookReadSession[] }
export interface BookImport { title: string; source: BookSource; pages: string[] }
export interface BookReadOptions { mode: 'local' | 'model'; summary?: string; requestId?: string }
export interface BookProgress {
  page: number; offset: number; completedPages: number; totalPages: number;
  charactersRead: number; totalCharacters: number; percent: number; finished: boolean;
}
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const sameCursor = (left: BookCursor, right: BookCursor) => left.page === right.page && left.offset === right.offset;
const shaPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-zA-Z0-9_-]{1,120}$/;
function fail(code: string, message: string): never { throw new Error(`${code}: ${message}`); }
function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function text(value: unknown, label: string, max: number, nonempty = true): string {
  if (typeof value !== 'string' || value.length > max || (nonempty && !value.trim())) fail('BOOK_INVALID_TEXT', `${label}为空或超过${max}字符。`);
  return value as string;
}
function instant(value: unknown): value is string { return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)); }
function at(now: number): string { if (!Number.isFinite(now)) fail('BOOK_INVALID_DATE', '时间无效。'); return new Date(now).toISOString(); }
function source(value: unknown): BookSource {
  if (!record(value) || typeof value.kind !== 'string' || !['pdf', 'article', 'text'].includes(value.kind) || typeof value.sha256 !== 'string' || !shaPattern.test(value.sha256)) fail('BOOK_SOURCE_INVALID', '来源类型或原始内容摘要无效。');
  if (value.name !== undefined && (!text(value.name, '文件名', 255) || /[\\/\0\r\n]/.test(value.name as string))) fail('BOOK_SOURCE_INVALID', '仅保存文件名，不保存本机完整路径。');
  if (value.url !== undefined) validateSourceUrl(text(value.url, '来源地址', 2048));
  if (value.bytes !== undefined && (!Number.isSafeInteger(value.bytes) || (value.bytes as number) < 1 || (value.bytes as number) > BOOK_UPLOAD_MAX_BYTES)) fail('BOOK_SOURCE_INVALID', '原始文件大小无效。');
  return structuredClone(value) as unknown as BookSource;
}
function getBook(state: BookLibrary, bookId: string): BookRecord {
  const book = state.books.find(item => item.id === bookId);
  if (!book) fail('BOOK_MISSING', '找不到这本书或文章。');
  return book;
}
function cursor(book: BookRecord, value: unknown): BookCursor {
  if (!record(value) || !Number.isInteger(value.page) || !Number.isInteger(value.offset)
    || (value.page as number) < 1 || (value.page as number) > book.pages.length + 1 || (value.offset as number) < 0) fail('BOOK_CURSOR_INVALID', '阅读位置无效。');
  const c = value as unknown as BookCursor;
  if (c.page === book.pages.length + 1) { if (c.offset !== 0) fail('BOOK_CURSOR_INVALID', '结束位置的偏移必须为零。'); }
  else {
    const body = book.pages[c.page - 1]!.text;
    if (c.offset > body.length || (c.offset > 0 && c.offset < body.length && /[\uD800-\uDBFF]/.test(body[c.offset - 1]!) && /[\uDC00-\uDFFF]/.test(body[c.offset]!))) fail('BOOK_CURSOR_INVALID', '阅读位置越界或切断Unicode字符。');
  }
  return { page: c.page, offset: c.offset };
}
function limits(input: Partial<BookReadPreview['limits']> = {}): BookReadPreview['limits'] {
  const maxPages = input.maxPages ?? BOOK_LIMITS.readPages, maxCharacters = input.maxCharacters ?? BOOK_LIMITS.readCharacters;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > BOOK_LIMITS.readPages || !Number.isInteger(maxCharacters) || maxCharacters < 2 || maxCharacters > BOOK_LIMITS.readCharacters) fail('BOOK_READ_LIMIT', `每次最多处理${BOOK_LIMITS.readPages}页和${BOOK_LIMITS.readCharacters}字符。`);
  return { maxPages, maxCharacters };
}
function preview(book: BookRecord, start: BookCursor, bound: BookReadPreview['limits']): BookReadPreview {
  const position = cursor(book, start), parts: BookReadPart[] = [];
  let remaining = bound.maxCharacters;
  while (position.page <= book.pages.length && parts.length < bound.maxPages && remaining > 0) {
    const body = book.pages[position.page - 1]!.text, begin = position.offset;
    let end = Math.min(body.length, begin + remaining);
    if (end > begin && end < body.length && /[\uD800-\uDBFF]/.test(body[end - 1]!) && /[\uDC00-\uDFFF]/.test(body[end]!)) end--;
    // A remaining single UTF-16 code unit cannot hold a surrogate pair.
    if (end === begin && body.length > begin) break;
    parts.push({ page: position.page, start: begin, end, text: body.slice(begin, end) });
    remaining -= end - begin;
    if (end === body.length) { position.page++; position.offset = 0; }
    else { position.offset = end; break; }
  }
  const excerpt = parts.map(part => `[第${part.page}页，字符${part.start}–${part.end}]\n${part.text || '（本页无可提取文字；不代表已读图像内容）'}`).join('\n\n');
  const evidence = { bookId: book.id, bookDigest: book.contentDigest, sourceSha256: book.source.sha256,
    start: { ...start }, next: { ...position }, limits: { ...bound }, parts, excerpt,
    hasText: parts.some(part => !!part.text.trim()), finished: position.page === book.pages.length + 1 };
  return { ...evidence, digest: hash(JSON.stringify(evidence)) };
}

export function createBookLibrary(): BookLibrary { return { version: 1, books: [], sessions: [] }; }
export function importBook(state: BookLibrary, input: BookImport, now = Date.now()): BookLibrary {
  if (state.books.length >= BOOK_LIMITS.books) fail('BOOK_LIBRARY_FULL', `书架最多保存${BOOK_LIMITS.books}份书籍或文章，请先移除不需要的材料。`);
  const provenance = source(input.source), title = text(input.title, '标题', 160).trim();
  if (!Array.isArray(input.pages) || !input.pages.length || input.pages.length > BOOK_LIMITS.pages) fail('BOOK_PAGE_LIMIT', `材料必须包含1至${BOOK_LIMITS.pages}页。`);
  const pages = input.pages.map((body, i) => ({ number: i + 1, text: text(body, '单页正文', BOOK_LIMITS.pageCharacters, false).replace(/\r\n?/g, '\n').trim() }));
  if (!pages.some(page => !!page.text)) fail('BOOK_NO_TEXT', '没有可提取文字。扫描图片PDF尚需OCR，不能把文件名当成已读内容。');
  const textBytes = pages.reduce((sum, page) => sum + Buffer.byteLength(page.text, 'utf8'), 0);
  if (textBytes > BOOK_LIMITS.bookTextBytes) fail('BOOK_TEXT_LIMIT', `单份提取正文超过${bookTextSizeLabel}，请按章节拆分。`);
  if (state.books.reduce((sum, book) => sum + book.textBytes, 0) + textBytes > BOOK_LIMITS.libraryTextBytes) fail('BOOK_LIBRARY_TEXT_LIMIT', `书架正文合计超过${libraryTextSizeLabel}，请先移除不需要的材料。`);
  if (state.books.some(book => book.source.kind === provenance.kind && book.source.sha256 === provenance.sha256)) fail('BOOK_DUPLICATE', '相同内容已经在书架中，已保留原阅读进度。');
  const createdAt = at(now), book: BookRecord = { id: 'book-' + randomUUID(), title, source: provenance, pages,
    contentDigest: hash(JSON.stringify(pages)), textBytes, cursor: { page: 1, offset: 0 }, autoRead: false, createdAt, updatedAt: createdAt };
  return { version: 1, books: [...state.books, book], sessions: [...state.sessions] };
}
export function previewNext(state: BookLibrary, bookId: string, options: Partial<BookReadPreview['limits']> = {}): BookReadPreview {
  const book = getBook(state, bookId);
  return preview(book, book.cursor, limits(options));
}
export function completeRead(state: BookLibrary, supplied: BookReadPreview, options: BookReadOptions, now = Date.now()): BookLibrary {
  if (!record(supplied) || typeof supplied.bookId !== 'string' || !record(supplied.start) || !record(supplied.next) || !record(supplied.limits) || typeof supplied.digest !== 'string' || !shaPattern.test(supplied.digest)) fail('BOOK_READ_INVALID', '阅读证据无效。');
  if (!options || !['local', 'model'].includes(options.mode)) fail('BOOK_READ_INVALID', '阅读记录方式无效。');
  if (options.requestId !== undefined && (typeof options.requestId !== 'string' || !idPattern.test(options.requestId))) fail('BOOK_READ_INVALID', '阅读请求标识无效。');
  if (options.mode === 'model') text(options.summary, '模型阅读笔记', BOOK_LIMITS.summaryCharacters);
  else if (options.summary !== undefined) fail('BOOK_READ_INVALID', '本地摘录不能冒充模型阅读笔记。');
  const previous = options.requestId ? state.sessions.find(item => item.requestId === options.requestId) : undefined;
  if (previous) {
    if (previous.bookId !== supplied.bookId || previous.excerptDigest !== supplied.digest) fail('BOOK_READ_REPLAY', '同一请求不能提交不同阅读片段。');
    return structuredClone(state);
  }
  const book = getBook(state, supplied.bookId);
  if (!sameCursor(cursor(book, supplied.start), book.cursor)) fail('BOOK_READ_STALE', '阅读位置已经改变，请重新预览。');
  const expected = preview(book, book.cursor, limits(supplied.limits));
  if (supplied.digest !== expected.digest || !sameCursor(cursor(book, supplied.next), expected.next)
    || supplied.bookDigest !== expected.bookDigest || supplied.sourceSha256 !== expected.sourceSha256
    || JSON.stringify(supplied.parts) !== JSON.stringify(expected.parts) || supplied.excerpt !== expected.excerpt) fail('BOOK_READ_EVIDENCE', '片段内容或页码与已保存来源不一致，未推进进度。');
  if (!expected.parts.length) fail('BOOK_FINISHED', '已处理完已保存的材料。');
  if (options.mode === 'model' && !expected.hasText) fail('BOOK_NO_TEXT', '当前页面没有可提取正文，不能生成阅读笔记。');
  const createdAt = at(now), session: BookReadSession = { id: 'read-' + randomUUID(), bookId: book.id, bookDigest: book.contentDigest,
    sourceSha256: book.source.sha256, start: expected.start, next: expected.next, limits: expected.limits, parts: expected.parts,
    excerpt: expected.excerpt, excerptDigest: expected.digest, mode: options.mode,
    ...(options.summary !== undefined ? { summary: options.summary.trim() } : {}), ...(options.requestId ? { requestId: options.requestId } : {}),
    createdAt, hasText: expected.hasText };
  return { version: 1, books: state.books.map(item => item.id === book.id ? { ...item, cursor: expected.next, updatedAt: createdAt, lastReadAt: createdAt } : item),
    sessions: [...state.sessions, session].slice(-BOOK_LIMITS.sessions) };
}
export function setBookAutoRead(state: BookLibrary, bookId: string, enabled: boolean, now = Date.now()): BookLibrary {
  getBook(state, bookId); if (typeof enabled !== 'boolean') fail('BOOK_AUTO_READ_INVALID', '自动共读开关无效。');
  const updatedAt = at(now);
  return { ...state, books: state.books.map(book => {
    if (book.id !== bookId) return book;
    const { autoReadEnabledAt: _oldPermission, ...saved } = book;
    return { ...saved, autoRead: enabled, ...(enabled ? { autoReadEnabledAt: updatedAt } : {}), updatedAt };
  }), sessions: [...state.sessions] };
}
export function removeBook(state: BookLibrary, bookId: string): BookLibrary {
  getBook(state, bookId);
  return { version: 1, books: state.books.filter(book => book.id !== bookId), sessions: state.sessions.filter(session => session.bookId !== bookId) };
}
export function bookProgress(book: BookRecord): BookProgress {
  const c = cursor(book, book.cursor), totalCharacters = book.pages.reduce((sum, page) => sum + page.text.length, 0);
  const charactersRead = book.pages.slice(0, c.page - 1).reduce((sum, page) => sum + page.text.length, 0) + c.offset;
  return { ...c, completedPages: Math.min(book.pages.length, c.page - 1), totalPages: book.pages.length,
    charactersRead, totalCharacters, percent: totalCharacters ? Math.min(100, Math.floor(charactersRead / totalCharacters * 100)) : 0,
    finished: c.page === book.pages.length + 1 };
}
export function validateBookLibrary(value: unknown): BookLibrary {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.books) || !Array.isArray(value.sessions)
    || value.books.length > BOOK_LIMITS.books || value.sessions.length > BOOK_LIMITS.sessions) fail('BOOK_LIBRARY_INVALID', '书架存档格式或数量无效。');
  const state = value as unknown as BookLibrary, bookIds = new Set<string>(), sessionIds = new Set<string>(), requestIds = new Set<string>();
  let totalBytes = 0;
  for (const book of state.books) {
    if (!record(book) || typeof book.id !== 'string' || !idPattern.test(book.id) || bookIds.has(book.id)
      || !Array.isArray(book.pages) || !book.pages.length || book.pages.length > BOOK_LIMITS.pages
      || typeof book.autoRead !== 'boolean' || (book.autoRead ? !instant(book.autoReadEnabledAt) : book.autoReadEnabledAt !== undefined)
      || !instant(book.createdAt) || !instant(book.updatedAt) || (book.lastReadAt !== undefined && !instant(book.lastReadAt))) fail('BOOK_RECORD_INVALID', '书籍记录无效。');
    text(book.title, '书名', 160); source(book.source);
    for (let i = 0; i < book.pages.length; i++) {
      const page = book.pages[i];
      if (!record(page) || page.number !== i + 1) fail('BOOK_PAGE_INVALID', '页码不是连续的来源页码。');
      text(page.text, '单页正文', BOOK_LIMITS.pageCharacters, false);
    }
    const bytes = book.pages.reduce((sum, page) => sum + Buffer.byteLength(page.text, 'utf8'), 0);
    if (!book.pages.some(page => !!page.text.trim()) || bytes > BOOK_LIMITS.bookTextBytes || book.textBytes !== bytes || book.contentDigest !== hash(JSON.stringify(book.pages))) fail('BOOK_CONTENT_INVALID', '书籍正文摘要或大小不符。');
    cursor(book, book.cursor); totalBytes += bytes; bookIds.add(book.id);
  }
  if (totalBytes > BOOK_LIMITS.libraryTextBytes) fail('BOOK_LIBRARY_TEXT_LIMIT', '书架正文超过合计大小限制。');
  for (const session of state.sessions) {
    if (!record(session) || typeof session.id !== 'string' || !idPattern.test(session.id) || sessionIds.has(session.id)
      || !bookIds.has(session.bookId) || !['local', 'model'].includes(session.mode) || !instant(session.createdAt) || !record(session.limits)
      || (session.requestId !== undefined && (typeof session.requestId !== 'string' || !idPattern.test(session.requestId) || requestIds.has(session.requestId)))) fail('BOOK_SESSION_INVALID', '阅读记录或来源引用无效。');
    const book = getBook(state, session.bookId), expected = preview(book, cursor(book, session.start), limits(session.limits));
    if (!expected.parts.length || session.excerptDigest !== expected.digest || session.bookDigest !== expected.bookDigest || session.sourceSha256 !== expected.sourceSha256
      || !sameCursor(cursor(book, session.next), expected.next) || JSON.stringify(session.parts) !== JSON.stringify(expected.parts)
      || session.excerpt !== expected.excerpt || session.hasText !== expected.hasText) fail('BOOK_SESSION_EVIDENCE', '阅读记录与真实正文、页码或摘录不符。');
    if (session.mode === 'model') { text(session.summary, '模型阅读笔记', BOOK_LIMITS.summaryCharacters); if (!session.hasText) fail('BOOK_SESSION_EVIDENCE', '无正文的页面不能有模型阅读笔记。'); }
    else if (session.summary !== undefined) fail('BOOK_SESSION_EVIDENCE', '本地摘录不能伪装成模型阅读笔记。');
    sessionIds.add(session.id); if (session.requestId) requestIds.add(session.requestId);
  }
  return structuredClone(state);
}
