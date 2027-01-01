// Trial patterns. Within one comparison round every candidate gets the same multiset
// of target sizes, distances, directions, speeds and paths, in its own shuffled order.
// Path drills also get a left/right mirror that is balanced per candidate across each
// pair of rounds, so no candidate always gets the easier side.

import { shuffle, uniform, type Rng } from '../core/rng';
import type { AttemptSpec, DrillId, TrialSpec } from './types';

export interface DrillCounts { adjust: number; scored: number; practice: number }

/** Tunable defaults: unscored adjustment attempts and scored attempts per block. */
export const DEFAULT_COUNTS: Record<DrillId, DrillCounts> = {
  flick: { adjust: 2, scored: 6, practice: 4 },
  micro: { adjust: 2, scored: 6, practice: 4 },
  switch: { adjust: 1, scored: 4, practice: 2 },
  timing: { adjust: 2, scored: 8, practice: 4 },
  smooth: { adjust: 1, scored: 3, practice: 1 },
  reactive: { adjust: 1, scored: 3, practice: 1 },
  strafe: { adjust: 1, scored: 3, practice: 1 },
  turn: { adjust: 2, scored: 6, practice: 3 },
};

/** Every tracking run (adjustment or scored) lasts this long, plus a short lead-in. */
export const TRACK_MS = 5000;

const PATH_DRILLS = new Set<DrillId>(['smooth', 'reactive', 'strafe']);
export const isPathDrill = (d: DrillId) => PATH_DRILLS.has(d);

const seedInt = (rng: Rng) => Math.floor(rng() * 2 ** 31);

/** Generate n specs for a drill, balanced over the drill's design factors. */
export function generateSpecs(rng: Rng, drill: DrillId, n: number): TrialSpec[] {
  const out: TrialSpec[] = [];
  for (let i = 0; i < n; i++) {
    switch (drill) {
      case 'flick': {
        const dist = [12, 22, 35][i % 3];
        const side = Math.floor(i / 3) % 2 === 0 ? 0 : 180;
        const tilt = uniform(rng, -20, 20);
        out.push({ drill, distDeg: dist, dirDeg: side + (side === 0 ? tilt : -tilt), radiusDeg: 1.2, aYaw: uniform(rng, -3, 3), aPitch: uniform(rng, -3, 3) });
        break;
      }
      case 'micro': {
        const dist = [2.5, 4, 5.5][i % 3];
        out.push({ drill, distDeg: dist, dirDeg: (i * 135 + uniform(rng, -15, 15) + 360) % 360, radiusDeg: 0.55, delayMs: uniform(rng, 200, 500) });
        break;
      }
      case 'switch': {
        const mirror = i % 2 === 1 ? -1 : 1;
        out.push({ drill, points: switchPoints(rng).map((p) => ({ yaw: p.yaw * mirror, pitch: p.pitch })), radiusDeg: 1.3 });
        break;
      }
      case 'timing': {
        const speed = [12, 24][i % 2];
        const exposure = [500, 800][Math.floor(i / 2) % 2];
        const side = (Math.floor(i / 4) % 2 === 0 ? 1 : -1) as 1 | -1;
        const pitchSign = i % 3 === 0 ? -1 : 1;
        out.push({ drill, speedDegS: speed, exposureMs: exposure, side, pitchDeg: pitchSign * uniform(rng, 1.5, 3.5), startDeg: (speed * exposure) / 2000 + uniform(rng, -2, 2), radiusDeg: 1.0, delayMs: uniform(rng, 250, 650) });
        break;
      }
      case 'smooth':
        out.push({ drill, pathSeed: seedInt(rng), speedDegS: [25, 35, 45][i % 3], durationMs: TRACK_MS, mirror: false, radiusDeg: 1.3 });
        break;
      case 'reactive':
        out.push({ drill, pathSeed: seedInt(rng), speedDegS: [25, 32, 40][i % 3], durationMs: TRACK_MS, mirror: false, radiusDeg: 1.4 });
        break;
      case 'strafe':
        out.push({ drill, pathSeed: seedInt(rng), durationMs: TRACK_MS, mirror: false, radiusDeg: 1.5, switchMs: 1250 });
        break;
      case 'turn': {
        const off = [100, 125, 150][i % 3];
        const side = Math.floor(i / 3) % 2 === 0 ? 1 : -1;
        out.push({ drill, yawOffsetDeg: side * off, pitchDeg: uniform(rng, -4, 8), radiusDeg: 1.5 });
        break;
      }
    }
  }
  return out;
}

function switchPoints(rng: Rng): { yaw: number; pitch: number }[] {
  for (;;) {
    const pts = [{ yaw: uniform(rng, -4, 4), pitch: uniform(rng, -3, 3) }];
    let ok = true;
    for (let k = 1; k < 5 && ok; k++) {
      let placed = false;
      for (let tries = 0; tries < 40 && !placed; tries++) {
        const a = uniform(rng, 0, 2 * Math.PI), d = uniform(rng, 10, 25);
        const p = { yaw: pts[k - 1].yaw + d * Math.cos(a), pitch: pts[k - 1].pitch + d * Math.sin(a) * 0.6 };
        if (Math.abs(p.yaw) > 35 || Math.abs(p.pitch) > 12) continue;
        if (pts.some((q) => Math.hypot(q.yaw - p.yaw, q.pitch - p.pitch) < 6)) continue;
        pts.push(p); placed = true;
      }
      ok = placed;
    }
    if (ok) return pts;
  }
}

/**
 * The attempts for one candidate in one round: same adjustment and scored specs as
 * every other candidate in that round, shuffled. Path mirrors alternate by item,
 * candidate and round so each candidate sees both sides equally over a round pair.
 */
export function assignAttempts(rng: Rng, adjust: TrialSpec[], scored: TrialSpec[], candIdx: number, round: number): AttemptSpec[] {
  const mirror = (s: TrialSpec, i: number): TrialSpec =>
    'mirror' in s ? { ...s, mirror: (i + candIdx + round) % 2 === 1 } : s;
  const adj = adjust.map((s, i) => mirror(s, i));
  const sc = shuffle(rng, scored.map((s, i) => mirror(s, i)));
  return [...adj.map((spec) => ({ spec, scored: false })), ...sc.map((spec) => ({ spec, scored: true }))];
}

/** Difficulty fingerprint of a spec, ignoring the mirror flag (used by balance tests). */
export function difficultyKey(s: TrialSpec): string {
  const { mirror: _m, ...rest } = s as TrialSpec & { mirror?: boolean };
  return JSON.stringify(rest);
}
