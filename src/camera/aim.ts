// Camera rotation from relative mouse counts.
//
// The angle is a pure function of the mouse counts received and the gain in force
// when each arrived. Frame time never enters it, so the same physical movement gives
// the same turn at 30 fps or 360 fps. Counts are summed as integers per gain segment
// and multiplied once, so how the browser groups events does not change the result.

import { clamp, dirFromYawPitch, type Vec3 } from '../core/math';

export class GainLockedError extends Error {
  constructor() { super('Gain change refused: an attempt is in progress'); }
}

export interface GainChange { at: number; gain: number; locked: boolean }

export const PITCH_LIMIT = 89;

export class AimState {
  private yawBase = 0;
  private pitchBase = 0;
  private cx = 0; // counts since the last gain change or pitch-limit rebase
  private cy = 0;
  private _gain: number;
  private _locked = false;
  private _lockedGain = 0;
  readonly vMult: number;
  /** Every gain change, for audits and tests. */
  readonly gainLog: GainChange[] = [];
  /** Camera position in metres (moves only in the strafe drill). */
  position: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(gainDegPerCount: number, vMult = 1) {
    this._gain = gainDegPerCount;
    this.vMult = vMult;
  }

  get gain(): number { return this._gain; }
  get locked(): boolean { return this._locked; }
  get yaw(): number { return this.yawBase + this.cx * this._gain; }
  get pitch(): number { return this.pitchBase - this.cy * this._gain * this.vMult; }
  get forward(): Vec3 { return dirFromYawPitch(this.yaw, this.pitch); }

  /** Apply one relative mouse movement in counts (dy positive = mouse pulled back = look down). */
  move(dx: number, dy: number): void {
    this.cx += dx;
    this.cy += dy;
    const p = this.pitch;
    if (p > PITCH_LIMIT || p < -PITCH_LIMIT) {
      this.pitchBase = clamp(p, -PITCH_LIMIT, PITCH_LIMIT);
      this.cy = 0;
    }
  }

  setGain(g: number, at = 0): void {
    if (this._locked) throw new GainLockedError();
    this.rebase();
    this._gain = g;
    this.gainLog.push({ at, gain: g, locked: false });
  }

  /** Called when an attempt starts. Until unlock(), setGain throws. */
  lock(): void { this._locked = true; this._lockedGain = this._gain; }

  unlock(): void {
    if (this._locked && this._gain !== this._lockedGain) throw new Error('Gain changed while locked');
    this._locked = false;
  }

  /** Point the camera somewhere (between attempts only). */
  setAngles(yaw: number, pitch: number): void {
    this.yawBase = yaw; this.pitchBase = clamp(pitch, -PITCH_LIMIT, PITCH_LIMIT);
    this.cx = 0; this.cy = 0;
  }

  private rebase(): void {
    this.yawBase = this.yaw; this.pitchBase = this.pitch;
    this.cx = 0; this.cy = 0;
  }
}
