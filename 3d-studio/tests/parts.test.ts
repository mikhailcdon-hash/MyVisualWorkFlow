import { describe, it, expect } from 'vitest';
import { addPrimitive, groupObjects } from '../src/core/ops';
import { extractPart, insertPart } from '../src/core/parts';
import { emptyDoc, descendants } from '../src/core/doc';

describe('parts (copy/paste, My parts)', () => {
  it('round-trips a group with children into another document', () => {
    let doc = emptyDoc();
    doc = addPrimitive.apply(doc, { kind: 'box', at: [100, 0, 0] })!.doc;
    doc = addPrimitive.apply(doc, { kind: 'cylinder', at: [130, 0, 0] })!.doc;
    const ids = Object.keys(doc.objects);
    const g = groupObjects.apply(doc, {}, { selected: ids } as any)!;
    doc = g.doc;
    const gid = g.active!;
    const part = extractPart(doc, [gid])!;
    expect(part.objects.length).toBe(3);
    expect(part.size[0]).toBeCloseTo(50); // box 20 wide at 100, cylinder r10 at 130 -> 90..140
    const target = emptyDoc();
    const out = insertPart.apply(target, { part, at: [0, 0, 0] }, {} as any)!;
    const root = out.active!;
    expect(out.doc.objects[root].kind).toBe('group');
    expect(descendants(out.doc, root).length).toBe(2);
    // ids are fresh and the base point lands where asked
    expect(Object.keys(out.doc.objects).some((id) => ids.includes(id))).toBe(false);
    expect(Math.abs(out.doc.objects[root].t.p[0])).toBeLessThan(30);
  });
  it('pasting twice gives independent copies with unique names', () => {
    let doc = addPrimitive.apply(emptyDoc(), { kind: 'box', at: [0, 0, 0] })!.doc;
    const part = extractPart(doc, Object.keys(doc.objects))!;
    doc = insertPart.apply(doc, { part }, {} as any)!.doc;
    doc = insertPart.apply(doc, { part }, {} as any)!.doc;
    const names = Object.values(doc.objects).map((o) => o.name);
    expect(new Set(names).size).toBe(3);
  });
});
