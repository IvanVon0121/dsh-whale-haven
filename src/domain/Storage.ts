import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, lstat, readdir } from 'node:fs/promises';
import { dirname, join, resolve, relative, sep } from 'node:path';

export class HavenDataError extends Error {
  constructor(message: string, readonly code: string, options?: ErrorOptions) { super(message, options); this.name = 'HavenDataError'; }
}
export const digest = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
export type StoreEntry = { name: string; payload: unknown };
export interface StoreAccess {
  read<T>(name: string, fallback: T): Promise<T>;
  readRequired<T>(name: string): Promise<T>;
  write(name: string, payload: unknown): Promise<void>;
  remove(name: string): Promise<void>;
  list(prefix?: string): Promise<string[]>;
}
type Envelope = { format: 'whale-haven-document'; version: 1; sha256: string; payload: unknown };
type RestoreJournal = { format: 'whale-haven-restore'; version: 1; root: string; previous: string; stage: string; phase: 'prepared' | 'committed' };
const MAX_DOCUMENT = 16 * 1024 * 1024;
const MAX_FILES = 20_000;

/** Owns private on-disk data, checksums and atomic document replacement. No workspace paths are accepted as record names. */
export class PrivateStore {
  readonly root: string;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(root: string, private readonly hooks: { beforeWrite?: (name: string, payload: unknown) => void | Promise<void>; beforeReplaceCommit?: () => void | Promise<void> } = {}) {
    this.root = resolve(root);
    if (this.root === dirname(this.root)) throw new HavenDataError('插件数据目录不能是文件系统根目录。', 'UNSAFE_DATA_ROOT');
  }
  async init(): Promise<void> {
    await this.recoverRestore();
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const stat = await lstat(this.root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new HavenDataError('插件数据目录必须是实际目录，不能是符号链接。', 'UNSAFE_DATA_ROOT');
  }
  private async writeRestoreJournal(journal: RestoreJournal): Promise<void> {
    const path = this.root + '.restore-journal.json', temporary = path + `.${randomUUID()}.tmp`;
    try {
      const file = await open(temporary, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify(journal)); await file.sync(); } finally { await file.close(); }
      await rename(temporary, path); await this.syncDirectory(dirname(this.root));
    } finally { await rm(temporary, { force: true }); }
  }
  private async recoverRestore(): Promise<void> {
    const path = this.root + '.restore-journal.json'; let journal: RestoreJournal;
    try {
      const stat = await lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw new HavenDataError('恢复日志类型异常，已保留供诊断。', 'CORRUPT_RESTORE_JOURNAL');
      journal = JSON.parse(await readFile(path, 'utf8')) as RestoreJournal;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new HavenDataError('无法读取未完成的恢复日志，请保留私人数据目录供诊断。', 'CORRUPT_RESTORE_JOURNAL', { cause: error });
    }
    const uuid = '[a-f0-9-]{36}';
    const safeSibling = (value: string, suffix: string) => typeof value === 'string' && value.startsWith(this.root + suffix) && new RegExp(`^${uuid}$`).test(value.slice((this.root + suffix).length));
    if (journal.format !== 'whale-haven-restore' || journal.version !== 1 || journal.root !== this.root || !['prepared', 'committed'].includes(journal.phase)
      || !safeSibling(journal.previous, '.previous-') || !safeSibling(journal.stage, '.restore-')) throw new HavenDataError('恢复日志路径或版本无效，已拒绝自动恢复。', 'CORRUPT_RESTORE_JOURNAL');
    const existsDirectory = async (directory: string): Promise<boolean> => {
      try { const stat = await lstat(directory); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new HavenDataError('恢复目录不能是符号链接。', 'CORRUPT_RESTORE_JOURNAL'); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    };
    const hasPrevious = await existsDirectory(journal.previous), hasRoot = await existsDirectory(this.root);
    if (journal.phase === 'prepared') {
      // A process may die between either rename and the durable commit marker.
      // Until committed, roll back to the intact old generation before making a fresh root.
      if (hasPrevious) { if (hasRoot) await rm(this.root, { recursive: true, force: true }); await rename(journal.previous, this.root); }
      else if (!hasRoot) throw new HavenDataError('未完成恢复的旧目录与当前目录都缺失，已停止，避免创建空存档。', 'CORRUPT_RESTORE_JOURNAL');
    } else {
      if (!hasRoot) throw new HavenDataError('已提交恢复的目录缺失，已停止并保留旧目录。', 'CORRUPT_RESTORE_JOURNAL');
      if (hasPrevious) await rm(journal.previous, { recursive: true, force: true });
    }
    if (await existsDirectory(journal.stage)) await rm(journal.stage, { recursive: true, force: true });
    await rm(path, { force: true }); await this.syncDirectory(dirname(this.root));
  }
  private path(name: string): string {
    const parts = name.split('/');
    if (!name || name.length > 500 || parts.some(part => !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,150}$/.test(part) || part === '.' || part === '..')) {
      throw new HavenDataError('记录路径不合法。', 'UNSAFE_RECORD_PATH');
    }
    const path = resolve(this.root, ...parts) + '.json';
    if (relative(this.root, path).startsWith('..' + sep)) throw new HavenDataError('记录路径越界。', 'UNSAFE_RECORD_PATH');
    return path;
  }
  private async safeParents(path: string): Promise<void> {
    let current = this.root;
    for (const part of relative(this.root, dirname(path)).split(sep).filter(Boolean)) {
      current = join(current, part);
      await mkdir(current, { recursive: true, mode: 0o700 });
      const stat = await lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new HavenDataError('数据记录不能穿过符号链接。', 'UNSAFE_RECORD_PATH');
    }
  }
  private async readDirect<T>(name: string, fallback?: T, required = false): Promise<T> {
    const path = this.path(name);
    let bytes: Buffer;
    try {
      await this.safeParents(path);
      const stat = await lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_DOCUMENT) throw new HavenDataError(`记录 ${name} 类型或大小异常。`, 'CORRUPT_RECORD');
      bytes = await readFile(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !required) return structuredClone(fallback) as T;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HavenDataError(`找不到记录 ${name}。`, 'MISSING_RECORD', { cause: error });
      throw error;
    }
    try {
      const envelope = JSON.parse(bytes.toString('utf8')) as Envelope;
      if (envelope.format !== 'whale-haven-document' || envelope.version !== 1 || envelope.sha256 !== digest(JSON.stringify(envelope.payload))) throw new Error('checksum/version');
      return envelope.payload as T;
    } catch (error) { throw new HavenDataError(`记录 ${name} 校验失败，已保留原文件供诊断。`, 'CORRUPT_RECORD', { cause: error }); }
  }
  private async writeDirect(name: string, payload: unknown): Promise<void> {
    const serialized = JSON.stringify(payload);
    if (serialized === undefined || serialized.length > MAX_DOCUMENT - 512) throw new HavenDataError('记录太大或不能序列化。', 'RECORD_LIMIT');
    await this.hooks.beforeWrite?.(name, payload);
    const path = this.path(name);
    await this.safeParents(path);
    const temporary = join(dirname(path), `.whale-${randomUUID()}.tmp`);
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify({ format: 'whale-haven-document', version: 1, sha256: digest(serialized), payload } satisfies Envelope));
        await handle.sync();
      } finally { await handle.close(); }
      await rename(temporary, path); await this.syncDirectory(dirname(path));
    }
    finally { await rm(temporary, { force: true }); }
  }
  private async syncDirectory(path: string): Promise<void> {
    const directory = await open(path, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
  }
  private async listDirect(prefix = ''): Promise<string[]> {
    if (prefix) this.path(prefix);
    const names: string[] = [];
    const walk = async (path: string): Promise<void> => {
      for (const item of await readdir(path, { withFileTypes: true })) {
        if (item.isSymbolicLink()) throw new HavenDataError('私人数据中出现符号链接，已停止读取。', 'UNSAFE_RECORD_PATH');
        if (item.name.startsWith('.')) continue;
        const child = join(path, item.name);
        if (item.isDirectory()) await walk(child);
        else if (item.isFile() && item.name.endsWith('.json')) {
          const name = relative(this.root, child).split(sep).join('/').slice(0, -5);
          this.path(name);
          if (!prefix || name === prefix || name.startsWith(prefix + '/')) names.push(name);
          if (names.length > MAX_FILES) throw new HavenDataError('私人记录数量超过维护上限。', 'RECORD_LIMIT');
        }
      }
    };
    if (prefix) {
      await this.safeParents(this.path(prefix));
      const directory = this.path(prefix).slice(0, -5);
      try {
        const stat = await lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new HavenDataError('记录集合不是安全目录。', 'UNSAFE_RECORD_PATH');
        await walk(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        try { const stat = await lstat(this.path(prefix)); if (stat.isFile() && !stat.isSymbolicLink()) names.push(prefix); else throw new HavenDataError('记录集合类型异常。', 'UNSAFE_RECORD_PATH'); }
        catch (inner) { if ((inner as NodeJS.ErrnoException).code !== 'ENOENT') throw inner; }
      }
    } else await walk(this.root);
    return names.sort();
  }
  transaction<T>(action: (access: StoreAccess) => Promise<T>): Promise<T> {
    const access: StoreAccess = {
      read: <T>(name: string, fallback: T) => this.readDirect<T>(name, fallback), readRequired: <T>(name: string) => this.readDirect<T>(name, undefined, true),
      write: (name, payload) => this.writeDirect(name, payload), remove: async name => { const path = this.path(name); await this.safeParents(path); await rm(path, { force: true }); },
      list: prefix => this.listDirect(prefix),
    };
    const next = this.queue.then(() => action(access));
    this.queue = next.catch(() => {}); return next;
  }
  read<T>(name: string, fallback: T): Promise<T> { return this.transaction(tx => tx.read(name, fallback)); }
  readRequired<T>(name: string): Promise<T> { return this.transaction(tx => tx.readRequired(name)); }
  write(name: string, payload: unknown): Promise<void> { return this.transaction(tx => tx.write(name, payload)); }
  remove(name: string): Promise<void> { return this.transaction(tx => tx.remove(name)); }
  list(prefix?: string): Promise<string[]> { return this.transaction(tx => tx.list(prefix)); }
  exportEntries(): Promise<StoreEntry[]> { return this.transaction(async tx => { const entries: StoreEntry[] = []; for (const name of await tx.list()) entries.push({ name, payload: await tx.readRequired(name) }); return entries; }); }
  async fingerprint(): Promise<string> { return digest(JSON.stringify(await this.exportEntries())); }

  /** Stage a complete validated snapshot beside the live directory; rollback keeps the previous directory on any failed swap. */
  replaceEntries(entries: StoreEntry[], expectedFingerprint: string): Promise<void> {
    return this.transaction(async tx => {
      const current: StoreEntry[] = []; for (const name of await tx.list()) current.push({ name, payload: await tx.readRequired(name) });
      if (digest(JSON.stringify(current)) !== expectedFingerprint) throw new HavenDataError('恢复预览之后数据发生变化，请重新预览。', 'STALE_RESTORE');
      const names = new Set<string>(); let total = 0;
      for (const entry of entries) {
        this.path(entry.name);
        if (names.has(entry.name)) throw new HavenDataError('备份包含重复记录。', 'INVALID_BACKUP');
        names.add(entry.name); total += JSON.stringify(entry.payload).length;
      }
      if (entries.length > MAX_FILES || total > 64 * 1024 * 1024) throw new HavenDataError('备份超过恢复大小限制。', 'RECORD_LIMIT');
      const stage = this.root + `.restore-${randomUUID()}`;
      const previous = this.root + `.previous-${randomUUID()}`;
      const stagedStore = new PrivateStore(stage, this.hooks);
      let movedOld = false, movedNew = false;
      const journal: RestoreJournal = { format: 'whale-haven-restore', version: 1, root: this.root, previous, stage, phase: 'prepared' };
      try {
        await stagedStore.init();
        for (const entry of entries) await stagedStore.write(entry.name, entry.payload);
        await this.writeRestoreJournal(journal);
        await rename(this.root, previous); movedOld = true;
        await this.hooks.beforeReplaceCommit?.();
        await rename(stage, this.root); movedNew = true;
        await this.syncDirectory(dirname(this.root));
        await this.writeRestoreJournal({ ...journal, phase: 'committed' });
      } catch (error) {
        if (movedNew) await rm(this.root, { recursive: true, force: true });
        if (movedOld) await rename(previous, this.root);
        await rm(this.root + '.restore-journal.json', { force: true });
        await this.syncDirectory(dirname(this.root));
        throw new HavenDataError('恢复失败，原私人数据已保留。', 'RESTORE_FAILED', { cause: error });
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
      await rm(previous, { recursive: true, force: true });
      await rm(this.root + '.restore-journal.json', { force: true });
      await this.syncDirectory(dirname(this.root));
    });
  }
}
