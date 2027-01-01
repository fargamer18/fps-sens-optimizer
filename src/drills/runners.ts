// The eight drills, one attempt at a time. Target motion is a function of elapsed
// time since the attempt started, never of frame count. Tracking time is weighted
// by elapsed time between samples, so a high frame rate does not count for more.

import type { AimState } from '../camera/aim';
import { add, angleBetween, clamp, DEG, dirFromYawPitch, scale, sub, type Vec3 } from '../core/math';
import { mulberry32, uniform, type Rng } from '../core/rng';
import {
  TARGET_RANGE_M, type AttemptResult, type AttemptRunner, type Cue, type KeyState, type RenderTarget, type TrialSpec,
} from './types';

export const TIMEOUTS = {
  flick: { timeoutMs: 3000, penaltyMs: 4000 },
  micro: { timeoutMs: 2000, penaltyMs: 2500 },
  switch: { timeoutMs: 6000 },
  turn: { timeoutMs: 4000, penaltyMs: 5000 },
} as const;

export const LEAD_IN_MS = 600;
export const POST_CHANGE_WINDOW_MS = 600;
export const STRAFE_SPEED_MS = 3.0; // metres per second, walking pace
export const STRAFE_LIMIT_M = 3.0;

export function radiusM(radiusDeg: number): number {
  return TARGET_RANGE_M * Math.sin(radiusDeg * DEG);
}

export function posAt(yaw: number, pitch: number, origin: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  return add(origin, scale(dirFromYawPitch(yaw, pitch), TARGET_RANGE_M));
}

/** Is the crosshair on a sphere of radius r metres at pos? */
export function onTarget(aim: AimState, pos: Vec3, r: number): boolean {
  const to = sub(pos, aim.position);
  const d = Math.hypot(to.x, to.y, to.z);
  const ang = Math.asin(Math.min(1, r / d)) / DEG;
  return angleBetween(aim.forward, to) <= ang;
}

abstract class Base implements AttemptRunner {
  done = false;
  protected startedAt = 0;
  protected endedAt = 0;
  protected gainMin = Infinity;
  protected gainMax = -Infinity;
  protected misses = 0;
  protected outcome: AttemptResult['outcome'] = 'complete';
  constructor(protected spec: TrialSpec, protected scored: boolean, protected aim: AimState) {}

  start(now: number): void { this.startedAt = now; this.sampleGain(); this.onStart(now); }
  update(now: number): void { if (this.done) return; this.sampleGain(); this.onUpdate(now); }
  click(now: number): void {
    if (this.done) return;
    this.update(now);
    if (!this.done) this.onClick(now);
  }
  abstract targets(now: number): RenderTarget[];
  cue(_now: number): Cue { return { arrow: 0, strafe: 0 }; }
  protected abstract onStart(now: number): void;
  protected abstract onUpdate(now: number): void;
  protected abstract onClick(now: number): void;
  protected extra(): Partial<AttemptResult> { return {}; }

  protected finish(now: number, outcome: AttemptResult['outcome']): void {
    this.done = true; this.endedAt = now; this.outcome = outcome;
  }
  protected sampleGain(): void {
    this.gainMin = Math.min(this.gainMin, this.aim.gain);
    this.gainMax = Math.max(this.gainMax, this.aim.gain);
  }
  result(): AttemptResult {
    return {
      drill: this.spec.drill, scored: this.scored, spec: this.spec,
      startedAt: this.startedAt, endedAt: this.endedAt,
      gainMin: this.gainMin, gainMax: this.gainMax,
      outcome: this.outcome, misses: this.misses, ...this.extra(),
    };
  }
}

