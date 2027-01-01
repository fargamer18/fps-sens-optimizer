import { describe, expect, it } from 'vitest';
import { AimState } from '../src/camera/aim';
import { sub, yawPitchFromDir } from '../src/core/math';
import { mulberry32, rngFor } from '../src/core/rng';
import { BlockRunner } from '../src/drills/block';
import { makeRunner, LEAD_IN_MS } from '../src/drills/runners';
import { DEFAULT_COUNTS, generateSpecs, assignAttempts, TRACK_MS } from '../src/drills/specs';
import { DRILL_ORDER, type AttemptResult, type DrillId, type KeyState } from '../src/drills/types';
import { blockMetric } from '../src/scoring/metrics';
import { DEFAULT_CONFIG, Experiment, type BlockPlan } from '../src/search/experiment';
import { playBlock } from '../src/sim/bot';

const BASE_GAIN = 0.07 * 0.4;

function planFor(drill: DrillId, ratio = 1, seed = 1): BlockPlan {
  const rng = rngFor(seed, drill);
  const c = DEFAULT_COUNTS[drill];
  const attempts = assignAttempts(rng, generateSpecs(rng, drill, c.adjust), generateSpecs(rng, drill, c.scored), 0, 0);
  return { id: `t-${drill}`, seq: 0, phase: 'search', comparison: 0, round: 0, drill, ratio, sens: 0.4 * ratio, attempts };
}

describe('all eight drills play to completion with a simulated hand', () => {
  for (const drill of DRILL_ORDER) {
    it(`${drill}: completes, one gain per attempt, sensible results at 60 and 240 fps`, () => {
      for (const fps of [60, 240]) {
        const aim = new AimState(BASE_GAIN);
        const keys: KeyState = { left: false, right: false };
        const plan = planFor(drill, 1.25);
        const block = new BlockRunner(plan, aim, BASE_GAIN * 1.25, keys);
        playBlock(block, aim, keys, 0, { pollHz: 1000, fps, gainPerMs: 0.15, rng: mulberry32(5) });
        expect(block.results.length).toBe(plan.attempts.length);
        for (const r of block.results) {
          expect(r.gainMin).toBe(r.gainMax);
          expect(r.gainMin).toBeCloseTo(BASE_GAIN * 1.25, 12);
        }
        const m = blockMetric(drill, block.results);
        expect(Number.isFinite(m) && m > 0).toBe(true);
        const sc = block.results.filter((r) => r.scored);
        if (['flick', 'micro', 'turn'].includes(drill)) expect(sc.every((r) => r.outcome === 'hit')).toBe(true);
        if (drill === 'switch') expect(sc.every((r) => r.correctHits === 4)).toBe(true);
        if (['smooth', 'reactive'].includes(drill)) for (const r of sc) expect(r.onTargetMs! / r.scoredMs!).toBeGreaterThan(0.5);
        if (drill === 'strafe') for (const r of sc) { expect(r.compliance).toBeGreaterThan(0.95); expect(r.leftMs).toBeCloseTo(r.rightMs!, -1); }
        if (drill === 'reactive') for (const r of sc) expect(r.reacquireMs!.length).toBeGreaterThan(2);
      }
    });
  }
});

