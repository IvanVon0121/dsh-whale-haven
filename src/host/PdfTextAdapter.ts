import { Worker, type WorkerOptions } from 'node:worker_threads';
import { BOOK_LIMITS, BOOK_UPLOAD_MAX_BYTES, bookTextSizeLabel, uploadSizeLabel } from '../domain/BookLimits.js';

export interface PdfTextResult { pages: string[]; pageCount: number }
export const PDF_MAX_PAGES = BOOK_LIMITS.pages;
export const PDF_MAX_PAGE_CHARACTERS = BOOK_LIMITS.pageCharacters;
export const PDF_MAX_TEXT_BYTES = BOOK_LIMITS.bookTextBytes;
export const PDF_TIMEOUT_MS = 60_000;
interface WorkerReply { ok: boolean; pages?: unknown; pageCount?: unknown; error?: { code?: unknown; message?: unknown } }
type PdfWorkerPort = Pick<Worker, 'on' | 'once' | 'removeAllListeners' | 'terminate'>;

/** The PDF compiler boundary: disposable worker, bounded input/output and no document actions. */
export class PdfTextAdapter {
  private closed = false;
  private readonly active = new Map<PdfWorkerPort, () => void>();
  constructor(private readonly options: { workerUrl?: URL; timeoutMs?: number; createWorker?: (url: URL, options: WorkerOptions) => PdfWorkerPort } = {}) {
    if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > PDF_TIMEOUT_MS)) throw new Error('PDF_TIMEOUT_INVALID');
  }
  async extract(input: Uint8Array, signal?: AbortSignal): Promise<PdfTextResult> {
    if (this.closed) throw new Error('PDF_CLOSED: PDF 解析服务已关闭。');
    if (this.active.size) throw new Error('PDF_BUSY: 已有一份 PDF 正在解析或停止，请稍后重试。');
    signal?.throwIfAborted();
    if (!(input instanceof Uint8Array) || input.byteLength < 5 || input.byteLength > BOOK_UPLOAD_MAX_BYTES) throw new Error(`PDF_SIZE: PDF 文件不能超过 ${uploadSizeLabel}。`);
    if (!Buffer.from(input.subarray(0, 1024)).includes(Buffer.from('%PDF-'))) throw new Error('PDF_INVALID: 文件没有有效的 PDF 标记，不能按文字文件读取。');
    const bytes = new Uint8Array(input.byteLength); bytes.set(input);
    const makeWorker = this.options.createWorker ?? ((url: URL, options: WorkerOptions) => new Worker(url, options));
    const worker = makeWorker(this.options.workerUrl ?? new URL('./pdf-worker.js', import.meta.url), {
      workerData: { bytes }, transferList: [bytes.buffer],
      execArgv: [], env: {},
      resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 32, stackSizeMb: 8 },
    });
    return await new Promise<PdfTextResult>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error, value?: PdfTextResult) => {
        if (settled) return; settled = true;
        clearTimeout(timer); signal?.removeEventListener('abort', cancelled);
        worker.removeAllListeners(); worker.on('error', () => {});
        void worker.terminate().catch(() => {}).finally(() => {
          this.active.delete(worker);
          if (error) reject(error); else resolve(value!);
        });
      };
      const cancelled = () => finish(new Error('PDF_CANCELLED: PDF 解析已取消，没有保存半份材料。'));
      const timer = setTimeout(() => finish(new Error('PDF_TIMEOUT: PDF 解析超过 60 秒，已停止。请拆分文件或导入文字章节。')), this.options.timeoutMs ?? PDF_TIMEOUT_MS);
      this.active.set(worker, () => finish(new Error('PDF_CLOSED: 插件已关闭，PDF 解析已停止。')));
      signal?.addEventListener('abort', cancelled, { once: true });
      worker.once('message', (reply: WorkerReply) => {
        if (!reply || reply.ok !== true) {
          const code = typeof reply?.error?.code === 'string' && /^PDF_[A-Z_]+$/.test(reply.error.code) ? reply.error.code : 'PDF_PARSE_FAILED';
          const message = typeof reply?.error?.message === 'string' ? reply.error.message.slice(0, 300) : '无法提取 PDF 文字。';
          finish(new Error(`${code}: ${message}`)); return;
        }
        const pages = reply.pages;
        if (!Array.isArray(pages) || !Number.isInteger(reply.pageCount) || reply.pageCount !== pages.length || pages.length < 1 || pages.length > PDF_MAX_PAGES || pages.some(page => typeof page !== 'string' || page.length > PDF_MAX_PAGE_CHARACTERS)) { finish(new Error('PDF_RESULT_INVALID: PDF 解析结果超过页数或文字限制。')); return; }
        const textPages = pages as string[];
        if (textPages.reduce((sum, page) => sum + Buffer.byteLength(page, 'utf8'), 0) > PDF_MAX_TEXT_BYTES || !textPages.some(page => page.trim())) { finish(new Error(`PDF_RESULT_INVALID: PDF 没有可提取的文字，或提取结果超过 ${bookTextSizeLabel}。`)); return; }
        finish(undefined, { pages: textPages, pageCount: textPages.length });
      });
      worker.once('error', () => finish(new Error('PDF_WORKER_FAILED: PDF 解析进程失败或超过内存限制，没有保存材料。')));
      worker.once('exit', () => finish(new Error('PDF_WORKER_EXIT: PDF 解析提前结束，没有保存材料。')));
      if (signal?.aborted) cancelled();
    });
  }
  async dispose(): Promise<void> {
    this.closed = true; const workers = [...this.active.keys()];
    for (const cancel of [...this.active.values()]) cancel();
    await Promise.all(workers.map(worker => worker.terminate().catch(() => {})));
  }
}
