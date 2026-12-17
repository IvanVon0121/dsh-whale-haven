import test from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { createHash, webcrypto } from 'node:crypto';
import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { clientModule, deferred, view } from './client-loader.mjs';

const { WhaleController, BookShelf } = await clientModule('export { WhaleController } from "./src/client/WhaleController.ts"; export { BookShelf } from "./src/client/BookShelf.tsx";', { crypto: webcrypto, btoa: binary => Buffer.from(binary, 'latin1').toString('base64') });
const bytes = Uint8Array.from([37, 80, 68, 70, 45, 255, 0, 128, 233, 10, 195, 40]);
function pdf() {
  const file = new File([bytes], '共读材料.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'text', { value() { throw new Error('PDF_BINARY_MUST_NOT_BE_READ_AS_UTF8'); } });
  return file;
}
function transport({ chunkBytes = 4, onAction } = {}) {
  let revision = 1, upload;
  const calls = [], remote = { async act(action) {
    calls.push(action);
    if (action.type === 'book.upload.start') upload = { uploadId: 'upload-fixture', received: 0, bytes: action.bytes, name: action.name, chunkBytes, expiresAt: Date.now() + 60_000 };
    if (action.type === 'book.upload.chunk' && upload) upload = { ...upload, received: action.offset + Buffer.from(action.base64, 'base64').length };
    if (action.type === 'book.upload.cancel' || action.type === 'book.upload.finish') upload = undefined;
    const response = { ...view(++revision), books: { items: [], ...(upload ? { upload: { ...upload } } : {}) } };
    return onAction ? await onAction(action, response) : response;
  } };
  return { calls, controller: new WhaleController(remote) };
}
async function reached(gate, pending, controller) {
  await Promise.race([gate.promise, pending.then(() => { throw new Error(controller.getSnapshot().error ?? 'Import finished before the expected chunk.'); })]);
}

test('a PDF File travels as exact binary chunks with a hash, never through the UTF-8 text-material path', async () => {
  const f = transport(); assert.equal(await f.controller.importPdf(pdf()), true);
  const start = f.calls[0]; assert.equal(start.type, 'book.upload.start'); assert.equal(start.bytes, bytes.length); assert.equal(start.sha256, createHash('sha256').update(bytes).digest('hex'));
  const chunks = f.calls.filter(action => action.type === 'book.upload.chunk'); assert.equal(chunks.length, 3); assert.deepEqual(chunks.map(action => action.offset), [0, 4, 8]);
  assert.deepEqual(Buffer.concat(chunks.map(action => Buffer.from(action.base64, 'base64'))), Buffer.from(bytes));
  assert.equal(f.calls.at(-1).type, 'book.upload.finish'); assert.equal(f.calls.at(-1).title, '共读材料.pdf');
  assert(!f.calls.some(action => action.type === 'learning.import')); assert.equal(f.controller.getSnapshot().pending, 0); f.controller.dispose();
});
test('invalid selections and a failed chunk cannot finish an import or leave its upload open', async () => {
  const invalid = transport(); assert.equal(await invalid.controller.importPdf(new File(['not a pdf'], 'notes.txt')), false); assert.equal(invalid.calls.length, 0); invalid.controller.dispose();
  const f = transport({ onAction: async (action, response) => { if (action.type === 'book.upload.chunk' && action.offset === 4) throw new Error('fixture transport failure'); return response; } });
  assert.equal(await f.controller.importPdf(pdf()), false); assert.equal(f.calls.at(-1).type, 'book.upload.cancel'); assert.equal(f.calls.at(-1).uploadId, 'upload-fixture');
  assert(!f.calls.some(action => action.type === 'book.upload.finish')); assert.match(f.controller.getSnapshot().error, /transport failure/); assert.equal(f.controller.getSnapshot().pending, 0); f.controller.dispose();
});
test('cancel during an in-flight chunk prevents finish and late progress cannot restore the cancelled upload', async () => {
  const began = deferred(), release = deferred();
  const f = transport({ onAction: async (action, response) => { if (action.type === 'book.upload.chunk' && action.offset === 0) { began.resolve(); await release.promise; } return response; } });
  const pending = f.controller.importPdf(pdf()); await reached(began, pending, f.controller);
  try { await f.controller.cancelPdf(); } finally { release.resolve(); }
  assert.equal(await pending, false); assert(f.calls.some(action => action.type === 'book.upload.cancel')); assert(!f.calls.some(action => action.type === 'book.upload.finish'));
  assert.equal(f.controller.getSnapshot().view.books.upload, undefined); assert.equal(f.controller.getSnapshot().pending, 0); f.controller.dispose();
});
test('closing the page during its last chunk also prevents a late finish', async () => {
  const began = deferred(), release = deferred();
  const f = transport({ chunkBytes: 4096, onAction: async (action, response) => { if (action.type === 'book.upload.chunk') { began.resolve(); await release.promise; } return response; } });
  const pending = f.controller.importPdf(pdf()); await reached(began, pending, f.controller); f.controller.dispose(); release.resolve();
  assert.equal(await pending, false); assert(!f.calls.some(action => action.type === 'book.upload.finish')); assert(f.calls.some(action => action.type === 'book.upload.cancel'));
});
const book = { id: 'book-ui', title: '一份测试书', kind: 'pdf', pageCount: 20, page: 1, offset: 0, finished: false, autoRead: false, next: { label: '第 1–3 页', text: '这次会实际阅读的摘录。' } };
const text = node => typeof node === 'string' ? node : (node?.children ?? []).map(text).join('');
const button = (tree, label) => tree.root.findAllByType('button').find(node => text(node) === label);
test('the actual PDF file control routes its File to the binary importer and rejects an oversized selection', async t => {
  const files = [], props = { controller: { async importPdf(file) { files.push(file); return true; } }, pending: false, modelAvailable: false }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(BookShelf, props)); }); t.after(async () => { await act(async () => tree.unmount()); });
  const input = tree.root.findByProps({ 'aria-label': '添加 PDF 到共读书架' }), file = pdf(), target = { files: [file], value: 'selected.pdf' };
  await act(async () => input.props.onChange({ target })); assert.equal(files.length, 1); assert.equal(files[0], file); assert.equal(target.value, '');
  await act(async () => input.props.onChange({ target: { files: [{ name: 'huge.pdf', size: 40 * 1024 * 1024 + 1 }], value: 'huge.pdf' } }));
  assert.equal(files.length, 1); assert.match(text(tree.root.findByProps({ role: 'alert' })), /超过 40 MiB/);
});
test('local reading is direct, while model reading requires explicit confirmation and can be cancelled without a request', async t => {
  const calls = [], props = { books: { items: [book] }, controller: { async act(value) { calls.push(value); } }, pending: false, modelAvailable: true }; let tree;
  await act(async () => { tree = Renderer.create(React.createElement(BookShelf, props)); }); t.after(async () => { await act(async () => tree.unmount()); });
  assert.equal(calls.length, 0); await act(async () => button(tree, '读下一小段').props.onClick()); assert.equal(calls[0].type, 'book.read'); assert.equal(calls[0].mode, 'local');
  await act(async () => button(tree, '让小鲸鱼讲讲').props.onClick()); assert.equal(calls.length, 1); assert.equal(tree.root.findByProps({ 'aria-label': '确认共读内容' }).props.role, 'dialog');
  await act(async () => button(tree, '先不读').props.onClick()); assert.equal(calls.length, 1); assert.equal(tree.root.findAllByProps({ 'aria-label': '确认共读内容' }).length, 0);
  await act(async () => button(tree, '让小鲸鱼讲讲').props.onClick()); await act(async () => button(tree, '共读并记笔记').props.onClick());
  assert.equal(calls.length, 2); assert.equal(calls[1].type, 'book.read'); assert.equal(calls[1].id, book.id); assert.equal(calls[1].mode, 'model');
});
test('the real book controls expose cancellation only during their own import or model-read operation', async t => {
  const importing = deferred(), modelling = deferred(), calls = []; let pdfCancels = 0, modelCancels = 0;
  const controller = { async importPdf() { return importing.promise; }, async cancelPdf() { pdfCancels++; importing.resolve(false); }, async act(action) { calls.push(action); return modelling.promise; }, async cancelChat() { modelCancels++; modelling.resolve(); } };
  let tree; await act(async () => { tree = Renderer.create(React.createElement(BookShelf, { books: { items: [book] }, controller, pending: false, modelAvailable: true })); }); t.after(async () => { await act(async () => tree.unmount()); });
  assert.equal(button(tree, '取消 PDF 导入'), undefined); assert.equal(button(tree, '停止这次共读'), undefined);
  let upload;
  await act(async () => { upload = tree.root.findByProps({ 'aria-label': '添加 PDF 到共读书架' }).props.onChange({ target: { files: [pdf()], value: 'selected.pdf' } }); });
  assert(button(tree, '取消 PDF 导入')); await act(async () => button(tree, '取消 PDF 导入').props.onClick()); await upload;
  assert.equal(pdfCancels, 1); assert.equal(button(tree, '取消 PDF 导入'), undefined); assert.equal(calls.length, 0);
  await act(async () => button(tree, '让小鲸鱼讲讲').props.onClick()); let reading;
  await act(async () => { reading = button(tree, '共读并记笔记').props.onClick(); });
  assert(button(tree, '停止这次共读')); assert.equal(calls.length, 1); assert.equal(calls[0].mode, 'model');
  await act(async () => button(tree, '停止这次共读').props.onClick()); await reading;
  assert.equal(modelCancels, 1); assert.equal(button(tree, '停止这次共读'), undefined); assert.equal(calls.length, 1);
});

