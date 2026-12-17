import { isBackupRecord, validateIndependentRecord } from './BackupRecords.js';
import { digest, HavenDataError, type PrivateStore, type StoreEntry } from './Storage.js';
import { validatePersonalityInput, type PersonalityState } from './Personality.js';
import { validateBranch, validateMessage, type Branch, type ChapterSummary, type Checkpoint, type MemoryFactVersion, type MemoryMessage } from './Memory.js';

interface BackupFile extends StoreEntry { sha256: string }
export interface HavenBackup {
  format: 'whale-haven-backup'; version: 1; createdAt: string;
  scope: { credentials: false; attachmentResources: 'references-only'; derivedIndex: 'rebuild-on-demand' };
  files: BackupFile[];
}
export interface BackupPreview {
  formatVersion: 1; createdAt: string; bytes: number;
  files: { name: string; path: string; bytes: number; sha256: string }[];
  counts: { personalityVersions: number; branches: number; messages: number; summaries: number; checkpoints: number; memories: number; otherDocuments: number };
  warnings: string[]; fingerprint: string; dataFingerprint: string; backupHash: string;
}
type EntryValidators = Record<string, (payload: unknown) => void>;
const sensitiveKey = /^(?:api[-_]?key|access[-_]?token|refresh[-_]?token|authorization|password|secret|credentials|private[-_]?key)$/i;
function validatePlainData(value: unknown, depth = 0): void {
  if (depth > 64) throw new HavenDataError('备份嵌套过深。', 'INVALID_BACKUP');
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return;
  if (Array.isArray(value)) { for (const child of value) validatePlainData(child, depth + 1); return; }
  if (typeof value !== 'object') throw new HavenDataError('备份包含非 JSON 数据。', 'INVALID_BACKUP');
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (sensitiveKey.test(key)) throw new HavenDataError('备份包含结构化凭据字段，已拒绝导出或导入。', 'CREDENTIALS_IN_BACKUP');
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new HavenDataError('备份包含不安全对象字段。', 'INVALID_BACKUP');
    validatePlainData(child, depth + 1);
  }
}
function assertRecord(value: unknown, message: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HavenDataError(message, 'INVALID_BACKUP');
}

