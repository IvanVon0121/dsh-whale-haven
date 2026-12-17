import type { GreetingSettings } from './Scheduler.js';

/** Version 1 retains the three budget fields for older backups. GreetingSettings is authoritative. */
export interface AppState {
  version: 1;
  revision: number;
  branchId: string;
  historyOffset: number;
  learningQuery: string;
  modelDailyTokenBudget: number;
  modelMaxOutputTokens: number;
  modelDailyLimit: number;
  lastGreeting?: { id: string; text: string; reason: string; mode?: 'local' | 'model' };
}

export const greetingBudget = (settings: GreetingSettings) => ({
  modelDailyLimit: settings.modelDailyLimit,
  modelDailyTokenBudget: settings.modelDailyTokenBudget ?? 0,
  modelMaxOutputTokens: settings.modelMaxOutputTokens ?? 512,
});

export type AppPatch = Partial<Pick<AppState,
  'branchId' | 'historyOffset' | 'learningQuery' | 'lastGreeting' | keyof ReturnType<typeof greetingBudget>>>;

const integer = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;

export function validateAppState(input: unknown): AppState {
  const app = input as AppState;
  const last = app?.lastGreeting;
  if (!app || app.version !== 1 || !integer(app.revision, 0, Number.MAX_SAFE_INTEGER)
    || typeof app.branchId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(app.branchId)
    || !integer(app.historyOffset, 0, 100_000) || typeof app.learningQuery !== 'string' || app.learningQuery.length > 500
    || !integer(app.modelDailyTokenBudget, 0, 200_000) || !integer(app.modelMaxOutputTokens, 64, 2048)
    || !integer(app.modelDailyLimit, 0, 10)
    || (last !== undefined && (!last || typeof last.id !== 'string' || typeof last.text !== 'string'
      || typeof last.reason !== 'string' || last.text.length > 24_000
      || (last.mode !== undefined && last.mode !== 'local' && last.mode !== 'model')))) {
    throw new Error('CORRUPT_APP: 应用设置损坏，原记录已保留。');
  }
  return structuredClone(app);
}
