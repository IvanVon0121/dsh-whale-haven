import type { WhaleView } from '../contracts.js';
import { BOOK_UPLOAD_MAX_BYTES, BOOK_UPLOAD_CHUNK_BYTES, uploadSizeLabel } from '../domain/BookLimits.js';
import type { WhaleRemote } from './RemoteAdapter.js';

interface Upload {
  cancelled: boolean;
  id?: string;
  cancellation?: Promise<void>;
}

/** An upload belongs to its initiating window. Observing another window's ticket grants no ownership. */
export class PdfImport {
  private active?: Upload;

  constructor(
    private readonly remote: Pick<WhaleRemote, 'act'>,
    private readonly accept: (view: WhaleView) => void,
    private readonly notify: (message: string) => void,
  ) {}

  async send(file: File, title: string): Promise<boolean> {
    if (this.active) throw new Error('请先完成或取消当前 PDF 导入。');
    if (!/\.pdf$/i.test(file.name) || file.size > BOOK_UPLOAD_MAX_BYTES || file.size === 0) {
      throw new Error(`请选择不超过 ${uploadSizeLabel} 的 PDF 文件。`);
    }
    const job: Upload = { cancelled: false };
    this.active = job;
    let finished = false;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (job.cancelled) return false;
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      const sha256 = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
      if (job.cancelled) return false;
      const start = await this.remote.act({ type: 'book.upload.start', name: file.name, bytes: bytes.length, sha256 });
      const ticket = start.books?.upload;
      if (!ticket?.uploadId) throw new Error('未建立 PDF 导入，请检查前后端插件版本。');
      const { uploadId, chunkBytes } = ticket;
      job.id = uploadId;
      if (job.cancelled) return false;
      if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0 || chunkBytes > BOOK_UPLOAD_CHUNK_BYTES) {
        throw new Error('PDF 导入分块大小无效，请检查前后端插件版本。');
      }
      this.accept(start);
      for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
        if (job.cancelled) return false;
        const part = bytes.subarray(offset, offset + chunkBytes);
        const view = await this.remote.act({ type: 'book.upload.chunk', uploadId, offset, base64: this.encode(part) });
        if (job.cancelled) return false;
        this.accept(view);
        this.notify(`正在导入 PDF · ${Math.round((offset + part.length) / bytes.length * 100)}%`);
      }
      if (job.cancelled) return false;
      this.notify('正在整理 PDF 页码和文字…');
      const result = await this.remote.act({ type: 'book.upload.finish', uploadId, title: title.slice(0, 160) });
      finished = true;
      if (job.cancelled) return false;
      this.accept(result);
      this.notify('已加入共读书架。');
      return true;
    } finally {
      // A ticket may arrive after cancellation. Cancel it once, even when send failed mid-chunk.
      if (!finished) await this.release(job).catch(() => undefined);
      this.active = undefined;
    }
  }

  async cancel(): Promise<void> {
    const job = this.active;
    if (!job) return;
    job.cancelled = true;
    await this.release(job);
  }

  private async release(job: Upload): Promise<void> {
    if (job.id) {
      job.cancellation ??= this.remote.act({ type: 'book.upload.cancel', uploadId: job.id }).then(this.accept);
      await job.cancellation;
    }
  }

  private encode(bytes: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }
}
