import { z } from 'zod';
import { nextWeatherDate, shanghaiDate } from './Weather.js';

export const lifeKinds = ['read', 'sleep', 'view'] as const;
export type LifeKind = typeof lifeKinds[number];
export const lifeNames: Record<LifeKind, string> = { read: '在书架边翻书', sleep: '在床上休息', view: '在窗边看风景' };
export const lifeDurations: Record<LifeKind, number> = { read: 3 * 60_000, sleep: 8 * 60_000, view: 2 * 60_000 };
const instant = z.number().finite().min(0).max(8e15);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => { try { return !!nextWeatherDate(value); } catch { return false; } });
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/);
export const lifeSettingsSchema = z.object({
  enabled: z.boolean(), modelEnabled: z.boolean(), minIntervalMinutes: z.number().int().min(15).max(180),
  dailyLimit: z.number().int().min(1).max(12), modelDailyLimit: z.number().int().min(0).max(6),
  modelDailyTokenBudget: z.number().int().min(0).max(20_000), retentionDays: z.number().int().min(7).max(365),
}).strict();
export type LifeSettings = z.infer<typeof lifeSettingsSchema>;
export const defaultLifeSettings: LifeSettings = { enabled: false, modelEnabled: false, minIntervalMinutes: 30, dailyLimit: 6, modelDailyLimit: 3, modelDailyTokenBudget: 6000, retentionDays: 90 };
const evidenceSchema = z.object({ id, kind: z.enum(lifeKinds), startedAt: instant, completedAt: instant, durationMs: z.number().int().min(60_000).max(15 * 60_000), mode: z.enum(['local', 'model']) }).strict()
  .refine(e => e.completedAt >= e.startedAt && e.completedAt - e.startedAt >= e.durationMs);
export type LifeEvidence = z.infer<typeof evidenceSchema>;
const diarySchema = z.object({ day, text: z.string().max(600), evidence: z.array(evidenceSchema).max(24), pinned: z.boolean(), updatedAt: instant }).strict();
export type LifeDiary = z.infer<typeof diarySchema>;
const eventSchema = z.object({ id, kind: z.enum(lifeKinds), selectedAt: instant, startedAt: instant.optional(), endedAt: instant.optional(),
  durationMs: z.number().int().min(60_000).max(15 * 60_000), mode: z.enum(['local', 'model']),
  status: z.enum(['moving', 'active', 'completed', 'interrupted', 'failed']), reason: z.string().max(200), furnitureId: id.optional() }).strict();
export type LifeEvent = z.infer<typeof eventSchema>;
const activeSchema = z.object({ id, phase: z.enum(['choosing', 'moving', 'active']), createdAt: instant, lastObservedAt: instant,
  kind: z.enum(lifeKinds).optional(), startedAt: instant.optional(), until: instant.optional(), furnitureId: id.optional() }).strict();
export type LifeActive = z.infer<typeof activeSchema>;
const lifeStateSchema = z.object({ version: z.literal(1), settings: lifeSettingsSchema, events: z.array(eventSchema).max(512), diaries: z.array(diarySchema).max(400),
  decisionDay: day.optional(), decisions: z.number().int().min(0).max(12), nextDecisionAt: instant, lastCleanupDay: day.optional(),
  active: activeSchema.optional(), notice: z.string().max(300) }).strict();
