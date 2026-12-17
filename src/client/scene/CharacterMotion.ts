import type { GroundPoint, SceneFurniture } from './SceneTypes.js';

export interface CharacterActivity { id: string; kind: 'jump' | 'rest' | 'sing' | 'read' | 'view' | 'touch'; startedAt: number; furnitureId?: string; side?: -1 | 1 }
export interface CharacterPose {
  mode: 'idle' | 'walk' | 'grab' | 'jump' | 'rest' | 'sing' | 'read' | 'view' | 'touch';
  lift: number; scaleX: number; scaleY: number; tilt: number;
  rest: number; notes: number; breath: number; wave: number;
  art: 'still' | 'sleep' | 'read' | 'grab' | 'touch';
  artBlend: number; ageMs: number; cover: number; pageTurn: number; affection: number; grab: number;
  reducedMotion: boolean;
  bed?: SceneFurniture;
}
export interface CharacterMotionInput {
  activity?: CharacterActivity;
  now: number; delta: number;
  moving: boolean; grabbed: boolean; editing: boolean;
  furniture: readonly SceneFurniture[];
  reducedMotion?: boolean;
}
const clamp = (value: number) => Math.max(0, Math.min(1, value));
export const smoothPose = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t); };
const mix = (from: number, to: number, amount: number) => from + (to - from) * amount;

/** A local visual state machine. It never completes a host action or changes a saved position. */
export class CharacterMotion {
  private readonly seen = new Set<string>();
  private active?: CharacterActivity;
  private bed?: SceneFurniture;
  private recovery?: { startedAt: number; rest: number; cover: number };
  private rest = 0;
  private cover = 0;
  private tilt = 0;
  private previousAt?: number;
  private jumpDelay = 0;
  private touchStartedAt?: number;
  private lift = 0;
  private scaleX = 1;
  private scaleY = 1;
  private held = 0;
  private wasGrabbed = false;
  private grabStartedAt?: number;
  private release?: { startedAt: number; lift: number; strength: number };

  private uncover(now: number) {
    if (!this.recovery && this.bed && this.rest > 0) this.recovery = { startedAt: now, rest: this.rest, cover: this.cover };
  }

