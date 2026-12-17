/** Shared by the selection UI, binary transport, parser worker and persisted book validator. */
const MiB = 1024 * 1024;
export const BOOK_UPLOAD_MAX_BYTES = 40 * MiB;
export const BOOK_UPLOAD_CHUNK_BYTES = 128 * 1024;
export const BOOK_LIMITS = Object.freeze({
  books: 20,
  pages: 2000,
  pageCharacters: 100_000,
  bookTextBytes: 6 * MiB,
  libraryTextBytes: 8 * MiB,
  sessions: 100,
  readPages: 3,
  readCharacters: 6000,
  summaryCharacters: 2000,
});

export const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;
export const uploadSizeLabel = BOOK_UPLOAD_MAX_BYTES / MiB + ' MiB';
export const bookTextSizeLabel = BOOK_LIMITS.bookTextBytes / MiB + ' MiB';
export const libraryTextSizeLabel = BOOK_LIMITS.libraryTextBytes / MiB + ' MiB';
