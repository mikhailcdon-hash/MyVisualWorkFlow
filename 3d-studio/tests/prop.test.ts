import { describe, it, expect } from 'vitest';
import { proportionalTransform } from '../src/core/meshops';
import { grid } from '../src/core/primitives';

describe('soft (proportional) editing', () => {
  it('moves the selection fully and fades out with distance', () => {
    const m = (grid as any)(100, 100, 10, 10);
    // pick the vertex nearest the centre
    let c = 0, best = Infinity;
    for (let i = 0; i < m.v.length / 3; i++) { const d = Math.hypot(m.v[i * 3], m.v[i * 3 + 1]); if (d < best) { best = d; c = i; } }
    const up = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 10, 1];
    const out = proportionalTransform(m, up, [c], 30);
    const dz = (i: number) => out.v[i * 3 + 2] - m.v[i * 3 + 2];
    expect(dz(c)).toBeCloseTo(10);
    let near = 0, far = 0;
    for (let i = 0; i < m.v.length / 3; i++) {
      const d = Math.hypot(m.v[i * 3] - m.v[c * 3], m.v[i * 3 + 1] - m.v[c * 3 + 1]);
      if (d > 0 && d < 15) near = Math.max(near, dz(i));
      if (d >= 30) far = Math.max(far, Math.abs(dz(i)));
    }
    expect(near).toBeGreaterThan(3);
    expect(near).toBeLessThan(10);
    expect(far).toBe(0);
  });
});
