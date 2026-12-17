import type { PrivateStore } from '../domain/Storage.js';
import { advanceFocus, applyFocusAction, createFocusState, focusView, validateFocusState,
  type FocusAction, type FocusState, type FocusView } from '../domain/Focus.js';

export interface FocusOptions { clock?: () => number }
/** A local, durable timer. The host owns scheduling; no model or independent timer is used. */
export class FocusService {
  private state = createFocusState();
  private queue: Promise<unknown> = Promise.resolve();
  private loaded = false;
  private closing = false;
  private closed = false;
  constructor(private readonly store: PrivateStore, private readonly options: FocusOptions = {}) {}
  private now(): number { return (this.options.clock ?? Date.now)(); }
  private run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closing || this.closed) return Promise.reject(new Error('FOCUS_CLOSED: 专注陪伴已关闭。'));
    const next = this.queue.then(operation); this.queue = next.catch(() => {}); return next;
  }
  private requireLoaded(): void { if (!this.loaded) throw new Error('FOCUS_NOT_READY: 专注陪伴尚未加载。'); }
  private async save(next: FocusState): Promise<void> {
    const state = validateFocusState(next);
    await this.store.write('focus/state', state);
    // A failed write never changes the published current round or continuation note.
    this.state = state;
  }
  load(): Promise<void> { return this.run(async () => {
    const at = this.now(), saved = validateFocusState(await this.store.read('focus/state', createFocusState()), at), next = advanceFocus(saved, at);
    if (JSON.stringify(next) !== JSON.stringify(saved)) await this.save(next);
    else this.state = next;
    this.loaded = true;
  }); }
  snapshot(): FocusView { this.requireLoaded(); return focusView(this.state, this.now()); }
  get quiet(): boolean { return this.snapshot().quiet; }
  act(action: FocusAction): Promise<void> { return this.run(async () => {
    this.requireLoaded(); const next = applyFocusAction(this.state, action, this.now());
    if (JSON.stringify(next) !== JSON.stringify(this.state)) await this.save(next);
  }); }
  tick(): Promise<boolean> { return this.run(async () => {
    this.requireLoaded(); const next = advanceFocus(this.state, this.now());
    if (JSON.stringify(next) === JSON.stringify(this.state)) return false;
    await this.save(next); return true;
  }); }
  async dispose(): Promise<void> { this.closing = true; await this.queue; this.closed = true; }
}
