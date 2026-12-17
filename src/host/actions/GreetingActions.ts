import { greetingBudget, type AppState } from '../../domain/AppState.js';
import type { WhaleView } from '../../contracts.js';
import { recordGreetingFeedback, validateGreetingSettings, type GreetingSettings, type GreetingState } from '../../domain/Scheduler.js';
import type { Enqueue, Handlers } from './ActionRouter.js';

interface GreetingPorts {
  settings(): GreetingSettings;
  state(): GreetingState;
  lastId(): string | undefined;
  saveSettings(next: GreetingSettings): Promise<void>;
  saveFeedback(next: GreetingState): Promise<void>;
}

export function greetingActions(queue: Enqueue, ports: GreetingPorts): Handlers<'greeting'> {
  return {
    'greeting.configure': a => queue(async () => {
      const current = ports.settings();
      const previous = greetingBudget(current);
      const budget = {
        modelDailyLimit: a.modelDailyLimit ?? previous.modelDailyLimit,
        modelDailyTokenBudget: a.modelDailyTokenBudget ?? previous.modelDailyTokenBudget,
        modelMaxOutputTokens: a.modelMaxOutputTokens ?? previous.modelMaxOutputTokens,
      };
      const next = validateGreetingSettings({
        ...current, ...budget, enabled: a.enabled, pausedForever: false, minIntervalMinutes: a.minIntervalMinutes,
        dailyLimit: a.dailyLimit, quietStart: a.quietStart, quietEnd: a.quietEnd, timezone: a.timeZone,
        proactiveModelEnabled: a.modelEnabled ?? current.proactiveModelEnabled,
        greetOnOpen: a.greetOnOpen ?? current.greetOnOpen, greetOnTaskEnd: a.greetOnTaskEnd ?? current.greetOnTaskEnd,
      });
      await ports.saveSettings(next);
      return { patch: budget, notice: '问候设置已保存。次数/Token预算不等于供应商账单金额限制。' };
    }),
    'greeting.pause': a => queue(() => ports.saveSettings({ ...ports.settings(), pauseUntil: a.until || null })),
    'greeting.ack': a => queue(async () => {
      const id = ports.lastId();
      if (id) await ports.saveFeedback(recordGreetingFeedback(ports.state(), id, a.ignored ? 'ignored' : 'replied'));
    }),
  };
}

export function greetingView(settings: GreetingSettings, state: GreetingState, last?: AppState['lastGreeting']): WhaleView['greeting'] {
  return {
    enabled: settings.enabled && !settings.pausedForever,
    minIntervalMinutes: settings.minIntervalMinutes, dailyLimit: settings.dailyLimit,
    quietStart: settings.quietStart, quietEnd: settings.quietEnd, timeZone: settings.timezone,
    pausedUntil: settings.pauseUntil ?? undefined, greetOnOpen: settings.greetOnOpen,
    greetOnTaskEnd: settings.greetOnTaskEnd, modelEnabled: settings.proactiveModelEnabled,
    ...greetingBudget(settings), reason: state.lastReason, nextAt: state.nextAt ?? undefined,
    lastId: last?.id, lastText: last?.text, lastMode: last?.mode ?? 'local', dailyCount: state.sentToday,
  };
}
