// Small statistics kit: weighted mean with standard error, Student t quantiles.

export interface WStat { mean: number; se: number; n: number; df: number }

export function weightedStat(xs: number[], ws: number[]): WStat {
  const n = xs.length;
  if (n === 0) return { mean: 0, se: Infinity, n: 0, df: 0 };
  const W = ws.reduce((s, w) => s + w, 0);
  const W2 = ws.reduce((s, w) => s + w * w, 0);
  const mean = xs.reduce((s, x, i) => s + ws[i] * x, 0) / W;
  if (n < 2) return { mean, se: Infinity, n, df: 0 };
  const v = xs.reduce((s, x, i) => s + ws[i] * ws[i] * (x - mean) ** 2, 0) / (W * W) * (n / (n - 1));
  const nEff = (W * W) / W2;
  return { mean, se: Math.sqrt(v), n, df: Math.max(1, nEff - 1) };
}

// Regularised incomplete beta (Numerical Recipes continued fraction).
function betacf(a: number, b: number, x: number): number {
  const MAXIT = 200, EPS = 3e-14, FPMIN = 1e-300;
  let c = 1, d = 1 - ((a + b) * x) / (a + 1);
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a - 1 + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + 1 + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

function lgamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x; const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const k of c) ser += k / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function ibeta(a: number, b: number, x: number): number {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}

export function tCdf(t: number, df: number): number {
  const x = df / (df + t * t);
  const p = 0.5 * ibeta(df / 2, 0.5, x);
  return t >= 0 ? 1 - p : p;
}

export function tQuantile(p: number, df: number): number {
  let lo = -100, hi = 100;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (tCdf(mid, df) < p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export const pct = (logRatio: number) => (Math.exp(logRatio) - 1) * 100;
