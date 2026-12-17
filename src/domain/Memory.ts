import { randomUUID } from 'node:crypto';
import { digest, HavenDataError, type PrivateStore, type StoreAccess } from './Storage.js';

export interface ModelRecord { provider?: string; model?: string; maxTokens?: number; temperature?: number }
export interface AttachmentReference { id: string; name: string; uri?: string; sha256?: string }
export interface MemoryMessage {
  id: string; branchId: string; sequence: number; previousId?: string; unitId: string;
  createdAt: string; role: 'user' | 'assistant' | 'system'; text: string;
  personalityVersion: number; model?: ModelRecord; attachments: AttachmentReference[];
}
export interface Branch {
  id: string; name: string; createdAt: string; parentCheckpointId?: string; revision: number;
  messageIds: string[]; checkpointIds: string[]; memoryRefs: Record<string, string>; memoryVersion: number;
  preferencePolicy: 'current' | 'checkpoint'; pinnedPersonalityVersion?: number;
  archivedMessageCount: number; activeCheckpointId?: string;
}

/** A checkpoint keeps its own personality. Live branches use the version bound to this request. */
export function branchPersonality(branch: Branch, current: number): number {
  return branch.preferencePolicy === 'checkpoint' ? branch.pinnedPersonalityVersion ?? current : current;
}

