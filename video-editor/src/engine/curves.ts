// Custom curves: monotone cubic interpolation through control points, baked
// into a 256-entry lookup table per channel for the GPU.
import type { CurvePoint, Curves } from '../types';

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