export type LifeState = z.infer<typeof lifeStateSchema>;
export interface LifeView { settings: LifeSettings; active?: LifeActive; notice: string; nextDecisionAt: number; decisionsToday: number; diaries: LifeDiary[]; recent: LifeEvent[]; modelPlanning: boolean }
export function createLifeState(): LifeState { return { version: 1, settings: { ...defaultLifeSettings }, events: [], diaries: [], decisions: 0, nextDecisionAt: 0, notice: '开启后，小屋会在空闲时自己选择活动。AI 决策需另开开关。' }; }
export function validateLifeState(input: unknown): LifeState {
  const s = lifeStateSchema.parse(input);
  if (new Set(s.events.map(e => e.id)).size !== s.events.length || new Set(s.diaries.map(d => d.day)).size !== s.diaries.length
    || s.diaries.filter(d => d.pinned).length > 30 || s.events.some(e => e.status === 'completed' && (e.startedAt === undefined || e.endedAt === undefined || e.endedAt - e.startedAt < e.durationMs))
    || s.diaries.some(d => d.evidence.some(e => shanghaiDate(e.completedAt) !== d.day))
    || s.diaries.some(d => new Set(d.evidence.map(e => e.id)).size !== d.evidence.length)
    || (s.active && s.active.phase !== 'choosing' && !s.events.some(e => e.id === s.active!.id && e.kind === s.active!.kind))) throw new Error('LIFE_STATE_INVALID: 生活记录结构或证据无效。');
  return s;
}
export function localLifeChoice(available: readonly LifeKind[], at: number, recent: readonly LifeEvent[]): LifeKind {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' }).format(at));
  if ((hour >= 22 || hour < 7) && available.includes('sleep')) return 'sleep';
  const last = recent.filter(e => e.status === 'completed').at(-1)?.kind;
  return available[(available.indexOf(last!) + 1) % available.length]!;
}
/** A model can select an enum; it cannot create routes, facts or executable commands. */
export function parseLifeChoice(text: string, available: readonly LifeKind[]): { kind: LifeKind; reason: string } {
  if (typeof text !== 'string' || text.length > 2000) throw new Error('LIFE_MODEL_INVALID: 活动选择过长。');
  const value = z.object({ kind: z.enum(lifeKinds), reason: z.string().max(120) }).strict().parse(JSON.parse(text));
  if (!available.includes(value.kind)) throw new Error('LIFE_MODEL_INVALID: 当前房间没有这个可用活动。');
  return value;
}
/** Only completed host-confirmed activities enter self-memory, never plans or model prose. */
export function summarizeLifeDay(state: LifeState, targetDay: string, at: number): LifeDiary | undefined {
  const old = state.diaries.find(d => d.day === targetDay);
  const evidence = new Map((old?.evidence ?? []).map(e => [e.id, e]));
  for (const e of state.events) if (e.status === 'completed' && e.startedAt !== undefined && e.endedAt !== undefined && shanghaiDate(e.endedAt) === targetDay)
    evidence.set(e.id, { id: e.id, kind: e.kind, startedAt: e.startedAt, completedAt: e.endedAt, durationMs: e.durationMs, mode: e.mode });
  if (!evidence.size) return undefined;
  const rows = [...evidence.values()].sort((a, b) => a.completedAt - b.completedAt);
  const parts = lifeKinds.flatMap(kind => { const values = rows.filter(e => e.kind === kind); return values.length ? [`${lifeNames[kind]} ${values.length} 次（约 ${Math.round(values.reduce((n, e) => n + e.durationMs, 0) / 60_000)} 分钟）`] : []; });
  return { day: targetDay, text: `${targetDay}，我${parts.join('，')}。这是小屋内已完成的活动记录。`, evidence: rows, pinned: old?.pinned ?? false, updatedAt: at };
}
export function compactLife(input: LifeState, at: number): LifeState {
  const state = structuredClone(input), today = shanghaiDate(at);
  for (const target of new Set(state.events.filter(e => e.status === 'completed' && e.endedAt !== undefined).map(e => shanghaiDate(e.endedAt!)))) {
    const diary = summarizeLifeDay(state, target, at);
    if (diary) state.diaries = [...state.diaries.filter(d => d.day !== target), diary];
  }
  const cutoff = Date.parse(today + 'T00:00:00+08:00') - state.settings.retentionDays * 86_400_000;
  state.diaries = state.diaries.filter(d => d.pinned || Date.parse(d.day + 'T00:00:00+08:00') >= cutoff).sort((a, b) => a.day.localeCompare(b.day));
  const rawCutoff = at - 7 * 86_400_000;
  state.events = state.events.filter(e => e.id === state.active?.id || (e.endedAt ?? e.selectedAt) >= rawCutoff);
  state.lastCleanupDay = today;
  return validateLifeState(state);
}