describe('tracking is scored by elapsed time, not frames', () => {
  it('on target for the first half of a run scores one half at 30 fps and at 240 fps', () => {
    const fracs = [30, 240, 1000].map((fps) => {
      const aim = new AimState(BASE_GAIN);
      const spec = generateSpecs(rngFor(3, 's'), 'smooth', 1)[0];
      const r = makeRunner(spec, true, aim, { left: false, right: false });
      r.start(0);
      const dt = 1000 / fps;
      for (let t = 0; !r.done; t += dt) {
        const tgt = r.targets(t)[0];
        const rel = t - LEAD_IN_MS;
        if (tgt && rel < TRACK_MS / 2) { const a = yawPitchFromDir(sub(tgt.pos, aim.position)); aim.setAngles(a.yaw, a.pitch); }
        else aim.setAngles(aim.yaw + 0, 60); // look well away
        r.update(t);
      }
      const res = r.result();
      return res.onTargetMs! / res.scoredMs!;
    });
    for (const f of fracs) expect(f).toBeGreaterThan(0.49), expect(f).toBeLessThan(0.51);
    expect(Math.abs(fracs[0] - fracs[1])).toBeLessThan(0.01);
  });

  it('an uneven frame rate (stutter) does not weight fast-frame periods more', () => {
    // Frames are 4 ms while on target and 50 ms while off: frame counting would say ~92%.
    const aim = new AimState(BASE_GAIN);
    const spec = generateSpecs(rngFor(9, 's'), 'smooth', 1)[0];
    const r = makeRunner(spec, true, aim, { left: false, right: false });
    r.start(0);
    let t = 0;
    while (!r.done) {
      const rel = t - LEAD_IN_MS;
      const on = rel < TRACK_MS / 2;
      const tgt = r.targets(t)[0];
      if (tgt && on) { const a = yawPitchFromDir(sub(tgt.pos, aim.position)); aim.setAngles(a.yaw, a.pitch); } else aim.setAngles(aim.yaw, 60);
      r.update(t);
      t += on ? 4 : 50;
    }
    const res = r.result();
    expect(res.onTargetMs! / res.scoredMs!).toBeCloseTo(0.5, 1);
  });
});

describe('gain changes only between attempts', () => {
  it('across a full comparison of real blocks, every gain change happened with the camera unlocked', () => {
    const cfg = { ...DEFAULT_CONFIG, maxSearchComparisons: 1, maxRepeats: 0 };
    const exp = new Experiment(cfg, 77, 0.4);
    const aim = new AimState(BASE_GAIN);
    const keys: KeyState = { left: false, right: false };
    let t = 0, blocks = 0;
    const attemptsByRatio = new Map<number, AttemptResult[]>();
    while (exp.current() && exp.currentPhase === 'search') {
      const p = exp.current()!;
      const gain = BASE_GAIN * (p.sens / exp.baselineSens);
      const b = new BlockRunner(p, aim, gain, keys);
      t = playBlock(b, aim, keys, t, { pollHz: 1000, fps: 144, gainPerMs: 0.02, rng: mulberry32(blocks) });
      // Gain per attempt equals the plan's ratio exactly, and never varied inside one.
      for (const r of b.results) {
        expect(r.gainMin).toBe(r.gainMax);
        expect(r.gainMin / BASE_GAIN).toBeCloseTo(p.sens / exp.baselineSens, 12);
      }
      attemptsByRatio.set(p.ratio, [...(attemptsByRatio.get(p.ratio) ?? []), ...b.results]);
      exp.record(p.id, b.results, t);
      blocks++;
    }
    expect(blocks).toBeGreaterThanOrEqual(3 * 3 * 2);
    expect(aim.gainLog.length).toBe(blocks);
    expect(aim.gainLog.every((g) => !g.locked)).toBe(true);
    expect(attemptsByRatio.size).toBe(3);
  });
});

describe('adjustment attempts never enter the score', () => {
  for (const drill of DRILL_ORDER) {
    it(drill, () => {
      const aim = new AimState(BASE_GAIN);
      const keys = { left: false, right: false };
      const b = new BlockRunner(planFor(drill), aim, BASE_GAIN, keys);
      playBlock(b, aim, keys, 0, { pollHz: 1000, fps: 120, gainPerMs: 0.02, rng: mulberry32(1) });
      const m = blockMetric(drill, b.results);
      // Wreck every adjustment attempt: the score must not move.
      const wrecked = b.results.map((r) => (r.scored ? r : { ...r, timeMs: 99999, outcome: 'timeout' as const, onTargetMs: 0, postChangeOnMs: 0, correctHits: 0, wrongClicks: 50 }));
      expect(blockMetric(drill, wrecked)).toBe(m);
      expect(b.results.filter((r) => !r.scored).length).toBe(DEFAULT_COUNTS[drill].adjust);
    });
  }
});
