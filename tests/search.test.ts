import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../src/core/rng';
import { difficultyKey, isPathDrill } from '../src/drills/specs';
import { DEFAULT_CONFIG, Experiment, type BlockPlan, type ExperimentConfig } from '../src/search/experiment';
import { flatPlayer, peakedPlayer, practicePlayer, runSimSession, simulateBlock, type SimPlayerModel } from '../src/sim/simPlayer';

function collectPlans(cfg: ExperimentConfig, model: SimPlayerModel, seed: number) {
  const exp = new Experiment(cfg, seed, 0.4);
  const rng = mulberry32(seed);
  const plans: BlockPlan[] = [];
  let n = 0;
  for (let p = exp.current(); p; p = exp.current()) { plans.push(p); exp.record(p.id, simulateBlock(model, p, n++, rng)); }
  return { exp, plans };
}

describe('balanced difficulty and exposure within comparison rounds', () => {
  const { plans } = collectPlans(DEFAULT_CONFIG, peakedPlayer(Math.log(1.2), 1), 123);
  const groups = new Map<string, BlockPlan[]>();
  for (const p of plans) if (p.phase !== 'practice') {
    const k = `${p.comparison}|${p.round}|${p.drill}`;
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }

  it('every candidate in a round gets the same multiset of target specs', () => {
    expect(groups.size).toBeGreaterThan(20);
    for (const g of groups.values()) {
      const keys = g.map((p) => ({
        adj: p.attempts.filter((a) => !a.scored).map((a) => difficultyKey(a.spec)).join(';'),
        sc: p.attempts.filter((a) => a.scored).map((a) => difficultyKey(a.spec)).sort().join(';'),
      }));
      for (const k of keys) { expect(k.sc).toBe(keys[0].sc); expect(k.adj).toBe(keys[0].adj); }
      const n = g[0].attempts.length;
      expect(g.every((p) => p.attempts.length === n)).toBe(true);
    }
  });

  it('every candidate appears once per drill per round, and positions balance over each round pair', () => {
    const pairs = new Map<string, Map<number, number>>();
    for (const g of groups.values()) {
      const ratios = g.map((p) => p.ratio);
      expect(new Set(ratios).size).toBe(ratios.length);
      const { comparison, round, drill } = g[0];
      if (g[0].phase === 'validation') continue; // checked below
      const k = `${comparison}|${Math.floor(round / 2)}|${drill}`;
      const m = pairs.get(k) ?? new Map<number, number>();
      g.sort((a, b) => a.seq - b.seq).forEach((p, pos) => m.set(p.ratio, (m.get(p.ratio) ?? 0) + pos));
      pairs.set(k, m);
    }
    for (const m of pairs.values()) {
      const sums = [...m.values()];
      expect(new Set(sums).size).toBe(1);
    }
  });

  it('path drills give each candidate both mirror sides equally over a round pair', () => {
    const count = new Map<string, number>();
    // Only complete round pairs can balance (validation's default 3 rounds leaves one unpaired).
    const roundsIn = new Map<number, Set<number>>();
    for (const p of plans) if (p.phase !== 'practice') roundsIn.set(p.comparison, (roundsIn.get(p.comparison) ?? new Set()).add(p.round));
    for (const g of groups.values()) for (const p of g) {
      if (!isPathDrill(p.drill)) continue;
      if (!roundsIn.get(p.comparison)!.has(p.round ^ 1)) continue;
      const k = `${p.comparison}|${Math.floor(p.round / 2)}|${p.drill}|${p.ratio}`;
      const m = p.attempts.filter((a) => a.scored && (a.spec as { mirror: boolean }).mirror).length;
      const all = p.attempts.filter((a) => a.scored).length;
      count.set(k, (count.get(k) ?? 0) + (m - (all - m)));
    }
    for (const v of count.values()) expect(v).toBe(0);
  });

  it('validation alternates which setting goes first', () => {
    const v = plans.filter((p) => p.phase === 'validation');
    if (!v.length) return;
    let candidateFirst = 0, total = 0;
    const byUnit = new Map<string, BlockPlan[]>();
    for (const p of v) byUnit.set(`${p.round}|${p.drill}`, [...(byUnit.get(`${p.round}|${p.drill}`) ?? []), p]);
    for (const g of byUnit.values()) { total++; if (g.sort((a, b) => a.seq - b.seq)[0].ratio !== 1) candidateFirst++; }
    expect(Math.abs(candidateFirst - total / 2)).toBeLessThanOrEqual(1);
  });
});

