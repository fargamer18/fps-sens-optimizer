// The hidden experiment. It decides which sensitivity each block uses, in what order,
// and what to test next from the results so far. It knows nothing about rendering or
// input: it hands out BlockPlans and takes back attempt results. Everything random
// comes from the session seed, so a saved session is replayed exactly by feeding its
// recorded results back in order (Experiment.replay).
//
// Candidates are multiples ("ratios") of the player's own sensitivity; ratio 1 is the
// baseline and is in every comparison. Effects are log ratios of block metrics against
// the baseline block of the same drill in the same round.

import { rngFor, shuffle } from '../core/rng';
import { assignAttempts, DEFAULT_COUNTS, generateSpecs, type DrillCounts } from '../drills/specs';
import { DRILL_ORDER, type AttemptResult, type AttemptSpec, type DrillId } from '../drills/types';
import { roundSens, VALORANT, type GameProfile } from '../profile/valorant';
import { blockMetric } from '../scoring/metrics';
import { tQuantile, weightedStat, type WStat } from '../scoring/stats';

export type Phase = 'search' | 'refine' | 'compromise' | 'validation';

export interface ExperimentConfig {
  profile: GameProfile;
  counts: Record<DrillId, DrillCounts>;
  /** Starting spacing between candidates, as a log ratio (ln 1.25: 0.32 / 0.40 / 0.50). */
  initialStep: number;
  /** Stop narrowing below this spacing (differences smaller than this are not worth finding). */
  minStep: number;
  maxSearchComparisons: number;
  /** Extra round pairs allowed when a comparison is too noisy to call. */
  maxRepeats: number;
  /** A winner must lead each rival by this many standard errors to steer the search. */
  zClear: number;
  refineRounds: number;
  compromiseMinSpread: number;
  compromiseMinDistinct: number;
  validationRounds: number;
  /** Smallest improvement worth recommending (log ratio). */
  minImprovement: number;
  ciLevel: number;
  mode: 'full' | 'rematch';
  rematchRatio?: number;
  practice: boolean;
}

export const DEFAULT_CONFIG: ExperimentConfig = {
  profile: VALORANT,
  counts: DEFAULT_COUNTS,
  initialStep: Math.log(1.25),
  minStep: Math.log(1.045),
  maxSearchComparisons: 5,
  maxRepeats: 1,
  zClear: 1.0,
  refineRounds: 2,
  compromiseMinSpread: Math.log(1.2),
  compromiseMinDistinct: Math.log(1.03),
  validationRounds: 3,
  minImprovement: Math.log(1.03),
  ciLevel: 0.95,
  mode: 'full',
  practice: true,
};

export interface BlockPlan {
  id: string;
  seq: number;
  phase: Phase | 'practice';
  comparison: number;
  round: number;
  drill: DrillId;
  ratio: number;
  sens: number;
  attempts: AttemptSpec[];
}

export interface BlockRecord {
  planId: string;
  phase: BlockPlan['phase'];
  comparison: number;
  round: number;
  drill: DrillId;
  ratio: number;
  sens: number;
  attempts: AttemptResult[];
  metric: number | null;
  completedAt: number;
}

interface Comparison {
  k: number;
  phase: Phase;
  ratios: number[]; // sorted, includes 1
  drills: DrillId[];
  rounds: number;
  repeats: number;
  decision?: string;
}

export interface Unit { phase: Phase; k: number; round: number; drill: DrillId; ratio: number; e: number }

export interface ComparisonSummary {
  k: number; phase: Phase; sens: number[]; drills: DrillId[]; rounds: number;
  scores: { sens: number; pct: number }[]; winnerSens: number; decision: string;
}

export type Category = 'beat' | 'similar' | 'insufficient';

export interface ValidationResult {
  candidateSens: number;
  candidateRatio: number;
  n: number;
  meanPct: number; ciLowPct: number; ciHighPct: number;
  roundPct: number[];
  perDrill: { drill: DrillId; meanPct: number; n: number; contributionPct: number }[];
  category: Category;
  reason: string;
}

