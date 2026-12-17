export const focusMinutes = [15, 25, 45] as const;
export type FocusMinutes = typeof focusMinutes[number];
export const focusNoteLimit = 600;
export type FocusStatus = 'running' | 'paused' | 'completed' | 'cancelled';
export interface FocusSession {
  id: string; status: FocusStatus; minutes: FocusMinutes; startedAt: number;
  deadline?: number; remainingMs: number; endedAt?: number; endedEarly?: boolean;
}
export interface FocusView { version: 1; note: string; session?: FocusSession; quiet: boolean }
/** Only the current round and the user's continuation note are retained. */
export interface FocusState { version: 1; note: string; sequence: number; updatedAt: number; session?: FocusSession }
export type FocusAction =
  | { type: 'focus.note'; note: string }
  | { type: 'focus.start'; minutes: FocusMinutes }
  | { type: 'focus.pause' | 'focus.resume' | 'focus.finish' | 'focus.cancel' };

const MAX_TIME = 8e15;
const statuses: readonly FocusStatus[] = ['running', 'paused', 'completed', 'cancelled'];
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, allowed: readonly string[]) => Object.keys(value).every(key => allowed.includes(key));
function fail(code: string, message: string): never { throw new Error(`${code}: ${message}`); }
function instant(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= MAX_TIME; }
function clock(at: number): void { if (!instant(at)) fail('FOCUS_CLOCK_INVALID', '专注计时的时间无效。'); }
function deadlineAt(at: number, remainingMs: number): number {
  const deadline = at + remainingMs;
  if (!instant(deadline)) fail('FOCUS_CLOCK_INVALID', '专注结束时间超出可记录范围。');
  return deadline;
}

export function createFocusState(): FocusState { return { version: 1, note: '', sequence: 0, updatedAt: 0 }; }
/** An expired deadline is valid saved data; advanceFocus settles it without restarting the round. */
export function validateFocusState(input: unknown, at?: number): FocusState {
  if (!record(input) || !keys(input, ['version', 'note', 'sequence', 'updatedAt', 'session']) || input.version !== 1
    || typeof input.note !== 'string' || input.note.length > focusNoteLimit || !Number.isSafeInteger(input.sequence) || Number(input.sequence) < 0
    || !instant(input.updatedAt)) fail('FOCUS_STATE_INVALID', '专注便笺或计时记录无效。');
  if (at !== undefined) { clock(at); if (input.updatedAt > at) fail('FOCUS_CLOCK_REWIND', '系统时间早于已保存的专注记录，请校正时间后再试。'); }
  if (input.session !== undefined) {
    const session = input.session;
    if (!record(session) || !keys(session, ['id', 'status', 'minutes', 'startedAt', 'deadline', 'remainingMs', 'endedAt', 'endedEarly'])
      || typeof session.id !== 'string' || !/^focus-[1-9][0-9]*-[0-9]+$/.test(session.id)
      || !statuses.includes(session.status as FocusStatus) || !focusMinutes.includes(session.minutes as FocusMinutes)
      || !instant(session.startedAt) || session.startedAt > input.updatedAt || Number(input.sequence) < 1
      || session.id !== `focus-${input.sequence}-${session.startedAt}`
      || !Number.isSafeInteger(session.remainingMs) || Number(session.remainingMs) < 0 || Number(session.remainingMs) > Number(session.minutes) * 60_000)
      fail('FOCUS_SESSION_INVALID', '这一轮专注的状态或剩余时间无效。');
    if (session.status === 'running') {
      if (!instant(session.deadline) || session.deadline <= input.updatedAt || session.remainingMs !== session.deadline - input.updatedAt
        || session.endedAt !== undefined || session.endedEarly !== undefined)
        fail('FOCUS_SESSION_INVALID', '运行中的专注需要一致的绝对结束时间。');
    } else if (session.status === 'paused') {
      if (session.remainingMs === 0 || session.deadline !== undefined || session.endedAt !== undefined || session.endedEarly !== undefined)
        fail('FOCUS_SESSION_INVALID', '暂停的专注只能保存剩余时间。');
    } else {
      if (session.deadline !== undefined || !instant(session.endedAt) || session.endedAt < session.startedAt || session.endedAt > input.updatedAt
        || (session.status === 'completed' && (session.remainingMs !== 0 || typeof session.endedEarly !== 'boolean'))
        || (session.status === 'cancelled' && session.endedEarly !== undefined))
        fail('FOCUS_SESSION_INVALID', '已结束的专注记录无效。');
    }
  } else if (input.sequence !== 0) fail('FOCUS_STATE_INVALID', '专注轮次与当前记录不一致。');
  return structuredClone(input) as unknown as FocusState;
}

