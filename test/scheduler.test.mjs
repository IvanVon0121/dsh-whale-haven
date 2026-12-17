import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDomain } from './learning-loader.mjs';
const s = await loadDomain('Scheduler');
const start = Date.parse('2026-11-28T01:00:00Z');
const settings = { ...s.defaultGreetingSettings };
const active = now => ({ visible: true, lastUserActivityAt: now, typing: false, busy: false, source: 'user', event: 'tick' });
const ready = (now = start) => ({ ...s.createGreetingState(now - 46 * 60_000), day: '2026-11-28' });
test('one persisted greeting is shared by windows and cannot repeat after a restart', () => {
  const first = s.evaluateGreeting(ready(), settings, active(start), start, 'host-1');
  assert(first.send); assert.equal(first.send.mode, 'local');
  const restored = JSON.parse(JSON.stringify(first.state));
  assert.equal(s.evaluateGreeting(restored, settings, active(start + 1), start + 1, 'host-2').send, undefined);
  assert.equal(s.evaluateGreeting(restored, settings, active(start + 1), start + 1, 'host-1').send, undefined);
  const afterLease = start + 100_000;
  assert.equal(s.evaluateGreeting(restored, settings, active(afterLease), afterLease, 'host-2').send, undefined);
});
test('typing, busy, hidden and inactive views suppress delivery without accumulating a catch-up queue', () => {
  for (const extra of [{ typing: true }, { busy: true }, { visible: false }, { lastUserActivityAt: start - 6 * 60_000 }]) {
    const decision = s.evaluateGreeting(ready(), settings, { ...active(start), ...extra }, start);
    assert.equal(decision.send, undefined); assert.equal(decision.state.sentToday, 0);
  }
  const opened = s.createGreetingState(start);
  assert.equal(s.evaluateGreeting(opened, settings, active(start), start).send, undefined);
});
test('quiet hours cross midnight in the configured timezone, and daily caps reset by local day', () => {
  const quiet = Date.parse('2026-11-28T15:00:00Z');
  const q = s.evaluateGreeting(ready(quiet), settings, active(quiet), quiet); assert.equal(q.send, undefined); assert.match(q.reason, /勿扰/);
  assert.equal(new Date(q.nextAt).toISOString(), '2026-11-29T00:00:00.000Z');
  const capped = { ...ready(), sentToday: 4 };
  assert.equal(s.evaluateGreeting(capped, settings, active(start), start).send, undefined);
  const nextDay = Date.parse('2026-11-29T01:00:00Z');
  assert(s.evaluateGreeting(capped, settings, active(nextDay), nextDay).send);
});
test('DST-sensitive pause today resumes on the next local non-quiet period', () => {
  const now = Date.parse('2026-11-01T04:30:00Z');
  const paused = s.pauseGreetings({ ...settings, timezone: 'America/New_York' }, 'today', now);
  assert.equal(new Date(paused.pauseUntil).toISOString(), '2026-11-02T13:00:00.000Z');
  const forever = s.pauseGreetings(settings, 'forever', start);
  assert.equal(s.evaluateGreeting(ready(), forever, active(start), start).send, undefined);
  assert.equal(s.pauseGreetings(forever, 'resume', start).pausedForever, false);
});
test('host event IDs are deduplicated, assistant messages never trigger another greeting', () => {
  const config = { ...settings, greetOnTaskEnd: true, minIntervalMinutes: 1 };
  const event = { ...active(start), source: 'host', event: 'task-ended', eventId: 'real-task-123' };
  const first = s.evaluateGreeting(ready(), config, event, start); assert(first.send);
  const later = start + 2 * 60_000;
  assert.equal(s.evaluateGreeting(first.state, config, { ...event, lastUserActivityAt: later }, later).send, undefined);
  assert.equal(s.evaluateGreeting(ready(), config, { ...event, source: 'greeting' }, start).send, undefined);
  assert.equal(s.evaluateGreeting(ready(), config, { ...event, eventId: undefined }, start).send, undefined);
  assert.equal(s.evaluateGreeting(ready(), config, { ...event, source: 'user' }, start).send, undefined);
});
test('ignored feedback is idempotent and lowers frequency; model settings never invoke a model', () => {
  const first = s.evaluateGreeting(ready(), settings, active(start), start); assert(first.send);
  const ignored = s.recordGreetingFeedback(first.state, first.send.id, 'ignored');
  assert.equal(s.recordGreetingFeedback(ignored, first.send.id, 'ignored').ignored, 1);
  const later = start + 46 * 60_000;
  assert.equal(s.evaluateGreeting(ignored, settings, active(later), later).send, undefined);
  const modelConfigured = { ...settings, proactiveModelEnabled: true, modelBudget: 1, modelDailyLimit: 2 };
  assert.equal(s.evaluateGreeting(ready(), modelConfigured, active(start), start).send.mode, 'local');
  assert.equal(s.evaluateGreeting(ready(), settings, { ...active(start), hasNewContent: false }, start).send, undefined);
});
test('invalid timezones, time formats and budgets are rejected before scheduling', () => {
  for (const config of [{ timezone: 'No/SuchZone' }, { quietStart: '25:00' }, { dailyLimit: 1000 }, { modelBudget: -1 }, { minIntervalMinutes: 0 }]) assert.throws(() => s.validateGreetingSettings({ ...settings, ...config }));
});
test('restored scheduler data cannot smuggle object display values or an implicit local timezone', () => {
  const state = s.createGreetingState(start);
  for (const extra of [{ lastReason: { unexpected: 'object' } }, { day: null }, { nextAt: {} }, { ownerId: 'x'.repeat(101) }]) assert.throws(() => s.validateGreetingState({ ...state, ...extra }));
  assert.throws(() => s.validateGreetingSettings({ ...settings, timezone: undefined }));
});