test('a second window never cancels a PDF ticket just because it appears in the shared snapshot', async () => {
  const actions = [];
  const controller = new WhaleController({
    async act(action) {
      actions.push(action.type);
      return { ...view(2), books: { items: [], upload: { uploadId: 'other-window' } } };
    },
  });
  await controller.act({ type: 'learning.search', query: 'book' });
  await controller.cancelPdf();
  controller.dispose();
  assert.deepEqual(actions, ['learning.search']);
});

test('a ticket delivered after local cancellation is released exactly once without uploading a chunk', async () => {
  const started = deferred(), release = deferred();
  const f = transport({ onAction: async (action, response) => {
    if (action.type === 'book.upload.start') { started.resolve(); await release.promise; }
    return response;
  } });
  const pending = f.controller.importPdf(pdf());
  await reached(started, pending, f.controller);
  await f.controller.cancelPdf();
  release.resolve();
  assert.equal(await pending, false);
  f.controller.dispose();
  assert.deepEqual(f.calls.map(a => a.type), ['book.upload.start', 'book.upload.cancel']);
});

test('invalid chunk sizes fail before the binary loop and release the owned ticket', async () => {
  for (const chunkBytes of [0, -1, 0.3, 1024 * 1024]) {
    const f = transport({ chunkBytes });
    assert.equal(await f.controller.importPdf(pdf()), false);
    assert.match(f.controller.getSnapshot().error, /分块大小无效/);
    assert.deepEqual(f.calls.map(a => a.type), ['book.upload.start', 'book.upload.cancel']);
    f.controller.dispose();
  }
});
