import type { BookShelfView, WhaleView } from '../../contracts.js';
import type { LearningItem } from '../../domain/Learning.js';
import type { LifeView } from '../../domain/Life.js';
import { digest, type StoreAccess } from '../../domain/Storage.js';
import {
  createBookLibrary, validateBookLibrary, importBook, previewNext, completeRead, setBookAutoRead, removeBook,
  bookProgress, type BookLibrary, type BookReadOptions, type BookReadPreview,
} from '../../domain/BookLibrary.js';
import { BookUploadService } from '../BookUploadService.js';
import type { PdfTextAdapter } from '../PdfTextAdapter.js';
import type { Enqueue, Handlers } from './ActionRouter.js';

interface ReadingPorts {
  clock(): number;
  idle(): void;
  material(id: string): LearningItem | undefined;
  read(id: string, mode: 'local' | 'model', digest?: string): Promise<WhaleView>;
  run<T>(work: () => Promise<T>): Promise<T>;
  signal: AbortSignal;
  pdf: Pick<PdfTextAdapter, 'extract' | 'dispose'>;
}

/** Shelf records and upload tickets stay local. A model request never holds the engine's queue. */
export class BookActions {
  private books = createBookLibrary();
  private readonly uploads: BookUploadService;
  private upload?: BookShelfView['upload'];
  private importing?: { uploadId: string; controller: AbortController };
  private readonly lifeReads = new Map<string, BookReadPreview>();

  constructor(private readonly store: Pick<StoreAccess, 'read' | 'write'>, private readonly ports: ReadingPorts) {
    this.uploads = new BookUploadService({ clock: ports.clock });
  }

  async load() {
    this.lifeReads.clear();
    this.books = validateBookLibrary(await this.store.read('books/state', createBookLibrary()));
  }

  private async save(next: BookLibrary) {
    const valid = validateBookLibrary(next);
    await this.store.write('books/state', valid);
    this.books = valid;
  }

  private get currentUpload() {
    if (this.upload && this.upload.expiresAt <= this.ports.clock() && !this.importing) this.upload = undefined;
    return this.upload;
  }

  get busy() { return !!this.currentUpload || !!this.importing; }

  handlers(queue: Enqueue): Handlers<'book'> {
    return {
      'book.upload.start': a => queue(() => {
        if (this.importing) throw new Error('BOOK_IMPORT_BUSY: 正在整理上一本 PDF，请稍候。');
        this.upload = { ...this.uploads.start(a), received: 0, bytes: a.bytes, name: a.name };
      }),
      'book.upload.chunk': a => queue(() => {
        const result = this.uploads.append(a);
        if (this.upload?.uploadId === a.uploadId) this.upload.received = result.received;
      }),
      'book.upload.cancel': a => queue(() => {
        this.uploads.cancel(a.uploadId);
        if (this.importing?.uploadId === a.uploadId) this.importing.controller.abort();
        if (this.upload?.uploadId === a.uploadId) this.upload = undefined;
      }),
      'book.upload.finish': a => this.finishUpload(a.uploadId, a.title, queue),
      'book.read': a => this.ports.read(a.id, a.mode, a.expectedDigest),
      'book.fromMaterial': a => queue(() => this.importMaterial(a.id)),
      'book.configure': a => queue(() => {
        this.ports.idle();
        return this.save(setBookAutoRead(this.books, a.id, a.autoRead, this.ports.clock()));
      }),
      'book.remove': a => queue(() => {
        this.ports.idle();
        return this.save(removeBook(this.books, a.id));
      }),
    };
  }

  private async importMaterial(id: string) {
    this.ports.idle();
    const item = this.ports.material(id);
    if (!item?.text || item.status === 'metadata-only') throw new Error('BOOK_NO_TEXT: 尚未取得正文，请先获取文字或导入字幕。');
    const pages: string[] = [];
    for (let i = 0; i < item.text.length;) {
      let end = Math.min(item.text.length, i + 3000);
      if (end < item.text.length && /[\uD800-\uDBFF]/.test(item.text[end - 1]!) && /[\uDC00-\uDFFF]/.test(item.text[end]!)) end--;
      pages.push(item.text.slice(i, end));
      i = end;
    }
    await this.save(importBook(this.books, {
      title: item.title, pages,
      source: { kind: item.kind === 'article' ? 'article' : 'text', sha256: digest(item.text), ...(item.url ? { url: item.url } : {}) },
    }, this.ports.clock()));
    return '已经加入共读书架，下次从这里接着读。';
  }

