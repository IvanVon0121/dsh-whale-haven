import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PdfTextAdapter } from '../lib/pdfTextAdapter.js';

function pdf(texts, { encrypted = false, fontSize = 12 } = {}) {
  const objects = [null, '', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const children = [];
  for (const text of texts) {
    const page = objects.length, content = page + 1;
    children.push(`${page} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`);
    const stream = text ? `BT /F1 ${fontSize} Tf 40 720 Td (${text.replace(/[\\()]/g, '\\$&')}) Tj ET` : '';
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>'; objects[2] = `<< /Type /Pages /Kids [${children.join(' ')}] /Count ${texts.length} >>`;
  let encryption = '';
  if (encrypted) { encryption = ` /Encrypt ${objects.length} 0 R /ID [<00112233445566778899aabbccddeeff><00112233445566778899aabbccddeeff>]`; objects.push('<< /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <' + '00'.repeat(32) + '> /U <' + '00'.repeat(32) + '> >>'); }
  let body = '%PDF-1.4\n'; const offsets = [0];
  for (let number = 1; number < objects.length; number++) { offsets.push(Buffer.byteLength(body)); body += `${number} 0 obj\n${objects[number]}\nendobj\n`; }
  const xref = Buffer.byteLength(body); body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  body += offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('');
  return new Uint8Array(Buffer.from(body + `trailer\n<< /Size ${objects.length} /Root 1 0 R${encryption} >>\nstartxref\n${xref}\n%%EOF\n`));
}
const inertWorker = new URL('data:text/javascript,' + encodeURIComponent('setInterval(()=>{},1000);'));

test('the packaged PDF worker extracts actual ordered page text, preserving empty page positions', async () => {
  const adapter = new PdfTextAdapter();
  try { const result = await adapter.extract(pdf(['First actual page.', '', 'Third actual page.'])); assert.equal(result.pageCount, 3); assert.match(result.pages[0], /First actual page/); assert.equal(result.pages[1], ''); assert.match(result.pages[2], /Third actual page/); }
  finally { await adapter.dispose(); }
});
test('non-PDF, corrupt, encrypted and image/blank-only inputs fail explicitly instead of claiming learning', async () => {
  const adapter = new PdfTextAdapter();
  try {
    await assert.rejects(adapter.extract(new Uint8Array(Buffer.from('plain text'))), /PDF_INVALID/);
    await assert.rejects(adapter.extract(new Uint8Array(Buffer.from('%PDF-1.4\nnot a valid object'))), /PDF_CORRUPT/);
    await assert.rejects(adapter.extract(pdf([''])), /PDF_NO_TEXT_OCR/);
    await assert.rejects(adapter.extract(pdf(['secret'], { encrypted: true })), /PDF_ENCRYPTED/);
  } finally { await adapter.dispose(); }
});
test('PDF page count and per-page text are checked before accepting a document', async () => {
  const adapter = new PdfTextAdapter();
  try {
    await assert.rejects(adapter.extract(pdf(Array(2001).fill(''))), /PDF_PAGE_LIMIT/);
    // At 12pt the run extends outside the page and PDF.js legitimately extracts
    // only the visible ~96 characters. Keep the full run inside the MediaBox so
    // this fixture actually exercises the extracted-text limit.
    const boundary = await adapter.extract(pdf(['x'.repeat(100_000)], { fontSize: 0.001 }));
    assert.equal(boundary.pages[0].length, 100_000);
    await assert.rejects(adapter.extract(pdf(['x'.repeat(100_001)], { fontSize: 0.001 })), /PDF_PAGE_TEXT_LIMIT/);
  } finally { await adapter.dispose(); }
});
test('timeouts, cancellation and plugin disposal terminate parsing without accepting late worker output', async () => {
  const input = pdf(['fixture']), timeout = new PdfTextAdapter({ workerUrl: inertWorker, timeoutMs: 20 });
  await assert.rejects(timeout.extract(input), /PDF_TIMEOUT/); await timeout.dispose();
  const cancelled = new PdfTextAdapter({ workerUrl: inertWorker }), signal = new AbortController();
  const work = cancelled.extract(input, signal.signal); signal.abort(); await assert.rejects(work, /PDF_CANCELLED/); await cancelled.dispose();
  const closing = new PdfTextAdapter({ workerUrl: inertWorker }); const pending = closing.extract(input);
  const rejection = assert.rejects(pending, /PDF_CLOSED/); await closing.dispose(); await rejection;
  await assert.rejects(closing.extract(input), /PDF_CLOSED/);
});
test('the adapter rejects invalid worker output at its boundary', async () => {
  const workerUrl = new URL('data:text/javascript,' + encodeURIComponent('import {parentPort} from "node:worker_threads";parentPort.postMessage({ok:true,pageCount:1,pages:["x".repeat(100001)]});'));
  const adapter = new PdfTextAdapter({ workerUrl });
  try { await assert.rejects(adapter.extract(pdf(['fixture'])), /PDF_RESULT_INVALID/); }
  finally { await adapter.dispose(); }
});
test('only one parse may run, and a cancelled worker late error remains handled until termination', async () => {
  const worker = new EventEmitter(); let terminated = 0, finishTermination;
  const stopping = new Promise(resolve => { finishTermination = resolve; });
  worker.terminate = () => { terminated++; return stopping; };
  const adapter = new PdfTextAdapter({ createWorker: (_url, options) => { assert.deepEqual(options.env, {}); assert.deepEqual(options.execArgv, []); return worker; } });
  const controller = new AbortController(), pending = adapter.extract(pdf(['fixture']), controller.signal);
  await assert.rejects(adapter.extract(pdf(['other'])), /PDF_BUSY/);
  controller.abort(); const cancelled = assert.rejects(pending, /PDF_CANCELLED/);
  assert.doesNotThrow(() => worker.emit('error', new Error('late worker failure')));
  await assert.rejects(adapter.extract(pdf(['still stopping'])), /PDF_BUSY/);
  assert.equal(terminated, 1); finishTermination(0); await cancelled; await adapter.dispose();
});
