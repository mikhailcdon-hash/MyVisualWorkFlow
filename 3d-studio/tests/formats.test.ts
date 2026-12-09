import { describe, it, expect } from 'vitest';
import { writeSTL, readSTL, writeOBJ, readOBJ, serializeProject, parseProject } from '../src/io/formats';
import { box, cylinder } from '../src/core/primitives';
import { volume, buildEdges } from '../src/core/mesh';
import { emptyDoc } from '../src/core/doc';
import { meshObject } from '../src/core/ops';

describe('file formats', () => {
  it('STL round trip keeps a closed mesh and its volume', () => {
    const m = cylinder(10, 20, 32);
    const back = readSTL(writeSTL([m]));
    expect(volume(back)).toBeCloseTo(volume(m), 1);
    expect([...buildEdges(back).values()].every((e) => e.faces.length === 2)).toBe(true);
  });
  it('ASCII STL is read too', () => {
    const txt = `solid t
facet normal 0 0 1
 outer loop
  vertex 0 0 0
  vertex 1 0 0
  vertex 0 1 0
 endloop
endfacet
endsolid t`;
    const m = readSTL(new TextEncoder().encode(txt).buffer);
    expect(m.f.length).toBe(1);
  });
  it('OBJ keeps quads and converts Y-up back to Z-up', () => {
    const txt = writeOBJ([{ name: 'Box', mesh: box(10, 20, 30) }]);
    const items = readOBJ(txt);
    expect(items.length).toBe(1);
    expect(items[0].mesh.f.every((f) => f.length === 4)).toBe(true);
    expect(volume(items[0].mesh)).toBeCloseTo(6000, 3);
    // height is still along Z
    const zs = items[0].mesh.v.filter((_, i) => i % 3 === 2);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(30, 4);
  });
  it('project files round trip', () => {
    const d = emptyDoc();
    const o = meshObject('Thing', box(1, 2, 3));
    d.objects[o.id] = o; d.order.push(o.id);
    const back = parseProject(serializeProject(d));
    expect(back.objects[o.id].name).toBe('Thing');
    expect(volume(back.objects[o.id].mesh!)).toBeCloseTo(6, 4);
  });
  it('rejects non-project files', () => {
    expect(() => parseProject('{"hello":1}')).toThrow();
  });
});
