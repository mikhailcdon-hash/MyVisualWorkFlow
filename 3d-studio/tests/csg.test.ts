import { describe, it, expect } from 'vitest';
import { csg } from '../src/core/csg';
import { box, cylinder } from '../src/core/primitives';
import { volume, transformMesh, buildEdges } from '../src/core/mesh';

const move = (m: any, x: number, y: number, z: number) => transformMesh(m, [1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,z,1]);

describe('csg', () => {
  it('union of overlapping boxes', () => {
    const r = csg(box(10, 10, 10), move(box(10, 10, 10), 5, 0, 0), 'union');
    expect(volume(r)).toBeCloseTo(1500, 0);
  });
  it('subtract a hole', () => {
    const r = csg(box(20, 20, 10), cylinder(5, 20, 64), 'subtract');
    expect(volume(r)).toBeGreaterThan(4000 - Math.PI * 250 - 20);
    expect(volume(r)).toBeLessThan(4000 - Math.PI * 250 + 20);
    const open = [...buildEdges(r).values()].filter((e) => e.faces.length !== 2).length;
    expect(open).toBe(0);
  });
  it('intersect', () => {
    const r = csg(box(10, 10, 10), move(box(10, 10, 10), 5, 5, 0), 'intersect');
    expect(volume(r)).toBeCloseTo(250, 0);
  });
});