export interface MemoryFactVersion {
  id: string; factId: string; branchId: string; version: number; createdAt: string;
  text: string; sourceMessageIds: string[]; status: 'active' | 'corrected' | 'forgotten'; previousVersionId?: string;
}
export interface ChapterSummary {
  id: string; branchId: string; createdAt: string; method: 'user-authored' | 'local-extract';
  text: string; sourceMessageIds: string[]; sourceBranchRevision: number; personalityVersion: number;
}
export interface ContextManifest {
  personalityVersion: number; messages: string[]; summaries: string[]; memories: string[];
  knowledge?: string[];
  budget: { maximum: number; fixedPrompt: number; outputReserve: number; selectedCharacters: number };
}
export interface Checkpoint {
  id: string; branchId: string; title: string; createdAt: string; branchRevision: number;
  messageIds: string[]; personalityVersion: number; memoryVersion: number;
  memoryRefs: Record<string, string>; summaryId: string; summaryIds: string[]; archivedMessageCount: number;
  attachments: AttachmentReference[]; model?: ModelRecord; contextManifest: ContextManifest;
}
export interface ArchiveDraft {
  branchId: string; branchRevision: number; messageIds: string[]; sourceMessageIds: string[];
  sourceHash: string; personalityVersion: number; memoryVersion: number; memoryRefs: Record<string, string>;
  summaryIds: string[]; archivedMessageCount: number; attachments: AttachmentReference[]; model?: ModelRecord; contextManifest: ContextManifest;
}
export interface MemoryContext {
  branchId: string; branchRevision: number; personalityVersion: number; memoryVersion: number;
  messages: MemoryMessage[]; summaries: ChapterSummary[]; memories: MemoryFactVersion[];
  manifest: ContextManifest; omittedMessages: number; forgottenSourceCount: number;
}
type Privacy = { factIds: string[]; messageIds: string[]; revision: number };
const emptyPrivacy = (): Privacy => ({ factIds: [], messageIds: [], revision: 0 });
const id = (): string => randomUUID();
const now = (): string => new Date().toISOString();
const recordName = (kind: string, value: string): string => {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,100}$/.test(value)) throw new HavenDataError('记录 ID 不合法。', 'INVALID_RECORD_ID');
  return `${kind}/${value}`;
};
const modelRecord = (model?: ModelRecord): ModelRecord | undefined => model ? {
  ...(typeof model.provider === 'string' ? { provider: model.provider.slice(0, 150) } : {}),
  ...(typeof model.model === 'string' ? { model: model.model.slice(0, 150) } : {}),
  ...(Number.isFinite(model.maxTokens) ? { maxTokens: model.maxTokens } : {}),
  ...(Number.isFinite(model.temperature) ? { temperature: model.temperature } : {}),
} : undefined;
function validText(text: string, limit: number, label: string): string {
  if (typeof text !== 'string' || !text.trim() || text.length > limit) throw new HavenDataError(`${label}为空或超过 ${limit} 字符。`, 'INVALID_TEXT');
  return text.trim();
}
export function validateBranch(branch: Branch): Branch {
  if (!branch || !Array.isArray(branch.messageIds) || !Array.isArray(branch.checkpointIds) || !branch.memoryRefs || !Number.isInteger(branch.revision)
    || branch.revision < 0 || typeof branch.name !== 'string' || !branch.name || branch.name.length > 80 || !Number.isFinite(Date.parse(branch.createdAt))
    || !['current', 'checkpoint'].includes(branch.preferencePolicy) || !Number.isInteger(branch.memoryVersion) || branch.memoryVersion < 0
    || Array.isArray(branch.memoryRefs) || typeof branch.memoryRefs !== 'object' || Object.keys(branch.memoryRefs).length > 10000
    || branch.messageIds.length > 100_000 || new Set(branch.messageIds).size !== branch.messageIds.length || branch.checkpointIds.length > 10000
    || !Number.isInteger(branch.archivedMessageCount) || branch.archivedMessageCount < 0 || branch.archivedMessageCount > branch.messageIds.length) {
    throw new HavenDataError('分支原始清单损坏，请使用备份恢复；原文件已保留。', 'CORRUPT_RECORD');
  }
  recordName('branches', branch.id); for (const messageId of branch.messageIds) recordName('messages', messageId);
  for (const checkpointId of branch.checkpointIds) recordName('checkpoints', checkpointId);
  for (const [factId, versionId] of Object.entries(branch.memoryRefs)) { recordName('facts', factId); recordName('facts', versionId); }
  if (branch.activeCheckpointId && !branch.checkpointIds.includes(branch.activeCheckpointId)) throw new HavenDataError('分支检查点未在原始清单中。', 'CORRUPT_RECORD');
  if (branch.parentCheckpointId) recordName('checkpoints', branch.parentCheckpointId);
  if (branch.pinnedPersonalityVersion !== undefined && (!Number.isInteger(branch.pinnedPersonalityVersion) || branch.pinnedPersonalityVersion < 1)) throw new HavenDataError('分支人格版本不合法。', 'CORRUPT_RECORD');
  return branch;
}
export function validateMessage(message: MemoryMessage): MemoryMessage {
  if (!message || !['user', 'assistant', 'system'].includes(message.role) || typeof message.text !== 'string' || !message.text || message.text.length > 32000
    || !Number.isInteger(message.sequence) || message.sequence < 0 || !Number.isFinite(Date.parse(message.createdAt))
    || !Number.isInteger(message.personalityVersion) || message.personalityVersion < 1 || !Array.isArray(message.attachments) || message.attachments.length > 20
    || message.attachments.some(item => !item || typeof item.id !== 'string' || typeof item.name !== 'string' || item.name.length > 300 || (item.uri !== undefined && (typeof item.uri !== 'string' || item.uri.length > 2000)))) throw new HavenDataError('原文记录字段损坏。', 'CORRUPT_RECORD');
  recordName('messages', message.id); recordName('branches', message.branchId); recordName('messages', message.unitId);
  if (message.previousId) recordName('messages', message.previousId); return message;
}
const branchTemplate = (branchId: string, name: string, personalityVersion: number): Branch => ({ id: branchId, name, createdAt: now(), revision: 0,
  messageIds: [], checkpointIds: [], memoryRefs: {}, memoryVersion: 0, preferencePolicy: 'current', pinnedPersonalityVersion: personalityVersion, archivedMessageCount: 0 });

