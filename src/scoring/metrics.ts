// One number per block, higher = better, from scored attempts only.
// Drills have different units; the search compares them as log ratios against the
// baseline block of the same round (see effects in search/experiment.ts), which is
// unit-free: +0.05 means about 5% better than the player's own setting.

import type { AttemptResult, DrillId } from '../drills/types';

const geomean = (xs: number[]) => Math.exp(xs.reduce((s, x) => s + Math.log(Math.max(x, 1)), 0) / xs.length);
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

export const WRONG_CLICK_PENALTY_S = 0.2;
/** Floor added to fractions so a block with zero time on target still has a finite log. */
export const FRACTION_FLOOR = 0.02;

export const METRIC_LABEL: Record<DrillId, string> = {
  flick: 'successful hits per second (1 / geometric-mean time A→B, timeouts = 4 s)',
  micro: '1 / geometric-mean acquisition time (timeouts = 2.5 s)',
  switch: 'correctly ordered hits per second (wrong-target clicks add 0.2 s)',
  timing: 'hit rate, (hits + 0.5) / (shots + 1)',
  smooth: 'fraction of elapsed time on target',
  reactive: 'fraction of elapsed time on target in the 0.6 s after each direction change',
  strafe: 'fraction of elapsed time on target while holding the cued strafe key',
  turn: '1 / geometric-mean time from cue to hit (timeouts = 5 s)',
};

export function scoredOnly(attempts: AttemptResult[]): AttemptResult[] {
  return attempts.filter((a) => a.scored);
}

export function blockMetric(drill: DrillId, attempts: AttemptResult[]): number {
  const s = scoredOnly(attempts);
  if (s.length === 0) throw new Error(`No scored attempts in ${drill} block`);
  switch (drill) {
    case 'flick': case 'micro': case 'turn':
      return 1000 / geomean(s.map((a) => a.timeMs ?? 0));
    case 'switch': {
      const hits = sum(s.map((a) => a.correctHits ?? 0));
      const secs = sum(s.map((a) => (a.timeMs ?? 0) / 1000 + WRONG_CLICK_PENALTY_S * (a.wrongClicks ?? 0)));
      return Math.max(hits, 0.25) / Math.max(secs, 0.1);
    }
    case 'timing': {
      const hits = s.filter((a) => a.outcome === 'hit').length;
      return (hits + 0.5) / (s.length + 1);
    }
    case 'smooth': case 'strafe':
      return sum(s.map((a) => a.onTargetMs ?? 0)) / Math.max(1, sum(s.map((a) => a.scoredMs ?? 0))) + FRACTION_FLOOR;
    case 'reactive':
      return sum(s.map((a) => a.postChangeOnMs ?? 0)) / Math.max(1, sum(s.map((a) => a.postChangeMs ?? 0))) + FRACTION_FLOOR;
  }
}

/** Secondary numbers shown on the results screen. */
export function blockExtras(attempts: AttemptResult[]) {
  const s = scoredOnly(attempts);
  const reacq = s.flatMap((a) => a.reacquireMs ?? []);
  return {
    misses: sum(s.map((a) => a.misses)),
    timeouts: s.filter((a) => a.outcome === 'timeout').length,
    wrongClicks: sum(s.map((a) => a.wrongClicks ?? 0)),
    overshootDeg: s.some((a) => a.overshootDeg !== undefined) ? sum(s.map((a) => a.overshootDeg ?? 0)) / s.length : undefined,
    reacquireMs: reacq.length ? sum(reacq) / reacq.length : undefined,
  };
}
