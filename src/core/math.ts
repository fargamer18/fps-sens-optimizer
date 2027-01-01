// Angle and vector helpers, independent of Three.js so drill logic and tests run in Node.
//
// Conventions: yaw in degrees, positive = turned right. Pitch in degrees, positive = up.
// Yaw 0 / pitch 0 looks down -Z. +X is right, +Y is up.

export interface Vec3 { x: number; y: number; z: number }

export const DEG = Math.PI / 180;

export function v3(x: number, y: number, z: number): Vec3 { return { x, y, z }; }
export function add(a: Vec3, b: Vec3): Vec3 { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }
export function sub(a: Vec3, b: Vec3): Vec3 { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
export function scale(a: Vec3, s: number): Vec3 { return { x: a.x * s, y: a.y * s, z: a.z * s }; }
export function dot(a: Vec3, b: Vec3): number { return a.x * b.x + a.y * b.y + a.z * b.z; }
export function len(a: Vec3): number { return Math.hypot(a.x, a.y, a.z); }

export function dirFromYawPitch(yawDeg: number, pitchDeg: number): Vec3 {
  const y = yawDeg * DEG, p = pitchDeg * DEG;
  return { x: Math.sin(y) * Math.cos(p), y: Math.sin(p), z: -Math.cos(y) * Math.cos(p) };
}

export function yawPitchFromDir(d: Vec3): { yaw: number; pitch: number } {
  const l = len(d);
  return { yaw: Math.atan2(d.x, -d.z) / DEG, pitch: Math.asin(d.y / l) / DEG };
}

/** Angle in degrees between two directions (any length). */
export function angleBetween(a: Vec3, b: Vec3): number {
  const c = dot(a, b) / (len(a) * len(b));
  return Math.acos(Math.max(-1, Math.min(1, c))) / DEG;
}

/** Signed shortest difference b - a in degrees, in (-180, 180]. */
export function wrapDeg(d: number): number {
  let x = ((d + 180) % 360 + 360) % 360 - 180;
  if (x === -180) x = 180;
  return x;
}

export function clamp(x: number, lo: number, hi: number): number { return Math.max(lo, Math.min(hi, x)); }
