import { createHash, randomUUID } from 'node:crypto';

import { BOOK_UPLOAD_CHUNK_BYTES, BOOK_UPLOAD_MAX_BYTES, base64Length, uploadSizeLabel } from '../domain/BookLimits.js';
export { BOOK_UPLOAD_CHUNK_BYTES, BOOK_UPLOAD_MAX_BYTES } from '../domain/BookLimits.js';
export const BOOK_UPLOAD_TTL_MS = 10 * 60_000;
export interface BookUploadStart { name: string; bytes: number; sha256: string }
export interface BookUploadTicket { uploadId: string; chunkBytes: number; expiresAt: number }
export interface BookUploadResult { name: string; bytes: Uint8Array; sha256: string }
interface PendingUpload { id: string; name: string; sha256: string; data: Uint8Array; received: number; expiresAt: number }

/** One explicit, bounded upload capability. Raw document bytes never enter the private store. */
export class BookUploadService {
  private pending?: PendingUpload;
  private expiry?: ReturnType<typeof setTimeout>;
  private closed = false;
  constructor(private readonly options: { clock?: () => number } = {}) {}
  private now() { return (this.options.clock ?? Date.now)(); }
  private clear() { if (this.expiry) clearTimeout(this.expiry); this.expiry = undefined; this.pending = undefined; }
  private current(uploadId: string): PendingUpload {
    if (this.closed) throw new Error('BOOK_UPLOAD_CLOSED: 上传服务已关闭。');
    if (this.pending && this.now() >= this.pending.expiresAt) this.clear();
    if (!this.pending || this.pending.id !== uploadId) throw new Error('BOOK_UPLOAD_MISSING: 上传已过期、取消或编号不匹配，请重新选择文件。');
    return this.pending;
  }
  start(input: BookUploadStart): BookUploadTicket {
    if (this.closed) throw new Error('BOOK_UPLOAD_CLOSED: 上传服务已关闭。');
    if (this.pending && this.now() >= this.pending.expiresAt) this.clear();
    if (this.pending) throw new Error('BOOK_UPLOAD_BUSY: 请先完成或取消当前文件上传。');
    if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 255 || /[\\/\u0000-\u001f]/.test(input.name) || !/\.pdf$/i.test(input.name)) throw new Error('BOOK_UPLOAD_NAME: 请选择扩展名为 PDF 的本机文件。');
    if (!Number.isSafeInteger(input.bytes) || input.bytes < 1 || input.bytes > BOOK_UPLOAD_MAX_BYTES) throw new Error(`BOOK_UPLOAD_SIZE: PDF 文件必须介于 1 字节与 ${uploadSizeLabel} 之间。`);
    if (typeof input.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.sha256)) throw new Error('BOOK_UPLOAD_DIGEST: 文件摘要无效。');
    const uploadId = randomUUID(), expiresAt = this.now() + BOOK_UPLOAD_TTL_MS;
    this.pending = { id: uploadId, name: input.name.trim(), sha256: input.sha256, data: new Uint8Array(input.bytes), received: 0, expiresAt };
    this.expiry = setTimeout(() => { if (this.pending?.id === uploadId) this.clear(); }, BOOK_UPLOAD_TTL_MS);
    this.expiry.unref?.();
    return { uploadId, chunkBytes: BOOK_UPLOAD_CHUNK_BYTES, expiresAt };
  }
  append(input: { uploadId: string; offset: number; base64: string }): { received: number } {
    const pending = this.current(input.uploadId);
    if (!Number.isSafeInteger(input.offset) || input.offset !== pending.received) throw new Error('BOOK_UPLOAD_OFFSET: 上传分块顺序不匹配，请重新上传。');
    const expected = Math.min(BOOK_UPLOAD_CHUNK_BYTES, pending.data.length - pending.received);
    if (expected < 1 || typeof input.base64 !== 'string' || input.base64.length !== base64Length(expected) || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(input.base64)) throw new Error('BOOK_UPLOAD_CHUNK: 分块必须是规定大小的标准 Base64。');
    const bytes = Buffer.from(input.base64, 'base64');
    if (bytes.length !== expected || bytes.toString('base64') !== input.base64) throw new Error('BOOK_UPLOAD_CHUNK: 分块编码或大小无效。');
    pending.data.set(bytes, pending.received); pending.received += bytes.length;
    return { received: pending.received };
  }
  finish(uploadId: string): BookUploadResult {
    const pending = this.current(uploadId);
    if (pending.received !== pending.data.length) throw new Error('BOOK_UPLOAD_INCOMPLETE: 文件尚未上传完整。');
    this.clear();
    const sha256 = createHash('sha256').update(pending.data).digest('hex');
    if (sha256 !== pending.sha256) throw new Error('BOOK_UPLOAD_DIGEST: 上传后的文件摘要不一致，没有解析或保存文件。');
    return { name: pending.name, bytes: pending.data, sha256 };
  }
  cancel(uploadId: string): void { if (this.pending?.id === uploadId) this.clear(); }
  dispose(): void { this.closed = true; this.clear(); }
}
