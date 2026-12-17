import type { Context } from '@deepseek-ai/cordis';
import { TYPERT_REMOTE } from '../typert.js';
import { adaptNativeRemote } from './RemoteAdapter.js';
import type { NativeWhaleRemote } from './RemoteAdapter.js';
import { WhaleController } from './WhaleController.js';
import { WhalePage } from './WhalePage.js';
import { WhaleWidget } from './WhaleWidget.js';

export const name = 'dsh-whale-haven-client';
export const inject = ['slots', 'layout', 'remote'];
interface WhaleBrowserContext {
  remote: { $mount(manifest: typeof TYPERT_REMOTE): Promise<() => void>; whaleHaven: NativeWhaleRemote };
  slots: { inject(name: string, action: () => unknown): unknown; register(options: Record<string, unknown>, component: unknown): () => void };
  layout: { selectPanel(id: string | null): void };
}
export async function apply(context: Context): Promise<void> {
  const ctx = context as Context & WhaleBrowserContext;
  const unmount = await ctx.remote.$mount(TYPERT_REMOTE); context.effect(() => unmount);
  await context.inject(['remote.whaleHaven'], child => {
    const scoped = child as Context & WhaleBrowserContext;
    const controller = new WhaleController(adaptNativeRemote(scoped.remote.whaleHaven));
    child.effect(() => () => controller.dispose());
    const openPage = () => scoped.layout.selectPanel('whale-haven');
    scoped.slots.inject('main', () => scoped.slots.register({ name: 'main', key: 'whale-haven', inject: () => ({ controller }) }, WhalePage));
    scoped.slots.inject('sidebar.panellist', () => scoped.slots.register({ name: 'sidebar.panellist', id: 'whale-haven', order: 16, label: () => '鲸归小屋' }, WhaleIcon));
    scoped.slots.inject('shell.overlay', () => scoped.slots.register({ name: 'shell.overlay', id: 'whale-haven-widget', order: 90, inject: () => ({ controller, openPage }) }, WhaleWidget));
    child.effect(() => installBrowserActivity(controller));
    void controller.start();
  });
}
function WhaleIcon({ size = 20 }: { size?: number }) { return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12c0-4 3-7 8-7s8 3 8 8c0 4-4 6-9 6S3 17 3 12ZM19 11l3-4v7l-3 1M11 14l3 4M5 20c3 1 10 1 14 0" /><circle cx="7" cy="11" r=".8" fill="currentColor" stroke="none" /></svg>; }

/** Reports real browser activity. Timers never fabricate activity or generate a chat turn. */
export function installBrowserActivity(controller: WhaleController): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
  let lastActiveAt = Date.now(), typing = false, idleTimer: ReturnType<typeof setTimeout> | undefined;
  const report = (force = false) => controller.reportActivity(document.visibilityState === 'visible', typing, lastActiveAt, force);
  const activate = () => { lastActiveAt = Date.now(); report(); };
  const key = (event: KeyboardEvent) => {
    lastActiveAt = Date.now();
    const target = event.target as HTMLElement | null;
    if (target && (['INPUT','TEXTAREA','SELECT'].includes(target.tagName) || target.isContentEditable)) {
      const wasTyping = typing; typing = true; if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { typing = false; report(true); }, 2500);
      report(!wasTyping);
    } else report();
  };
  const visibility = () => report(true);
  window.addEventListener('pointerdown', activate, { passive: true });
  window.addEventListener('keydown', key);
  window.addEventListener('wheel', activate, { passive: true });
  document.addEventListener('visibilitychange', visibility);
  const interval = setInterval(() => report(true), 15000);
  report(true);
  return () => { clearInterval(interval); if (idleTimer) clearTimeout(idleTimer); window.removeEventListener('pointerdown', activate); window.removeEventListener('keydown', key); window.removeEventListener('wheel', activate); document.removeEventListener('visibilitychange', visibility); controller.reportActivity(false, false, lastActiveAt, true); };
}
