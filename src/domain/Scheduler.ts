export interface GreetingSettings {
  enabled: boolean; minIntervalMinutes: number; dailyLimit: number; timezone: string;
  quietStart: string; quietEnd: string; pauseUntil: number | null; pausedForever: boolean;
  greetOnOpen: boolean; greetOnTaskEnd: boolean; proactiveModelEnabled: boolean; modelDailyLimit: number; modelBudget: number;
  modelDailyTokenBudget?: number; modelMaxOutputTokens?: number;
}
export interface GreetingState {
  version: 1; startedAt: number; lastSentAt: number | null; day: string; sentToday: number;
  ignored: number; lastReason: string; nextAt: number | null; ownerId: string | null; leaseUntil: number;
  eventIds: string[]; greetingIds: string[]; modelCallsToday: number; modelSpentToday: number;
}
export interface Activity {
  visible: boolean; lastUserActivityAt: number; typing: boolean; busy: boolean;
  source: 'user' | 'host' | 'greeting'; event?: 'tick' | 'opened' | 'task-ended'; eventId?: string;
  hasNewContent?: boolean;
}
export interface GreetingDecision {
  state: GreetingState; reason: string; nextAt: number | null;
  send?: { id: string; text: string; reason: string; mode: 'local'; at: number };
}
export const defaultGreetingSettings: GreetingSettings = {
  enabled: true, minIntervalMinutes: 45, dailyLimit: 4, timezone: 'Asia/Shanghai', quietStart: '22:00', quietEnd: '08:00',
  pauseUntil: null, pausedForever: false, greetOnOpen: false, greetOnTaskEnd: false,
  proactiveModelEnabled: false, modelDailyLimit: 0, modelBudget: 0,
  modelDailyTokenBudget: 0, modelMaxOutputTokens: 512,
};
export function createGreetingState(now = Date.now()): GreetingState {
  return { version: 1, startedAt: now, lastSentAt: null, day: '', sentToday: 0, ignored: 0, lastReason: '等待合适的时机', nextAt: now + 45 * 60_000,
    ownerId: null, leaseUntil: 0, eventIds: [], greetingIds: [], modelCallsToday: 0, modelSpentToday: 0 };
}
function clockParts(now: number, timezone: string): { day: string; minutes: number } {
  const pieces = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (name: string) => pieces.find(item => item.type === name)?.value ?? '';
  return { day: `${get('year')}-${get('month')}-${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}
const timeMinutes = (value: string) => { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('GREETING_TIME_INVALID: 勿扰时间应为 HH:mm。'); const [h, m] = value.split(':').map(Number); return h! * 60 + m!; };
export function validateGreetingSettings(value: GreetingSettings): GreetingSettings {
  if ((value?.modelDailyTokenBudget!==undefined && (!Number.isInteger(value.modelDailyTokenBudget)||value.modelDailyTokenBudget<0||value.modelDailyTokenBudget>200000)) || (value?.modelMaxOutputTokens!==undefined && (!Number.isInteger(value.modelMaxOutputTokens)||value.modelMaxOutputTokens<64||value.modelMaxOutputTokens>2048))) throw new Error('GREETING_MODEL_BUDGET_INVALID: 主动模型Token预算无效。');
  if (!value || !['enabled', 'pausedForever', 'greetOnOpen', 'greetOnTaskEnd', 'proactiveModelEnabled'].every(key => typeof value[key as keyof GreetingSettings] === 'boolean') || typeof value.timezone !== 'string' || value.timezone.length > 100 || !Number.isInteger(value.minIntervalMinutes) || value.minIntervalMinutes < 1 || value.minIntervalMinutes > 1440 || !Number.isInteger(value.dailyLimit) || value.dailyLimit < 0 || value.dailyLimit > 24 || !Number.isInteger(value.modelDailyLimit) || value.modelDailyLimit < 0 || value.modelDailyLimit > 24 || !Number.isFinite(value.modelBudget) || value.modelBudget < 0 || value.modelBudget > 100 || (value.pauseUntil !== null && !Number.isFinite(value.pauseUntil))) throw new Error('GREETING_SETTINGS_INVALID: 问候设置超出范围。');
  try { clockParts(0, value.timezone); } catch { throw new Error('GREETING_TIMEZONE_INVALID: 无法识别该时区。'); }
  timeMinutes(value.quietStart); timeMinutes(value.quietEnd);
  return { ...value };
}
export function validateGreetingState(value: GreetingState): GreetingState {
  if (!value || value.version !== 1 || typeof value.day !== 'string' || !/^(?:|\d{4}-\d{2}-\d{2})$/.test(value.day) || typeof value.lastReason !== 'string' || value.lastReason.length > 1000 || (value.nextAt !== null && !Number.isFinite(value.nextAt)) || !Number.isFinite(value.startedAt) || (value.lastSentAt !== null && !Number.isFinite(value.lastSentAt)) || !Number.isInteger(value.sentToday) || value.sentToday < 0 || !Number.isInteger(value.ignored) || value.ignored < 0 || !Array.isArray(value.eventIds) || !Array.isArray(value.greetingIds) || value.eventIds.length > 100 || value.greetingIds.length > 100 || ![...value.eventIds, ...value.greetingIds].every(id => typeof id === 'string' && id.length <= 160) || !Number.isFinite(value.leaseUntil) || (value.ownerId !== null && (typeof value.ownerId !== 'string' || value.ownerId.length > 100)) || !Number.isInteger(value.modelCallsToday) || value.modelCallsToday < 0 || !Number.isFinite(value.modelSpentToday) || value.modelSpentToday < 0) throw new Error('GREETING_STATE_INVALID: 问候记录格式不正确。');
  return structuredClone(value);
}
function isQuiet(minutes: number, settings: GreetingSettings): boolean {
  const start = timeMinutes(settings.quietStart), end = timeMinutes(settings.quietEnd);
  return start === end ? false : start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}
function nextAllowedTime(now: number, settings: GreetingSettings, nextDay = false): number {
  const today = clockParts(now, settings.timezone).day;
  // Iterate real instants rather than add 24h: transitions and half-hour zones retain their actual local time.
  for (let minutes = 1; minutes <= 60 * 49; minutes++) {
    const instant = now + minutes * 60_000, local = clockParts(instant, settings.timezone);
    if ((!nextDay || local.day !== today) && !isQuiet(local.minutes, settings)) return instant;
  }
  return now + 49 * 60 * 60_000;
}
export function pauseGreetings(settings: GreetingSettings, mode: 'hour' | 'today' | 'forever' | 'resume', now = Date.now()): GreetingSettings {
  validateGreetingSettings(settings);
  if (mode === 'resume') return { ...settings, pausedForever: false, pauseUntil: null };
  if (mode === 'forever') return { ...settings, pausedForever: true, pauseUntil: null };
  return { ...settings, pausedForever: false, pauseUntil: mode === 'hour' ? now + 60 * 60_000 : nextAllowedTime(now, settings, true) };
}
/** Host owns one scheduler and persists the returned state before exposing a greeting to any window. No timers/model calls live here. */
export function evaluateGreeting(previous: GreetingState, settings: GreetingSettings, activity: Activity, now = Date.now(), ownerId = 'host'): GreetingDecision {
  validateGreetingSettings(settings); validateGreetingState(previous);
  if (!Number.isFinite(now) || !ownerId || ownerId.length > 100 || !Number.isFinite(activity.lastUserActivityAt)) throw new Error('GREETING_ACTIVITY_INVALID: 无效活动记录。');
  const local = clockParts(now, settings.timezone);
  const state: GreetingState = previous.day === local.day ? { ...previous, eventIds: [...previous.eventIds], greetingIds: [...previous.greetingIds] }
    : { ...previous, day: local.day, sentToday: 0, modelCallsToday: 0, modelSpentToday: 0, eventIds: [...previous.eventIds], greetingIds: [...previous.greetingIds] };
  const defer = (reason: string, nextAt: number | null = null): GreetingDecision => ({ state: { ...state, lastReason: reason, nextAt }, reason, nextAt });
  if (state.ownerId !== null && state.ownerId !== ownerId && state.leaseUntil > now) return defer('已有另一调度所有者');
  state.ownerId = ownerId; state.leaseUntil = now + 90_000;
  if (!settings.enabled || settings.pausedForever) return defer('已关闭主动问候');
  if (settings.pauseUntil !== null && settings.pauseUntil > now) return defer('问候已暂停', settings.pauseUntil);
  if (activity.source === 'greeting') return defer('主动消息不会再次触发问候');
  if (!activity.visible) return defer('应用不可见，不补发错过的问候');
  if (activity.typing) return defer('你正在输入');
  if (activity.busy) return defer('任务忙碌中，先安静等待');
  if (activity.lastUserActivityAt > now || now - activity.lastUserActivityAt > 5 * 60_000) return defer('近期没有用户活动');
  if (isQuiet(local.minutes, settings)) return defer('当前为勿扰时段', nextAllowedTime(now, settings));
  if (state.sentToday >= settings.dailyLimit) return defer('已达到今日问候上限', nextAllowedTime(now, settings, true));
  if (activity.event === 'opened' && !settings.greetOnOpen) return defer('未启用打开应用问候');
  if (activity.event === 'task-ended' && !settings.greetOnTaskEnd) return defer('未启用任务结束问候');
  if (activity.event && activity.event !== 'tick' && activity.source !== 'host') return defer('事件不是宿主活动事实');
  if (activity.hasNewContent === false) return defer('没有新内容，保持安静');
  const key = activity.eventId;
  if (key && state.eventIds.includes(key)) return defer('该事件已经处理');
  if ((activity.event === 'opened' || activity.event === 'task-ended') && !key) return defer('事件缺少去重标识');
  const interval = settings.minIntervalMinutes * 60_000 * (2 ** Math.min(3, state.ignored));
  const nextAt = Math.max(state.startedAt, state.lastSentAt ?? state.startedAt) + interval;
  if (now < nextAt) return defer(state.ignored ? '你近期未回应，已降低问候频率' : '还在问候间隔内', nextAt);
  const id = `greeting-${local.day}-${state.sentToday + 1}-${now}`;
  const reason = activity.event === 'task-ended' ? '检测到已配置的宿主任务结束事件，且你目前有空' : activity.event === 'opened' ? '已启用打开应用问候，当前适合短暂招呼' : '你近期有活动，当前未输入或执行任务，且已到问候间隔';
  const text = activity.event === 'task-ended' ? '刚才那段忙完了？我把台灯留着。要不要歇一会儿。' : '鲸团轻轻摆了摆尾巴：我在这儿。想聊两句，或者继续忙，都可以。';
  const updated = { ...state, lastSentAt: now, sentToday: state.sentToday + 1, lastReason: reason, nextAt: now + interval,
    eventIds: key ? [...state.eventIds, key].slice(-100) : state.eventIds, greetingIds: [...state.greetingIds, id].slice(-100) };
  return { state: updated, reason, nextAt: updated.nextAt, send: { id, text, reason, mode: 'local', at: now } };
}
export function recordGreetingFeedback(state: GreetingState, greetingId: string, feedback: 'replied' | 'ignored'): GreetingState {
  if (!state.greetingIds.includes(greetingId)) throw new Error('GREETING_UNKNOWN: 未找到这条问候。');
  // Consume feedback once; a replayed click or second window cannot multiply the backoff.
  const marker = `feedback:${greetingId}`;
  if (state.eventIds.includes(marker)) return feedback==='replied' && state.greetingIds.at(-1)===greetingId && state.ignored>0 ? {...state,ignored:0} : state;
  return { ...state, ignored: feedback === 'replied' ? 0 : Math.min(8, state.ignored + 1), eventIds: [...state.eventIds, marker].slice(-100) };
}
