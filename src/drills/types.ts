// Shared drill types. Drill logic is plain TypeScript (no DOM, no Three.js) so the
// same code runs in the browser and in automated tests.

import type { Vec3 } from '../core/math';

export type DrillId = 'flick' | 'micro' | 'switch' | 'timing' | 'smooth' | 'reactive' | 'strafe' | 'turn';

export const DRILL_ORDER: DrillId[] = ['flick', 'micro', 'switch', 'timing', 'smooth', 'reactive', 'strafe', 'turn'];

export const DRILL_INFO: Record<DrillId, { name: string; how: string }> = {
  flick: { name: 'Wide flicks', how: 'Shoot the white target, then the red one as fast as you can.' },
  micro: { name: 'Micro-corrections', how: 'A small target appears close to your crosshair. Hit it quickly without overshooting.' },
  switch: { name: 'Target switching', how: 'Shoot the red target. The next one lights up. Only the lit target counts.' },
  timing: { name: 'Click timing', how: 'A target slides past for a moment. You get one shot: take it when you are on it.' },
  smooth: { name: 'Smooth tracking', how: 'Keep your crosshair on the moving target. No clicking needed.' },
  reactive: { name: 'Reactive tracking', how: 'Stay on the target. It changes direction without warning.' },
  strafe: { name: 'Strafe tracking', how: 'Hold A or D as the arrow shows, and keep your crosshair on the target while you move.' },
  turn: { name: 'Turn and reacquire', how: 'An arrow shows where the target is. Turn, find it and shoot it.' },
};

export type TrialSpec =
  | { drill: 'flick'; distDeg: number; dirDeg: number; radiusDeg: number; aYaw: number; aPitch: number }
  | { drill: 'micro'; distDeg: number; dirDeg: number; radiusDeg: number; delayMs: number }
  | { drill: 'switch'; points: { yaw: number; pitch: number }[]; radiusDeg: number }
  | { drill: 'timing'; speedDegS: number; exposureMs: number; side: 1 | -1; pitchDeg: number; startDeg: number; radiusDeg: number; delayMs: number }
  | { drill: 'smooth'; pathSeed: number; speedDegS: number; durationMs: number; mirror: boolean; radiusDeg: number }
  | { drill: 'reactive'; pathSeed: number; speedDegS: number; durationMs: number; mirror: boolean; radiusDeg: number }
  | { drill: 'strafe'; pathSeed: number; durationMs: number; mirror: boolean; radiusDeg: number; switchMs: number }
  | { drill: 'turn'; yawOffsetDeg: number; pitchDeg: number; radiusDeg: number };

export interface AttemptSpec { spec: TrialSpec; scored: boolean }

/** What one attempt produced. Fields are filled per drill; unused ones stay undefined. */
export interface AttemptResult {
  drill: DrillId;
  scored: boolean;
  spec: TrialSpec;
  startedAt: number;
  endedAt: number;
  /** Gain (degrees per count) seen at every sample during the attempt. Must be one value. */
  gainMin: number;
  gainMax: number;
  outcome: 'hit' | 'timeout' | 'miss' | 'complete';
  /** Timed drills: ms to a successful hit (penalty value on timeout). */
  timeMs?: number;
  misses: number;
  overshootDeg?: number;
  wrongClicks?: number;
  correctHits?: number;
  /** Tracking drills: elapsed-time totals. */
  onTargetMs?: number;
  scoredMs?: number;
  postChangeOnMs?: number;
  postChangeMs?: number;
  reacquireMs?: number[];
  /** Strafe drill: fraction of time the cued key was held. */
  compliance?: number;
  leftMs?: number;
  rightMs?: number;
}

export interface RenderTarget {
  id: number;
  pos: Vec3;
  radiusM: number;
  style: 'active' | 'inactive' | 'anchor';
}

export interface Cue { arrow: -1 | 0 | 1; strafe: -1 | 0 | 1 }

/** One attempt in progress. */
export interface AttemptRunner {
  readonly done: boolean;
  start(now: number): void;
  /** Advance to time `now` (ms). Called each frame and on every input event. */
  update(now: number): void;
  click(now: number): void;
  targets(now: number): RenderTarget[];
  cue(now: number): Cue;
  result(): AttemptResult;
}

export interface KeyState { left: boolean; right: boolean }

/** Target distance from the camera in metres. Angular sizes are set at this range. */
export const TARGET_RANGE_M = 10;