export interface Report {
  baselineSens: number;
  mode: ExperimentConfig['mode'];
  searchStatus: 'converged' | 'budget' | 'inconclusive' | 'n/a';
  comparisons: ComparisonSummary[];
  tested: { sens: number; ratio: number; blocks: number }[];
  /** Per-drill mean effect vs baseline, from refine + compromise (all eight drills). */
  perDrill: { sens: number; drill: DrillId; meanPct: number; sePct: number; n: number }[];
  frozen: { sens: number; ratio: number } | null;
  validation: ValidationResult | null;
  category: Category;
  recommendation: { sens: number; ratio: number } | null;
  minImprovementPct: number;
}

const key = (r: number) => r.toFixed(6);
const pctOf = (l: number) => (Math.exp(l) - 1) * 100;

export class Experiment {
  readonly records: BlockRecord[] = [];
  private queue: BlockPlan[] = [];
  private comparisons: Comparison[] = [];
  private seq = 0;
  private practiced = new Set<DrillId>();
  private step: number;
  private phase: Phase | 'done' = 'search';
  private searchStatus: Report['searchStatus'] = 'n/a';
  private frozen: number | null = null;
  private validation: ValidationResult | null = null;

  readonly baselineSens: number;

  constructor(readonly cfg: ExperimentConfig, readonly seed: number, baselineSens: number) {
    // The game only accepts a few decimals; the baseline is always exactly ratio 1.
    this.baselineSens = roundSens(cfg.profile, baselineSens);
    this.step = cfg.initialStep;
    if (cfg.mode === 'rematch') {
      if (!cfg.rematchRatio) throw new Error('rematch needs rematchRatio');
      this.frozen = cfg.rematchRatio;
      this.startComparison('validation', [1, cfg.rematchRatio], DRILL_ORDER, cfg.validationRounds);
    } else {
      const s = this.step;
      this.startComparison('search', [Math.exp(-s), 1, Math.exp(s)], cfg.profile.searchDrills, 2);
    }
  }

  static replay(cfg: ExperimentConfig, seed: number, sens: number, recs: BlockRecord[]): Experiment {
    const x = new Experiment(cfg, seed, sens);
    for (const r of recs) {
      const p = x.current();
      if (!p || p.id !== r.planId) throw new Error(`Replay mismatch at ${r.planId} (expected ${p?.id})`);
      x.record(p.id, r.attempts, r.completedAt);
    }
    return x;
  }

  get done(): boolean { return this.phase === 'done'; }
  get currentPhase() { return this.phase; }

  current(): BlockPlan | null { return this.queue[0] ?? null; }

  /** Sensitivity for a ratio, rounded to what the game accepts. */
  sensFor(ratio: number): number { return roundSens(this.cfg.profile, this.baselineSens * ratio); }
  /** The ratio actually applied after rounding (so the gain matches a real game setting). */
  ratioFor(ratio: number): number { return this.sensFor(ratio) / this.baselineSens; }

  record(planId: string, attempts: AttemptResult[], completedAt = Date.now()): void {
    const p = this.queue[0];
    if (!p || p.id !== planId) throw new Error(`Unexpected block ${planId}`);
    this.queue.shift();
    const metric = p.phase === 'practice' ? null : blockMetric(p.drill, attempts);
    this.records.push({ planId, phase: p.phase, comparison: p.comparison, round: p.round, drill: p.drill, ratio: p.ratio, sens: p.sens, attempts, metric, completedAt });
    if (this.queue.length === 0) this.advance();
  }

  progress(): { phase: string; doneInStage: number; totalInStage: number; blocksDone: number } {
    const cmp = this.comparisons[this.comparisons.length - 1];
    const doneInStage = this.records.filter((r) => r.comparison === cmp?.k && r.phase !== 'practice').length;
    return { phase: this.phase, doneInStage, totalInStage: doneInStage + this.queue.filter((q) => q.phase !== 'practice').length, blocksDone: this.records.length };
  }

  // ---------------------------------------------------------------- planning