describe('adaptive search', () => {
  const quiet = (peak: number) => peakedPlayer(Math.log(peak), 2.5, 0.12, 0.01);

  it('narrows around an interior winner', () => {
    const s = runSimSession(DEFAULT_CONFIG, quiet(1.0), 5);
    const first = s.report.comparisons[0];
    expect(first.winnerSens).toBe(0.4);
    expect(first.decision).toMatch(/narrow/);
    const second = s.report.comparisons[1];
    const spread = (c: typeof first) => Math.log(Math.max(...c.sens) / Math.min(...c.sens));
    expect(spread(second)).toBeLessThan(spread(first));
  });

  it('expands past an initial boundary when the edge wins', () => {
    const s = runSimSession(DEFAULT_CONFIG, quiet(1.7), 8);
    expect(s.report.comparisons[0].decision).toMatch(/expand up/);
    expect(Math.max(...s.report.tested.map((t) => t.sens))).toBeGreaterThan(0.5);
    expect(s.report.frozen!.sens).toBeGreaterThan(0.55);
    expect(s.report.category).toBe('beat');
  });

  it('expands downward too', () => {
    const s = runSimSession(DEFAULT_CONFIG, quiet(0.6), 9);
    expect(s.report.comparisons[0].decision).toMatch(/expand down/);
    expect(Math.min(...s.report.tested.map((t) => t.sens))).toBeLessThan(0.32);
  });

  it('repeats a noisy comparison, then stops as inconclusive instead of narrowing on noise', () => {
    let inconclusive = 0, repeatedFirst = 0;
    for (let i = 0; i < 40; i++) {
      const s = runSimSession(DEFAULT_CONFIG, flatPlayer(0.5, 0.1), 300 + i);
      if (s.report.searchStatus === 'inconclusive') inconclusive++;
      if (s.report.comparisons[0].rounds > 2) repeatedFirst++;
    }
    expect(repeatedFirst).toBeGreaterThan(20);
    expect(inconclusive).toBeGreaterThan(25);
  });

  it('respects the search budget', () => {
    for (let i = 0; i < 60; i++) {
      const cfg = { ...DEFAULT_CONFIG, maxSearchComparisons: 3 };
      const s = runSimSession(cfg, peakedPlayer(Math.log(0.5 + i / 40), 1.5, 0.15, 0.02), 900 + i);
      expect(s.report.comparisons.filter((c) => c.phase === 'search').length).toBeLessThanOrEqual(3);
    }
  });

  it('never leaves the configured ratio bounds', () => {
    const s = runSimSession(DEFAULT_CONFIG, quiet(3.0), 12);
    const [lo, hi] = DEFAULT_CONFIG.profile.ratioBounds;
    for (const t of s.report.tested) { expect(t.ratio).toBeGreaterThanOrEqual(lo - 1e-9); expect(t.ratio).toBeLessThanOrEqual(hi + 1e-9); }
  });

  it('only ever recommends, freezes or validates a setting the player actually played', () => {
    const models = [flatPlayer(), practicePlayer(), peakedPlayer(Math.log(1.3), 1), peakedPlayer(Math.log(0.75), 1), peakedPlayer(Math.log(1.1), 0.5)];
    for (let i = 0; i < 100; i++) {
      const s = runSimSession(DEFAULT_CONFIG, models[i % models.length], 2000 + i);
      const played = new Set(s.exp.records.filter((r) => r.phase !== 'practice').map((r) => r.sens));
      const playedAll8 = new Set(s.exp.records.filter((r) => r.phase === 'refine' || r.phase === 'compromise').map((r) => r.sens));
      if (s.report.frozen) { expect(played.has(s.report.frozen.sens)).toBe(true); expect(playedAll8.has(s.report.frozen.sens)).toBe(true); }
      if (s.report.recommendation) {
        expect(played.has(s.report.recommendation.sens)).toBe(true);
        const v = s.exp.records.filter((r) => r.phase === 'validation' && r.sens === s.report.recommendation!.sens);
        expect(v.length).toBeGreaterThanOrEqual(8);
      }
    }
  });

  it('replays a saved session exactly from its seed and results', () => {
    const s = runSimSession(DEFAULT_CONFIG, peakedPlayer(Math.log(1.2), 1), 4242);
    const again = Experiment.replay(DEFAULT_CONFIG, 4242, 0.4, s.exp.records);
    expect(again.report()).toEqual(s.report);
  });

  it('a next-day rematch runs only the blind validation between candidate and baseline', () => {
    const cfg: ExperimentConfig = { ...DEFAULT_CONFIG, mode: 'rematch', rematchRatio: 1.25 };
    const s = runSimSession(cfg, peakedPlayer(Math.log(1.25), 1.5, 0.2, 0.02), 77);
    const phases = new Set(s.exp.records.map((r) => r.phase));
    expect([...phases].sort()).toEqual(['practice', 'validation']);
    expect(new Set(s.exp.records.filter((r) => r.phase === 'validation').map((r) => r.sens))).toEqual(new Set([0.4, 0.5]));
    expect(s.report.validation).not.toBeNull();
  });
});

