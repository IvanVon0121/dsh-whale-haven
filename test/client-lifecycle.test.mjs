import test from 'node:test';
import assert from 'node:assert/strict';
import { clientModule } from './client-loader.mjs';
function target() {
  const listeners = new Map();
  return { listeners, addEventListener(name, fn) { listeners.set(name, fn); }, removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); } };
}
test('activity heartbeat reports genuine idle timestamps and cleanup releases browser listeners and timers', async () => {
  const window = target(), document = { ...target(), visibilityState: 'visible' }, intervals = new Map(), timeouts = new Map(); let timerId = 0;
  const { installBrowserActivity } = await clientModule('export { installBrowserActivity } from "./src/client/index.tsx";', {
    window, document,
    setInterval(fn) { const id = ++timerId; intervals.set(id, fn); return id; }, clearInterval(id) { intervals.delete(id); },
    setTimeout(fn) { const id = ++timerId; timeouts.set(id, fn); return id; }, clearTimeout(id) { timeouts.delete(id); },
  });
  const reports = []; const off = installBrowserActivity({ reportActivity: (...args) => reports.push(args) });
  const firstTimestamp = reports[0][2];
  intervals.values().next().value(); assert.equal(reports.at(-1)[2], firstTimestamp); // A timer is not new user activity.
  window.listeners.get('keydown')({ target: { tagName: 'TEXTAREA' } }); assert.equal(reports.at(-1)[1], true); assert.equal(timeouts.size, 1);
  document.visibilityState = 'hidden'; document.listeners.get('visibilitychange')(); assert.equal(reports.at(-1)[0], false);
  off(); assert.equal(intervals.size, 0); assert.equal(timeouts.size, 0); assert.equal(window.listeners.size, 0); assert.equal(document.listeners.size, 0);
  assert.deepEqual(reports.at(-1).slice(0, 2), [false, false]);
});