export function focusView(input: FocusState, at: number): FocusView {
  const state = validateFocusState(input, at), session = state.session;
  const remainingMs = session?.status === 'running' ? Math.max(0, session.deadline! - at) : session?.remainingMs;
  return { version: 1, note: state.note, ...(session ? { session: { ...session, remainingMs: remainingMs! } } : {}),
    quiet: session?.status === 'running' && remainingMs! > 0 };
}

export function advanceFocus(input: FocusState, at: number): FocusState {
  const state = validateFocusState(input, at), session = state.session;
  if (session?.status !== 'running' || at < session.deadline!) return state;
  const { deadline, ...saved } = session;
  return validateFocusState({ ...state, updatedAt: at,
    session: { ...saved, status: 'completed', remainingMs: 0, endedAt: deadline, endedEarly: false } }, at);
}

function validateAction(input: FocusAction): void {
  if (!record(input) || typeof input.type !== 'string') fail('FOCUS_ACTION_INVALID', '专注操作无效。');
  if (input.type === 'focus.note') {
    if (!keys(input, ['type', 'note']) || typeof input.note !== 'string' || input.note.length > focusNoteLimit) fail('FOCUS_NOTE_INVALID', `接续便笺最多保存${focusNoteLimit}字符。`);
  } else if (input.type === 'focus.start') {
    if (!keys(input, ['type', 'minutes']) || !focusMinutes.includes(input.minutes as FocusMinutes)) fail('FOCUS_DURATION_INVALID', `请选择 ${focusMinutes.join('、')} 分钟。`);
  } else if (!['focus.pause', 'focus.resume', 'focus.finish', 'focus.cancel'].includes(input.type) || !keys(input, ['type']))
    fail('FOCUS_ACTION_INVALID', '专注操作无效。');
}

export function applyFocusAction(input: FocusState, action: FocusAction, at: number): FocusState {
  validateAction(action);
  const state = advanceFocus(input, at), session = state.session;
  const remainingMs = session?.status === 'running' ? session.deadline! - at : session?.remainingMs;
  const current = (): FocusState => ({ ...state, updatedAt: at, ...(session ? { session: { ...session, remainingMs: remainingMs! } } : {}) });
  if (action.type === 'focus.note') return action.note === state.note ? state : validateFocusState({ ...current(), note: action.note }, at);
  if (action.type === 'focus.start') {
    if (session?.status === 'running' || session?.status === 'paused') fail('FOCUS_ALREADY_ACTIVE', '请先结束或取消当前这一轮专注。');
    if (state.sequence >= Number.MAX_SAFE_INTEGER) fail('FOCUS_STATE_LIMIT', '专注轮次超出可记录范围。');
    const sequence = state.sequence + 1, duration = action.minutes * 60_000;
    return validateFocusState({ ...state, sequence, updatedAt: at,
      session: { id: `focus-${sequence}-${at}`, status: 'running', minutes: action.minutes, startedAt: at,
        deadline: deadlineAt(at, duration), remainingMs: duration } }, at);
  }
  // Repeated controls and a control arriving just after the deadline are harmless.
  if (!session || session.status === 'completed' || session.status === 'cancelled') return state;
  if (action.type === 'focus.pause') {
    if (session.status !== 'running') return state;
    const { deadline: _deadline, ...saved } = session;
    return validateFocusState({ ...state, updatedAt: at, session: { ...saved, status: 'paused', remainingMs: remainingMs! } }, at);
  }
  if (action.type === 'focus.resume') {
    if (session.status !== 'paused') return state;
    return validateFocusState({ ...state, updatedAt: at, session: { ...session, status: 'running', deadline: deadlineAt(at, session.remainingMs) } }, at);
  }
  const { deadline: _deadline, ...saved } = session;
  return validateFocusState({ ...state, updatedAt: at, session: { ...saved, status: action.type === 'focus.finish' ? 'completed' : 'cancelled',
    remainingMs: action.type === 'focus.finish' ? 0 : remainingMs!, endedAt: at,
    ...(action.type === 'focus.finish' ? { endedEarly: true } : {}) } }, at);
}
