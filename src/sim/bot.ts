// A simulated mouse hand that plays the real drill code, for end-to-end tests.
// It sends integer mouse counts at a fixed polling rate and the app "renders" at a
// separate frame rate, like the browser does.

import type { AimState } from '../camera/aim';
import { sub, wrapDeg, yawPitchFromDir } from '../core/math';
import type { BlockRunner } from '../drills/block';
import type { KeyState } from '../drills/types';

export interface BotOptions {
  pollHz: number;
  fps: number;
  /** Fraction of the remaining angle corrected per millisecond. */
  gainPerMs: number;
  /** Extra aim wobble in counts per poll, to produce misses and overshoot. */
  jitter?: number;
  rng?: () => number;
}

export function playBlock(block: BlockRunner, aim: AimState, keys: KeyState, t0: number, o: BotOptions): number {
  const pollMs = 1000 / o.pollHz, frameMs = 1000 / o.fps;
  let now = t0, nextPoll = t0, nextFrame = t0, lastClick = -1e9;
  let fx = 0, fy = 0; // fractional counts carried between polls
  block.start(now);
  const rnd = o.rng ?? Math.random;
  while (block.state !== 'done') {
    now = Math.min(nextPoll, nextFrame);
    if (now === nextFrame) { block.update(now); nextFrame += frameMs; }
    if (now === nextPoll) {
      nextPoll += pollMs;
      const cue = block.cue(now);
      keys.left = cue.strafe < 0; keys.right = cue.strafe > 0;
      const ts = block.targets(now);
      const t = ts.find((x) => x.style === 'active') ?? ts.find((x) => x.style === 'anchor');
      if (t) {
        const want = yawPitchFromDir(sub(t.pos, aim.position));
        const dyaw = wrapDeg(want.yaw - aim.yaw), dp = want.pitch - aim.pitch;
        const k = Math.min(1, o.gainPerMs * pollMs);
        fx += (dyaw * k) / aim.gain + (o.jitter ? (rnd() - 0.5) * o.jitter : 0);
        fy += (-dp * k) / (aim.gain * aim.vMult) + (o.jitter ? (rnd() - 0.5) * o.jitter : 0);
        const dx = Math.trunc(fx), dy = Math.trunc(fy);
        fx -= dx; fy -= dy;
        if (dx || dy) aim.move(dx, dy);
        block.update(now);
        const errDeg = Math.hypot(wrapDeg(want.yaw - aim.yaw), want.pitch - aim.pitch);
        const rDeg = (Math.asin(t.radiusM / Math.hypot(t.pos.x - aim.position.x, t.pos.y - aim.position.y, t.pos.z - aim.position.z)) * 180) / Math.PI;
        if (errDeg < rDeg * 0.6 && now - lastClick > 60) { block.click(now); lastClick = now; }
      } else block.update(now);
    }
    if (now - t0 > 10 * 60 * 1000) throw new Error('bot stuck');
  }
  return now;
}
