import { describe, it, expect } from 'vitest';
import { bakeHueCurves, identityHueCurves, isNeutralHueCurves, periodicCurveFn, HUE_LUT_SIZE } from '../src/engine/curves';
import type { CurvePoint } from '../src/types';

describe('hue curves', () => {
  it('periodic interpolation wraps around 1 → 0', () => {
    const f = periodicCurveFn([[0.1, 0.8], [0.9, 0.2]]);
    // x = 0 (≡ 1) is exactly halfway between 0.9 and 1.1 → mean of the two values
    expect(f(0)).toBeCloseTo(0.5, 5);
    expect(f(1)).toBeCloseTo(f(0), 9);
    expect(f(0.999)).toBeCloseTo(f(-0.001), 9);
    // continuous across the seam
    expect(Math.abs(f(0.9995) - f(0.0005))).toBeLessThan(0.01);
    // passes through its control points, also when given out of order / outside 0..1
    expect(f(0.1)).toBeCloseTo(0.8, 6);
    expect(f(0.9)).toBeCloseTo(0.2, 6);
    const g = periodicCurveFn([[1.9, 0.2], [0.1, 0.8]]);
    expect(g(0.05)).toBeCloseTo(f(0.05), 9);
  });

  it('a single bump near red affects both edges symmetrically', () => {
    const pts: CurvePoint[] = [[0, 0.9], [1 / 6, 0.5], [2 / 6, 0.5], [3 / 6, 0.5], [4 / 6, 0.5], [5 / 6, 0.5]];
    const f = periodicCurveFn(pts);
    expect(f(0.05)).toBeCloseTo(f(0.95), 6);
    expect(f(0.05)).toBeGreaterThan(0.5);
    expect(f(0.5)).toBeCloseTo(0.5, 6);
  });

  it('empty and single-point curves are constant', () => {
    expect(periodicCurveFn([])(0.3)).toBe(0.5);
    expect(periodicCurveFn([[0.4, 0.7]])(0.9)).toBe(0.7);
  });

  it('neutral curves bake to neutral values', () => {
    expect(isNeutralHueCurves(undefined)).toBe(true);
    expect(isNeutralHueCurves(identityHueCurves())).toBe(true);
    expect(isNeutralHueCurves({ hueHue: [], hueSat: [], hueLum: [] })).toBe(true);
    const lut = bakeHueCurves(identityHueCurves());
    expect(lut.length).toBe(HUE_LUT_SIZE * 4);
    for (let i = 0; i < HUE_LUT_SIZE; i++) {
      expect(lut[i * 4]).toBeCloseTo(0, 6); // hue shift (turns)
      expect(lut[i * 4 + 1]).toBeCloseTo(1, 6); // sat multiplier
      expect(lut[i * 4 + 2]).toBeCloseTo(0, 6); // lum (stops)
      expect(lut[i * 4 + 3]).toBeCloseTo(1, 6); // lum-vs-sat multiplier
    }
  });

  it('bakes adjustments into the right channels and ranges', () => {
    const h = identityHueCurves();
    const up = (pts: CurvePoint[], i: number, y: number) => pts.map((p, k) => (k === i ? [p[0], y] as CurvePoint : p));
    const hc = { ...h, hueHue: up(h.hueHue, 2, 1), hueSat: up(h.hueSat, 4, 0), hueLum: up(h.hueLum, 0, 1), lumSat: [[0, 0.5], [1, 1]] as CurvePoint[] };
    expect(isNeutralHueCurves(hc)).toBe(false);
    const lut = bakeHueCurves(hc);
    const at = (hue: number) => Math.round(hue * HUE_LUT_SIZE) * 4;
    expect(lut[at(2 / 6)]).toBeCloseTo(0.5, 2); // green +180°
    expect(lut[at(4 / 6) + 1]).toBeCloseTo(0, 2); // blue fully desaturated
    expect(lut[at(0) + 2]).toBeCloseTo(1, 2); // red +1 stop
    expect(lut[at(0.5)]).toBeCloseTo(0, 2); // cyan hue untouched
    expect(lut[(HUE_LUT_SIZE - 1) * 4 + 3]).toBeCloseTo(2, 2); // white: lum-vs-sat ×2
    expect(lut[3]).toBeCloseTo(1, 2); // black: lum-vs-sat ×1
  });
});

import { isNeutralGrade, defaultGrade as dg } from '../src/model';
describe('neutral grade with hue curves', () => {
  it('a hue curve alone makes a node non-neutral', () => {
    const g = dg();
    expect(isNeutralGrade(g)).toBe(true);
    const flat: [number, number][] = [[0, 0.5], [1, 0.5]];
    expect(isNeutralGrade({ ...g, hueCurves: { hueHue: flat, hueSat: [[0, 0.5], [0.5, 0.1], [1, 0.5]], hueLum: flat } })).toBe(false);
  });
});
