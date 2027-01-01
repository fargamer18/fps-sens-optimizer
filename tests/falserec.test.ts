// False-recommendation rate: simulated players whose performance does not depend on
// sensitivity at all should almost never be told to change. See docs/SIMULATION.md
// (npm run simulate) for the full table and assumptions.

import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/search/experiment';
import { flatPlayer, practicePlayer, runSimSession, type SimPlayerModel } from '../src/sim/simPlayer';

function rate(model: () => SimPlayerModel, n: number, seed0: number) {
  let beat = 0;
  for (let i = 0; i < n; i++) if (runSimSession(DEFAULT_CONFIG, model(), seed0 + i).report.category === 'beat') beat++;
  return beat / n;
}

describe('unnecessary change recommendations', () => {
  const N = 400;
  it('flat player (no sensitivity effect): at most 5%', () => {
    const r = rate(() => flatPlayer(), N, 10_000);
    console.log(`flat player false-recommendation rate: ${(r * 100).toFixed(1)}% of ${N}`);
    expect(r).toBeLessThanOrEqual(0.05);
  });
  it('practice-only player (improves over the session, no sensitivity effect): at most 5%', () => {
    const r = rate(() => practicePlayer(), N, 20_000);
    console.log(`practice-only false-recommendation rate: ${(r * 100).toFixed(1)}% of ${N}`);
    expect(r).toBeLessThanOrEqual(0.05);
  });
  it('noisy flat player: at most 5%', () => {
    const r = rate(() => flatPlayer(0.45, 0.1), N, 30_000);
    console.log(`noisy flat false-recommendation rate: ${(r * 100).toFixed(1)}% of ${N}`);
    expect(r).toBeLessThanOrEqual(0.05);
  });
});
