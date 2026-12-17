/** Limits of the native RPC transport. Stored records have separate domain constraints. */
export const transferLimits = Object.freeze({
  actionCharacters: 300_000,
  chatCharacters: 12_000,
  backupBytes: 24_000_000,
});
export const backupSizeLabel = transferLimits.backupBytes / 1_000_000 + ' MB';
