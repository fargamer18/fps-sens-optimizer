// Runs one block: a fixed gain for a run of attempts, with an identical short pause
// before every attempt. The gain is applied in the pause before the first attempt,
// with the camera unlocked; during every attempt the camera is locked, so a gain
// change mid-flick or mid-run is impossible. Pauses look the same whether or not the
// gain changed, so the player gets no signal that it did.

import type { AimState } from '../camera/aim';
import type { BlockPlan } from '../search/experiment';
import { makeRunner } from './runners';
import type { AttemptResult, AttemptRunner, Cue, KeyState, RenderTarget } from './types';

export const GAP_MS = 450;

export class BlockRunner {
  state: 'idle' | 'gap' | 'attempt' | 'done' = 'idle';
  readonly results: AttemptResult[] = [];
  private idx = 0;
  private runner: AttemptRunner | null = null;
  private gapUntil = 0;

  constructor(readonly plan: BlockPlan, private aim: AimState, private gain: number, private keys: KeyState, private gapMs = GAP_MS) {}

  get attemptIndex(): number { return this.idx; }
  get attemptCount(): number { return this.plan.attempts.length; }

  start(now: number): void {
    this.aim.setGain(this.gain, now);
    this.state = 'gap';
    this.gapUntil = now + this.gapMs;
    this.update(now);
  }

  update(now: number): void {
    if (this.state === 'gap' && now >= this.gapUntil) {
      const a = this.plan.attempts[this.idx];
      this.runner = makeRunner(a.spec, a.scored, this.aim, this.keys);
      this.aim.lock();
      this.state = 'attempt';
      this.runner.start(now);
    }
    if (this.state === 'attempt' && this.runner) {
      this.runner.update(now);
      this.checkDone(now);
    }
  }

  click(now: number): void {
    if (this.state !== 'attempt' || !this.runner) return;
    this.runner.click(now);
    this.checkDone(now);
  }

  private checkDone(now: number): void {
    if (!this.runner?.done) return;
    this.results.push(this.runner.result());
    this.runner = null;
    this.aim.unlock();
    this.idx++;
    if (this.idx >= this.plan.attempts.length) { this.state = 'done'; return; }
    this.state = 'gap';
    this.gapUntil = now + this.gapMs;
  }

  /** Abandon the block (focus or pointer lock lost). Its results are discarded. */
  abort(): void {
    this.runner = null;
    this.aim.unlock();
    this.aim.position = { x: 0, y: 0, z: 0 };
    this.state = 'done';
  }

  targets(now: number): RenderTarget[] { return this.state === 'attempt' && this.runner ? this.runner.targets(now) : []; }
  cue(now: number): Cue { return this.state === 'attempt' && this.runner ? this.runner.cue(now) : { arrow: 0, strafe: 0 }; }
}