describe('rematch pooling', () => {
  it('pools a rematch with the first session as independent rounds', async () => {
    const { decideValidation } = await import('../src/search/experiment');
    const a = runSimSession({ ...DEFAULT_CONFIG, mode: 'rematch', rematchRatio: 1.25 }, peakedPlayer(Math.log(1.25), 0.8, 0.3, 0.05), 501);
    const b = runSimSession({ ...DEFAULT_CONFIG, mode: 'rematch', rematchRatio: 1.25 }, peakedPlayer(Math.log(1.25), 0.8, 0.3, 0.05), 502);
    const ua = a.exp.validationUnits(), ub = b.exp.validationUnits().map((u) => ({ ...u, k: u.k + 1000 }));
    const pooled = decideValidation([...ua, ...ub], a.report.frozen!.ratio, a.report.frozen!.sens, DEFAULT_CONFIG);
    expect(pooled.n).toBe([...ua, ...ub].filter((u) => u.ratio !== 1).length);
    expect(pooled.n).toBe(48);
    expect(pooled.roundPct.length).toBe(6);
    // Twice the evidence should usually give a narrower interval (not always: day two can be noisier).
    let narrower = 0;
    for (let i = 0; i < 20; i++) {
      const m = peakedPlayer(Math.log(1.25), 0.8, 0.3, 0.05);
      const x = runSimSession({ ...DEFAULT_CONFIG, mode: 'rematch', rematchRatio: 1.25 }, m, 600 + 2 * i);
      const y = runSimSession({ ...DEFAULT_CONFIG, mode: 'rematch', rematchRatio: 1.25 }, m, 601 + 2 * i);
      const pu = decideValidation([...x.exp.validationUnits(), ...y.exp.validationUnits().map((u) => ({ ...u, k: u.k + 1000 }))], x.report.frozen!.ratio, x.report.frozen!.sens, DEFAULT_CONFIG);
      const w = (v: { ciLowPct: number; ciHighPct: number }) => Math.log(1 + v.ciHighPct / 100) - Math.log(1 + v.ciLowPct / 100);
      if (w(pu) < w(x.report.validation!)) narrower++;
    }
    expect(narrower).toBeGreaterThanOrEqual(16);
  });
});
