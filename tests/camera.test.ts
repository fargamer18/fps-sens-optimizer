import { describe, expect, it } from 'vitest';
import { AimState, GainLockedError } from '../src/camera/aim';
import { mulberry32 } from '../src/core/rng';
import { cm360FromSens, sensFromCm360, VALORANT, vFovDeg, viewportFor } from '../src/profile/valorant';

/** A recorded mouse stream: [timeMs, dx, dy]. */
function stream(seed: number, n: number): [number, number, number][] {
  const r = mulberry32(seed);
  const out: [number, number, number][] = [];
  for (let i = 0; i < n; i++) out.push([i, Math.round((r() - 0.45) * 40), Math.round((r() - 0.5) * 10)]);
  return out;
}

/** Replay events and sample the camera at a frame rate, like the render loop does. */
function replay(events: [number, number, number][], fps: number, gain: number) {
  const aim = new AimState(gain);
  const frames: { t: number; yaw: number; pitch: number }[] = [];
  let i = 0;
  const end = events[events.length - 1][0];
  for (let t = 0; t <= end + 1000 / fps; t += 1000 / fps) {
    while (i < events.length && events[i][0] <= t) { aim.move(events[i][1], events[i][2]); i++; }
    frames.push({ t, yaw: aim.yaw, pitch: aim.pitch });
  }
  return { aim, frames };
}

describe('camera conversion', () => {
  it('gives the same camera angle for the same mouse counts at 30, 60, 144 and 360 fps', () => {
    const ev = stream(7, 5000);
    const gain = VALORANT.yawDegPerCountAtSens1 * 0.4;
    const results = [30, 60, 144, 360].map((fps) => replay(ev, fps, gain).aim);
    for (const a of results) {
      expect(a.yaw).toBe(results[0].yaw);
      expect(a.pitch).toBe(results[0].pitch);
    }
    // Sanity: the total equals the sum of counts times the gain.
    const sumDx = ev.reduce((s, e) => s + e[1], 0);
    expect(results[0].yaw).toBeCloseTo(sumDx * gain, 9);
  });

  it('does not depend on how the browser groups counts into events', () => {
    const ev = stream(11, 3000);
    const gain = 0.028;
    const a = new AimState(gain), b = new AimState(gain);
    for (const e of ev) a.move(e[1], e[2]);
    for (let i = 0; i < ev.length; i += 7) {
      const chunk = ev.slice(i, i + 7);
      b.move(chunk.reduce((s, e) => s + e[1], 0), chunk.reduce((s, e) => s + e[2], 0));
    }
    expect(b.yaw).toBe(a.yaw);
    expect(b.pitch).toBeCloseTo(a.pitch, 9);
  });

  it('a frame-time-scaled rotation (the bug to avoid) would differ across frame rates', () => {
    // Illustrates why the app never multiplies mouse counts by frame time.
    const ev = stream(3, 2000);
    const naive = (fps: number) => {
      let yaw = 0, i = 0; const dt = 1000 / fps;
      for (let t = 0; t <= 2000; t += dt) {
        let dx = 0; while (i < ev.length && ev[i][0] <= t) dx += ev[i++][1];
        yaw += dx * 0.028 * (dt / 16.67);
      }
      return yaw;
    };
    expect(Math.abs(naive(30) - naive(240))).toBeGreaterThan(1);
  });

  it('changes the actual turn per count by exactly the candidate ratio', () => {
    const base = VALORANT.yawDegPerCountAtSens1 * 0.4;
    for (const ratio of [0.8, 1, 1.25, 0.894, 1.6]) {
      const aim = new AimState(base);
      aim.setGain(base * ratio);
      const y0 = aim.yaw;
      aim.move(1000, 0);
      expect((aim.yaw - y0) / 1000 / base).toBeCloseTo(ratio, 12);
    }
  });

  it('refuses a gain change while an attempt holds the lock', () => {
    const aim = new AimState(0.028);
    aim.lock();
    expect(() => aim.setGain(0.035)).toThrow(GainLockedError);
    aim.unlock();
    expect(() => aim.setGain(0.035)).not.toThrow();
  });

  it('keeps the angle continuous across a gain change', () => {
    const aim = new AimState(0.028);
    aim.move(500, -100);
    const y = aim.yaw, p = aim.pitch;
    aim.setGain(0.05);
    expect(aim.yaw).toBeCloseTo(y, 12);
    expect(aim.pitch).toBeCloseTo(p, 12);
  });

  it('converts VALORANT sensitivity and cm/360 both ways', () => {
    // 0.4 at 800 DPI: 360 / (0.07 * 0.4) = 12857 counts = 40.8 cm.
    expect(cm360FromSens(VALORANT, 0.4, 800)).toBeCloseTo(40.82, 2);
    expect(sensFromCm360(VALORANT, cm360FromSens(VALORANT, 0.37, 1600), 1600)).toBeCloseTo(0.37, 10);
  });

  it('keeps 103° horizontal FOV at 16:9 and narrower, and pillarboxes wider screens', () => {
    const v169 = vFovDeg(VALORANT, 16 / 9);
    expect(v169).toBeCloseTo(70.53, 1);
    expect(vFovDeg(VALORANT, 4 / 3)).toBeGreaterThan(v169); // Vert+
    expect(vFovDeg(VALORANT, 21 / 9)).toBeCloseTo(v169, 9); // same picture, bars
    expect(viewportFor(VALORANT, 3440, 1440)).toEqual({ x: 440, y: 0, w: 2560, h: 1440 });
    expect(viewportFor(VALORANT, 1920, 1080)).toEqual({ x: 0, y: 0, w: 1920, h: 1080 });
  });
});
