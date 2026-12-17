import { parentPort, workerData } from 'node:worker_threads';
import { getDocument } from 'unpdf/pdfjs';

import { BOOK_LIMITS, BOOK_UPLOAD_MAX_BYTES, bookTextSizeLabel, uploadSizeLabel } from '../domain/BookLimits.js';
function failure(code: string, message: string): never { throw Object.assign(new Error(message), { code }); }

// Only local binary data is accepted. Missing CMaps/fonts produce a parsing
// limitation instead of a network request; PDF links/actions are never invoked.
globalThis.fetch = async () => { throw new Error('PDF_NETWORK_DISABLED'); };
async function extract() {
  const bytes = workerData?.bytes;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > BOOK_UPLOAD_MAX_BYTES) failure('PDF_SIZE', `PDF 文件超过 ${uploadSizeLabel}。`);
  // This pinned PDF.js API no longer exposes isEvalSupported. We only request
  // text content; document JavaScript/actions and XFA are never executed.
  const task = getDocument({ data: bytes, useWasm: false, useSystemFonts: false, disableFontFace: true,
    disableRange: true, disableStream: true, disableAutoFetch: true, useWorkerFetch: false, maxImageSize: 0,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, enableXfa: false, stopAtErrors: true, verbosity: 0 });
  try {
    const pdf = await task.promise;
    if (!Number.isInteger(pdf.numPages) || pdf.numPages < 1 || pdf.numPages > BOOK_LIMITS.pages) failure('PDF_PAGE_LIMIT', `PDF 最多支持 ${BOOK_LIMITS.pages} 页，请按卷拆分。`);
    const metadata = await pdf.getMetadata();
    if (metadata.info && typeof metadata.info === 'object' && 'EncryptFilterName' in metadata.info && metadata.info.EncryptFilterName) failure('PDF_ENCRYPTED', '不支持加密或受密码保护的 PDF，请先导出未加密副本。');
    const pages: string[] = []; let total = 0;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      try {
        const content = await page.getTextContent({ includeMarkedContent: false });
        let text = '', separator = '';
        for (const item of content.items) {
          if ('str' in item) {
            text += separator + item.str; separator = item.hasEOL ? '\n' : ' ';
            if (text.length > BOOK_LIMITS.pageCharacters) failure('PDF_PAGE_TEXT_LIMIT', `第 ${number} 页超过 ${BOOK_LIMITS.pageCharacters.toLocaleString('en-US')} 字符，请拆分材料。`);
          }
        }
        text = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '').trim();
        total += Buffer.byteLength(text, 'utf8'); if (total > BOOK_LIMITS.bookTextBytes) failure('PDF_TEXT_LIMIT', `单本提取文字超过 ${bookTextSizeLabel}，请按卷或章节导入。`);
        pages.push(text);
      } finally { page.cleanup(); }
    }
    if (!pages.some(page => page.trim())) failure('PDF_NO_TEXT_OCR', '没有可提取的文字。这可能是扫描或图片 PDF；当前不提供 OCR，请导入带文字层的 PDF 或文字章节。');
    parentPort?.postMessage({ ok: true, pages, pageCount: pages.length });
  } finally { await task.destroy(); }
}

void extract().catch(error => {
  const password = error?.name === 'PasswordException';
  const code = password ? 'PDF_ENCRYPTED' : typeof error?.code === 'string' && /^PDF_[A-Z_]+$/.test(error.code) ? error.code : 'PDF_CORRUPT';
  const message = password ? '不支持加密或受密码保护的 PDF，请先导出未加密副本。' : code === 'PDF_CORRUPT' ? 'PDF 损坏、格式不支持或缺少可解析文字；没有保存半份材料。' : error.message;
  parentPort?.postMessage({ ok: false, error: { code, message } });
});