  step(input: CharacterMotionInput): CharacterPose {
    const elapsedFrame = this.previousAt === undefined ? 0 : Math.max(0, (input.now - this.previousAt) / 1000);
    this.previousAt = input.now;
    // Time-based phases resume at their real age, never replaying a queued tap.
    const delta = Math.min(0.2, Math.max(0, input.delta, Math.min(elapsedFrame, 0.2)));
    const reduced = !!input.reducedMotion;
    const blocked = input.moving || input.grabbed || input.editing;
    const event = input.activity;
    if (event && !this.seen.has(event.id)) {
      this.seen.add(event.id);
      if (this.seen.size > 128) this.seen.delete(this.seen.values().next().value!);
      const age = input.now - event.startedAt;
      const bed = event.kind === 'rest' ? input.furniture.find(item => item.id === event.furnitureId && item.kind === 'bed') : undefined;
      const timely = event.kind === 'jump' ? age < 1250 : event.kind === 'touch' ? age < 1500 : true;
      if (!blocked && Number.isFinite(event.startedAt) && age >= -1000 && timely && (event.kind !== 'rest' || !!bed)) {
        if ((this.active?.kind === 'rest' && event.kind !== 'rest') || event.kind === 'touch') this.uncover(input.now);
        this.active = { ...event };
        this.jumpDelay = event.kind === 'jump' && this.rest > 0.04 ? 800 : 0;
        // Capture the remaining bed recovery once per event. Repeated host
        // snapshots must not restart either the uncover or the finite pat.
        this.touchStartedAt = event.kind === 'touch' ? Math.max(event.startedAt, this.recovery ? this.recovery.startedAt + 800 : event.startedAt) : undefined;
        if (bed) { this.bed = { ...bed }; this.recovery = undefined; }
      }
    }
    if (blocked || !event || event.id !== this.active?.id) {
      if (this.active?.kind === 'rest') this.uncover(input.now);
      this.active = undefined;
      this.touchStartedAt = undefined;
    }
    if (this.active?.kind === 'rest') {
      const current = input.furniture.find(item => item.id === this.bed?.id && item.kind === 'bed');
      if (!current || !this.bed || current.x !== this.bed.x || current.z !== this.bed.z || current.rotation !== this.bed.rotation) {
        this.uncover(input.now); this.active = undefined;
      }
    }
    let age = this.active ? Math.max(0, input.now - (this.active.kind === 'touch' ? this.touchStartedAt ?? this.active.startedAt : this.active.startedAt)) : 0;
    if ((this.active?.kind === 'jump' && age >= 1250 + this.jumpDelay) || (this.active?.kind === 'touch' && age >= 1500)) { this.active = undefined; this.touchStartedAt = undefined; }
    if (this.active?.kind === 'rest') {
      const target = smoothPose(age / 1300);
      this.rest = mix(this.rest, target, 1 - Math.exp(-delta * 11));
      this.cover = smoothPose((age - 900) / 1050);
    } else if (this.recovery) {
      const ms = Math.max(0, input.now - this.recovery.startedAt) + 16;
      // First lower the blanket; only then bring the body upright. The tiny
      // initial shift avoids a frozen first frame while preserving the pillow anchor.
      this.cover = this.recovery.cover * (1 - smoothPose(ms / 450));
      this.rest = this.recovery.rest * (1 - .01 * smoothPose(ms / 160)) * (1 - smoothPose((ms - 160) / 640));
      if (ms >= 800) { this.rest = 0; this.cover = 0; this.bed = undefined; this.recovery = undefined; }
    } else { this.rest = 0; this.cover = 0; this.bed = undefined; }

    if (!input.grabbed && this.wasGrabbed && this.held > .02) this.release = { startedAt: input.now, lift: this.lift, strength: this.held };
    if (input.grabbed && !this.wasGrabbed) { this.release = undefined; this.grabStartedAt = undefined; }
    this.wasGrabbed = input.grabbed;
    const canLift = input.grabbed && this.rest < .03;
    if (canLift && this.grabStartedAt === undefined) this.grabStartedAt = input.now;
    this.held = mix(this.held, canLift ? 1 : 0, 1 - Math.exp(-delta * (canLift ? 10 : 16)));
    const releaseAge = this.release ? Math.max(0, input.now - this.release.startedAt) : 0;
    if (this.release && releaseAge >= 650) this.release = undefined;
    const grab = canLift ? this.held : this.release ? this.release.strength * (1 - smoothPose(releaseAge / 650)) : 0;
    const touchPending = this.active?.kind === 'touch' && (input.now < (this.touchStartedAt ?? this.active.startedAt) || !!this.recovery || this.rest > 0);
    let mode: CharacterPose['mode'] = input.grabbed ? 'grab' : input.moving ? 'walk' : touchPending ? this.rest > .01 ? 'rest' : 'idle' : this.active?.kind ?? (this.rest > .01 ? 'rest' : 'idle');
    let lift = canLift ? .8 * this.held : input.moving && !reduced ? Math.sin(input.now / 90) * .025 : 0;
    let scaleX = 1, scaleY = 1, tilt = 0, notes = 0, pageTurn = 0, affection = 0;
    let ageMs = age;
    if (this.release && !input.moving && !input.editing && this.rest < .03) {
      const landing = clamp((releaseAge - 180) / 260), squash = Math.sin(landing * Math.PI);
      lift = this.release.lift * (1 - smoothPose(releaseAge / 180)) + .025 * squash;
      scaleX += .035 * squash; scaleY -= .035 * squash;
    }
    if (mode === 'jump' && this.active) {
      age = Math.max(0, age - this.jumpDelay); ageMs = age;
      if (!reduced) {
        if (age < 160) { const crouch = Math.sin(age / 160 * Math.PI / 2); scaleX += .08 * crouch; scaleY -= .11 * crouch; lift -= .025 * crouch; }
        else if (age < 760) { const flight = (age - 160) / 600; lift = .9 * Math.sin(Math.PI * flight); scaleX = .96; scaleY = 1.04; tilt = Math.sin(flight * Math.PI * 2) * .055; }
        else if (age < 1080) { const landing = Math.sin((age - 760) / 320 * Math.PI); scaleX += .10 * landing; scaleY -= .12 * landing; }
      } else scaleX = 1 + .015 * Math.sin(Math.min(age / 900, 1) * Math.PI);
    }
    if (mode === 'sing') {
      const envelope = smoothPose(age / 500); notes = envelope;
      if (!reduced) { tilt = Math.sin(age / 430) * .065 * envelope; scaleY = 1 + Math.sin(age / 210) * .012 * envelope; lift = (1 - Math.cos(age / 430)) * .018 * envelope; }
    }
    if (mode === 'read') {
      tilt = reduced ? -.04 : -.04 + Math.sin(age / 2000) * .018;
      scaleY = 1 + (reduced ? 0 : Math.sin(age / 1200) * .005);
      const cycle = age % 3600;
      pageTurn = !reduced && cycle >= 2250 && cycle <= 2980 ? smoothPose((cycle - 2250) / 730) : 0;
    }
    if (mode === 'touch') {
      affection = smoothPose(age / 120) * (1 - smoothPose((age - 650) / 800));
      if (!reduced) { tilt = (this.active?.side ?? 1) * .052 * affection; scaleX += .02 * affection; scaleY -= .02 * affection; lift += .014 * affection; }
    }
    if (mode === 'view') tilt = reduced ? .025 : .025 + Math.sin(age / 2600) * .015;
    if (canLift) { ageMs = Math.max(0, input.now - (this.grabStartedAt ?? input.now)); if (!reduced) tilt = Math.sin(ageMs / 340) * .075 * Math.exp(-ageMs / 6000) * grab; }
    if (this.rest > 0 && !reduced) scaleY += Math.sin(input.now / 1150) * .009 * this.rest;
    this.tilt = mix(this.tilt, tilt, 1 - Math.exp(-delta * 14));
    const breath = reduced ? 0 : Math.sin(input.now / 1400) * .008;
    if (mode === 'idle' && !this.release) { scaleY += breath; lift += breath * .45; }
    const settle = 1 - Math.exp(-delta * 24);
    this.lift = reduced ? 0 : mix(this.lift, lift, settle);
    this.scaleX = mix(this.scaleX, scaleX, settle); this.scaleY = mix(this.scaleY, scaleY, settle);
    let art: CharacterPose['art'] = 'still', artBlend = 0;
    if (this.bed && this.rest > .01) { art = 'sleep'; artBlend = this.rest; }
    else if (grab > .01) { art = 'grab'; artBlend = grab; }
    else if (mode === 'read') { art = 'read'; artBlend = smoothPose(age / 500); }
    else if (mode === 'touch') { art = 'touch'; artBlend = affection; }
    return { mode, lift: this.lift, scaleX: this.scaleX, scaleY: this.scaleY, tilt: this.tilt, rest: this.rest, notes, breath,
      wave: reduced ? 0 : Math.sin(input.now / (mode === 'sing' ? 300 : 850)) * (mode === 'sing' ? .085 : .035),
      art, artBlend, ageMs, cover: this.cover, pageTurn, affection, grab, reducedMotion: reduced, bed: this.bed };
  }
}