// 1. Wide flicks: hit A, then the clock runs until B is hit.
class FlickRunner extends Base {
  private stage: 'A' | 'B' = 'A';
  private a!: Vec3; private b!: Vec3; private t0 = 0; private timeMs = 0;
  private get s() { return this.spec as Extract<TrialSpec, { drill: 'flick' }>; }
  protected onStart(): void {
    const ay = this.aim.yaw + this.s.aYaw, ap = this.s.aPitch;
    this.a = posAt(ay, ap);
    this.b = posAt(ay + this.s.distDeg * Math.cos(this.s.dirDeg * DEG), clamp(ap + this.s.distDeg * Math.sin(this.s.dirDeg * DEG), -60, 60));
  }
  protected onUpdate(now: number): void {
    if (this.stage === 'B' && now - this.t0 >= TIMEOUTS.flick.timeoutMs) {
      this.timeMs = TIMEOUTS.flick.penaltyMs; this.finish(now, 'timeout');
    }
  }
  protected onClick(now: number): void {
    const r = radiusM(this.stage === 'A' ? 1.6 : this.s.radiusDeg);
    if (this.stage === 'A') {
      if (onTarget(this.aim, this.a, r)) { this.stage = 'B'; this.t0 = now; }
      return;
    }
    if (onTarget(this.aim, this.b, r)) { this.timeMs = now - this.t0; this.finish(now, 'hit'); } else this.misses++;
  }
  targets(): RenderTarget[] {
    if (this.done) return [];
    return this.stage === 'A'
      ? [{ id: 1, pos: this.a, radiusM: radiusM(1.6), style: 'anchor' }]
      : [{ id: 2, pos: this.b, radiusM: radiusM(this.s.radiusDeg), style: 'active' }];
  }
  protected extra() { return { timeMs: this.timeMs }; }
}

// 2. Micro-corrections: small target near the crosshair; time, misses, overshoot.
class MicroRunner extends Base {
  private showAt = 0; private pos!: Vec3; private y0 = 0; private p0 = 0; private maxProj = 0; private timeMs = 0;
  private get s() { return this.spec as Extract<TrialSpec, { drill: 'micro' }>; }
  protected onStart(now: number): void { this.showAt = now + this.s.delayMs; }
  private shown(now: number) { return now >= this.showAt; }
  protected onUpdate(now: number): void {
    if (!this.shown(now)) return;
    if (!this.pos) {
      this.y0 = this.aim.yaw; this.p0 = this.aim.pitch;
      this.pos = posAt(this.y0 + this.s.distDeg * Math.cos(this.s.dirDeg * DEG), clamp(this.p0 + this.s.distDeg * Math.sin(this.s.dirDeg * DEG), -80, 80));
    }
    const proj = (this.aim.yaw - this.y0) * Math.cos(this.s.dirDeg * DEG) + (this.aim.pitch - this.p0) * Math.sin(this.s.dirDeg * DEG);
    this.maxProj = Math.max(this.maxProj, proj);
    if (now - this.showAt >= TIMEOUTS.micro.timeoutMs) { this.timeMs = TIMEOUTS.micro.penaltyMs; this.finish(now, 'timeout'); }
  }
  protected onClick(now: number): void {
    if (!this.pos) return;
    if (onTarget(this.aim, this.pos, radiusM(this.s.radiusDeg))) { this.timeMs = now - this.showAt; this.finish(now, 'hit'); } else this.misses++;
  }
  targets(now: number): RenderTarget[] {
    return this.done || !this.pos || !this.shown(now) ? [] : [{ id: 1, pos: this.pos, radiusM: radiusM(this.s.radiusDeg), style: 'active' }];
  }
  protected extra() {
    return { timeMs: this.timeMs, overshootDeg: Math.max(0, this.maxProj - (this.s.distDeg + this.s.radiusDeg)) };
  }
}

// 3. Target switching: hit targets in order; only the lit one counts.
class SwitchRunner extends Base {
  private pts: Vec3[] = []; private idx = 0; private t0 = 0; private wrong = 0;
  private get s() { return this.spec as Extract<TrialSpec, { drill: 'switch' }>; }
  protected onStart(): void {
    const y = this.aim.yaw;
    this.pts = this.s.points.map((p) => posAt(y + p.yaw, p.pitch));
  }
  protected onUpdate(now: number): void {
    if (this.idx > 0 && now - this.t0 >= TIMEOUTS.switch.timeoutMs) this.finish(now, 'timeout');
  }
  protected onClick(now: number): void {
    const r = radiusM(this.s.radiusDeg);
    if (onTarget(this.aim, this.pts[this.idx], r)) {
      if (this.idx === 0) this.t0 = now;
      this.idx++;
      if (this.idx === this.pts.length) this.finish(now, 'complete');
      return;
    }
    for (let i = this.idx + 1; i < this.pts.length; i++) if (onTarget(this.aim, this.pts[i], r)) { this.wrong++; return; }
    this.misses++;
  }
  targets(): RenderTarget[] {
    if (this.done) return [];
    const r = radiusM(this.s.radiusDeg);
    const out: RenderTarget[] = [];
    for (let i = this.idx; i < this.pts.length; i++) out.push({ id: i, pos: this.pts[i], radiusM: r, style: i === this.idx ? 'active' : 'inactive' });
    return out;
  }
  protected extra() {
    const end = this.endedAt;
    return { timeMs: this.idx > 0 ? end - this.t0 : TIMEOUTS.switch.timeoutMs, correctHits: Math.max(0, this.idx - 1), wrongClicks: this.wrong };
  }
}

