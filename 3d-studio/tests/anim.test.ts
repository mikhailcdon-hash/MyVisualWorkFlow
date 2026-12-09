import { describe, it, expect } from 'vitest';
import { sampleKeys, poseAt, autoKeyDoc, Key } from '../src/core/anim';
import { emptyDoc } from '../src/core/doc';

const T = (x: number) => ({ p: [x, 0, 0] as [number, number, number], r: [0, 0, 0] as [number, number, number], s: [1, 1, 1] as [number, number, number] });

describe('animation', () => {
  const keys: Key[] = [{ frame: 0, t: T(0) }, { frame: 10, t: T(100) }];
  it('holds before the first and after the last key', () => {
    expect(sampleKeys(keys, -5)!.p[0]).toBe(0);
    expect(sampleKeys(keys, 50)!.p[0]).toBe(100);
  });
  it('eases smoothly between keys (half way = half distance)', () => {
    expect(sampleKeys(keys, 5)!.p[0]).toBeCloseTo(50);
    expect(sampleKeys(keys, 2)!.p[0]).toBeLessThan(20); // slow start
  });
  it('linear ease is linear', () => {
    const lk: Key[] = [{ frame: 0, t: T(0) }, { frame: 10, t: T(100), ease: 'linear' }];
    expect(sampleKeys(lk, 2)!.p[0]).toBeCloseTo(20);
  });
  it('poses the doc and auto-keys edits', () => {
    const doc = emptyDoc();
    doc.objects.a = { id: 'a', name: 'A', kind: 'group', parent: null, t: T(0), visible: true, locked: false, keys } as any;
    doc.order = ['a'] as any;
    const posed = poseAt(doc, 10);
    expect(posed.objects.a.t.p[0]).toBe(100);
    expect(poseAt(posed, 10)).toBe(posed);
    const moved = { ...posed, objects: { a: { ...posed.objects.a, t: T(40) } } };
    const keyed = autoKeyDoc(moved, ['a'], 5)!;
    expect(keyed.objects.a.keys!.map((k: any) => k.frame)).toEqual([0, 5, 10]);
    expect(autoKeyDoc(posed, ['a'], 10)).toBeNull();
  });
});
