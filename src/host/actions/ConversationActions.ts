import { selectBranch } from '../ConversationView.js';
import type { ActionOf } from '../../actions.js';
import type { MemoryContext, MemoryRepository } from '../../domain/Memory.js';
import type { PersonalityRepository } from '../../domain/Personality.js';
import type { WhaleModelIdentity } from '../WhaleModelPort.js';
import type { ActionModules, Enqueue, Handlers } from './ActionRouter.js';

export function personalityActions(queue: Enqueue, profiles: Pick<PersonalityRepository, 'save' | 'restore'>): Handlers<'personality'> {
  return {
    'personality.save': a => queue(async () => {
      await profiles.save({
        name: a.name, prompt: a.prompt, energy: a.energy >= 50 ? 'lively' : 'quiet',
        verbosity: a.verbosity >= 50 ? 'chatty' : 'brief', memeFrequency: Math.round(a.memeFrequency * 3 / 100),
      });
      return '人格保存为新版本，下一轮生效；当前回复仍绑定开始时的版本。';
    }),
    'personality.restore': a => queue(async () => {
      await profiles.restore(a.version);
      return '已将旧人格另存为新版本，旧记录保留。';
    }),
  };
}

interface ConversationPorts {
  memory: Pick<MemoryRepository, 'createBranch' | 'getBranch' | 'prepareArchive' | 'getMessage' | 'archive'
    | 'continueFromCheckpoint' | 'remember' | 'correct' | 'forget'>;
  profiles: Pick<PersonalityRepository, 'current'>;
  signal: AbortSignal;
  branchId(): string;
  context(): Promise<MemoryContext>;
  identity(): WhaleModelIdentity | undefined;
  idle(): void;
  cancel(): void;
}

export function conversationActions(queue: Enqueue, ports: ConversationPorts): Pick<ActionModules, 'chat' | 'memory'> {
  const { memory, profiles } = ports;
  const resume = (a: Extract<ActionOf<'chat'>, { type: 'chat.fork' | 'chat.resume' }>) => queue(async () => {
    ports.idle();
    const personality = await profiles.current();
    const branch = await memory.continueFromCheckpoint(a.checkpointId, {
      name: a.name, adoptCurrentPreferences: a.adoptCurrentPreferences, personalityVersion: personality.version,
    });
    return { patch: selectBranch(branch), notice: '已按检查点创建续聊分支，原分支完整保留。' };
  });

  return {
    chat: {
      'chat.history': a => queue(() => ({ patch: { historyOffset: a.offset } })),
      'chat.new': a => queue(async () => {
        ports.idle();
        const branch = await memory.createBranch(a.name, (await profiles.current()).version);
        return { patch: selectBranch(branch) };
      }),
      'chat.switch': a => queue(async () => {
        ports.idle();
        return { patch: selectBranch(await memory.getBranch(a.branchId)) };
      }),
      'chat.archive': a => queue(async () => {
        ports.idle();
        const context = await ports.context();
        const draft = await memory.prepareArchive(ports.branchId(), {
          personalityVersion: context.personalityVersion, contextManifest: context.manifest, model: ports.identity(),
        });
        const summary = a.summary.trim();
        const excerpt = summary || (await Promise.all(draft.sourceMessageIds.slice(-8).map(id => memory.getMessage(id))))
          .map(message => `${message.role}：${message.text.slice(0, 300)}`).join('\n');
        await memory.archive(draft, excerpt, {
          title: a.title || '共同经历', method: summary ? 'user-authored' : 'local-extract', signal: ports.signal,
        });
        return summary ? '手工章节与检查点已保存，原文保留。' : '本地原文摘录与检查点已保存；未调用模型生成摘要。';
      }),
      'chat.fork': resume,
      'chat.resume': resume,
    },
    memory: {
      'memory.remember': a => queue(async () => {
        await memory.remember(ports.branchId(), a.text, a.sourceIds);
        return '已记录为你确认的共同记忆，可回查原文。';
      }),
      // Cancel before queueing, so an outstanding model response cannot race a correction.
      'memory.correct': a => {
        ports.cancel();
        return queue(async () => {
          await memory.correct(ports.branchId(), a.id, a.text);
          return '已保存纠正版本，旧记录可回溯。';
        });
      },
      'memory.forget': a => {
        ports.cancel();
        return queue(async () => {
          await memory.forget(ports.branchId(), a.id);
          return '已从后续检索屏蔽该记忆及来源；历史原文和已有备份仍保留。';
        });
      },
    },
  };
}