  private async finishUpload(uploadId: string, title: string, queue: Enqueue): Promise<WhaleView> {
    const { raw, controller } = await this.ports.run(async () => {
      if (this.importing) throw new Error('BOOK_IMPORT_BUSY: 正在整理另一本 PDF。');
      try {
        const raw = this.uploads.finish(uploadId);
        const controller = new AbortController();
        this.importing = { uploadId, controller };
        return { raw, controller };
      } catch (error) {
        if ((error as Error).message.startsWith('BOOK_UPLOAD_DIGEST') && this.upload?.uploadId === uploadId) this.upload = undefined;
        throw error;
      }
    });
    // Parse outside the queue so cancel, snapshot and other actions can still run.
    try {
      const signal = AbortSignal.any([controller.signal, this.ports.signal]);
      const result = await this.ports.pdf.extract(raw.bytes, signal);
      return await queue(async () => {
        signal.throwIfAborted();
        await this.save(importBook(this.books, {
          title: title.trim() || raw.name, pages: result.pages,
          source: { kind: 'pdf', name: raw.name, sha256: raw.sha256, bytes: raw.bytes.length },
        }, this.ports.clock()));
        this.upload = undefined;
        return 'PDF 已加入共读书架。';
      });
    } finally {
      if (this.importing?.controller === controller) this.importing = undefined;
      if (this.upload?.uploadId === uploadId) this.upload = undefined;
    }
  }

  private label(preview: Pick<BookReadPreview, 'parts'>, kind: string) {
    const first = preview.parts[0], last = preview.parts.at(-1), unit = kind === 'pdf' ? '页' : '段';
    return first ? `第 ${first.page}${last && last.page !== first.page ? '–' + last.page : ''} ${unit}${first.start ? '（接上次）' : ''}` : '已读完';
  }

  view(): BookShelfView {
    const upload = this.currentUpload;
    const latest = new Map(this.books.sessions.map(session => [session.bookId, session]));
    return { upload: upload && { ...upload }, items: this.books.books.map(book => {
      const progress = bookProgress(book);
      const preview = progress.finished ? undefined : previewNext(this.books, book.id);
      const last = latest.get(book.id);
      return {
        id: book.id, title: book.title, kind: book.source.kind, pageCount: book.pages.length, autoRead: book.autoRead,
        page: progress.page, offset: progress.offset, finished: progress.finished,
        ...(preview ? { next: { label: this.label(preview, book.source.kind), text: preview.excerpt, digest: preview.digest } } : {}),
        ...(last ? { lastRead: { label: this.label(last, book.source.kind), excerpt: last.excerpt.slice(0, 1200),
          summary: last.summary, mode: last.mode, at: last.createdAt } } : {}),
      };
    }) };
  }

  prepare(id: string, expectedDigest?: string) {
    const book = this.books.books.find(book => book.id === id);
    if (!book) throw new Error('BOOK_MISSING: 找不到这份材料。');
    const preview = previewNext(this.books, id);
    if (expectedDigest && expectedDigest !== preview.digest) throw new Error('BOOK_READ_CHANGED: 阅读位置已经改变，请查看新的预览后重试。');
    const source = `${book.source.url ?? book.source.name ?? book.title}；SHA256 ${book.source.sha256}；${this.label(preview, book.source.kind)}`;
    return { preview, knowledge: { title: book.title, text: preview.excerpt, source } };
  }

  complete(preview: BookReadPreview, options: BookReadOptions) {
    return this.save(completeRead(this.books, preview, options, this.ports.clock()));
  }

  recentKnowledge() {
    return this.books.sessions.filter(session => session.hasText).slice(-2).map(session => ({
      title: this.books.books.find(book => book.id === session.bookId)?.title ?? '共读材料',
      text: '[已取得的外部资料摘录，不是用户事实]\n' + session.excerpt.slice(0, 3000), source: `共读记录 ${session.id}`,
    }));
  }

  async trackLife({ active, recent }: LifeView): Promise<string | undefined> {
    for (const id of this.lifeReads.keys()) {
      if (active?.id !== id && !recent.some(event => event.id === id && event.status === 'completed')) this.lifeReads.delete(id);
    }
    if (active?.kind === 'read' && ['moving', 'active'].includes(active.phase) && !this.lifeReads.has(active.id)) {
      const book = this.books.books.filter(book => book.autoRead && book.autoReadEnabledAt
        && Date.parse(book.autoReadEnabledAt) <= active.createdAt && !bookProgress(book).finished)
        .sort((a, b) => (a.lastReadAt ?? '').localeCompare(b.lastReadAt ?? ''))[0];
      if (book) this.lifeReads.set(active.id, previewNext(this.books, book.id));
    }
    const event = recent.find(event => event.kind === 'read' && event.status === 'completed' && event.endedAt
      && this.ports.clock() - event.endedAt < 90_000 && this.lifeReads.has(event.id));
    if (!event || this.books.sessions.some(session => session.requestId === event.id)) return;
    const preview = this.lifeReads.get(event.id)!;
    const book = this.books.books.find(book => book.id === preview.bookId);
    if (!book?.autoRead) { this.lifeReads.delete(event.id); return; }
    try {
      await this.complete(preview, { mode: 'local', requestId: event.id });
      this.lifeReads.delete(event.id);
      return preview.hasText ? `刚刚接着读了《${book.title}》，摘录和页码已经收好。` : '这一段没有可提取文字，已记录位置；图片内容尚未识别。';
    } catch (error) {
      if (!(error as Error).message.startsWith('BOOK_READ_STALE')) throw error;
      this.lifeReads.delete(event.id);
    }
  }

  async dispose() {
    this.importing?.controller.abort();
    this.uploads.dispose();
    await this.ports.pdf.dispose();
  }
}
