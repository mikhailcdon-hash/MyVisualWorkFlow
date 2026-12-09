// Custom curves: monotone cubic interpolation through control points, baked
// into a 256-entry lookup table per channel for the GPU.
import type { CurvePoint, Curves, HueCurves } from '../types';

export const identityCurves = (): Curves => ({ y: [[0, 0], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] });

export function isIdentity(c?: Curves) {
  if (!c) return true;
  return (['y', 'r', 'g', 'b'] as const).every((k) => c[k].length === 2 && c[k][0][0] === 0 && c[k][0][1] === 0 && c[k][1][0] === 1 && c[k][1][1] === 1);
}

/** Fritsch–Carlson monotone cubic spline evaluator. */
export function curveFn(pts: CurvePoint[]): (x: number) => number {
  const p = [...pts].sort((a, b) => a[0] - b[0]);
  const n = p.length;
  if (n < 2) return (x) => x;
  const dx: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) { dx.push(p[i + 1][0] - p[i][0] || 1e-6); m.push((p[i + 1][1] - p[i][1]) / (dx[i])); }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]));
  t.push(m[n - 2]);
  return (x: number) => {
    if (x <= p[0][0]) return p[0][1];
    if (x >= p[n - 1][0]) return p[n - 1][1];
    let i = 0;
    while (i < n - 2 && x > p[i + 1][0]) i++;
    const h = dx[i], u = (x - p[i][0]) / h;
    const h00 = 2 * u ** 3 - 3 * u ** 2 + 1, h10 = u ** 3 - 2 * u ** 2 + u, h01 = -2 * u ** 3 + 3 * u ** 2, h11 = u ** 3 - u ** 2;
    return h00 * p[i][1] + h10 * h * t[i] + h01 * p[i + 1][1] + h11 * h * t[i + 1];
  };
}

/** 256x1 RGBA bytes: R,G,B channels = per-channel curve after the master (Y) curve. */
export function bakeCurves(c: Curves): Uint8Array {
  const fy = curveFn(c.y), fr = curveFn(c.r), fg = curveFn(c.g), fb = curveFn(c.b);
  const out = new Uint8Array(256 * 4);
  const cl = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  for (let i = 0; i < 256; i++) {
    const y = Math.min(1, Math.max(0, fy(i / 255)));
    out[i * 4] = cl(fr(y));
    out[i * 4 + 1] = cl(fg(y));
    out[i * 4 + 2] = cl(fb(y));
    out[i * 4 + 3] = 255;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Hue curves (Hue vs Hue, Hue vs Sat, Hue vs Lum) + Lum vs Sat.
// x = input hue 0..1 (periodic: 1 wraps to 0) or input luma for lumSat;
// y = adjustment with 0.5 = neutral:
//   hueHue: hue shift (y − 0.5) turns  → ±0.5 = ±180°
//   hueSat: saturation × 2y            → 0..2
//   hueLum: exposure (y − 0.5) × 2 stops → ±1 stop
//   lumSat: saturation × 2y, keyed on luma (not periodic)
// ---------------------------------------------------------------------------

export type HueCurveKey = keyof HueCurves;

/** Six neutral control points at the primaries/secondaries (R, Y, G, C, B, M). */
export const neutralHuePoints = (): CurvePoint[] => [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6].map((x) => [x, 0.5] as CurvePoint);
export const neutralLumSatPoints = (): CurvePoint[] => [[0, 0.5], [1, 0.5]];
export const identityHueCurves = (): HueCurves => ({ hueHue: neutralHuePoints(), hueSat: neutralHuePoints(), hueLum: neutralHuePoints(), lumSat: neutralLumSatPoints() });

const flat = (pts?: CurvePoint[]) => !pts || pts.every((p) => Math.abs(p[1] - 0.5) < 1e-4);

/** True when the hue curves change nothing (undefined counts as neutral). */
export function isNeutralHueCurves(h?: HueCurves): boolean {
  return !h || (flat(h.hueHue) && flat(h.hueSat) && flat(h.hueLum) && flat(h.lumSat));
}

/**
 * Periodic smooth interpolation through points on a circle (x in 0..1, 1 ≡ 0):
 * the points are repeated one period to the left and right so the spline and its
 * slope are continuous across the wrap. No points → constant 0.5 (neutral).
 */
export function periodicCurveFn(pts: CurvePoint[]): (x: number) => number {
  const p = pts.map(([x, y]) => [x - Math.floor(x), y] as CurvePoint).sort((a, b) => a[0] - b[0]);
  if (p.length === 0) return () => 0.5;
  if (p.length === 1) { const y = p[0][1]; return () => y; }
  const ext: CurvePoint[] = [...p.map(([x, y]) => [x - 1, y] as CurvePoint), ...p, ...p.map(([x, y]) => [x + 1, y] as CurvePoint)];
  const f = curveFn(ext);
  return (x: number) => f(x - Math.floor(x));
}

export const HUE_LUT_SIZE = 256;

/**
 * Bake hue curves into a 256×1 RGBA float texture (actual values, neutral = 0,1,0,1):
 *   r = hue shift in turns, g = saturation multiplier, b = luminance in stops
 *   (texel i ↔ hue i/256, sampled with REPEAT wrap so it interpolates across 1→0),
 *   a = Lum vs Sat multiplier (texel i ↔ luma i/255, not periodic).
 */
export function bakeHueCurves(h: HueCurves): Float32Array {
  const fh = periodicCurveFn(h.hueHue), fs = periodicCurveFn(h.hueSat), fl = periodicCurveFn(h.hueLum);
  const fls = h.lumSat && h.lumSat.length >= 2 ? curveFn(h.lumSat) : () => 0.5;
  const c01 = (v: number) => Math.min(1, Math.max(0, v));
  const n = HUE_LUT_SIZE;
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const x = i / n;
    out[i * 4] = c01(fh(x)) - 0.5;
    out[i * 4 + 1] = 2 * c01(fs(x));
    out[i * 4 + 2] = (c01(fl(x)) - 0.5) * 2;
    out[i * 4 + 3] = 2 * c01(fls(i / (n - 1)));
  }
  return out;
}
