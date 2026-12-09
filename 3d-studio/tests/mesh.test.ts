import { describe, it, expect } from 'vitest';
import { box, cylinder, uvSphere, torus, roundedBox, PRIMITIVES, buildPrimitive } from '../src/core/primitives';
import { volume, buildEdges, triangulate, fromTriangles, trisToQuads, edgeKey, MeshData } from '../src/core/mesh';
import {
  extrudeFaces, insetFaces, insetRegion, loopCut, subdivide, deleteFaces, mergeByDistance, recalcNormals,
  flipFaces, bevelEdges, fill, findBoundaryLoops, dissolveEdges, edgeLoop, subdivideFaces, mergeAtCenter,
} from '../src/core/meshops';

const closed = (m: MeshData) => [...buildEdges(m).values()].every((e) => e.faces.length === 2);

describe('primitives', () => {
  it('box has correct volume and is closed', () => {
    const b = box(10, 20, 30);
    expect(volume(b)).toBeCloseTo(6000, 6);
    expect(closed(b)).toBe(true);
  });
  it('all primitives build with positive volume (except plane)', () => {
    for (const k of Object.keys(PRIMITIVES) as any[]) {
      const m = buildPrimitive(k, {});
      expect(m.f.length).toBeGreaterThan(0);
      if (k !== 'plane') { expect(volume(m)).toBeGreaterThan(0); expect(closed(m)).toBe(true); }
    }
  });
  it('cylinder volume approximates pi r^2 h', () => {
    expect(volume(cylinder(10, 10, 256)) / (Math.PI * 1000)).toBeCloseTo(1, 2);
  });
  it('sphere and torus volumes', () => {
    expect(volume(uvSphere(10, 128, 64)) / ((4 / 3) * Math.PI * 1000)).toBeCloseTo(1, 2);
    expect(volume(torus(10, 2, 128, 64)) / (2 * Math.PI * Math.PI * 10 * 4)).toBeCloseTo(1, 2);
  });
  it('rounded box with r=0 equals a box', () => {
    expect(volume(roundedBox(10, 10, 10, 0, 2))).toBeCloseTo(1000, 4);
    const rb = roundedBox(10, 10, 10, 2, 6);
    expect(closed(rb)).toBe(true);
    expect(volume(rb)).toBeLessThan(1000);
    expect(volume(rb)).toBeGreaterThan(900);
  });
});

describe('render triangulation', () => {
  it('maps triangles back to faces', () => {
    const t = triangulate(box(1, 1, 1));
    expect(t.positions.length).toBe(12 * 9);
    expect(Math.max(...t.triFace)).toBe(5);
  });
  it('fromTriangles welds and trisToQuads restores quads', () => {
    const t = triangulate(box(2, 2, 2));
    const m = fromTriangles(t.positions);
    expect(m.v.length / 3).toBe(8);
    expect(closed(m)).toBe(true);
    const q = trisToQuads(m);
    expect(q.f.length).toBe(6);
    expect(volume(q)).toBeCloseTo(8, 6);
  });
});