  private startComparison(phase: Phase, ratios: number[], drills: DrillId[], rounds: number): void {
    const uniq = new Map<string, number>();
    for (const r of ratios) { const rr = this.ratioFor(r); uniq.set(key(rr), rr); }
    uniq.set(key(1), 1);
    const c: Comparison = { k: this.comparisons.length, phase, ratios: [...uniq.values()].sort((a, b) => a - b), drills, rounds: 0, repeats: 0 };
    this.comparisons.push(c);
    this.phase = phase;
    this.addRounds(c, rounds);
  }

  /** Queue round pairs. Round 2p uses a shuffled order; round 2p+1 reverses it, so
   *  every candidate's average position (warm-up / fatigue) is the same. Each drill
   *  rotates the order so a candidate is not always first. */
  private addRounds(c: Comparison, rounds: number): void {
    const first = c.rounds;
    for (let r = first; r < first + rounds; r++) {
      const pair = Math.floor(r / 2);
      const base = shuffle(rngFor(this.seed, 'order', c.k, pair), c.ratios);
      c.drills.forEach((drill, j) => {
        let order: number[];
        if (c.phase === 'validation') {
          // Two candidates: alternate AB / BA by drill and round.
          order = (j + r) % 2 === 0 ? base : base.slice().reverse();
        } else {
          const rot = base.map((_, i) => base[(i + j) % base.length]);
          order = r % 2 === 0 ? rot : rot.slice().reverse();
        }
        const counts = this.cfg.counts[drill];
        const specRng = rngFor(this.seed, 'specs', c.phase, c.k, r, drill);
        const adjust = generateSpecs(specRng, drill, counts.adjust);
        const scored = generateSpecs(specRng, drill, counts.scored);
        if (this.cfg.practice && !this.practiced.has(drill)) this.addPractice(drill);
        order.forEach((ratio, pos) => {
          const candIdx = c.ratios.indexOf(ratio);
          const attempts = assignAttempts(rngFor(this.seed, 'assign', c.k, r, drill, candIdx), adjust, scored, candIdx, r);
          this.queue.push({ id: `${c.phase}-${c.k}-${r}-${drill}-${pos}`, seq: this.seq++, phase: c.phase, comparison: c.k, round: r, drill, ratio, sens: this.sensFor(ratio), attempts });
        });
      });
    }
    c.rounds += rounds;
  }

  private addPractice(drill: DrillId): void {
    this.practiced.add(drill);
    const n = this.cfg.counts[drill].practice;
    const specs = generateSpecs(rngFor(this.seed, 'practice', drill), drill, n);
    this.queue.push({ id: `practice-${drill}`, seq: this.seq++, phase: 'practice', comparison: -1, round: -1, drill, ratio: 1, sens: this.baselineSens, attempts: specs.map((spec) => ({ spec, scored: false })) });
  }

  // ---------------------------------------------------------------- analysis

  units(filter: (u: Unit) => boolean = () => true): Unit[] {
    const out: Unit[] = [];
    const groups = new Map<string, BlockRecord[]>();
    for (const r of this.records) {
      if (r.phase === 'practice' || r.metric === null) continue;
      const g = `${r.comparison}|${r.round}|${r.drill}`;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(r);
    }
    for (const g of groups.values()) {
      const base = g.find((r) => r.ratio === 1);
      if (!base) continue;
      for (const r of g) {
        const u: Unit = { phase: r.phase as Phase, k: r.comparison, round: r.round, drill: r.drill, ratio: r.ratio, e: Math.log(r.metric! / base.metric!) };
        if (filter(u)) out.push(u);
      }
    }
    return out;
  }

  private w(d: DrillId): number { return this.cfg.profile.drillWeights[d]; }

  /** Weighted mean effect of a ratio over units. */
  private score(units: Unit[], ratio: number): WStat {
    const us = units.filter((u) => u.ratio === ratio);
    return weightedStat(us.map((u) => u.e), us.map((u) => this.w(u.drill)));
  }