/** Branch manifests commit references only after immutable originals are durable. Summaries never replace originals. */
export class MemoryRepository {
  constructor(private readonly store: PrivateStore) {}
  async init(personalityVersion = 1): Promise<Branch> {
    return this.store.transaction(async tx => {
      const existing = await tx.read<Branch | null>('branches/main', null);
      if (existing) return validateBranch(existing);
      const branch = branchTemplate('main', '鲸归 · 主线', personalityVersion);
      await tx.write('branches/main', branch);
      await tx.write('memory/index', { branchIds: ['main'], rebuiltAt: now() });
      return branch;
    });
  }
  async getBranch(branchId: string): Promise<Branch> { return validateBranch(await this.store.readRequired<Branch>(recordName('branches', branchId))); }
  async listBranches(): Promise<Branch[]> {
    return this.store.transaction(async tx => {
      const names = await tx.list('branches');
      return Promise.all(names.map(async name => validateBranch(await tx.readRequired<Branch>(name))));
    });
  }
  async createBranch(name = '新的鲸归对话', personalityVersion = 1): Promise<Branch> {
    return this.store.transaction(async tx => {
      if ((await tx.list('branches')).length >= 2000) throw new HavenDataError('分支数达到上限。', 'RECORD_LIMIT');
      const branch = branchTemplate(id(), validText(name, 80, '分支名称'), personalityVersion);
      await tx.write(recordName('branches', branch.id), branch); return branch;
    });
  }
  async append(branchId: string, role: MemoryMessage['role'], text: string, options: { personalityVersion: number; model?: ModelRecord; attachments?: AttachmentReference[]; unitId?: string }): Promise<MemoryMessage> {
    const content = validText(text, 32000, '消息');
    if (!['user', 'assistant', 'system'].includes(role) || !Number.isInteger(options.personalityVersion) || options.personalityVersion < 1) throw new HavenDataError('消息角色或人格版本不合法。', 'INVALID_MESSAGE');
    const attachments = options.attachments ?? [];
    if (attachments.length > 20 || attachments.some(item => typeof item.id !== 'string' || typeof item.name !== 'string' || item.name.length > 300 || (item.uri?.length ?? 0) > 2000)) throw new HavenDataError('附件引用不合法。', 'INVALID_ATTACHMENT');
    return this.store.transaction(async tx => {
      const branch = validateBranch(await tx.readRequired<Branch>(recordName('branches', branchId)));
      if (branch.messageIds.length >= 100_000) throw new HavenDataError('当前分支原文数量达到上限，请创建新分支。', 'RECORD_LIMIT');
      const previousId = branch.messageIds.at(-1);
      const previous = previousId ? validateMessage(await tx.readRequired<MemoryMessage>(recordName('messages', previousId))) : undefined;
      const messageId = id();
      const message: MemoryMessage = { id: messageId, branchId, sequence: branch.messageIds.length, ...(previousId ? { previousId } : {}),
        unitId: options.unitId ?? (role === 'assistant' && previous ? previous.unitId : messageId), createdAt: now(), role, text: content,
        personalityVersion: options.personalityVersion, ...(options.model ? { model: modelRecord(options.model) } : {}), attachments };
      await tx.write(recordName('messages', message.id), message);
      // Failure here leaves the immutable message intact and discoverable by rebuildIndex().
      await tx.write(recordName('branches', branchId), { ...branch, revision: branch.revision + 1, messageIds: [...branch.messageIds, message.id] });
      return message;
    });
  }
  async getMessage(messageId: string): Promise<MemoryMessage> { return validateMessage(await this.store.readRequired<MemoryMessage>(recordName('messages', messageId))); }
  async history(branchId: string, offset = 0, limit = 40): Promise<{ messages: MemoryMessage[]; total: number; offset: number; limit: number }> {
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new HavenDataError('历史分页范围不合法。', 'INVALID_PAGE');
    return this.store.transaction(async tx => {
      const branch = validateBranch(await tx.readRequired<Branch>(recordName('branches', branchId)));
      const messages = await Promise.all(branch.messageIds.slice(offset, offset + limit).map(async item => validateMessage(await tx.readRequired<MemoryMessage>(recordName('messages', item)))));
      return { messages, total: branch.messageIds.length, offset, limit };
    });
  }
  async prepareArchive(branchId: string, options: { personalityVersion: number; model?: ModelRecord; contextManifest?: ContextManifest }): Promise<ArchiveDraft> {
    return this.store.transaction(async tx => {
      const branch = validateBranch(await tx.readRequired<Branch>(recordName('branches', branchId)));
      const sourceMessageIds = branch.messageIds.slice(branch.archivedMessageCount, branch.archivedMessageCount + 1000);
      if (!sourceMessageIds.length) throw new HavenDataError('没有尚未归档的原文。', 'NOTHING_TO_ARCHIVE');
      const originals = await Promise.all(sourceMessageIds.map(messageId => tx.readRequired<MemoryMessage>(recordName('messages', messageId))));
      const previous = branch.activeCheckpointId ? await tx.readRequired<Checkpoint>(recordName('checkpoints', branch.activeCheckpointId)) : undefined;
      return { branchId, branchRevision: branch.revision, messageIds: [...branch.messageIds], sourceMessageIds, sourceHash: digest(JSON.stringify(originals)),
        personalityVersion: options.personalityVersion, memoryVersion: branch.memoryVersion, memoryRefs: { ...branch.memoryRefs },
        summaryIds: previous?.summaryIds ?? [], archivedMessageCount: branch.archivedMessageCount + sourceMessageIds.length,
        attachments: [...(previous?.attachments ?? []), ...originals.flatMap(message => message.attachments)], ...(options.model ? { model: modelRecord(options.model) } : {}),
        contextManifest: options.contextManifest ?? { personalityVersion: options.personalityVersion, messages: [...branch.messageIds], summaries: previous?.summaryIds ?? [], memories: Object.values(branch.memoryRefs),
          budget: { maximum: 0, fixedPrompt: 0, outputReserve: 0, selectedCharacters: 0 } },
      };
    });
  }
  async archive(draft: ArchiveDraft, summaryText: string, options: { signal?: AbortSignal; title?: string; method?: ChapterSummary['method'] } = {}): Promise<Checkpoint> {
    const text = validText(summaryText, 12000, '章节摘要'); options.signal?.throwIfAborted();
    return this.store.transaction(async tx => {
      const branch = validateBranch(await tx.readRequired<Branch>(recordName('branches', draft.branchId)));
      if (branch.revision !== draft.branchRevision || digest(JSON.stringify(branch.messageIds)) !== digest(JSON.stringify(draft.messageIds)) || branch.memoryVersion !== draft.memoryVersion) throw new HavenDataError('准备归档后有新消息或记忆变化，请重新生成范围。', 'STALE_ARCHIVE');
      const previousCheckpoint = branch.activeCheckpointId ? await tx.readRequired<Checkpoint>(recordName('checkpoints', branch.activeCheckpointId)) : undefined;
      if (!draft.sourceMessageIds.length || draft.sourceMessageIds.length > 1000
        || JSON.stringify(draft.sourceMessageIds) !== JSON.stringify(branch.messageIds.slice(branch.archivedMessageCount, branch.archivedMessageCount + draft.sourceMessageIds.length))
        || draft.archivedMessageCount !== branch.archivedMessageCount + draft.sourceMessageIds.length
        || JSON.stringify(draft.memoryRefs) !== JSON.stringify(branch.memoryRefs)
        || JSON.stringify(draft.summaryIds) !== JSON.stringify(previousCheckpoint?.summaryIds ?? [])) throw new HavenDataError('归档草稿的原文、章节或记忆清单不匹配。', 'STALE_ARCHIVE');
      const originals = await Promise.all(draft.sourceMessageIds.map(messageId => tx.readRequired<MemoryMessage>(recordName('messages', messageId))));
      if (digest(JSON.stringify(originals)) !== draft.sourceHash) throw new HavenDataError('原文范围或校验已变化。', 'STALE_ARCHIVE');
      options.signal?.throwIfAborted();
      const summary: ChapterSummary = { id: id(), branchId: branch.id, createdAt: now(), method: options.method ?? 'user-authored', text,
        sourceMessageIds: [...draft.sourceMessageIds], sourceBranchRevision: branch.revision, personalityVersion: draft.personalityVersion };
      await tx.write(recordName('summaries', summary.id), summary);
      const checkpoint: Checkpoint = { id: id(), branchId: branch.id, title: options.title?.trim().slice(0, 100) || `章节 ${branch.checkpointIds.length + 1}`, createdAt: now(), branchRevision: branch.revision,
        messageIds: [...draft.messageIds], personalityVersion: draft.personalityVersion, memoryVersion: draft.memoryVersion, memoryRefs: { ...draft.memoryRefs },
        summaryId: summary.id, summaryIds: [...draft.summaryIds, summary.id], archivedMessageCount: draft.archivedMessageCount, attachments: draft.attachments,
        ...(draft.model ? { model: modelRecord(draft.model) } : {}), contextManifest: draft.contextManifest };
      await tx.write(recordName('checkpoints', checkpoint.id), checkpoint);
      options.signal?.throwIfAborted();
      await tx.write(recordName('branches', branch.id), { ...branch, revision: branch.revision + 1, checkpointIds: [...branch.checkpointIds, checkpoint.id], activeCheckpointId: checkpoint.id, archivedMessageCount: draft.archivedMessageCount });
      return checkpoint;
    });
  }
  async getCheckpoint(checkpointId: string): Promise<Checkpoint> { return this.store.readRequired<Checkpoint>(recordName('checkpoints', checkpointId)); }
  async listCheckpoints(branchId: string): Promise<Checkpoint[]> {
    const branch = await this.getBranch(branchId); return Promise.all(branch.checkpointIds.map(checkpointId => this.getCheckpoint(checkpointId)));
  }
  async continueFromCheckpoint(checkpointId: string, options: { name?: string; adoptCurrentPreferences?: boolean; personalityVersion?: number } = {}): Promise<Branch> {
    return this.store.transaction(async tx => {
      const checkpoint = await tx.readRequired<Checkpoint>(recordName('checkpoints', checkpointId));
      for (const messageId of checkpoint.messageIds) validateMessage(await tx.readRequired<MemoryMessage>(recordName('messages', messageId)));
      const branch: Branch = { ...branchTemplate(id(), options.name?.trim().slice(0, 80) || `从 ${checkpoint.title} 继续`, checkpoint.personalityVersion), parentCheckpointId: checkpoint.id,
        messageIds: [...checkpoint.messageIds], checkpointIds: [checkpoint.id], activeCheckpointId: checkpoint.id, archivedMessageCount: checkpoint.archivedMessageCount,
        memoryRefs: { ...checkpoint.memoryRefs }, memoryVersion: checkpoint.memoryVersion, preferencePolicy: options.adoptCurrentPreferences ? 'current' : 'checkpoint',
        pinnedPersonalityVersion: options.adoptCurrentPreferences ? options.personalityVersion ?? checkpoint.personalityVersion : checkpoint.personalityVersion };
      await tx.write(recordName('branches', branch.id), branch); return branch;
    });
  }
  async remember(branchId: string, text: string, sourceMessageIds: string[]): Promise<MemoryFactVersion> {
    return this.store.transaction(async tx => {
      const branch = validateBranch(await tx.readRequired<Branch>(recordName('branches', branchId)));
      await this.validateSources(tx, branch, sourceMessageIds);
      const fact: MemoryFactVersion = { id: id(), factId: id(), branchId, version: 1, createdAt: now(), text: validText(text, 2000, '记忆'), sourceMessageIds: [...new Set(sourceMessageIds)], status: 'active' };
      await tx.write(recordName('facts', fact.id), fact);
      await tx.write(recordName('branches', branchId), { ...branch, revision: branch.revision + 1, memoryVersion: branch.memoryVersion + 1, memoryRefs: { ...branch.memoryRefs, [fact.factId]: fact.id } }); return fact;
    });
  }
  private async validateSources(tx: StoreAccess, branch: Branch, sources: string[]): Promise<void> {
    if (!sources.length || sources.length > 50 || sources.some(messageId => !branch.messageIds.includes(messageId))) throw new HavenDataError('共同记忆需要当前分支中的真实原文来源。', 'INVALID_MEMORY_SOURCE');
    for (const source of sources) validateMessage(await tx.readRequired<MemoryMessage>(recordName('messages', source)));
  }
  async correct(branchId: string, factId: string, text: string): Promise<MemoryFactVersion> {
    return this.changeFact(branchId, factId, validText(text, 2000, '修正记忆'), false);
  }
  async forget(branchId: string, factId: string): Promise<MemoryFactVersion> { return this.changeFact(branchId, factId, '', true); }
  private async changeFact(branchId: string, factId: string, text: string, forget: boolean): Promise<MemoryFactVersion> {
    return this.store.transaction(async tx => {
      const branch = validateBranch(await tx.readRequired<Branch>(recordName('branches', branchId)));
      const versionId = branch.memoryRefs[factId];
      if (!versionId) throw new HavenDataError('当前分支没有这条记忆。', 'MISSING_MEMORY');
      const previous = await tx.readRequired<MemoryFactVersion>(recordName('facts', versionId));
      const privacy = await tx.read('memory/forgotten', emptyPrivacy());
      if (!forget && privacy.factIds.includes(factId)) throw new HavenDataError('这条记忆已遗忘；重新记住时请创建新记忆。', 'FORGOTTEN_MEMORY');
      const next: MemoryFactVersion = { ...previous, id: id(), branchId, version: previous.version + 1, createdAt: now(), text: forget ? '' : text, status: forget ? 'forgotten' : 'corrected', previousVersionId: previous.id };
      await tx.write(recordName('facts', next.id), next);
      if (forget) await tx.write('memory/forgotten', { factIds: [...new Set([...privacy.factIds, factId])], messageIds: [...new Set([...privacy.messageIds, ...previous.sourceMessageIds])], revision: privacy.revision + 1 });
      await tx.write(recordName('branches', branchId), { ...branch, revision: branch.revision + 1, memoryVersion: branch.memoryVersion + 1, memoryRefs: { ...branch.memoryRefs, [factId]: next.id } }); return next;
    });
  }
  async diary(branchId: string): Promise<MemoryFactVersion[]> {
    return this.store.transaction(async tx => {
      const branch = validateBranch(await tx.readRequired<Branch>(recordName('branches', branchId)));
      const privacy = await tx.read('memory/forgotten', emptyPrivacy());
      const facts = await Promise.all(Object.entries(branch.memoryRefs).filter(([factId]) => !privacy.factIds.includes(factId)).map(([, versionId]) => tx.readRequired<MemoryFactVersion>(recordName('facts', versionId))));
      return facts.filter(fact => fact.status !== 'forgotten');
    });
  }
  async context(branchId: string, options: { personalityVersion?: number; maxCharacters?: number; fixedPromptCharacters?: number; outputReserve?: number; recentLimit?: number; query?: string } = {}): Promise<MemoryContext> {
    const maximum = options.maxCharacters ?? 24000, fixedPrompt = options.fixedPromptCharacters ?? 0, outputReserve = options.outputReserve ?? 6000;
    if (!Number.isInteger(maximum) || maximum < 1000 || maximum > 100000 || fixedPrompt < 0 || outputReserve < 0 || maximum <= fixedPrompt + outputReserve) throw new HavenDataError('固定提示、工具及输出预留已耗尽上下文预算。', 'CONTEXT_BUDGET');
    return this.store.transaction(async tx => {
      const branch = validateBranch(await tx.readRequired<Branch>(recordName('branches', branchId)));
      const privacy = await tx.read('memory/forgotten', emptyPrivacy());
      const excluded = new Set(privacy.messageIds); let remaining = maximum - fixedPrompt - outputReserve;
      const personalityVersion = branchPersonality(branch, options.personalityVersion ?? branch.pinnedPersonalityVersion ?? 1);
      const checkpoint = branch.activeCheckpointId ? await tx.readRequired<Checkpoint>(recordName('checkpoints', branch.activeCheckpointId)) : undefined;
      const summaries: ChapterSummary[] = [], memories: MemoryFactVersion[] = [];
      const terms = (options.query ?? '').toLocaleLowerCase().split(/[\s，。！？；:：]+/).filter(Boolean);
      const facts = await Promise.all(Object.entries(branch.memoryRefs).filter(([factId]) => !privacy.factIds.includes(factId)).slice(-200).map(([, versionId]) => tx.readRequired<MemoryFactVersion>(recordName('facts', versionId))));
      for (const fact of facts.filter(fact => fact.status !== 'forgotten').sort((a, b) => Number(terms.some(term => b.text.toLocaleLowerCase().includes(term))) - Number(terms.some(term => a.text.toLocaleLowerCase().includes(term))))) {
        if (memories.length >= 12 || fact.text.length > Math.min(remaining / 3, 3000)) continue;
        memories.push(fact); remaining -= fact.text.length;
      }
      for (const summaryId of (checkpoint?.summaryIds ?? []).slice(-8).reverse()) {
        const summary = await tx.readRequired<ChapterSummary>(recordName('summaries', summaryId));
        if (summary.sourceMessageIds.some(messageId => excluded.has(messageId)) || summary.text.length > Math.min(remaining / 2, 6000)) continue;
        summaries.unshift(summary); remaining -= summary.text.length;
      }
      const recentLimit = Math.min(100, Math.max(2, options.recentLimit ?? 24));
      // Read a bounded tail; retain complete user/assistant units when budgets force eviction.
      const candidateIds = branch.messageIds.slice(Math.max(branch.archivedMessageCount, branch.messageIds.length - recentLimit - 4));
      const candidates = await Promise.all(candidateIds.map(async messageId => validateMessage(await tx.readRequired<MemoryMessage>(recordName('messages', messageId)))));
      const units: MemoryMessage[][] = [];
      for (const message of candidates) {
        const previous = units.at(-1);
        if (previous?.[0]?.unitId === message.unitId) previous.push(message); else units.push([message]);
      }
      if (units[0]?.[0] && units[0][0].role !== 'user' && units[0][0].unitId !== units[0][0].id) units.shift();
      const messages: MemoryMessage[] = [];
      for (const unit of units.reverse()) {
        if (unit.some(message => excluded.has(message.id))) continue;
        const size = unit.reduce((sum, message) => sum + message.text.length, 0);
        if (size > remaining) { if (!messages.length && unit.some(message => message.role === 'user')) throw new HavenDataError('最近一轮完整交互超出预算，请缩短输入或手动归档。', 'CONTEXT_BUDGET'); break; }
        messages.unshift(...unit); remaining -= size;
      }
      const manifest: ContextManifest = { personalityVersion, messages: messages.map(message => message.id), summaries: summaries.map(summary => summary.id), memories: memories.map(fact => fact.id),
        budget: { maximum, fixedPrompt, outputReserve, selectedCharacters: maximum - fixedPrompt - outputReserve - remaining } };
      return { branchId, branchRevision: branch.revision, personalityVersion, memoryVersion: branch.memoryVersion, messages, summaries, memories, manifest,
        omittedMessages: branch.messageIds.length - messages.length, forgottenSourceCount: privacy.messageIds.length };
    });
  }
  async rebuildIndex(): Promise<{ branches: number; messages: number; orphanMessageIds: string[]; diagnostics: string[] }> {
    return this.store.transaction(async tx => {
      const branches = await Promise.all((await tx.list('branches')).map(async name => validateBranch(await tx.readRequired<Branch>(name))));
      const referenced = new Set(branches.flatMap(branch => branch.messageIds));
      const orphanMessageIds: string[] = [], diagnostics: string[] = [];
      const originals = await tx.list('messages');
      for (const name of originals) {
        try { const message = validateMessage(await tx.readRequired<MemoryMessage>(name)); if (!referenced.has(message.id)) orphanMessageIds.push(message.id); }
        catch (error) { diagnostics.push(`${name}: ${(error as Error).message}`); }
      }
      await tx.write('memory/index', { branchIds: branches.map(branch => branch.id), messageIds: originals.map(name => name.slice('messages/'.length)), orphanMessageIds, diagnostics, rebuiltAt: now() });
      return { branches: branches.length, messages: originals.length, orphanMessageIds, diagnostics };
    });
  }
}