describe('edit operations', () => {
  it('extrude top face of a box adds volume and stays closed', () => {
    const b = box(10, 10, 10);
    const r = extrudeFaces(b, [1], 5);
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeCloseTo(1500, 6);
    expect(r.mesh.f.length).toBe(10);
  });
  it('extrude a region of two faces only builds outer walls', () => {
    const b = subdivideFaces(box(10, 10, 10), [1]).mesh; // top split into 4
    const top = b.f.map((f, i) => i).filter((i) => b.f[i].every((v) => b.v[v * 3 + 2] > 4.99));
    expect(top.length).toBe(4);
    const r = extrudeFaces(b, top, 2);
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeCloseTo(1200, 6);
  });
  it('inset keeps volume and adds a ring', () => {
    const r = insetFaces(box(10, 10, 10), [1], 2);
    expect(closed(r.mesh)).toBe(true);
    expect(r.mesh.f.length).toBe(10);
    expect(volume(r.mesh)).toBeCloseTo(1000, 6);
    const d = insetFaces(box(10, 10, 10), [1], 2, -3);
    expect(volume(d.mesh)).toBeLessThan(1000);
  });
  it('region inset on split top', () => {
    const b = subdivideFaces(box(10, 10, 10), [1]).mesh;
    const top = b.f.map((_, i) => i).filter((i) => b.f[i].every((v) => b.v[v * 3 + 2] > 4.99));
    const r = insetRegion(b, top, 1);
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeCloseTo(1000, 6);
  });
  it('loop cut around a box adds 4 faces and keeps volume', () => {
    const b = box(10, 10, 10);
    const r = loopCut(b, [0, 4], 1, 0.5); // vertical edge
    expect(r.mesh.f.length).toBe(10);
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeCloseTo(1000, 6);
    const r3 = loopCut(b, [0, 4], 3);
    expect(r3.mesh.f.length).toBe(6 + 4 * 3);
    expect(closed(r3.mesh)).toBe(true);
  });
  it('catmull-clark subdivision of a cube', () => {
    const s = subdivide(box(10, 10, 10), 2);
    expect(s.f.length).toBe(6 * 16);
    expect(closed(s)).toBe(true);
    const vol = volume(s);
    expect(vol).toBeLessThan(1000);
    expect(vol).toBeGreaterThan(300);
  });
  it('delete then fill a face restores a closed mesh', () => {
    const d = deleteFaces(box(10, 10, 10), [1]).mesh;
    expect(closed(d)).toBe(false);
    const loops = findBoundaryLoops(d);
    expect(loops.length).toBe(1);
    const fl = fill(d, loops[0]).mesh;
    expect(closed(fl)).toBe(true);
    expect(volume(fl)).toBeCloseTo(1000, 6);
  });
  it('recalc normals fixes flipped faces', () => {
    const bad = flipFaces(box(10, 10, 10), [0, 2]);
    const fixed = recalcNormals(bad);
    expect(volume(fixed)).toBeCloseTo(1000, 6);
    const inside = flipFaces(box(10, 10, 10));
    expect(volume(recalcNormals(inside))).toBeCloseTo(1000, 6);
  });
  it('merge by distance welds duplicates', () => {
    const t = triangulate(box(2, 2, 2));
    const m: MeshData = { v: Array.from(t.positions), f: [] };
    for (let i = 0; i < t.positions.length / 9; i++) m.f.push([i * 3, i * 3 + 1, i * 3 + 2]);
    const w = mergeByDistance(m, 1e-4).mesh;
    expect(w.v.length / 3).toBe(8);
  });
  it('bevel one edge of a cube keeps it closed and cuts volume', () => {
    const b = box(10, 10, 10);
    const r = bevelEdges(b, [[4, 5]], 1);
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeCloseTo(1000 - 0.5 * 10, 4);
  });
  it('bevel all top edges of a cube', () => {
    const b = box(10, 10, 10);
    const r = bevelEdges(b, [[4, 5], [5, 6], [6, 7], [7, 4]], 1);
    expect(closed(r.mesh)).toBe(true);
    expect(volume(r.mesh)).toBeLessThan(1000);
  });
  it('bevel all edges of a cube (corners get patches)', () => {
    const b = box(10, 10, 10);
    const all = [...buildEdges(b).values()].map((e) => [e.a, e.b] as [number, number]);
    const r = bevelEdges(b, all, 1);
    expect(closed(r.mesh)).toBe(true);
    expect(r.mesh.f.length).toBe(6 + 12 + 8);
    const r2 = bevelEdges(b, all, 1, 3);
    expect(closed(r2.mesh)).toBe(true);
  });
  it('dissolve an edge merges two faces', () => {
    const b = subdivideFaces(box(10, 10, 10), [1]).mesh;
    const before = b.f.length;
    // find an inner edge on top: both verts at z=5 and both faces on top
    const edges = buildEdges(b);
    let inner: [number, number] | null = null;
    edges.forEach((e) => { if (!inner && e.faces.every((f) => b.f[f].every((v) => b.v[v * 3 + 2] > 4.99))) inner = [e.a, e.b]; });
    const r = dissolveEdges(b, [inner!]);
    expect(r.mesh.f.length).toBe(before - 1);
    expect(closed(r.mesh)).toBe(true);
  });
  it('edge loop goes around a cylinder', () => {
    const c = cylinder(10, 10, 12);
    // edge between ring verts 0 and 1 (bottom ring) – valence 3 at caps -> stops; use loop-cut ring instead
    const r = loopCut(c, [0, 12], 1);
    expect(closed(r.mesh)).toBe(true);
    const loop = edgeLoop(r.mesh, r.edges![0][0], r.edges![0][1]);
    expect(loop.length).toBe(12);
  });
  it('merge at center collapses a face', () => {
    const b = box(10, 10, 10);
    const r = mergeAtCenter(b, [4, 5, 6, 7]);
    expect(r.mesh.v.length / 3).toBe(5);
    expect(volume(r.mesh)).toBeCloseTo(1000 / 3, 4);
  });
});
void edgeKey;