  /** Paired difference a - b over units where both were measured. */
  private pairDiff(units: Unit[], a: number, b: number): WStat {
    const m = new Map<string, Unit>();
    for (const u of units) if (u.ratio === b) m.set(`${u.k}|${u.round}|${u.drill}`, u);
    const xs: number[] = [], ws: number[] = [];
    for (const u of units) {
      if (u.ratio !== a) continue;
      const v = m.get(`${u.k}|${u.round}|${u.drill}`);
      if (v) { xs.push(u.e - v.e); ws.push(this.w(u.drill)); }
    }
    return weightedStat(xs, ws);
  }

  private summarize(c: Comparison, winner: number, decision: string): void {
    c.decision = decision;
    this.summaries.push({
      k: c.k, phase: c.phase, sens: c.ratios.map((r) => this.sensFor(r)), drills: c.drills, rounds: c.rounds,
      scores: c.ratios.map((r) => ({ sens: this.sensFor(r), pct: r === 1 ? 0 : pctOf(this.score(this.units((u) => u.k === c.k), r).mean) })),
      winnerSens: this.sensFor(winner), decision,
    });
  }
  private summaries: ComparisonSummary[] = [];

  private advance(): void {
    const c = this.comparisons[this.comparisons.length - 1];
    if (c.phase === 'search') return this.afterSearch(c);
    if (c.phase === 'refine' || c.phase === 'compromise') return this.afterRefine(c);
    if (c.phase === 'validation') return this.afterValidation(c);
  }

  private afterSearch(c: Comparison): void {
    const us = this.units((u) => u.k === c.k);
    const scores = c.ratios.map((r) => ({ r, s: r === 1 ? 0 : this.score(us, r).mean }));
    const w = scores.reduce((a, b) => (b.s > a.s ? b : a)).r;
    const clear = c.ratios.filter((r) => r !== w).every((r) => {
      const d = this.pairDiff(us, w, r);
      return d.mean > 0 && (d.se === 0 || d.mean >= this.cfg.zClear * d.se);
    });
    const searchCount = this.comparisons.filter((x) => x.phase === 'search').length;

    if (!clear) {
      if (c.repeats < this.cfg.maxRepeats) {
        c.repeats++;
        this.addRounds(c, 2);
        return;
      }
      this.searchStatus = 'inconclusive';
      this.summarize(c, w, 'too noisy to call after a repeat: search stopped');
      return this.startRefine();
    }

    const lw = Math.log(w);
    const lr = c.ratios.map(Math.log);
    const [lo, hi] = this.cfg.profile.ratioBounds.map(Math.log);
    const isMin = lw === Math.min(...lr), isMax = lw === Math.max(...lr);
    let next: number[];
    let decision: string;
    if (!isMin && !isMax) {
      this.step /= 2;
      next = [lw - this.step, lw, lw + this.step];
      decision = 'interior winner: narrow';
    } else {
      const dir = isMax ? 1 : -1;
      const beyond = lw + dir * this.step;
      if (beyond <= hi + 1e-9 && beyond >= lo - 1e-9) {
        next = [lw - this.step, lw, lw + this.step];
        decision = `edge winner: expand ${dir > 0 ? 'up' : 'down'}`;
      } else {
        this.step /= 2;
        next = [lw - dir * this.step, lw];
        decision = 'edge winner at bound: narrow inward';
      }
    }
    next = next.map((x) => Math.min(hi, Math.max(lo, x)));

    if (this.step < this.cfg.minStep) {
      this.searchStatus = 'converged';
      this.summarize(c, w, decision + ' → spacing below minimum: converged');
      return this.startRefine();
    }
    if (searchCount >= this.cfg.maxSearchComparisons) {
      this.searchStatus = 'budget';
      this.summarize(c, w, decision + ' → search budget used');
      return this.startRefine();
    }
    this.summarize(c, w, decision);
    const nextR = next.map(Math.exp);
    // If rounding to the game's 3 decimals collapses the new points onto tested ones,
    // nothing new can be learned at this spacing.
    const fresh = nextR.map((r) => this.ratioFor(r)).filter((r) => !c.ratios.some((x) => Math.abs(x - r) < 1e-9));
    if (fresh.length === 0) {
      this.searchStatus = 'converged';
      return this.startRefine();
    }
    this.startComparison('search', nextR, this.cfg.profile.searchDrills, 2);
  }

