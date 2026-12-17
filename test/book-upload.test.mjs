import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { BookUploadService, BOOK_UPLOAD_CHUNK_BYTES, BOOK_UPLOAD_MAX_BYTES, BOOK_UPLOAD_TTL_MS } from '../lib/bookUploadService.js';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function begin(service, bytes, digest = hash(bytes)) { return service.start({ name: '实际材料.pdf', bytes: bytes.length, sha256: digest }); }
function send(service, ticket, bytes) {
  for (let offset = 0; offset < bytes.length; offset += ticket.chunkBytes) {
    const chunk = bytes.subarray(offset, offset + ticket.chunkBytes);
    assert.equal(service.append({ uploadId: ticket.uploadId, offset, base64: chunk.toString('base64') }).received, offset + chunk.length);
  }
}
test('a capability upload preserves exact binary bytes, uses bounded chunks and is consumed exactly once', () => {
  const service = new BookUploadService(), bytes = Buffer.alloc(BOOK_UPLOAD_CHUNK_BYTES + 17, 0x8f);
  const ticket = begin(service, bytes);
  assert.equal(ticket.chunkBytes, 128 * 1024); assert.match(ticket.uploadId, /^[a-f0-9-]{36}$/);
  send(service, ticket, bytes);
  const result = service.finish(ticket.uploadId);
  assert.equal(result.name, '实际材料.pdf'); assert.deepEqual(Buffer.from(result.bytes), bytes); assert.equal(result.sha256, hash(bytes));
  assert.throws(() => service.finish(ticket.uploadId), /BOOK_UPLOAD_MISSING/); service.dispose();
});
test('wrong capabilities, offsets, duplicate blocks and noncanonical base64 cannot alter the active upload', () => {
  const service = new BookUploadService(), bytes = Buffer.alloc(BOOK_UPLOAD_CHUNK_BYTES + 1);
  const ticket = begin(service, bytes);
  assert.throws(() => begin(service, Buffer.from('new')), /BOOK_UPLOAD_BUSY/);
  assert.throws(() => service.append({ uploadId: 'wrong', offset: 0, base64: '' }), /BOOK_UPLOAD_MISSING/);
  assert.throws(() => service.append({ uploadId: ticket.uploadId, offset: 1, base64: '' }), /BOOK_UPLOAD_OFFSET/);
  assert.throws(() => service.append({ uploadId: ticket.uploadId, offset: 0, base64: 'AA==' }), /BOOK_UPLOAD_CHUNK/);
  const first = bytes.subarray(0, BOOK_UPLOAD_CHUNK_BYTES).toString('base64');
  service.append({ uploadId: ticket.uploadId, offset: 0, base64: first });
  assert.throws(() => service.append({ uploadId: ticket.uploadId, offset: 0, base64: first }), /BOOK_UPLOAD_OFFSET/);
  assert.throws(() => service.append({ uploadId: ticket.uploadId, offset: BOOK_UPLOAD_CHUNK_BYTES, base64: 'AB==' }), /BOOK_UPLOAD_CHUNK/);
  service.cancel('not-the-capability');
  service.append({ uploadId: ticket.uploadId, offset: BOOK_UPLOAD_CHUNK_BYTES, base64: 'AA==' });
  assert.deepEqual(Buffer.from(service.finish(ticket.uploadId).bytes), bytes); service.dispose();
});
test('incomplete uploads stay incomplete; digest failure consumes the damaged upload without publishing bytes', () => {
  const service = new BookUploadService(), bytes = Buffer.from('%PDF- actual bytes');
  let ticket = begin(service, bytes);
  assert.throws(() => service.finish(ticket.uploadId), /BOOK_UPLOAD_INCOMPLETE/);
  send(service, ticket, bytes); assert.equal(service.finish(ticket.uploadId).sha256, hash(bytes));
  ticket = begin(service, bytes, '0'.repeat(64)); send(service, ticket, bytes);
  assert.throws(() => service.finish(ticket.uploadId), /BOOK_UPLOAD_DIGEST/);
  assert.throws(() => service.finish(ticket.uploadId), /BOOK_UPLOAD_MISSING/); service.dispose();
});
test('expiry, cancellation and disposal release capabilities and enforce fixed upload limits', () => {
  let now = 10; const service = new BookUploadService({ clock: () => now }), bytes = Buffer.from('%PDF- small');
  const ticket = begin(service, bytes); assert.equal(ticket.expiresAt, now + BOOK_UPLOAD_TTL_MS);
  now = ticket.expiresAt;
  assert.throws(() => service.finish(ticket.uploadId), /BOOK_UPLOAD_MISSING/);
  const second = begin(service, bytes); service.cancel(second.uploadId); const third = begin(service, bytes); service.dispose();
  assert.throws(() => service.finish(third.uploadId), /BOOK_UPLOAD_CLOSED/);
  assert.throws(() => begin(service, bytes), /BOOK_UPLOAD_CLOSED/);
  const bounded = new BookUploadService();
  for (const size of [0, BOOK_UPLOAD_MAX_BYTES + 1, 1.2, NaN]) assert.throws(() => bounded.start({ name: 'x.pdf', bytes: size, sha256: hash(bytes) }), /BOOK_UPLOAD_SIZE/);
  for (const name of ['../x.pdf', 'x.txt', 'folder/x.pdf', 'x\0.pdf']) assert.throws(() => bounded.start({ name, bytes: bytes.length, sha256: hash(bytes) }), /BOOK_UPLOAD_NAME/);
  assert.throws(() => bounded.start({ name: 'x.pdf', bytes: bytes.length, sha256: 'not-a-digest' }), /BOOK_UPLOAD_DIGEST/); bounded.dispose();
});
