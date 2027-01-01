// Game profile: VALORANT, mouse and keyboard, hip-fire (no scope / ADS).
// See docs/PROFILE.md for the sources and what still needs checking in-game.

import type { DrillId } from '../drills/types';

export interface GameProfile {
  id: string;
  name: string;
  /** Degrees of yaw per mouse count at in-game sensitivity 1.0. */
  yawDegPerCountAtSens1: number;
  /** Horizontal field of view in degrees at the native aspect ratio. */
  hFovDeg: number;
  /** Aspect ratio at which hFovDeg applies. */
  nativeAspect: number;
  /** Decimal places the game's sensitivity field accepts. */
  sensDecimals: number;
  minSens: number;
  maxSens: number;
  /** Search bounds as multiples of the player's own sensitivity. */
  ratioBounds: [number, number];
  /** Drill weights, fixed before any data is collected. Sum to 1. */
  drillWeights: Record<DrillId, number>;
  /** Drills used for the broad search. */
  searchDrills: DrillId[];
}

export const VALORANT: GameProfile = {
  id: 'valorant-hipfire-v1',
  name: 'VALORANT (hip-fire)',
  yawDegPerCountAtSens1: 0.07,
  hFovDeg: 103,
  nativeAspect: 16 / 9,
  sensDecimals: 3,
  minSens: 0.01,
  maxSens: 10,
  ratioBounds: [0.5, 2.0],
  // Tactical shooter: first-shot precision and click timing dominate; long smooth
  // tracking matters least. Fixed here, before results exist.
  drillWeights: {
    flick: 0.2,
    micro: 0.2,
    switch: 0.1,
    timing: 0.15,
    smooth: 0.05,
    reactive: 0.1,
    strafe: 0.1,
    turn: 0.1,
  },
  searchDrills: ['flick', 'micro', 'reactive'],
};

/** In-game cm per 360 for a sensitivity at a mouse DPI. */
export function cm360FromSens(p: GameProfile, sens: number, dpi: number): number {
  const counts = 360 / (p.yawDegPerCountAtSens1 * sens);
  return (counts / dpi) * 2.54;
}

export function sensFromCm360(p: GameProfile, cm360: number, dpi: number): number {
  const counts = (cm360 / 2.54) * dpi;
  return 360 / (p.yawDegPerCountAtSens1 * counts);
}

export function roundSens(p: GameProfile, sens: number): number {
  const f = 10 ** p.sensDecimals;
  return Math.min(p.maxSens, Math.max(p.minSens, Math.round(sens * f) / f));
}

/**
 * Vertical FOV the game uses at a given viewport aspect ratio.
 * VALORANT keeps 103 degrees horizontal. Narrower than 16:9 (16:10, 4:3) gains
 * vertical view (Vert+). Wider than 16:9 is not supported by the game: it shows a
 * 16:9 picture with black bars, so the app does the same (see viewportFor).
 */
export function vFovDeg(p: GameProfile, aspect: number): number {
  const a = Math.min(aspect, p.nativeAspect);
  const halfH = (p.hFovDeg / 2) * (Math.PI / 180);
  return (2 * Math.atan(Math.tan(halfH) / a) * 180) / Math.PI;
}

/** Drawing area inside a window: full window up to 16:9, pillarboxed beyond it. */
export function viewportFor(p: GameProfile, w: number, h: number): { x: number; y: number; w: number; h: number } {
  if (w / h <= p.nativeAspect) return { x: 0, y: 0, w, h };
  const vw = Math.round(h * p.nativeAspect);
  return { x: Math.round((w - vw) / 2), y: 0, w: vw, h };
}