  /** All ratios tested in a phase set, with pooled scores. */
  private pooled(phases: Phase[]): { r: number; s: number }[] {
    const us = this.units((u) => phases.includes(u.phase));
    const rs = [...new Set(us.map((u) => u.ratio))];
    return rs.map((r) => ({ r, s: r === 1 ? 0 : this.score(us, r).mean }));
  }

  private startRefine(): void {
    const fin = this.pooled(['search']).filter((x) => x.r !== 1).sort((a, b) => b.s - a.s).slice(0, 2).map((x) => x.r);
    this.startComparison('refine', [1, ...fin], DRILL_ORDER, this.cfg.refineRounds);
  }

  private perDrillWinners(us: Unit[], ratios: number[]): Map<DrillId, number> {
    const out = new Map<DrillId, number>();
    for (const d of DRILL_ORDER) {
      let best = 1, bs = 0;
      for (const r of ratios) {
        if (r === 1) continue;
        const s = this.score(us.filter((u) => u.drill === d), r).mean;
        if (s > bs) { bs = s; best = r; }
      }
      out.set(d, best);
    }
    return out;
  }

  private afterRefine(c: Comparison): void {
    const us = this.units((u) => u.phase === 'refine' || u.phase === 'compromise');
    const all = this.pooled(['refine', 'compromise']);
    const best = all.reduce((a, b) => (b.s > a.s ? b : a)).r;

    if (c.phase === 'refine') {
      const winners = this.perDrillWinners(us, c.ratios);
      const share = DRILL_ORDER.filter((d) => winners.get(d) === best).reduce((s, d) => s + this.w(d), 0);
      const lw = DRILL_ORDER.map((d) => Math.log(winners.get(d)!));
      const spread = Math.max(...lw) - Math.min(...lw);
      if (share < 0.5 && spread >= this.cfg.compromiseMinSpread) {
        const mid = DRILL_ORDER.reduce((s, d) => s + this.w(d) * Math.log(winners.get(d)!), 0) / DRILL_ORDER.reduce((s, d) => s + this.w(d), 0);
        const cr = this.ratioFor(Math.exp(mid));
        const distinct = c.ratios.every((r) => Math.abs(Math.log(cr) - Math.log(r)) >= this.cfg.compromiseMinDistinct);
        if (distinct) {
          const other = best !== 1 ? best : all.filter((x) => x.r !== 1).sort((a, b) => b.s - a.s)[0].r;
          this.summarize(c, best, 'per-drill winners disagree: testing the compromise setting');
          this.startComparison('compromise', [1, cr, other], DRILL_ORDER, this.cfg.refineRounds);
          return;
        }
      }
    }
    this.summarize(c, best, best === 1 ? 'baseline best overall' : 'overall candidate frozen');
    this.frozen = best;
    if (best === 1) { this.phase = 'done'; return; }
    this.startComparison('validation', [1, best], DRILL_ORDER, this.cfg.validationRounds);
  }

  private afterValidation(c: Comparison): void {
    this.validation = decideValidation(this.units((u) => u.k === c.k), this.frozen!, this.sensFor(this.frozen!), this.cfg);
    this.summarize(c, this.frozen!, `validation: ${this.validation.category}`);
    this.phase = 'done';
  }

  // ---------------------------------------------------------------- report

