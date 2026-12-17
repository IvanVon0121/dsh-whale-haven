import type { GreetingSettings, GreetingState } from '../domain/Scheduler.js';
import { WEATHER_REMINDER_MAX_TOKENS } from '../domain/WeatherReminder.js';
import type { WeatherReminderService } from './WeatherReminderService.js';
import type { WhaleLifeService } from './WhaleLifeService.js';
import type { RequestPolicies, RequestPolicy } from './ModelRequests.js';

interface BudgetPorts {
  settings(): GreetingSettings;
  greeting(): GreetingState;
  saveGreeting(next: GreetingState): Promise<void>;
  assertLifeDispatch(): void;
  life: Pick<WhaleLifeService, 'reserveModel' | 'snapshot'>;
  weather: Pick<WeatherReminderService, 'reserve' | 'assertCurrent'>;
}

/** A new usage scope requires an explicit policy. There is no implicit unlimited fallback. */
export function requestPolicies(ports: BudgetPorts): RequestPolicies {
  const local = () => ports.settings().timezone;
  const shanghai = () => 'Asia/Shanghai';
  const manual: RequestPolicy = {
    timeZone: local, limit: () => ({ dailyCalls: 5000, dailyTokenReservation: Number.MAX_SAFE_INTEGER }),
  };
  return {
    'manual-chat': manual,
    learning: manual,
    'screen-commentary': manual,
    proactive: {
      timeZone: local,
      limit(summary) {
        const settings = ports.settings(), greeting = ports.greeting(), daily = summary();
        // Older profiles have counters from before the ledger existed. Charge the unmatched part once.
        const oldCalls = Math.max(0, greeting.modelCallsToday - daily.dispatches);
        const oldTokens = Math.max(0, greeting.modelSpentToday - daily.estimatedDispatchedReservationTokens);
        return { dailyCalls: Math.max(0, settings.modelDailyLimit - oldCalls),
          dailyTokenReservation: Math.max(0, (settings.modelDailyTokenBudget ?? 0) - oldTokens) };
      },
      dispatched(tokens) {
        const old = ports.greeting();
        return ports.saveGreeting({ ...old, modelCallsToday: old.modelCallsToday + 1, modelSpentToday: old.modelSpentToday + tokens });
      },
    },
    'weather-reminder': {
      timeZone: shanghai,
      reserve: (id, tokens) => ports.weather.reserve(id, tokens),
      limit: () => ({ dailyCalls: 1, dailyTokenReservation: WEATHER_REMINDER_MAX_TOKENS }),
      beforeDispatch: id => ports.weather.assertCurrent(id, true),
    },
    'autonomous-life': {
      timeZone: shanghai,
      reserve(id, tokens) {
        ports.assertLifeDispatch();
        return ports.life.reserveModel(id, tokens);
      },
      limit() {
        const settings = ports.life.snapshot().settings;
        return { dailyCalls: settings.modelDailyLimit, dailyTokenReservation: settings.modelDailyTokenBudget };
      },
      beforeDispatch: () => ports.assertLifeDispatch(),
    },
  };
}