// 4. Click timing: target crosses briefly; one shot.
class TimingRunner extends Base {
  private showAt = 0; private y0 = 0; private p0 = 0; private hit = false;
  private get s() { return this.spec as Extract<TrialSpec, { drill: 'timing' }>; }
  protected onStart(now: number): void {
    this.showAt = now + this.s.delayMs; this.y0 = this.aim.yaw; this.p0 = this.aim.pitch;
  }
  private pos(now: number): Vec3 {
    const t = (now - this.showAt) / 1000;
    const yaw = this.y0 + this.s.side * (this.s.startDeg - this.s.speedDegS * t);
    return posAt(yaw, clamp(this.p0 + this.s.pitchDeg, -80, 80));
  }
  private visible(now: number) { return now >= this.showAt && now < this.showAt + this.s.exposureMs; }
  protected onUpdate(now: number): void {
    if (now >= this.showAt + this.s.exposureMs) this.finish(now, 'timeout');
  }
  protected onClick(now: number): void {
    if (!this.visible(now)) return; // shots before it appears are ignored
    this.hit = onTarget(this.aim, this.pos(now), radiusM(this.s.radiusDeg));
    if (!this.hit) this.misses = 1;
    this.finish(now, this.hit ? 'hit' : 'miss');
  }
  targets(now: number): RenderTarget[] {
    return this.done || !this.visible(now) ? [] : [{ id: 1, pos: this.pos(now), radiusM: radiusM(this.s.radiusDeg), style: 'active' }];
  }
  protected extra() { return { correctHits: this.hit ? 1 : 0 }; }
}

// Tracking base: time-weighted on-target accounting over the scored window.
abstract class TrackBase extends Base {
  protected lastT = 0; protected lastOn = false;
  protected onMs = 0; protected scoredMs = 0;
  protected abstract durationMs(): number;
  protected abstract targetPos(now: number): Vec3;
  protected radius(): number { return radiusM((this.spec as { radiusDeg: number }).radiusDeg); }
  protected scoredFrom(): number { return this.startedAt + LEAD_IN_MS; }
  protected scoredTo(): number { return this.scoredFrom() + this.durationMs(); }
  /** Whether time right now counts for this drill (strafe adds key conditions). */
  protected counts(_now: number): boolean { return true; }
  protected onStart(now: number): void { this.lastT = now; this.lastOn = false; this.begin(now); }
  protected begin(_now: number): void {}
  protected onUpdate(now: number): void {
    const end = Math.min(now, this.scoredTo());
    this.accumulate(this.lastT, end);
    this.lastT = Math.max(this.lastT, end);
    this.lastOn = onTarget(this.aim, this.targetPos(Math.min(now, this.scoredTo())), this.radius()) && this.counts(now);
    this.sampled(now, this.lastOn);
    if (now >= this.scoredTo()) this.finish(this.scoredTo(), 'complete');
  }
  /** Attribute [a, b) to the state seen at a (left Riemann sum over time). */
  protected accumulate(a: number, b: number): void {
    const lo = Math.max(a, this.scoredFrom());
    if (b <= lo) return;
    const dt = b - lo;
    this.scoredMs += dt;
    if (this.lastOn) this.onMs += dt;
    this.interval(lo, b, this.lastOn);
  }
  protected interval(_a: number, _b: number, _on: boolean): void {}
  protected sampled(_now: number, _on: boolean): void {}
  protected onClick(): void {}
  targets(now: number): RenderTarget[] {
    return this.done ? [] : [{ id: 1, pos: this.targetPos(Math.min(now, this.scoredTo())), radiusM: this.radius(), style: 'active' }];
  }
  protected extra(): Partial<AttemptResult> { return { onTargetMs: this.onMs, scoredMs: this.scoredMs }; }
}

