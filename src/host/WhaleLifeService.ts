import { randomUUID } from 'node:crypto';
import { PrivateStore } from '../domain/Storage.js';
import { createLifeState, compactLife, lifeDurations, lifeNames, lifeSettingsSchema, localLifeChoice, parseLifeChoice, validateLifeState,
  type LifeKind, type LifeSettings, type LifeState, type LifeView } from '../domain/Life.js';
import { shanghaiDate } from '../domain/Weather.js';
import type { RoomSceneService } from './RoomSceneService.js';

export interface LifeDecisionContext { requestId: string; available: LifeKind[]; time: string; recent: string[] }
export interface LifeConditions { visible: boolean; typing: boolean; busy: boolean; lastManualAt: number }
interface LifeOptions { clock?: () => number; onChange?: () => void; modelAvailable?: () => boolean; blocked?: () => boolean; decide?: (context: LifeDecisionContext, signal: AbortSignal) => Promise<string> }
type NetworkQuota = { day: string; calls: number; reservedTokens: number };

/** Bounded room autonomy. Timers, decisions and actual activity evidence have separate stages. */
export class WhaleLifeService {
  private state = createLifeState();
  private queue: Promise<unknown> = Promise.resolve();
  private inFlight?: Promise<void>;
  private decision?: AbortController;
  private closed = false;
  private closing = false;
  private readonly network: PrivateStore;
  constructor(private readonly store: PrivateStore, private readonly scene: Pick<RoomSceneService, 'snapshot' | 'act'>, private readonly options: LifeOptions = {}) { this.network = new PrivateStore(store.root + '-life-network'); }
  private now() { return (this.options.clock ?? Date.now)(); }
  private run<T>(fn: () => Promise<T>) { const next = this.queue.then(() => { if (this.closed) throw new Error('LIFE_CLOSED: 生活服务已关闭。'); return fn(); }); this.queue = next.catch(() => {}); return next; }
  private async save(next: LifeState) { const value = validateLifeState(next); await this.store.write('life/state', value); this.state = value; try { this.options.onChange?.(); } catch { /* Observers do not decide what happened. */ } }
  async load() {
    await this.network.init();
    this.state = validateLifeState(await this.store.read('life/state', createLifeState()));
    // A restart never fills an offline gap with imagined reading/sleeping.
    if (this.state.active) { const id = this.state.active.id; this.state.events = this.state.events.map(e => e.id === id ? { ...e, status: 'interrupted', endedAt: this.now(), reason: '宿主重启，未将离线时间计为活动。' } : e); this.state.active = undefined; }
    this.state = compactLife(this.state, this.now());
    // Preserve old backups that predate this feature without materializing a default record.
    if ((await this.store.list('life')).includes('life/state')) await this.save(this.state);
  }
  snapshot(): LifeView { return structuredClone({ settings: this.state.settings, active: this.state.active, notice: this.state.notice, nextDecisionAt: this.state.nextDecisionAt,
    decisionsToday: this.state.decisionDay === shanghaiDate(this.now()) ? this.state.decisions : 0, diaries: this.state.diaries.slice().reverse(), recent: this.state.events.slice(-12).reverse(), modelPlanning: !!this.decision }); }
  get busy() { return !!this.inFlight || !!this.state.active; }
  get planning() { return !!this.decision; }
  async configure(settings: LifeSettings) {
    const parsed = lifeSettingsSchema.parse(settings); this.decision?.abort(new Error('生活设置已改变'));
    return this.run(async () => { await this.stopOwned('生活设置已改变。'); await this.save({ ...this.state, settings: parsed, notice: parsed.enabled ? '已开启自主生活，空闲时会选择一件小事。' : '自主生活已暂停。' }); });
  }
  private async stopOwned(reason: string) {
    reason = reason.slice(0, 200);
    const active = this.state.active; if (!active) return;
    const scene = this.scene.snapshot();
    if (scene.action?.requestId === active.id && scene.action.status === 'moving') await this.scene.act({ type: 'scene.stop' });
    await this.save({ ...this.state, active: undefined, nextDecisionAt: Math.max(this.state.nextDecisionAt, this.now() + 2 * 60_000),
      events: this.state.events.map(e => e.id === active.id ? { ...e, status: 'interrupted', endedAt: this.now(), reason } : e), notice: reason });
  }
  async interrupt(reason = '你正在操作小屋，自主活动先停下来。') { this.decision?.abort(new Error(reason)); return this.run(() => this.stopOwned(reason)); }
  async pin(day: string, pinned: boolean) { return this.run(async () => {
    if (!this.state.diaries.some(d => d.day === day)) throw new Error('LIFE_DIARY_MISSING: 找不到这一天的生活小结。');
    await this.save({ ...this.state, diaries: this.state.diaries.map(d => d.day === day ? { ...d, pinned } : d) });
  }); }
  async summarize() { return this.run(() => this.save({ ...compactLife(this.state, this.now()), notice: '已按真实完成记录整理生活小结；没有虚构新活动。' })); }
  async reserveModel(requestId: string, tokens: number) {
    return this.run(async () => {
      if (!this.state.settings.enabled || !this.state.settings.modelEnabled || this.state.active?.id !== requestId || this.state.active.phase !== 'choosing' || this.decision?.signal.aborted) throw new Error('LIFE_MODEL_CANCELLED: 生活决策已暂停。');
      const settings = this.state.settings, day = shanghaiDate(this.now());
      if (!Number.isSafeInteger(tokens) || tokens <= 0) throw new Error('LIFE_MODEL_BUDGET: 模型预留无效。');
      await this.network.transaction(async tx => {
        const saved = await tx.read<NetworkQuota | undefined>('quota/state', undefined);
        if (saved && (!/^\d{4}-\d{2}-\d{2}$/.test(saved.day) || !Number.isSafeInteger(saved.calls) || saved.calls < 0 || !Number.isSafeInteger(saved.reservedTokens) || saved.reservedTokens < 0)) throw new Error('LIFE_MODEL_QUOTA: 模型额度记录无效。');
        const old = saved && saved.day >= day ? saved : { day, calls: 0, reservedTokens: 0 };
        if (old.day > day || old.calls >= settings.modelDailyLimit || old.reservedTokens + tokens > settings.modelDailyTokenBudget) throw new Error('LIFE_MODEL_BUDGET: 今天的生活决策次数或 Token 预留已用完，使用本地节律。');
        await tx.write('quota/state', { day, calls: old.calls + 1, reservedTokens: old.reservedTokens + tokens });
      });
    });
  }
  private targets() {
    const s = this.scene.snapshot();
    const book = s.hotspots.find(h => s.room.furniture.some(f => f.id === h.furnitureId && f.kind === 'bookshelf'));
    const bed = s.hotspots.find(h => s.room.furniture.some(f => f.id === h.furnitureId && f.kind === 'bed'));
    const view = s.hotspots.find(h => h.id === 'hotspot-window');
    return { read: book, sleep: bed, view };
  }
  tick(conditions: LifeConditions): Promise<void> {
    if (this.closed || this.closing || (!this.state.settings.enabled && !this.state.events.length && !this.state.diaries.length)) return Promise.resolve();
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.cycle(conditions).finally(() => { this.inFlight = undefined; }); return this.inFlight;
  }
  private async cycle(conditions: LifeConditions) {
    const plan = await this.run(async () => {
      const now = this.now(), today = shanghaiDate(now);
      if (this.state.lastCleanupDay !== today) await this.save(compactLife(this.state, now));
      const active = this.state.active;
      if (active) {
        const s = this.scene.snapshot();
        if (s.editing || now - active.lastObservedAt > 90_000 || !conditions.visible || conditions.typing || conditions.busy) { await this.stopOwned('自主活动暂停；未把中断或未观察到的时间记为完成。'); return; }
        if (active.phase === 'moving') {
          if (s.action?.requestId !== active.id || ['failed', 'cancelled'].includes(s.action.status)) { await this.stopOwned('这次活动没有顺利到达，未记为完成。'); return; }
          if (s.action.status === 'moving') await this.scene.act({ type: 'scene.finish', requestId: active.id });
          const settled = this.scene.snapshot();
          if (settled.action?.requestId === active.id && settled.action.status === 'completed') {
            await this.save({ ...this.state, active: { ...active, phase: 'active', startedAt: now, until: now + lifeDurations[active.kind!], lastObservedAt: now },
              events: this.state.events.map(e => e.id === active.id ? { ...e, status: 'active', startedAt: now } : e), notice: `${lifeNames[active.kind!].replace(/^在/, '正在')}。` });
          } else await this.save({ ...this.state, active: { ...active, lastObservedAt: now } });
          return;
        }
        if (active.phase === 'active') {
          if (s.action?.requestId !== active.id || (active.furnitureId && !s.room.furniture.some(f => f.id === active.furnitureId))) { await this.stopOwned('位置或家具已变化，自主活动结束。'); return; }
          if (now >= active.until!) {
            await this.save(compactLife({ ...this.state, active: undefined, events: this.state.events.map(e => e.id === active.id ? { ...e, status: 'completed', endedAt: now } : e), notice: `刚刚${lifeNames[active.kind!]}，已经记入生活日记。` }, now));
          } else await this.save({ ...this.state, active: { ...active, lastObservedAt: now } });
          return;
        }
        return;
      }
      const scene = this.scene.snapshot();
      if (!this.state.settings.enabled || !conditions.visible || conditions.typing || conditions.busy || scene.editing || scene.motion || now < this.state.nextDecisionAt || now - conditions.lastManualAt < 2 * 60_000) return;
      const decisions = this.state.decisionDay === today ? this.state.decisions : 0;
      if (decisions >= this.state.settings.dailyLimit) return;
      const targets = this.targets(), available = (['read', 'sleep', 'view'] as LifeKind[]).filter(k => !!targets[k]);
      if (!available.length) return;
      const requestId = 'life-' + randomUUID();
      await this.save({ ...this.state, active: { id: requestId, phase: 'choosing', createdAt: now, lastObservedAt: now }, decisionDay: today, decisions: decisions + 1, nextDecisionAt: now + this.state.settings.minIntervalMinutes * 60_000, notice: '正在选择接下来的一件小事。' });
      return { requestId, available, time: new Date(now).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }), recent: this.state.events.filter(e => e.status === 'completed').slice(-3).map(e => lifeNames[e.kind]) } satisfies LifeDecisionContext;
    });
    if (!plan) return;
    const controller = new AbortController(); this.decision = controller;
    let kind = localLifeChoice(plan.available, this.now(), this.state.events), reason = '本地节律选择', mode: 'local' | 'model' = 'local';
    try {
      if (this.state.settings.modelEnabled && this.options.modelAvailable?.() && this.options.decide) {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        const text = await new Promise<string>((resolve, reject) => {
          const abort = () => reject(signal.reason ?? new Error('生活决策已取消'));
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) { abort(); return; }
          Promise.resolve().then(() => this.options.decide!(plan, signal)).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
        });
        const choice = parseLifeChoice(text, plan.available); kind = choice.kind; reason = choice.reason; mode = 'model';
      }
    } catch (error) { reason = ('AI 决策未采用，使用本地节律：' + (error as Error).message).slice(0, 200); }
    finally { if (this.decision === controller) this.decision = undefined; }
    await this.run(async () => {
      if (controller.signal.aborted || !this.state.settings.enabled || this.state.active?.id !== plan.requestId || this.state.active.phase !== 'choosing') return;
      if (this.options.blocked?.()) { await this.stopOwned('你正在使用小屋或助手，这次不自动移动。'); return; }
      const target = this.targets()[kind], now = this.now();
      if (!target || this.scene.snapshot().editing || this.scene.snapshot().motion) { await this.stopOwned('房间状态已变化，这次不再自动移动。'); return; }
      try {
        await this.save({ ...this.state, active: { id: plan.requestId, phase: 'moving', kind, createdAt: now, lastObservedAt: now, furnitureId: target.furnitureId },
            events: [...this.state.events, { id: plan.requestId, kind, selectedAt: now, durationMs: lifeDurations[kind], status: 'moving', reason, mode, furnitureId: target.furnitureId }], notice: `自己决定${lifeNames[kind]}（${mode === 'model' ? 'AI 决策' : '本地节律'}）。` });
        const result = await this.scene.act({ type: 'scene.walk', requestId: plan.requestId, x: target.x, z: target.z });
        if (result.action?.status === 'failed') throw new Error(result.action.reason || '活动位置不可达');
      } catch (error) { await this.stopOwned(`这次没有开始活动：${(error as Error).message}`.slice(0, 300)); }
    });
  }
  async dispose() { this.closing = true; this.decision?.abort(new Error('小屋生活服务已关闭')); await this.inFlight?.catch(() => {}); await this.queue; this.closed = true; }
}