/** Portable JSON backup of saved documents only. Preview is bound to both this backup and the live data, never credentials or remote resources. */
export class BackupManager {
  constructor(private readonly store: PrivateStore, private readonly validators: EntryValidators = {}) {}
  async export(): Promise<string> {
    const entries = await this.store.transaction(async tx => { const records: StoreEntry[] = []; for (const name of (await tx.list()).filter(item => item !== 'memory/index')) records.push({ name, payload: await tx.readRequired(name) }); return records; });
    const files = entries.map(entry => ({ ...entry, sha256: digest(JSON.stringify(entry.payload)) }));
    const backup: HavenBackup = { format: 'whale-haven-backup', version: 1, createdAt: new Date().toISOString(), scope: { credentials: false, attachmentResources: 'references-only', derivedIndex: 'rebuild-on-demand' }, files };
    this.validate(backup); return JSON.stringify(backup, null, 2);
  }
  private parse(text: string): HavenBackup {
    if (typeof text !== 'string' || text.length > 64 * 1024 * 1024) throw new HavenDataError('备份超过大小限制。', 'INVALID_BACKUP');
    let backup: HavenBackup;
    try { backup = JSON.parse(text) as HavenBackup; } catch (error) { throw new HavenDataError('备份不是有效 JSON。', 'INVALID_BACKUP', { cause: error }); }
    this.validate(backup); return backup;
  }
  private validate(backup: HavenBackup): void {
    if (!backup || backup.format !== 'whale-haven-backup' || backup.version !== 1 || !Array.isArray(backup.files) || !backup.files.length || backup.files.length > 20000 || typeof backup.createdAt !== 'string' || !Number.isFinite(Date.parse(backup.createdAt))) throw new HavenDataError('备份格式或版本不兼容。', 'INVALID_BACKUP');
    if (!backup.scope || backup.scope.credentials !== false || backup.scope.attachmentResources !== 'references-only') throw new HavenDataError('备份声明的范围不兼容。', 'INVALID_BACKUP');
    const byName = new Map<string, unknown>();
    for (const file of backup.files) {
      if (!file || typeof file.name !== 'string' || !isBackupRecord(file.name) || file.name.includes('..') || byName.has(file.name) || file.sha256 !== digest(JSON.stringify(file.payload))) throw new HavenDataError('备份记录越界、重复或哈希不符。', 'INVALID_BACKUP');
      validatePlainData(file.payload); byName.set(file.name, file.payload);
      validateIndependentRecord(file.name, file.payload);
      this.validators[file.name]?.(file.payload);
    }
    const personality = byName.get('personality/state') as PersonalityState | undefined;
    if (!personality || !Array.isArray(personality.versions) || !personality.versions.length || !personality.versions.some(item => item.version === personality.currentVersion)) throw new HavenDataError('备份缺少可用的人格版本。', 'INVALID_BACKUP');
    const personalityIds = new Set<number>();
    for (const card of personality.versions) { validatePersonalityInput(card); if (!Number.isInteger(card.version) || card.version < 1 || personalityIds.has(card.version)) throw new HavenDataError('备份人格版本无效。', 'INVALID_BACKUP'); personalityIds.add(card.version); }
    if (!byName.has('branches/main')) throw new HavenDataError('备份缺少主分支原始清单。', 'INVALID_BACKUP');
    const has = (kind: string, recordId: string): boolean => typeof recordId === 'string' && byName.has(`${kind}/${recordId}`);
    for (const [name, payload] of byName) {
      assertRecord(payload, `备份 ${name} 不是记录对象。`);
      if (name.startsWith('messages/')) {
        const message = validateMessage(payload as unknown as MemoryMessage);
        if (name !== `messages/${message.id}` || !has('branches', message.branchId) || !personalityIds.has(message.personalityVersion)) throw new HavenDataError('备份原文引用缺失。', 'INVALID_BACKUP');
      } else if (name.startsWith('branches/')) {
        const branch = validateBranch(payload as unknown as Branch);
        if (name !== `branches/${branch.id}` || branch.messageIds.some(recordId => !has('messages', recordId)) || branch.checkpointIds.some(recordId => !has('checkpoints', recordId)) || Object.values(branch.memoryRefs).some(recordId => !has('facts', recordId)) || (branch.parentCheckpointId && !has('checkpoints', branch.parentCheckpointId))) throw new HavenDataError('备份分支来源不完整。', 'INVALID_BACKUP');
      } else if (name.startsWith('summaries/')) {
        const summary = payload as unknown as ChapterSummary;
        if (name !== `summaries/${summary.id}` || typeof summary.text !== 'string' || summary.text.length > 12000 || !Array.isArray(summary.sourceMessageIds) || summary.sourceMessageIds.some(recordId => !has('messages', recordId)) || !has('branches', summary.branchId) || !['user-authored', 'local-extract'].includes(summary.method)) throw new HavenDataError('备份章节摘要来源不完整。', 'INVALID_BACKUP');
      } else if (name.startsWith('checkpoints/')) {
        const checkpoint = payload as unknown as Checkpoint;
        if (name !== `checkpoints/${checkpoint.id}` || !Array.isArray(checkpoint.messageIds) || !Array.isArray(checkpoint.summaryIds) || checkpoint.messageIds.some(recordId => !has('messages', recordId)) || checkpoint.summaryIds.some(recordId => !has('summaries', recordId)) || !has('summaries', checkpoint.summaryId) || !has('branches', checkpoint.branchId) || !personalityIds.has(checkpoint.personalityVersion) || !checkpoint.memoryRefs || Object.values(checkpoint.memoryRefs).some(recordId => !has('facts', recordId))) throw new HavenDataError('备份检查点引用不完整。', 'INVALID_BACKUP');
      } else if (name.startsWith('facts/')) {
        const fact = payload as unknown as MemoryFactVersion;
        if (name !== `facts/${fact.id}` || typeof fact.text !== 'string' || fact.text.length > 2000 || !['active', 'corrected', 'forgotten'].includes(fact.status) || !Array.isArray(fact.sourceMessageIds) || fact.sourceMessageIds.some(recordId => !has('messages', recordId)) || !has('branches', fact.branchId) || (fact.previousVersionId && !has('facts', fact.previousVersionId))) throw new HavenDataError('备份共同记忆来源不完整。', 'INVALID_BACKUP');
      } else if (name === 'memory/forgotten') {
        if (!Array.isArray(payload.factIds) || !Array.isArray(payload.messageIds) || payload.messageIds.some(recordId => typeof recordId !== 'string' || !has('messages', recordId))) throw new HavenDataError('备份遗忘清单无效。', 'INVALID_BACKUP');
      } else if (name === 'app/state') {
        if (payload.version !== 1 || !Number.isInteger(payload.revision) || typeof payload.branchId !== 'string' || !has('branches', payload.branchId)) throw new HavenDataError('备份应用状态不兼容。', 'INVALID_BACKUP');
      }
    }
  }
  async preview(text: string): Promise<BackupPreview> {
    const backup = this.parse(text), dataFingerprint = await this.store.fingerprint(), backupHash = digest(text);
    const counts = { personalityVersions: (backup.files.find(file => file.name === 'personality/state')!.payload as PersonalityState).versions.length,
      branches: 0, messages: 0, summaries: 0, checkpoints: 0, memories: 0, otherDocuments: 0 };
    for (const file of backup.files) {
      if (file.name.startsWith('branches/')) counts.branches++;
      else if (file.name.startsWith('messages/')) counts.messages++;
      else if (file.name.startsWith('summaries/')) counts.summaries++;
      else if (file.name.startsWith('checkpoints/')) counts.checkpoints++;
      else if (file.name.startsWith('facts/')) counts.memories++;
      else counts.otherDocuments++;
    }
    return { formatVersion: 1, createdAt: backup.createdAt, bytes: Buffer.byteLength(text), counts,
      files: backup.files.map(file => ({ name: file.name, path: `${file.name}.json`, bytes: Buffer.byteLength(JSON.stringify(file.payload)), sha256: file.sha256 })),
      warnings: ['恢复将替换本地插件存档；请先导出当前备份。', '附件只包含引用和已保存元数据，不包含远端资料或附件二进制。', '旧备份可能包含后来遗忘的原文和记忆；恢复旧备份可能重新带回这些内容。', '不包含模型凭据、隐藏状态或生成结果可重复性保证。'],
      fingerprint: digest(`${dataFingerprint}:${backupHash}`), dataFingerprint, backupHash };
  }
  async restore(text: string, expectedFingerprint: string): Promise<BackupPreview> {
    const preview = await this.preview(text);
    if (preview.fingerprint !== expectedFingerprint) throw new HavenDataError('备份或本地数据在预览后变化，请重新预览。', 'STALE_RESTORE');
    const backup = this.parse(text);
    await this.store.replaceEntries(backup.files.map(({ name, payload }) => ({ name, payload })), preview.dataFingerprint);
    return preview;
  }
}