/** Smooth path: sum of sinusoids, scaled so the mean angular speed matches the spec. */
export function smoothPath(seed: number, speedDegS: number, durationMs: number) {
  const rng = mulberry32(seed);
  const comps = [0, 1, 2].map((k) => ({ a: uniform(rng, 0.6, 1) / (k + 1), w: 2 * Math.PI * uniform(rng, 0.2 + 0.25 * k, 0.45 + 0.3 * k), ph: uniform(rng, 0, 2 * Math.PI) }));
  const pc = { a: 1, w: 2 * Math.PI * uniform(rng, 0.15, 0.4), ph: uniform(rng, 0, 2 * Math.PI) };
  const raw = (t: number) => ({
    yaw: comps.reduce((s, c) => s + c.a * (Math.sin(c.w * t + c.ph) - Math.sin(c.ph)), 0),
    pitch: 0.25 * pc.a * (Math.sin(pc.w * t + pc.ph) - Math.sin(pc.ph)),
  });
  // Normalise mean speed over the run.
  const T = durationMs / 1000, n = 400;
  let dist = 0, prev = raw(0);
  for (let i = 1; i <= n; i++) {
    const p = raw((T * i) / n);
    dist += Math.hypot(p.yaw - prev.yaw, p.pitch - prev.pitch); prev = p;
  }
  const k = (speedDegS * T) / dist;
  return (tSec: number) => { const p = raw(tSec); return { yaw: p.yaw * k, pitch: p.pitch * k }; };
}

// 5. Smooth tracking.
class SmoothRunner extends TrackBase {
  private y0 = 0; private p0 = 0; private path!: (t: number) => { yaw: number; pitch: number };
  private get s() { return this.spec as Extract<TrialSpec, { drill: 'smooth' }>; }
  protected durationMs() { return this.s.durationMs; }
  protected begin(): void {
    this.y0 = this.aim.yaw; this.p0 = clamp(this.aim.pitch, -20, 20);
    this.path = smoothPath(this.s.pathSeed, this.s.speedDegS, this.s.durationMs);
  }
  protected targetPos(now: number): Vec3 {
    const t = Math.max(0, now - this.scoredFrom()) / 1000;
    const p = this.path(t), m = this.s.mirror ? -1 : 1;
    return posAt(this.y0 + m * p.yaw, clamp(this.p0 + p.pitch, -80, 80));
  }
}

export interface Segment { t0: number; yaw: number; pitch: number; vy: number; vp: number }

/** Reactive path: constant speed, direction changes at unpredictable times. */
export function reactivePath(seed: number, speedDegS: number, durationMs: number): { segs: Segment[]; changes: number[] } {
  const rng: Rng = mulberry32(seed);
  const segs: Segment[] = [];
  let t = 0, yaw = 0, pitch = 0, dir = rng() < 0.5 ? 1 : -1;
  while (t < durationMs) {
    const elev = uniform(rng, -30, 30) * DEG;
    if (yaw > 18) dir = -1; else if (yaw < -18) dir = 1; else if (segs.length > 0 && rng() < 0.75) dir = -dir as 1 | -1;
    let vp = speedDegS * Math.sin(elev);
    if ((pitch > 6 && vp > 0) || (pitch < -6 && vp < 0)) vp = -vp;
    const vy = dir * speedDegS * Math.cos(elev);
    const len = uniform(rng, 350, 900);
    segs.push({ t0: t, yaw, pitch, vy, vp });
    const dt = Math.min(len, durationMs - t) / 1000;
    yaw += vy * dt; pitch += vp * dt; t += len;
  }
  return { segs, changes: segs.slice(1).map((s) => s.t0) };
}

function segAt(segs: Segment[], tMs: number) {
  let s = segs[0];
  for (const x of segs) if (x.t0 <= tMs) s = x; else break;
  const dt = (tMs - s.t0) / 1000;
  return { yaw: s.yaw + s.vy * dt, pitch: s.pitch + s.vp * dt };
}

