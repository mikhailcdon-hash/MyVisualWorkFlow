import { describe, it, expect } from 'vitest';
import { addPrimitive } from '../src/core/ops';
import { emptyDoc } from '../src/core/doc';

describe('placing shapes', () => {
  it('stands a shape upright on the workplane', () => {
    const r = addPrimitive.apply(emptyDoc(), { kind: 'box', at: [10, 0, 0] })!;
    const o = Object.values(r.doc.objects)[0];
    expect(o.t.p).toEqual([10, 0, 10]);
    expect(o.t.r).toEqual([0, 0, 0]);
  });
  it('stands a shape on a side face, tilted to its normal', () => {
    const r = addPrimitive.apply(emptyDoc(), { kind: 'box', at: [10, 0, 5], normal: [1, 0, 0] })!;
    const o = Object.values(r.doc.objects)[0];
    expect(o.t.p[0]).toBeCloseTo(20);
    expect(o.t.p[2]).toBeCloseTo(5);
    expect(Math.abs(o.t.r[1])).toBeCloseTo(90);
  });
});

import { hollow } from '../src/core/ops';
import { volume } from '../src/core/mesh';
import { findBoundaryLoops } from '../src/core/meshops';

describe('hollow for printing', () => {
  const make = () => {
    const r = addPrimitive.apply(emptyDoc(), { kind: 'box', at: [0, 0, 0] })!;
    return { doc: r.doc, id: Object.keys(r.doc.objects)[0] };
  };
  it('keeps an even wall (box 20 mm, wall 2 mm)', () => {
    const { doc, id } = make();
    const out = hollow.apply(doc, { thickness: 2, drain: 0 }, { selected: [id] } as any)!;
    const m = out.doc.objects[id].mesh!;
    expect(volume(m)).toBeCloseTo(8000 - 16 ** 3, 3);
    expect(findBoundaryLoops(m).length).toBe(0);
  });
  it('cuts a drain hole and stays closed', () => {
    const { doc, id } = make();
    const out = hollow.apply(doc, { thickness: 2, drain: 4 }, { selected: [id] } as any)!;
    const m = out.doc.objects[id].mesh!;
    expect(volume(m)).toBeLessThan(8000 - 16 ** 3);
    expect(findBoundaryLoops(m).length).toBe(0);
  });
  it('refuses walls thicker than the part', () => {
    const { doc, id } = make();
    const out = hollow.apply(doc, { thickness: 12, drain: 0 }, { selected: [id] } as any)!;
    expect(out.doc).toBe(doc);
  });
});

import { wallThickness } from '../src/core/analysis';
describe('wall thickness', () => {
  it('a solid 20 mm box is 20 mm thick; hollowed with 2 mm walls its thinnest wall is 2 mm', () => {
    const r = addPrimitive.apply(emptyDoc(), { kind: 'box', at: [0, 0, 0] })!;
    const id = Object.keys(r.doc.objects)[0];
    expect(wallThickness(r.doc.objects[id].mesh!)!.min).toBeCloseTo(20, 3);
    const h = hollow.apply(r.doc, { thickness: 2, drain: 0 }, { selected: [id] } as any)!;
    expect(wallThickness(h.doc.objects[id].mesh!)!.min).toBeCloseTo(2, 3);
  });
});