/** Feet anchor on the mattress, with the original portrait's head toward the pillow. */
export function restingFeet(bed: SceneFurniture): GroundPoint & { y: number; rotation: number } {
  const rotation = -bed.rotation * Math.PI / 180;
  return { x: bed.x + Math.sin(rotation) * 1.03, z: bed.z + Math.cos(rotation) * 1.03, y: 0.77, rotation };
}

/** Smooth weights keep face/torso readable while tail, hair and hem have separate motion. */
export function deformCharacterVertex(x: number, y: number, u: number, v: number, pose: Pick<CharacterPose, 'wave' | 'breath' | 'rest'>): { x: number; y: number } {
  const tail = Math.exp(-((u - 0.33) ** 2 / 0.022 + (v - 0.28) ** 2 / 0.018));
  const hair = Math.exp(-((u - 0.44) ** 2 / 0.022 + (v - 0.51) ** 2 / 0.045));
  const hem = Math.exp(-((u - 0.60) ** 2 / 0.05 + (v - 0.23) ** 2 / 0.006));
  return { x: x + pose.wave * (tail * 1.6 + hair * 0.5 - hem * 0.3) * (1 - pose.rest * 0.6), y: y + pose.wave * tail * 0.5 + pose.breath * smoothPose((v - 0.2) / 0.5) * 0.25 };
}