// 6. Reactive tracking: on-target time after each direction change, and reacquire time.
class ReactiveRunner extends TrackBase {
  private y0 = 0; private p0 = 0; private path!: { segs: Segment[]; changes: number[] };
  private postOn = 0; private postMs = 0; private reacq: number[] = [];
  private get s() { return this.spec as Extract<TrialSpec, { drill: 'reactive' }>; }
  protected durationMs() { return this.s.durationMs; }
  protected begin(): void {
    this.y0 = this.aim.yaw; this.p0 = clamp(this.aim.pitch, -20, 20);
    this.path = reactivePath(this.s.pathSeed, this.s.speedDegS, this.s.durationMs);
  }
  protected targetPos(now: number): Vec3 {
    const p = segAt(this.path.segs, Math.max(0, now - this.scoredFrom()));
    return posAt(this.y0 + (this.s.mirror ? -1 : 1) * p.yaw, clamp(this.p0 + p.pitch, -80, 80));
  }
  protected interval(a: number, b: number, on: boolean): void {
    // Overlap of [a,b) with each change's post-change window.
    // A window ends early if the next change comes first, so windows never overlap.
    const ch = this.path.changes;
    for (let i = 0; i < ch.length; i++) {
      const tc = this.scoredFrom() + ch[i];
      const next = i + 1 < ch.length ? this.scoredFrom() + ch[i + 1] : Infinity;
      const lo = Math.max(a, tc), hi = Math.min(b, tc + POST_CHANGE_WINDOW_MS, next);
      if (hi > lo) { this.postMs += hi - lo; if (on) this.postOn += hi - lo; }
    }
  }
  // Reacquire time per change: time until back on target after losing it. Never lost
  // before the next change = 0. Lost and not regained = time until the next change.
  private cur = -1; private curDone = true; private seenOff = false;
  private closeCurrent(untilRel: number): void {
    if (this.cur >= 0 && !this.curDone) this.reacq.push(this.seenOff ? untilRel - this.path.changes[this.cur] : 0);
    this.curDone = true;
  }
  protected sampled(now: number, on: boolean): void {
    const rel = now - this.scoredFrom();
    if (rel > this.s.durationMs) return;
    let idx = -1;
    for (let i = 0; i < this.path.changes.length; i++) if (this.path.changes[i] <= rel) idx = i;
    if (idx < 0) return;
    if (idx !== this.cur) { this.closeCurrent(this.path.changes[idx]); this.cur = idx; this.curDone = false; this.seenOff = false; }
    if (this.curDone) return;
    if (!on) this.seenOff = true;
    else if (this.seenOff) { this.reacq.push(rel - this.path.changes[idx]); this.curDone = true; }
  }
  protected finish(now: number, o: AttemptResult['outcome']): void {
    this.closeCurrent(this.s.durationMs);
    super.finish(now, o);
  }
  protected extra(): Partial<AttemptResult> {
    return { ...super.extra(), postChangeOnMs: this.postOn, postChangeMs: this.postMs, reacquireMs: this.reacq };
  }
}

// 7. Strafe tracking: A/D strafing (cued, left/right balanced) while tracking a world-space target.
class StrafeRunner extends TrackBase {
  private fwd!: Vec3; private right!: Vec3; private px = 0; private lastMoveT = 0;
  private correctMs = 0; private leftMs = 0; private rightMs = 0;
  private path!: (t: number) => number;
  constructor(spec: TrialSpec, scored: boolean, aim: AimState, private keys: KeyState) { super(spec, scored, aim); }
  private get s() { return this.spec as Extract<TrialSpec, { drill: 'strafe' }>; }
  protected durationMs() { return this.s.durationMs; }
  protected begin(now: number): void {
    const y0 = this.aim.yaw;
    this.fwd = dirFromYawPitch(y0, 0); this.right = dirFromYawPitch(y0 + 90, 0);
    this.px = 0; this.lastMoveT = now; this.aim.position = { x: 0, y: 0, z: 0 };
    const rng = mulberry32(this.s.pathSeed);
    const a1 = uniform(rng, 1.2, 1.8), w1 = 2 * Math.PI * uniform(rng, 0.2, 0.35), f1 = uniform(rng, 0, 6.28);
    const a2 = uniform(rng, 0.4, 0.8), w2 = 2 * Math.PI * uniform(rng, 0.5, 0.8), f2 = uniform(rng, 0, 6.28);
    this.path = (t) => a1 * (Math.sin(w1 * t + f1) - Math.sin(f1)) + a2 * (Math.sin(w2 * t + f2) - Math.sin(f2));
  }
  /** Cued direction: alternates every switchMs, first side set by mirror. */
  cueDir(now: number): -1 | 1 {
    const k = Math.floor(Math.max(0, now - this.scoredFrom()) / this.s.switchMs);
    const first = this.s.mirror ? -1 : 1;
    return (k % 2 === 0 ? first : -first) as -1 | 1;
  }
  private keyDir(): -1 | 0 | 1 { return ((this.keys.right ? 1 : 0) - (this.keys.left ? 1 : 0)) as -1 | 0 | 1; }
  protected counts(now: number): boolean { return this.keyDir() === this.cueDir(now); }
  protected onUpdate(now: number): void {
    // Move the player by elapsed time with the key state since the last update.
    const dt = Math.max(0, now - this.lastMoveT) / 1000;
    this.px = clamp(this.px + this.keyDir() * STRAFE_SPEED_MS * dt, -STRAFE_LIMIT_M, STRAFE_LIMIT_M);
    this.lastMoveT = now;
    this.aim.position = scale(this.right, this.px);
    super.onUpdate(now);
  }
  protected interval(a: number, b: number): void {
    // Split [a,b) at cue switches to book left/right time and compliance.
    let t = a;
    while (t < b) {
      const k = Math.floor((t - this.scoredFrom()) / this.s.switchMs);
      const next = Math.min(b, this.scoredFrom() + (k + 1) * this.s.switchMs);
      const d = this.cueDir(t);
      if (d < 0) this.leftMs += next - t; else this.rightMs += next - t;
      if (this.lastKeyOk) this.correctMs += next - t;
      t = next;
    }
  }
  private lastKeyOk = false;
  protected sampled(now: number): void { this.lastKeyOk = this.keyDir() === this.cueDir(now); }
  protected targetPos(now: number): Vec3 {
    const t = Math.max(0, now - this.scoredFrom()) / 1000;
    const x = (this.s.mirror ? -1 : 1) * this.path(t);
    return add(scale(this.fwd, TARGET_RANGE_M), scale(this.right, x));
  }
  cue(now: number): Cue { return { arrow: 0, strafe: this.done ? 0 : this.cueDir(now) }; }
  protected finish(now: number, o: AttemptResult['outcome']): void {
    super.finish(now, o);
    this.aim.position = { x: 0, y: 0, z: 0 };
  }
  protected extra(): Partial<AttemptResult> {
    return { ...super.extra(), compliance: this.scoredMs > 0 ? this.correctMs / this.scoredMs : 0, leftMs: this.leftMs, rightMs: this.rightMs };
  }
}

