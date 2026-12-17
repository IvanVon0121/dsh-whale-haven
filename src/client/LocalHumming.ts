/** A quiet original synthesized phrase, enabled only by an explicit user gesture. */
export class LocalHumming {
  private context?: AudioContext;
  private timer?: ReturnType<typeof setTimeout>;
  private nodes: { oscillator: OscillatorNode; gain: GainNode }[] = [];
  private epoch = 0;
  private enabled = false;
  async enable(): Promise<boolean> {
    if (typeof AudioContext === 'undefined') return false;
    try { this.context ??= new AudioContext(); await this.context.resume(); this.enabled = this.context.state === 'running'; return this.enabled; }
    catch { return false; }
  }
  stop(): void {
    this.epoch++; if (this.timer) clearTimeout(this.timer); this.timer = undefined;
    for (const { oscillator, gain } of this.nodes) { try { oscillator.stop(); } catch { /* Already ended. */ } oscillator.disconnect(); gain.disconnect(); }
    this.nodes = [];
  }
  play(): void {
    this.stop(); const context = this.context; if (!this.enabled || !context || context.state !== 'running') return;
    const epoch = this.epoch;
    const phrase = () => {
      if (epoch !== this.epoch || !this.enabled || context.state !== 'running') return;
      this.nodes = [];
      [293.66, 349.23, 392, 349.23, 329.63, 293.66].forEach((frequency, index) => {
        const oscillator = context.createOscillator(), gain = context.createGain(); oscillator.type = 'sine'; oscillator.frequency.value = frequency;
        const at = context.currentTime + index * 0.48; gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(0.026, at + 0.07); gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.43);
        oscillator.connect(gain); gain.connect(context.destination); oscillator.start(at); oscillator.stop(at + 0.45);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
        this.nodes.push({ oscillator, gain });
      });
      this.timer = setTimeout(phrase, 6500);
    };
    phrase();
  }
  /** A touch is one short response, never a repeating song or an implicit audio grant. */
  playTouch(): void {
    this.stop(); const context = this.context; if (!this.enabled || !context || context.state !== 'running') return;
    [207.65, 220].forEach((frequency, index) => {
      const oscillator = context.createOscillator(), gain = context.createGain(); oscillator.type = 'sine'; oscillator.frequency.value = frequency;
      const at = context.currentTime + index * 0.23; gain.gain.setValueAtTime(0, at); gain.gain.linearRampToValueAtTime(0.023, at + 0.035); gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.24);
      oscillator.connect(gain); gain.connect(context.destination); const node = { oscillator, gain }; this.nodes.push(node);
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); this.nodes = this.nodes.filter(item => item !== node); };
      oscillator.start(at); oscillator.stop(at + 0.25);
    });
  }
  async dispose(): Promise<void> { this.enabled = false; this.stop(); const context = this.context; this.context = undefined; await context?.close().catch(() => {}); }
}
