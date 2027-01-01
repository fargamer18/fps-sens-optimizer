// Physical calibration. The browser reports mouse movement in its own counts, which
// can differ from the game's raw counts (OS scaling, pointer acceleration, display
// scaling when raw input is unavailable). So the app measures browser counts per
// centimetre directly with sweeps over a marked distance, then sets the gain so one
// of the player's in-game 360 distances is one 360 here too.

import { cm360FromSens, type GameProfile } from '../profile/valorant';

export interface Sweep {
  kind: 'slow' | 'flick' | 'verify';
  /** Physical distance moved, cm (the marks). */
  cm: number;
  /** Signed horizontal browser counts summed over the sweep. */
  dx: number;
  dy: number;
  durationMs: number;
}

export interface Setup {
  sens: number;
  cm360: number;
  dpi?: number;
  vMult: number;
}

export interface CalibrationResult {
  rawInput: boolean;
  countsPerCm: number;
  /** Camera gain at the player's own sensitivity, degrees per browser count. */
  baseGain: number;
  slowSpreadPct: number;
  flickVsSlowPct: number;
  flickSpeedCmS: number;
  slowSpeedCmS: number;
  verifyErrorDeg: number | null;
  verifyErrorPct: number | null;
  /** From DPI and sensitivity, what cm/360 the game should give, if DPI was entered. */
  expectedCm360: number | null;
  cm360MismatchPct: number | null;
  /** Browser counts per cm compared with DPI / 2.54 (1.0 = browser sees raw counts). */
  browserToDpiRatio: number | null;
  consistent: boolean;
  issues: string[];
  sweeps: Sweep[];
}

export const LIMITS = { slowSpreadPct: 4, flickVsSlowPct: 5, verifyPct: 5, cm360MismatchPct: 5, minFlickCmS: 25, flickSpeedFactor: 3 };

const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
const cps = (s: Sweep) => Math.abs(s.dx) / s.cm;
const speed = (s: Sweep) => s.cm / Math.max(1e-3, s.durationMs / 1000);

export function analyzeCalibration(p: GameProfile, setup: Setup, sweeps: Sweep[], rawInput: boolean): CalibrationResult {
  const slow = sweeps.filter((s) => s.kind === 'slow');
  const flick = sweeps.filter((s) => s.kind === 'flick');
  const verify = sweeps.filter((s) => s.kind === 'verify');
  if (slow.length < 2 || flick.length < 1) throw new Error('Need at least two slow sweeps and one flick sweep');
  const issues: string[] = [];

  const slowC = slow.map(cps);
  const cpc = mean(slowC);
  const slowSpreadPct = ((Math.max(...slowC) - Math.min(...slowC)) / cpc) * 100;
  const flickC = mean(flick.map(cps));
  const flickVsSlowPct = ((flickC - cpc) / cpc) * 100;
  const flickSpeed = mean(flick.map(speed)), slowSpeed = mean(slow.map(speed));
  const baseGain = 360 / (setup.cm360 * cpc);

  if (slowSpreadPct > LIMITS.slowSpreadPct)
    issues.push(`The slow sweeps disagree by ${slowSpreadPct.toFixed(1)}%. Start and stop exactly on the marks, or use a ruler edge as a stop.`);
  if (flickSpeed < LIMITS.minFlickCmS || flickSpeed < LIMITS.flickSpeedFactor * slowSpeed)
    issues.push(`The flick sweeps were not fast enough (${flickSpeed.toFixed(0)} cm/s). Flick as you would in game; a book or ruler edge at the far mark helps you stop.`);
  if (Math.abs(flickVsSlowPct) > LIMITS.flickVsSlowPct)
    issues.push(`Fast movement produced ${flickVsSlowPct > 0 ? 'more' : 'less'} turn than slow movement (${flickVsSlowPct.toFixed(1)}%). That is pointer acceleration: turn off "Enhance pointer precision" (Windows) or set a flat acceleration profile (Linux/macOS), or use a browser with raw input.`);

  let verifyErrorDeg: number | null = null, verifyErrorPct: number | null = null;
  if (verify.length) {
    const angles = verify.map((s) => Math.abs(s.dx) * baseGain * (setup.cm360 / s.cm));
    const a = mean(angles);
    verifyErrorDeg = a - 360;
    verifyErrorPct = (verifyErrorDeg / 360) * 100;
    if (Math.abs(verifyErrorPct) > LIMITS.verifyPct)
      issues.push(`Your in-game 360 distance turned ${a.toFixed(0)}° here instead of 360° (${verifyErrorPct.toFixed(1)}%). Check the cm/360 you entered and the pad marks.`);
  } else issues.push('No verification sweep was recorded.');

  let expectedCm360: number | null = null, cm360MismatchPct: number | null = null, ratio: number | null = null;
  if (setup.dpi) {
    expectedCm360 = cm360FromSens(p, setup.sens, setup.dpi);
    cm360MismatchPct = ((setup.cm360 - expectedCm360) / expectedCm360) * 100;
    ratio = cpc / (setup.dpi / 2.54);
    if (Math.abs(cm360MismatchPct) > LIMITS.cm360MismatchPct)
      issues.push(`At ${setup.dpi} DPI and sensitivity ${setup.sens}, the game should give ${expectedCm360.toFixed(1)} cm/360, but you entered ${setup.cm360}. One of the three numbers is off; the app uses your measured cm/360.`);
  }
  if (!rawInput) issues.push('This browser did not grant raw (unadjusted) mouse input. The sweeps correct for scaling, but not for acceleration if it is on.');

  // Only measurement problems make the calibration inconsistent; the raw-input note and
  // DPI mismatch are warnings because the physical sweeps already account for them.
  const consistent = slowSpreadPct <= LIMITS.slowSpreadPct && Math.abs(flickVsSlowPct) <= LIMITS.flickVsSlowPct
    && flickSpeed >= LIMITS.minFlickCmS && verifyErrorPct !== null && Math.abs(verifyErrorPct) <= LIMITS.verifyPct;

  return {
    rawInput, countsPerCm: cpc, baseGain, slowSpreadPct, flickVsSlowPct, flickSpeedCmS: flickSpeed, slowSpeedCmS: slowSpeed,
    verifyErrorDeg, verifyErrorPct, expectedCm360, cm360MismatchPct, browserToDpiRatio: ratio, consistent, issues, sweeps,
  };
}

/** Gain with no calibration: assumes the browser reports the game's raw counts. */
export function uncalibratedGain(p: GameProfile, sens: number): number { return p.yawDegPerCountAtSens1 * sens; }