// 8. Turn and reacquire: off-screen target, arrow cue.
class TurnRunner extends Base {
  private pos!: Vec3; private t0 = 0; private timeMs = 0;
  private get s() { return this.spec as Extract<TrialSpec, { drill: 'turn' }>; }
  protected onStart(now: number): void { this.t0 = now; this.pos = posAt(this.aim.yaw + this.s.yawOffsetDeg, this.s.pitchDeg); }
  protected onUpdate(now: number): void {
    if (now - this.t0 >= TIMEOUTS.turn.timeoutMs) { this.timeMs = TIMEOUTS.turn.penaltyMs; this.finish(now, 'timeout'); }
  }
  protected onClick(now: number): void {
    if (onTarget(this.aim, this.pos, radiusM(this.s.radiusDeg))) { this.timeMs = now - this.t0; this.finish(now, 'hit'); } else this.misses++;
  }
  targets(): RenderTarget[] { return this.done ? [] : [{ id: 1, pos: this.pos, radiusM: radiusM(this.s.radiusDeg), style: 'active' }]; }
  cue(): Cue {
    if (this.done) return { arrow: 0, strafe: 0 };
    const to = sub(this.pos, this.aim.position);
    const off = angleBetween(this.aim.forward, to);
    if (off < 45) return { arrow: 0, strafe: 0 };
    // Which way is shorter: sign of the cross product's vertical component.
    const f = this.aim.forward;
    const side = f.z * to.x - f.x * to.z > 0 ? -1 : 1;
    return { arrow: side as -1 | 1, strafe: 0 };
  }
  protected extra() { return { timeMs: this.timeMs }; }
}

export function makeRunner(spec: TrialSpec, scored: boolean, aim: AimState, keys: KeyState): AttemptRunner {
  switch (spec.drill) {
    case 'flick': return new FlickRunner(spec, scored, aim);
    case 'micro': return new MicroRunner(spec, scored, aim);
    case 'switch': return new SwitchRunner(spec, scored, aim);
    case 'timing': return new TimingRunner(spec, scored, aim);
    case 'smooth': return new SmoothRunner(spec, scored, aim);
    case 'reactive': return new ReactiveRunner(spec, scored, aim);
    case 'strafe': return new StrafeRunner(spec, scored, aim, keys);
    case 'turn': return new TurnRunner(spec, scored, aim);
  }
}
