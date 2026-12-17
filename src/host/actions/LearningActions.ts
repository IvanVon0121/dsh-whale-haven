import type { WhaleView } from '../../contracts.js';
import {
  createLearningState, fetchMaterial, importMaterial, isCardStale, refreshMaterial, saveLearningCard,
  searchLearning, setCardPreference, validateLearningState, type LearningState, type SourceFetcher,
} from '../../domain/Learning.js';
import type { StoreAccess } from '../../domain/Storage.js';
import type { Enqueue, Handlers } from './ActionRouter.js';

export class LearningActions {
  private state!: LearningState;

  constructor(private readonly store: Pick<StoreAccess, 'read' | 'write'>, private readonly now: () => number,
    private readonly signal: AbortSignal, private readonly fetcher?: SourceFetcher) {}

  async load(materialize: boolean) {
    this.state = validateLearningState(await this.store.read('learning/state', createLearningState()));
    if (materialize) await this.store.write('learning/state', this.state);
  }

  private async save(next: LearningState, note = '') {
    await this.store.write('learning/state', next);
    this.state = next;
    return note;
  }

  material(id: string) { return this.state.items.find(item => item.id === id); }

  search(query: string, limit: number) { return searchLearning(this.state, query, this.now(), limit); }

  handlers(queue: Enqueue): Handlers<'learning'> {
    return {
      'learning.import': a => queue(() => this.save(importMaterial(this.state, a, this.now()),
        '实际导入材料已进入候选收件箱；尚未自动当成共同记忆或人格。')),
      'learning.fetch': a => queue(async () => this.save(
        await fetchMaterial(this.state, a, this.now(), this.fetcher, this.signal), '已按实际取得的材料保存来源。')),
      'learning.refresh': a => queue(async () => this.save(
        await refreshMaterial(this.state, a.id, this.now(), this.fetcher, this.signal))),
      'learning.favorite': a => queue(() => this.save(saveLearningCard(this.state, a.id, a.kind,
        { meaning: a.meaning, context: a.context, example: a.example }, this.now()), '学习卡已由你确认收藏。')),
      'learning.preference': a => queue(() => this.save(
        setCardPreference(this.state, a.id, a.disabled ? 'disabled' : a.preference > 0 ? 'like' : 'neutral'))),
      'learning.search': a => queue(() => ({ patch: { learningQuery: a.query } })),
    };
  }

  view(query: string): WhaleView['learning'] {
    const matched = query ? new Set(this.search(query, 40).map(card => card.id)) : undefined;
    const cards = this.state.cards.filter(card => !matched || matched.has(card.id));
    const items = this.state.items.filter(item => !query || (item.title + item.text).includes(query));
    return { query, items: [
      ...cards.map(card => ({
        id: card.id, title: card.title, kind: card.kind, status: card.preference === 'disabled' ? 'disabled' : 'saved',
        sourceUrl: card.source.url, materialType: card.source.material, summary: card.summary,
        publishedAt: card.source.publishedAt, fetchedAt: card.source.fetchedAt, stale: isCardStale(card, this.now()),
        favorite: true, disabled: card.preference === 'disabled', preference: card.preference === 'like' ? 1 : 0,
        explanation: `${card.kind === 'meme' ? `含义：${card.meaning || '待补充'}；语境：${card.context || '待补充'}；示例：${card.example || '待补充'}。` : ''}来源：${card.source.title}。本地收藏，不改变模型权重。`,
      })),
      ...items.map(item => ({
        id: item.id, title: item.title, kind: item.kind, status: item.status, sourceUrl: item.url, materialType: item.material,
        summary: item.text.slice(0, 900), sourceText: (item.cues
          ? item.cues.map(c => `[${c.start}–${c.end}s] ${c.text}`).join('\n') : item.text).slice(0, 4000),
        publishedAt: item.publishedAt, fetchedAt: item.fetchedAt, favorite: false,
        explanation: item.warning ?? (item.material === 'subtitles'
          ? `实际字幕：${item.cues?.length ?? 0} 条；未分析画面。` : '候选材料，确认收藏后才进入相关聊天检索。'),
      })),
    ].slice(0, 80) };
  }
}