  report(): Report {
    const tested = new Map<string, { sens: number; ratio: number; blocks: number }>();
    for (const r of this.records) {
      if (r.phase === 'practice') continue;
      const k = key(r.ratio);
      const t = tested.get(k) ?? { sens: r.sens, ratio: r.ratio, blocks: 0 };
      t.blocks++; tested.set(k, t);
    }
    const rs = this.units((u) => u.phase === 'refine' || u.phase === 'compromise');
    const perDrill: Report['perDrill'] = [];
    for (const r of [...new Set(rs.map((u) => u.ratio))].sort((a, b) => a - b)) {
      if (r === 1) continue;
      for (const d of DRILL_ORDER) {
        const xs = rs.filter((u) => u.ratio === r && u.drill === d).map((u) => u.e);
        const st = weightedStat(xs, xs.map(() => 1));
        perDrill.push({ sens: this.sensFor(r), drill: d, meanPct: pctOf(st.mean), sePct: Number.isFinite(st.se) ? st.se * 100 : NaN, n: st.n });
      }
    }
    let category: Category;
    if (this.validation) category = this.validation.category;
    else if (this.done && this.frozen === 1) category = 'similar';
    else category = 'insufficient';
    const rec = this.validation?.category === 'beat' ? { sens: this.validation.candidateSens, ratio: this.validation.candidateRatio } : null;
    return {
      baselineSens: this.baselineSens, mode: this.cfg.mode, searchStatus: this.searchStatus,
      comparisons: this.summaries, tested: [...tested.values()].sort((a, b) => a.ratio - b.ratio),
      perDrill, frozen: this.frozen === null ? null : { sens: this.sensFor(this.frozen), ratio: this.frozen },
      validation: this.validation, category, recommendation: rec, minImprovementPct: pctOf(this.cfg.minImprovement),
    };
  }

  validationUnits(): Unit[] { return this.units((u) => u.phase === 'validation'); }
}

/**
 * Paired, block-level validation: each unit is one drill in one round, candidate block
 * against the baseline block played next to it. A tracking run counts once however
 * many frames it had.
 *  - beat: the CI's lower end is above zero, the estimate is at least the minimum
 *    worthwhile improvement, and most rounds favour the candidate.
 *  - similar: the CI's upper end is below the minimum worthwhile improvement, so a
 *    worthwhile gain is implausible: keeping the current setting is reasonable.
 *  - insufficient: anything else.
 */
export function decideValidation(units: Unit[], ratio: number, sens: number, cfg: ExperimentConfig): ValidationResult {
  const us = units.filter((u) => u.ratio === ratio);
  const w = (d: DrillId) => cfg.profile.drillWeights[d];
  const st = weightedStat(us.map((u) => u.e), us.map((u) => w(u.drill)));
  const t = st.n >= 2 ? tQuantile(1 - (1 - cfg.ciLevel) / 2, st.df) : Infinity;
  const lo = st.mean - t * st.se, hi = st.mean + t * st.se;
  const rounds = [...new Set(us.map((u) => `${u.k}|${u.round}`))];
  const roundE = rounds.map((rk) => {
    const x = us.filter((u) => `${u.k}|${u.round}` === rk);
    return x.reduce((s, u) => s + w(u.drill) * u.e, 0) / x.reduce((s, u) => s + w(u.drill), 0);
  });
  const positive = roundE.filter((e) => e > 0).length;
  const W = us.reduce((s, u) => s + w(u.drill), 0);
  const perDrill = DRILL_ORDER.map((d) => {
    const x = us.filter((u) => u.drill === d);
    const m = x.length ? x.reduce((s, u) => s + u.e, 0) / x.length : 0;
    return { drill: d, meanPct: pctOf(m), n: x.length, contributionPct: W > 0 ? (x.reduce((s, u) => s + w(d) * u.e, 0) / W) * 100 : 0 };
  }).filter((p) => p.n > 0);

  let category: Category, reason: string;
  const mi = cfg.minImprovement;
  if (st.n >= 2 && lo > 0 && st.mean >= mi && positive > roundE.length / 2) {
    category = 'beat';
    reason = `Better in ${positive} of ${roundE.length} rounds; ${Math.round(cfg.ciLevel * 100)}% interval is above zero.`;
  } else if (st.n >= 2 && hi < mi) {
    category = 'similar';
    reason = hi < 0 ? 'The tested setting did worse than your current one.' : `Any real gain is likely under ${pctOf(mi).toFixed(0)}%, too small to be worth changing.`;
  } else {
    category = 'insufficient';
    reason = st.n < 2 ? 'Too few paired blocks.' : 'The results are too spread out to rule a worthwhile gain in or out.';
  }
  return { candidateSens: sens, candidateRatio: ratio, n: st.n, meanPct: pctOf(st.mean), ciLowPct: pctOf(lo), ciHighPct: pctOf(hi), roundPct: roundE.map(pctOf), perDrill, category, reason };
}
