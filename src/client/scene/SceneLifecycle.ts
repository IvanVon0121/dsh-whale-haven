/** One page owns its animation, listeners and GPU resources. Closing it is idempotent. */
export class SceneLifetime {
  private closed = false;
  private readonly disposers = new Set<() => void>();
  get disposed() { return this.closed; }
  own<T extends { dispose(): void }>(resource: T): T { this.add(() => resource.dispose()); return resource; }
  add(dispose: () => void): () => void {
    if (this.closed) { dispose(); return () => {}; }
    this.disposers.add(dispose);
    return () => { if (this.disposers.delete(dispose)) dispose(); };
  }
  listen(target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>, event: string, listener: EventListener, options?: AddEventListenerOptions) {
    target.addEventListener(event, listener, options); this.add(() => target.removeEventListener(event, listener, options));
  }
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const dispose of [...this.disposers].reverse()) { try { dispose(); } catch { /* Release the remaining resources even when one driver failed. */ } }
    this.disposers.clear();
  }
}

export interface FrameDriver {
  request(callback: FrameRequestCallback): number;
  cancel(handle: number): void;
  visible(): boolean;
  onVisibility(callback: () => void): () => void;
}
export function browserFrameDriver(element?: Element): FrameDriver {
  let inViewport = true;
  return { request: callback => requestAnimationFrame(callback), cancel: handle => cancelAnimationFrame(handle),
    visible: () => document.visibilityState === 'visible' && inViewport,
    onVisibility(callback) {
      document.addEventListener('visibilitychange', callback);
      const observer = element && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
        const next = entries.some(entry => entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0);
        if (next !== inViewport) { inViewport = next; callback(); }
      }) : undefined;
      if (element) observer?.observe(element);
      return () => { document.removeEventListener('visibilitychange', callback); observer?.disconnect(); };
    } };
}
/** Hidden pages own no outstanding RAF, and resume with a fresh time base. */
export class VisibleFrameLoop {
  private handle?: number;
  private disposed = false;
  private previous?: number;
  private readonly unlisten: () => void;
  constructor(private readonly frame: (now: number, delta: number) => void, private readonly driver = browserFrameDriver()) {
    this.unlisten = driver.onVisibility(() => { this.previous = undefined; this.sync(); }); this.sync();
  }
  private readonly step: FrameRequestCallback = now => {
    this.handle = undefined;
    if (this.disposed || !this.driver.visible()) { this.previous = undefined; return; }
    const delta = this.previous === undefined ? 0 : Math.min(0.1, Math.max(0, (now - this.previous) / 1000)); this.previous = now;
    this.frame(now, delta); this.sync();
  };
  private sync(): void {
    if (this.disposed || !this.driver.visible()) { if (this.handle !== undefined) this.driver.cancel(this.handle); this.handle = undefined; return; }
    if (this.handle === undefined) this.handle = this.driver.request(this.step);
  }
  dispose(): void { if (this.disposed) return; this.disposed = true; if (this.handle !== undefined) this.driver.cancel(this.handle); this.handle = undefined; this.unlisten(); }
}
