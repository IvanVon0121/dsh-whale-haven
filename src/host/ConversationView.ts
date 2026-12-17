import type { WhaleView, PersonalityView } from '../contracts.js';
import type { AppState } from '../domain/AppState.js';
import { branchPersonality, type Branch, type MemoryRepository } from '../domain/Memory.js';
import type { PersonalityRepository, PersonalityVersion } from '../domain/Personality.js';

const historyPageSize = 40;
export const selectBranch = (branch: Branch) => ({
  branchId: branch.id, historyOffset: Math.max(0, branch.messageIds.length - historyPageSize),
});

function person(p: PersonalityVersion): PersonalityView {
  return {
    ...p, id: `personality-${p.version}`, energy: p.energy === 'lively' ? 75 : 25,
    verbosity: p.verbosity === 'chatty' ? 75 : 25, memeFrequency: Math.round(p.memeFrequency * 100 / 3),
  };
}

/** Project the selected branch without giving the reader any write or model capabilities. */
export async function conversationView(
  profiles: Pick<PersonalityRepository, 'current' | 'list' | 'preview'>,
  memory: Pick<MemoryRepository, 'getBranch' | 'listBranches' | 'diary' | 'history' | 'listCheckpoints'>,
  selection: Pick<AppState, 'branchId' | 'historyOffset'>,
  streamText: string, now: number,
): Promise<Pick<WhaleView, 'chat' | 'memories' | 'personality'>> {
  const [current, versions, preview, branch, branches, facts] = await Promise.all([
    profiles.current(), profiles.list(), profiles.preview(), memory.getBranch(selection.branchId),
    memory.listBranches(), memory.diary(selection.branchId),
  ]);
  const offset = Math.min(selection.historyOffset, Math.max(0, branch.messageIds.length - 1));
  const [page, checkpoints] = await Promise.all([
    memory.history(branch.id, offset, historyPageSize), memory.listCheckpoints(branch.id),
  ]);
  const personalityVersion = branchPersonality(branch, current.version);
  const messages = page.messages.map(m => ({
    id: m.id, role: m.role, text: m.text, createdAt: m.createdAt,
    personalityVersion: m.personalityVersion, mode: m.model?.model ?? 'local',
  }));
  if (streamText) messages.push({
    id: 'pending-stream', role: 'assistant', text: streamText, createdAt: new Date(now).toISOString(),
    mode: 'streaming', personalityVersion,
  });
  const policy = branch.preferencePolicy === 'checkpoint'
    ? `本分支固定人格 v${personalityVersion}` : `下轮采用当前人格 v${personalityVersion}`;
  return {
    personality: {
      current: person(current), versions: versions.slice(-50).reverse().map(person),
      preview: preview.inputs.map((input, i) => ({ input, reply: preview.outputs[i]! })),
    },
    chat: {
      branchId: branch.id, personalityVersion, branches: branches.map(b => ({ id: b.id, name: b.name })),
      messages, hasMore: offset + page.messages.length < page.total, offset, total: page.total,
      checkpoints: checkpoints.slice(-100).map(cp => ({
        id: cp.id, label: cp.title, createdAt: cp.createdAt, personalityVersion: cp.personalityVersion,
      })),
      contextNotice: `插件内检查点与分支，不是 DSH 原生回滚。${policy}；历史共 ${page.total} 条，当前从第 ${offset + 1} 条显示。原文保留，摘要不替代原文。`,
    },
    memories: facts.map(f => ({
      id: f.factId, text: f.text, sourceIds: f.sourceMessageIds, version: f.version, kind: 'user-confirmed',
    })),
  };
}
