// Statistical simulated players for testing the experiment logic without a person.
// A player's true performance at a ratio r is exp(curve(ln r) + learning(t) + noise).
// Attempt results are drawn per drill with realistic noise shapes (log-normal times,
// Bernoulli hits, noisy tracking fractions), then scored by the real scoring code.

import { mulberry32, normal, type Rng } from '../core/rng';
import { Experiment, type BlockPlan, type ExperimentConfig, type Report } from '../search/experiment';
import type { AttemptResult, DrillId } from '../drills/types';

export interface SimPlayerModel {
  name: string;
  /** True log-performance gain at log ratio x for a drill (0 = same as baseline). */
  curve: (x: number, drill: DrillId) => number;
  /** Log-performance learning offset after `blocks` completed blocks. */
  learning: (blocks: number) => number;
  /** Per-attempt noise (log SD for times and fractions). */
  attemptSd: number;
  /** Block-to-block wobble shared by a whole block (focus, warm hands...). */
  blockSd: number;
}

export const flatPlayer = (attemptSd = 0.3, blockSd = 0.05): SimPlayerModel => ({
  name: 'flat', curve: () => 0, learning: () => 0, attemptSd, blockSd,
});

/** No sensitivity effect at all, but strong improvement over the session. */
export const practicePlayer = (attemptSd = 0.3, blockSd = 0.05): SimPlayerModel => ({
  name: 'practice-only', curve: () => 0, learning: (b) => 0.25 * (1 - Math.exp(-b / 60)), attemptSd, blockSd,
});

/** A real optimum at log ratio `peak`, losing `depth` log-performance per unit squared. */
export const peakedPlayer = (peak: number, depth = 2.0, attemptSd = 0.3, blockSd = 0.05): SimPlayerModel => ({
  name: `peak@${Math.exp(peak).toFixed(2)}`, curve: (x) => -depth * (x - peak) ** 2 + depth * peak ** 2,
  learning: (b) => 0.1 * (1 - Math.exp(-b / 60)), attemptSd, blockSd,
});

const BASE = {
  timeMs: { flick: 650, micro: 480, turn: 1300 } as Record<string, number>,
  switchHitS: 0.42, timingP: 0.55, smooth: 0.55, reactive: 0.35, strafe: 0.4,
};

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export function simulateBlock(model: SimPlayerModel, plan: BlockPlan, blocksDone: number, rng: Rng): AttemptResult[] {
  const x = Math.log(plan.ratio);
  const blockNoise = model.blockSd * normal(rng);
  const perf = model.curve(x, plan.drill) + model.learning(blocksDone) + blockNoise;
  const gain = 0.07 * plan.sens;
  return plan.attempts.map(({ spec, scored }, i) => {
    // Adjustment attempts are deliberately terrible so any leak into scores shows up.
    const adj = scored ? 0 : -1.5;
    const p = perf + adj;
    const common = { drill: spec.drill, scored, spec, startedAt: i * 1000, endedAt: i * 1000 + 900, gainMin: gain, gainMax: gain, misses: 0 } as const;
    const lnNoise = model.attemptSd * normal(rng);
    switch (spec.drill) {
      case 'flick': case 'micro': case 'turn': {
        const t = BASE.timeMs[spec.drill] * Math.exp(-p + lnNoise);
        const limit = spec.drill === 'flick' ? 3000 : spec.drill === 'micro' ? 2000 : 4000;
        const pen = spec.drill === 'flick' ? 4000 : spec.drill === 'micro' ? 2500 : 5000;
        return t > limit ? { ...common, outcome: 'timeout', timeMs: pen } : { ...common, outcome: 'hit', timeMs: t, misses: rng() < 0.2 ? 1 : 0 };
      }
      case 'switch': {
        const t = (4 / BASE.switchHitS) * 1000 * Math.exp(-p + lnNoise) / 4;
        return { ...common, outcome: 'complete', timeMs: Math.min(6000, t), correctHits: 4, wrongClicks: rng() < 0.1 ? 1 : 0 };
      }
      case 'timing': {
        const pr = clamp01(BASE.timingP * Math.exp(p));
        const hit = rng() < pr;
        return { ...common, outcome: hit ? 'hit' : 'miss', correctHits: hit ? 1 : 0, misses: hit ? 0 : 1 };
      }
      case 'smooth': case 'strafe': {
        const f = clamp01(BASE[spec.drill] * Math.exp(p + lnNoise * 0.5));
        return { ...common, outcome: 'complete', onTargetMs: f * 5000, scoredMs: 5000 };
      }
      case 'reactive': {
        const f = clamp01(BASE.reactive * Math.exp(p + lnNoise * 0.5));
        return { ...common, outcome: 'complete', onTargetMs: f * 5000, scoredMs: 5000, postChangeOnMs: f * 3000, postChangeMs: 3000, reacquireMs: [200] };
      }
    }
  });
}

export interface SimSession { report: Report; blocks: number; exp: Experiment }

export function runSimSession(cfg: ExperimentConfig, model: SimPlayerModel, seed: number, baselineSens = 0.4): SimSession {
  const exp = new Experiment(cfg, seed, baselineSens);
  const rng = mulberry32(seed ^ 0x5bd1e995);
  let n = 0;
  for (let p = exp.current(); p; p = exp.current()) {
    exp.record(p.id, simulateBlock(model, p, n++, rng), n);
    if (n > 5000) throw new Error('runaway session');
  }
  return { report: exp.report(), blocks: n, exp };
}
