import type { RestorePreview, WhaleAction, WhaleView } from '../contracts.js';

type RemoteResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string; details?: unknown } };
export type WhaleEventStream = AsyncIterable<string> & { dispose(): void };
export interface NativeWhaleRemote {
  getState(): Promise<RemoteResult<string>>;
  act(actionJson: string): Promise<RemoteResult<string>>;
  sendChat(text: string, mode: 'local' | 'model'): Promise<RemoteResult<string>>;
  cancelChat(): Promise<RemoteResult<null>>;
  events(): WhaleEventStream;
  exportBackup(): Promise<RemoteResult<string>>;
  previewRestore(backupJson: string): Promise<RemoteResult<string>>;
  restoreBackup(backupJson: string, fingerprint: string): Promise<RemoteResult<string>>;
}
export interface WhaleRemote {
  getState(): Promise<WhaleView>;
  act(action: WhaleAction): Promise<WhaleView>;
  sendChat(text: string, mode: 'local' | 'model'): Promise<WhaleView>;
  cancelChat(): Promise<void>;
  events(): WhaleEventStream;
  exportBackup(): Promise<string>;
  previewRestore(backupJson: string): Promise<RestorePreview>;
  restoreBackup(backupJson: string, fingerprint: string): Promise<WhaleView>;
}
export class WhaleRemoteError extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) { super(message); this.name = 'WhaleRemoteError'; }
}
async function unwrap<T>(pending: Promise<RemoteResult<T>>): Promise<T> {
  const result = await pending;
  if (!result || typeof result.ok !== 'boolean') throw new WhaleRemoteError('REMOTE_FORMAT', '宿主返回格式不兼容，请检查插件版本。');
  if (!result.ok) throw new WhaleRemoteError(result.error.code, result.error.message, result.error.details);
  return result.value;
}
export function parseView(text: string): WhaleView {
  const view = JSON.parse(text) as WhaleView;
  if (!view || !Number.isSafeInteger(view.revision) || !view.chat || !Array.isArray(view.chat.messages) || !view.personality?.current || !view.room || !Array.isArray(view.room.furniture)) throw new WhaleRemoteError('VIEW_FORMAT', '鲸归状态无法读取，请重新加载。');
  return view;
}
/** Only this boundary knows the native result carrier and JSON transport. Streams keep their native handle. */
export function adaptNativeRemote(native: NativeWhaleRemote): WhaleRemote {
  return {
    getState: async () => parseView(await unwrap(native.getState())),
    act: async action => parseView(await unwrap(native.act(JSON.stringify(action)))),
    sendChat: async (text, mode) => parseView(await unwrap(native.sendChat(text, mode))),
    cancelChat: async () => { await unwrap(native.cancelChat()); },
    events: () => native.events(),
    exportBackup: () => unwrap(native.exportBackup()),
    previewRestore: async text => JSON.parse(await unwrap(native.previewRestore(text))) as RestorePreview,
    restoreBackup: async (text, fingerprint) => parseView(await unwrap(native.restoreBackup(text, fingerprint))),
  };
}
