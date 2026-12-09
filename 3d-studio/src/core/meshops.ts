// Mesh editing operations (the "Edit mode" toolbox). Every function takes a
// mesh and returns a new mesh plus whatever selection makes sense afterwards.

import {
  MeshData, Vec3, add, sub, scale, dot, cross, norm, len, lerp, vget, vcount,
  faceNormal, faceCenter, buildEdges, edgeKey, vertexFaces, compact, triangulateFace, transformMesh,
} from './mesh';

export interface OpResult {
  mesh: MeshData;
  /** vertices to select afterwards */
  verts?: number[];
  /** faces to select afterwards */
  faces?: number[];
  /** edges to select afterwards, as [a,b] pairs */
  edges?: [number, number][];
}

const setV = (v: number[], i: number, p: Vec3) => { v[i * 3] = p[0]; v[i * 3 + 1] = p[1]; v[i * 3 + 2] = p[2]; };

/** Faces whose every vertex is selected. */
export function facesFromVerts(m: MeshData, verts: Set<number>): number[] {
  const out: number[] = [];
  m.f.forEach((f, i) => { if (f.every((v) => verts.has(v))) out.push(i); });
  return out;
}

export function vertsOfFaces(m: MeshData, faces: Iterable<number>): number[] {
  const s = new Set<number>();
  for (const fi of faces) for (const v of m.f[fi]) s.add(v);
  return [...s];
}

/**
 * Extrude a region of faces: the faces are lifted off the surface and side
 * walls are built along the region's boundary. `distance` moves the new faces
 * along the region's average normal.
 */
export function extrudeFaces(m: MeshData, faceIds: number[], distance: number): OpResult {
  const sel = new Set(faceIds);
  if (!sel.size) return { mesh: m };
  const v = m.v.slice();
  const f = m.f.map((x) => x.slice());
  // count how often each directed edge of the region appears
  const regionEdgeCount = new Map<number, number>();
  for (const fi of sel) {
    const face = m.f[fi];
    for (let i = 0; i < face.length; i++) {
      const k = edgeKey(face[i], face[(i + 1) % face.length]);
      regionEdgeCount.set(k, (regionEdgeCount.get(k) || 0) + 1);
    }
  }
  // duplicate region vertices
  const dup = new Map<number, number>();
  const regionVerts = vertsOfFaces(m, sel);
  let avgN: Vec3 = [0, 0, 0];
  for (const fi of sel) avgN = add(avgN, faceNormal(m, m.f[fi]));
  avgN = norm(avgN);
  // per-vertex normal (average of selected faces touching it) gives a nicer
  // result for curved regions, but a single direction is what people expect
  // for flat regions. Use the region normal, like most modelers do.
  const allEdges = buildEdges(m);
  for (const vi of regionVerts) {
    const id = v.length / 3;
    v.push(m.v[vi * 3] + avgN[0] * distance, m.v[vi * 3 + 1] + avgN[1] * distance, m.v[vi * 3 + 2] + avgN[2] * distance);
    dup.set(vi, id);
  }
  // side walls along boundary edges (edges used once inside the region)
  for (const fi of sel) {
    const face = m.f[fi];
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      if (regionEdgeCount.get(edgeKey(a, b)) !== 1) continue;
      f.push([a, b, dup.get(b)!, dup.get(a)!]);
    }
    f[fi] = face.map((x) => dup.get(x)!);
  }
  // Region vertices no longer used by any unselected face would leave
  // dangling geometry only when the region covered a whole closed shell;
  // compact() at the end removes unused vertices.
  void allEdges;
  const res = compactKeep({ v, f }, sel);
  return res;
}

// compact but report the selected faces (indices unchanged since we never remove faces)
function compactKeep(m: MeshData, sel: Set<number>): OpResult {
  const c = compact(m);
  return { mesh: c, faces: [...sel], verts: vertsOfFaces(c, sel) };
}

/** Extrude each selected face on its own along its own normal. */
export function extrudeIndividual(m: MeshData, faceIds: number[], distance: number): OpResult {
  let cur = m;
  for (const fi of faceIds) {
    const n = faceNormal(cur, cur.f[fi]);
    const r = extrudeFaces(cur, [fi], 0);
    const v = r.mesh.v.slice();
    for (const vi of r.mesh.f[fi]) setV(v, vi, add(vget(r.mesh, vi), scale(n, distance)));
    cur = { v, f: r.mesh.f };
  }
  return { mesh: cur, faces: faceIds, verts: vertsOfFaces(cur, faceIds) };
}

/**
 * Extrude loose edges or vertices (for curves/wire shapes): every selected
 * vertex is duplicated and moved by `offset`; selected edges get a quad.
 */
export function extrudeVerts(m: MeshData, verts: number[], edges: [number, number][], offset: Vec3): OpResult {
  const v = m.v.slice();
  const f = m.f.map((x) => x.slice());
  const dup = new Map<number, number>();
  for (const vi of verts) { dup.set(vi, v.length / 3); v.push(...add(vget(m, vi), offset)); }
  const newEdges: [number, number][] = [];
  for (const [a, b] of edges) {
    if (!dup.has(a) || !dup.has(b)) continue;
    f.push([a, b, dup.get(b)!, dup.get(a)!]);
    newEdges.push([dup.get(a)!, dup.get(b)!]);
  }
  return { mesh: { v, f }, verts: [...dup.values()], edges: newEdges };
}

/**
 * Inset each face: a smaller copy of the face is made inside it, joined to
 * the original outline by a ring of quads. `depth` pushes the inner face
 * along the normal (positive = out).
 */
export function insetFaces(m: MeshData, faceIds: number[], thickness: number, depth = 0): OpResult {
  const v = m.v.slice();
  const f = m.f.map((x) => x.slice());
  const inner: number[] = [];
  for (const fi of faceIds) {
    const face = m.f[fi];
    const n = faceNormal(m, face);
    const k = face.length;
    const ids: number[] = [];
    for (let i = 0; i < k; i++) {
      const p = vget(m, face[i]);
      const prev = vget(m, face[(i + k - 1) % k]);
      const next = vget(m, face[(i + 1) % k]);
      const e1 = norm(sub(p, prev)), e2 = norm(sub(next, p));
      const in1 = norm(cross(n, e1)), in2 = norm(cross(n, e2));
      let miter = norm(add(in1, in2));
      let d = dot(miter, in1);
      if (Math.abs(d) < 0.1 || len(miter) < 0.5) { miter = in1; d = 1; }
      const q = add(add(p, scale(miter, thickness / d)), scale(n, depth));
      ids.push(v.length / 3);
      v.push(q[0], q[1], q[2]);
    }
    for (let i = 0; i < k; i++) {
      const j = (i + 1) % k;
      f.push([face[i], face[j], ids[j], ids[i]]);
    }
    f[fi] = ids;
    inner.push(fi);
  }
  return { mesh: { v, f }, faces: inner, verts: vertsOfFaces({ v, f }, inner) };
}

/**
 * Inset a whole region of faces together (only the region's outer boundary
 * gets the ring). Works best on flat or gently curved regions.
 */
export function insetRegion(m: MeshData, faceIds: number[], thickness: number, depth = 0): OpResult {
  const sel = new Set(faceIds);
  if (sel.size <= 1) return insetFaces(m, faceIds, thickness, depth);
  const count = new Map<number, number>();
  for (const fi of sel) {
    const face = m.f[fi];
    for (let i = 0; i < face.length; i++) {
      const k = edgeKey(face[i], face[(i + 1) % face.length]);
      count.set(k, (count.get(k) || 0) + 1);
    }
  }
  // boundary directed edges, keyed by start vertex
  const nextOf = new Map<number, number>();
  const prevOf = new Map<number, number>();
  const vNormal = new Map<number, Vec3>();
  for (const fi of sel) {
    const face = m.f[fi];
    const n = faceNormal(m, face);
    for (const vi of face) vNormal.set(vi, add(vNormal.get(vi) || [0, 0, 0], n));
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      if (count.get(edgeKey(a, b)) === 1) { nextOf.set(a, b); prevOf.set(b, a); }
    }
  }
  const v = m.v.slice();
  const f = m.f.map((x) => x.slice());
  const moved = new Map<number, number>();
  for (const [a, b] of nextOf) {
    const p = vget(m, a);
    const prev = vget(m, prevOf.get(a) ?? a), next = vget(m, b);
    const n = norm(vNormal.get(a)!);
    const e1 = norm(sub(p, prev)), e2 = norm(sub(next, p));
    const in1 = norm(cross(n, e1)), in2 = norm(cross(n, e2));
    let miter = norm(add(in1, in2));
    let d = dot(miter, in1);
    if (Math.abs(d) < 0.1) { miter = in1; d = 1; }
    const q = add(p, scale(miter, thickness / d));
    moved.set(a, v.length / 3);
    v.push(q[0], q[1], q[2]);
  }
  // ring quads
  for (const [a, b] of nextOf) f.push([a, b, moved.get(b)!, moved.get(a)!]);
  // region faces use the moved boundary verts
  for (const fi of sel) f[fi] = m.f[fi].map((x) => moved.get(x) ?? x);
  // depth: push all region verts along their normals
  if (depth) {
    const region = vertsOfFaces({ v, f }, sel);
    for (const vi of region) {
      const src = [...moved.entries()].find(([, id]) => id === vi)?.[0] ?? vi;
      const n = norm(vNormal.get(src) || [0, 0, 1]);
      setV(v, vi, add(vget({ v, f }, vi), scale(n, depth)));
    }
  }
  return { mesh: { v, f }, faces: [...sel], verts: vertsOfFaces({ v, f }, sel) };
}

/**
 * Loop cut: starting from one edge, walk across quads ("edge ring") and split
 * every crossed edge, adding `cuts` new edge loops. `t` slides a single cut
 * along the ring (0..1, 0.5 = middle).
 */
export function loopCut(m: MeshData, startEdge: [number, number], cuts = 1, t = 0.5): OpResult {
  const edges = buildEdges(m);
  // ring: list of oriented edges [a,b]; orientation kept consistent across quads
  const ring: [number, number][] = [];
  const ringFaces: number[] = [];
  const visitedFaces = new Set<number>();
  const visitedEdges = new Set<number>();
  const walk = (a: number, b: number, fromFace: number | null) => {
    let ca = a, cb = b, prevFace = fromFace;
    for (let guard = 0; guard < 100000; guard++) {
      const e = edges.get(edgeKey(ca, cb));
      if (!e) return;
      const nextFace = e.faces.find((fi) => fi !== prevFace && !visitedFaces.has(fi));
      if (nextFace === undefined) return;
      const face = m.f[nextFace];
      if (face.length !== 4) { visitedFaces.add(nextFace); ringFaces.push(nextFace); return; }
      visitedFaces.add(nextFace);
      ringFaces.push(nextFace);
      // opposite edge in the quad
      const ia = face.indexOf(ca), ib = face.indexOf(cb);
      // in a quad [0,1,2,3], edge (i,i+1) opposite is (i+2,i+3); orientation: a->b maps to d->c
      let oa: number, ob: number;
      if ((ia + 1) % 4 === ib) { oa = face[(ia + 3) % 4]; ob = face[(ib + 1) % 4]; }
      else { oa = face[(ia + 1) % 4]; ob = face[(ib + 3) % 4]; }
      const k = edgeKey(oa, ob);
      if (visitedEdges.has(k)) return; // closed ring
      visitedEdges.add(k);
      ring.push([oa, ob]);
      ca = oa; cb = ob; prevFace = nextFace;
    }
  };
  const [sa, sb] = startEdge;
  if (!edges.has(edgeKey(sa, sb))) return { mesh: m };
  visitedEdges.add(edgeKey(sa, sb));
  ring.push([sa, sb]);
  walk(sa, sb, null);
  // walk the other direction (for open rings)
  const firstFaces = edges.get(edgeKey(sa, sb))!.faces;
  const other = firstFaces.find((fi) => !visitedFaces.has(fi));
  if (other !== undefined) {
    const back: [number, number][] = [];
    const save = ring.length;
    walk(sa, sb, ringFaces[0] ?? null);
    back.push(...ring.splice(save));
    ring.unshift(...back.reverse());
  }
  // create new vertices on each ring edge
  const v = m.v.slice();
  const newIds = new Map<number, number[]>(); // edgeKey -> ids ordered from a to b (as oriented in ring)
  const orient = new Map<number, [number, number]>();
  for (const [a, b] of ring) {
    const pa = vget(m, a), pb = vget(m, b);
    const ids: number[] = [];
    for (let c = 1; c <= cuts; c++) {
      const tt = cuts === 1 ? t : c / (cuts + 1);
      ids.push(v.length / 3);
      v.push(...lerp(pa, pb, tt));
    }
    newIds.set(edgeKey(a, b), ids);
    orient.set(edgeKey(a, b), [a, b]);
  }
  const idsAlong = (from: number, to: number) => {
    const k = edgeKey(from, to);
    const ids = newIds.get(k);
    if (!ids) return null;
    const [oa] = orient.get(k)!;
    return oa === from ? ids : ids.slice().reverse();
  };
  // rebuild faces
  const f: number[][] = [];
  const newEdges: [number, number][] = [];
  m.f.forEach((face, fi) => {
    const k = face.length;
    // which edges of this face are cut
    const cutEdges: number[] = [];
    for (let i = 0; i < k; i++) if (newIds.has(edgeKey(face[i], face[(i + 1) % k]))) cutEdges.push(i);
    if (k === 4 && cutEdges.length === 2 && (cutEdges[1] - cutEdges[0]) === 2) {
      const i = cutEdges[0];
      const a = face[i], b = face[(i + 1) % 4], c = face[(i + 2) % 4], d = face[(i + 3) % 4];
      const ab = idsAlong(a, b)!; // a->b
      const dc = idsAlong(d, c)!; // d->c (same direction as a->b, parallel side)
      let prevA = a, prevD = d;
      for (let s = 0; s < ab.length; s++) {
        f.push([prevA, ab[s], dc[s], prevD]);
        newEdges.push([ab[s], dc[s]]);
        prevA = ab[s]; prevD = dc[s];
      }
      f.push([prevA, b, c, prevD]);
      return;
    }
    if (cutEdges.length) {
      // non-quad face touching the ring: insert the new vertices into its outline
      const out: number[] = [];
      for (let i = 0; i < k; i++) {
        out.push(face[i]);
        const mid = idsAlong(face[i], face[(i + 1) % k]);
        if (mid) out.push(...mid);
      }
      f.push(out);
      return;
    }
    f.push(face.slice());
  });
  const verts = [...newIds.values()].flat();
  return { mesh: { v, f }, verts, edges: newEdges };
}

/** Catmull-Clark subdivision (with simple boundary rules). */
export function subdivide(m: MeshData, levels = 1, smooth = true): MeshData {
  let cur = m;
  for (let l = 0; l < levels; l++) cur = smooth ? catmullClark(cur) : subdivideSimple(cur);
  return cur;
}

function catmullClark(m: MeshData): MeshData {
  const nv = vcount(m);
  const edges = buildEdges(m);
  const facePts = m.f.map((face) => faceCenter(m, face));
  const v: number[] = [];
  // 1. original vertices (moved), indices 0..nv-1
  const vf = vertexFaces(m);
  const vEdges: number[][] = Array.from({ length: nv }, () => []);
  const boundaryV = new Uint8Array(nv);
  edges.forEach((e, k) => {
    vEdges[e.a].push(k); vEdges[e.b].push(k);
    if (e.faces.length === 1) { boundaryV[e.a] = 1; boundaryV[e.b] = 1; }
  });
  for (let i = 0; i < nv; i++) {
    const p = vget(m, i);
    const n = vf[i].length;
    if (n === 0) { v.push(...p); continue; }
    if (boundaryV[i]) {
      // average with neighbouring boundary edge midpoints
      let s: Vec3 = [0, 0, 0], c = 0;
      for (const k of vEdges[i]) {
        const e = edges.get(k)!;
        if (e.faces.length !== 1) continue;
        s = add(s, lerp(vget(m, e.a), vget(m, e.b), 0.5)); c++;
      }
      if (c >= 2) v.push(...add(scale(p, 0.5), scale(s, 0.5 / c)));
      else v.push(...p);
      continue;
    }
    let F: Vec3 = [0, 0, 0];
    for (const fi of vf[i]) F = add(F, facePts[fi]);
    F = scale(F, 1 / n);
    let R: Vec3 = [0, 0, 0];
    for (const k of vEdges[i]) { const e = edges.get(k)!; R = add(R, lerp(vget(m, e.a), vget(m, e.b), 0.5)); }
    R = scale(R, 1 / vEdges[i].length);
    const deg = vEdges[i].length;
    const q = scale(add(add(F, scale(R, 2)), scale(p, deg - 3)), 1 / deg);
    v.push(...q);
  }
  // 2. face points
  const faceBase = v.length / 3;
  for (const fp of facePts) v.push(...fp);
  // 3. edge points
  const edgeId = new Map<number, number>();
  edges.forEach((e, k) => {
    const mid = lerp(vget(m, e.a), vget(m, e.b), 0.5);
    let p = mid;
    if (e.faces.length === 2) {
      p = scale(add(add(vget(m, e.a), vget(m, e.b)), add(facePts[e.faces[0]], facePts[e.faces[1]])), 0.25);
    }
    edgeId.set(k, v.length / 3);
    v.push(...p);
  });
  const f: number[][] = [];
  m.f.forEach((face, fi) => {
    const k = face.length;
    for (let i = 0; i < k; i++) {
      const prev = face[(i + k - 1) % k], cur = face[i], next = face[(i + 1) % k];
      f.push([cur, edgeId.get(edgeKey(cur, next))!, faceBase + fi, edgeId.get(edgeKey(prev, cur))!]);
    }
  });
  return { v, f };
}

/** Split every face into smaller ones without smoothing (keeps the shape). */
function subdivideSimple(m: MeshData): MeshData {
  const edges = buildEdges(m);
  const v = m.v.slice();
  const edgeId = new Map<number, number>();
  edges.forEach((e, k) => { edgeId.set(k, v.length / 3); v.push(...lerp(vget(m, e.a), vget(m, e.b), 0.5)); });
  const f: number[][] = [];
  m.f.forEach((face) => {
    const k = face.length;
    if (k === 3) {
      const [a, b, c] = face;
      const ab = edgeId.get(edgeKey(a, b))!, bc = edgeId.get(edgeKey(b, c))!, ca = edgeId.get(edgeKey(c, a))!;
      f.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
      return;
    }
    const center = v.length / 3;
    v.push(...faceCenter(m, face));
    for (let i = 0; i < k; i++) {
      const prev = face[(i + k - 1) % k], cur = face[i], next = face[(i + 1) % k];
      f.push([cur, edgeId.get(edgeKey(cur, next))!, center, edgeId.get(edgeKey(prev, cur))!]);
    }
  });
  return { v, f };
}

/** Subdivide only the selected faces (no smoothing); neighbours get the new edge points. */
export function subdivideFaces(m: MeshData, faceIds: number[]): OpResult {
  const sel = new Set(faceIds);
  const v = m.v.slice();
  const edgeId = new Map<number, number>();
  const mid = (a: number, b: number) => {
    const k = edgeKey(a, b);
    let id = edgeId.get(k);
    if (id === undefined) { id = v.length / 3; v.push(...lerp(vget(m, a), vget(m, b), 0.5)); edgeId.set(k, id); }
    return id;
  };
  for (const fi of sel) { const face = m.f[fi]; for (let i = 0; i < face.length; i++) mid(face[i], face[(i + 1) % face.length]); }
  const f: number[][] = [];
  const newSel: number[] = [];
  m.f.forEach((face, fi) => {
    const k = face.length;
    if (sel.has(fi)) {
      const center = v.length / 3;
      v.push(...faceCenter(m, face));
      for (let i = 0; i < k; i++) {
        const prev = face[(i + k - 1) % k], cur = face[i], next = face[(i + 1) % k];
        newSel.push(f.length);
        f.push([cur, edgeId.get(edgeKey(cur, next))!, center, edgeId.get(edgeKey(prev, cur))!]);
      }
      return;
    }
    const out: number[] = [];
    for (let i = 0; i < k; i++) {
      out.push(face[i]);
      const id = edgeId.get(edgeKey(face[i], face[(i + 1) % k]));
      if (id !== undefined) out.push(id);
    }
    f.push(out);
  });
  return { mesh: { v, f }, faces: newSel, verts: vertsOfFaces({ v, f }, newSel) };
}

export function deleteFaces(m: MeshData, faceIds: number[]): OpResult {
  const sel = new Set(faceIds);
  return { mesh: compact({ v: m.v, f: m.f.filter((_, i) => !sel.has(i)) }), verts: [], faces: [] };
}

export function deleteVerts(m: MeshData, verts: number[]): OpResult {
  const sel = new Set(verts);
  return { mesh: compact({ v: m.v, f: m.f.filter((face) => !face.some((x) => sel.has(x))) }), verts: [], faces: [] };
}

export function deleteEdges(m: MeshData, edges: [number, number][]): OpResult {
  const keys = new Set(edges.map(([a, b]) => edgeKey(a, b)));
  return {
    mesh: compact({
      v: m.v,
      f: m.f.filter((face) => !face.some((x, i) => keys.has(edgeKey(x, face[(i + 1) % face.length])))),
    }),
  };
}

/**
 * Dissolve edges: merge the two faces on each side of every selected edge
 * into one polygon (removes the edge without making a hole).
 */
export function dissolveEdges(m: MeshData, edgesIn: [number, number][]): OpResult {
  let cur = m;
  for (const [a, b] of edgesIn) {
    const edges = buildEdges(cur);
    const e = edges.get(edgeKey(a, b));
    if (!e || e.faces.length !== 2) continue;
    const [f1, f2] = e.faces;
    const A = cur.f[f1], B = cur.f[f2];
    // A contains a->b (or b->a); B contains the opposite direction
    const ia = A.indexOf(a);
    const dirAB = A[(ia + 1) % A.length] === b;
    const [s, t] = dirAB ? [a, b] : [b, a]; // A has s->t, B has t->s
    const ai = A.indexOf(t);
    const pathA: number[] = [];
    for (let i = 0; i < A.length; i++) pathA.push(A[(ai + i) % A.length]); // t ... s
    const bi = B.indexOf(s);
    const pathB: number[] = [];
    for (let i = 0; i < B.length; i++) pathB.push(B[(bi + i) % B.length]); // s ... t
    const merged = [...pathA.slice(0, -1), ...pathB.slice(0, -1)];
    // remove spikes (vertex repeated back-to-back)
    const clean = merged.filter((x, i) => x !== merged[(i + 1) % merged.length]);
    const f = cur.f.filter((_, i) => i !== f1 && i !== f2);
    if (new Set(clean).size >= 3) f.push(clean);
    cur = { v: cur.v, f };
  }
  return { mesh: compact(cur) };
}

/** Merge selected vertices into one at their centre. */
export function mergeAtCenter(m: MeshData, verts: number[]): OpResult {
  if (verts.length < 2) return { mesh: m };
  let c: Vec3 = [0, 0, 0];
  for (const vi of verts) c = add(c, vget(m, vi));
  c = scale(c, 1 / verts.length);
  const target = verts[0];
  const sel = new Set(verts);
  const v = m.v.slice();
  setV(v, target, c);
  const f: number[][] = [];
  for (const face of m.f) {
    const nf = face.map((x) => (sel.has(x) ? target : x)).filter((x, i, arr) => x !== arr[(i + 1) % arr.length]);
    if (new Set(nf).size >= 3) f.push(nf);
  }
  const res = compact({ v, f });
  return { mesh: res, verts: [] };
}

/** Weld vertices closer than `dist` (mm). Returns how many were removed via mesh size. */
export function mergeByDistance(m: MeshData, dist = 0.001, only?: number[]): OpResult {
  const n = vcount(m);
  const target = new Int32Array(n).map((_, i) => i);
  const cell = Math.max(dist, 1e-9) * 2;
  const grid = new Map<string, number[]>();
  const pool = only ? only : Array.from({ length: n }, (_, i) => i);
  for (const i of pool) {
    const p = vget(m, i);
    const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell), cz = Math.floor(p[2] / cell);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++) for (let dy = -1; dy <= 1 && found < 0; dy++) for (let dz = -1; dz <= 1 && found < 0; dz++) {
      const list = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) if (len(sub(vget(m, j), p)) <= dist) { found = j; break; }
    }
    if (found >= 0) target[i] = found;
    else {
      const k = `${cx},${cy},${cz}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k)!.push(i);
    }
  }
  const f: number[][] = [];
  for (const face of m.f) {
    const nf = face.map((x) => target[x]).filter((x, i, arr) => x !== arr[(i + 1) % arr.length]);
    if (new Set(nf).size >= 3) f.push(nf);
  }
  return { mesh: compact({ v: m.v, f }) };
}

export function flipFaces(m: MeshData, faceIds?: number[]): MeshData {
  const sel = faceIds ? new Set(faceIds) : null;
  return { v: m.v.slice(), f: m.f.map((face, i) => (!sel || sel.has(i) ? face.slice().reverse() : face.slice())) };
}

/**
 * Make all faces point consistently outward: neighbours are made to agree,
 * then each connected piece is flipped if its volume comes out negative.
 */
export function recalcNormals(m: MeshData): MeshData {
  const f = m.f.map((x) => x.slice());
  const edges = buildEdges({ v: m.v, f });
  const visited = new Uint8Array(f.length);
  const hasDirected = (face: number[], a: number, b: number) => {
    const i = face.indexOf(a);
    return i >= 0 && face[(i + 1) % face.length] === b;
  };
  for (let s = 0; s < f.length; s++) {
    if (visited[s]) continue;
    const comp: number[] = [];
    const stack = [s];
    visited[s] = 1;
    while (stack.length) {
      const fi = stack.pop()!;
      comp.push(fi);
      const face = f[fi];
      for (let i = 0; i < face.length; i++) {
        const a = face[i], b = face[(i + 1) % face.length];
        const e = edges.get(edgeKey(a, b))!;
        for (const g of e.faces) {
          if (g === fi || visited[g]) continue;
          // neighbour must use the edge as b->a; if it also has a->b, flip it
          if (hasDirected(f[g], a, b)) f[g] = f[g].slice().reverse();
          visited[g] = 1;
          stack.push(g);
        }
      }
    }
    // orientation of the component by signed volume
    let vol = 0;
    for (const fi of comp) for (const [a, b, c] of triangulateFace(m, f[fi])) {
      vol += dot(vget(m, a), cross(vget(m, b), vget(m, c)));
    }
    if (vol < 0) for (const fi of comp) f[fi] = f[fi].slice().reverse();
  }
  return { v: m.v.slice(), f };
}

export function triangulateMesh(m: MeshData, faceIds?: number[]): MeshData {
  const sel = faceIds ? new Set(faceIds) : null;
  const f: number[][] = [];
  m.f.forEach((face, i) => {
    if (face.length > 3 && (!sel || sel.has(i))) for (const t of triangulateFace(m, face)) f.push([...t]);
    else f.push(face.slice());
  });
  return { v: m.v.slice(), f };
}

/**
 * Fill: make a face from the selected vertices (ordered around their centre),
 * or close the hole whose boundary contains them.
 */
export function fill(m: MeshData, verts: number[]): OpResult {
  if (verts.length < 3) return { mesh: m };
  // If all selected verts are on boundary edges forming a loop, follow it
  const edges = buildEdges(m);
  const sel = new Set(verts);
  const nextOf = new Map<number, number>();
  m.f.forEach((face) => {
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      const e = edges.get(edgeKey(a, b))!;
      if (e.faces.length === 1 && sel.has(a) && sel.has(b)) nextOf.set(b, a); // reversed so the new face is outward
    }
  });
  let face: number[] = [];
  if (nextOf.size === sel.size) {
    const start = verts[0];
    let cur = start;
    for (let g = 0; g <= sel.size; g++) {
      face.push(cur);
      const n = nextOf.get(cur);
      if (n === undefined || n === start) break;
      cur = n;
    }
    if (face.length !== sel.size) face = [];
  }
  if (!face.length) {
    // order by angle around the centroid in the best-fit plane
    let c: Vec3 = [0, 0, 0];
    for (const vi of verts) c = add(c, vget(m, vi));
    c = scale(c, 1 / verts.length);
    let n: Vec3 = [0, 0, 0];
    for (let i = 0; i < verts.length; i++) {
      const a = sub(vget(m, verts[i]), c), b = sub(vget(m, verts[(i + 1) % verts.length]), c);
      const cr = cross(a, b);
      n = add(n, dot(cr, n) < 0 ? scale(cr, -1) : cr);
    }
    n = norm(len(n) > 0 ? n : [0, 0, 1]);
    const ref = norm(sub(vget(m, verts[0]), c));
    const ref2 = cross(n, ref);
    face = verts.slice().sort((x, y) => {
      const px = sub(vget(m, x), c), py = sub(vget(m, y), c);
      return Math.atan2(dot(px, ref2), dot(px, ref)) - Math.atan2(dot(py, ref2), dot(py, ref));
    });
  }
  const f = m.f.map((x) => x.slice());
  f.push(face);
  return { mesh: { v: m.v.slice(), f }, faces: [f.length - 1], verts };
}

/** Duplicate selected faces (as a separate piece, not connected). */
export function duplicateFaces(m: MeshData, faceIds: number[]): OpResult {
  const v = m.v.slice();
  const f = m.f.map((x) => x.slice());
  const map = new Map<number, number>();
  const out: number[] = [];
  for (const fi of faceIds) {
    f.push(m.f[fi].map((x) => {
      if (!map.has(x)) { map.set(x, v.length / 3); v.push(...vget(m, x)); }
      return map.get(x)!;
    }));
    out.push(f.length - 1);
  }
  return { mesh: { v, f }, faces: out, verts: [...map.values()] };
}

/** Separate the selected faces into their own mesh. Returns [rest, separated]. */
export function splitOff(m: MeshData, faceIds: number[]): [MeshData, MeshData] {
  const sel = new Set(faceIds);
  return [
    compact({ v: m.v, f: m.f.filter((_, i) => !sel.has(i)) }),
    compact({ v: m.v, f: m.f.filter((_, i) => sel.has(i)) }),
  ];
}

/**
 * Bevel (chamfer) selected edges with `width`. Each selected edge between two
 * faces is replaced by a flat strip (`segments` > 1 gives a rounded profile).
 * Implementation: each face touching a bevelled edge gets that edge pulled in
 * by `width` across the face, and new strips fill the gaps. Corner vertices
 * where three bevelled edges meet get a patch polygon.
 */
export function bevelEdges(m: MeshData, edgesIn: [number, number][], width: number, segments = 1): OpResult {
  const edges = buildEdges(m);
  const selKeys = new Set<number>();
  for (const [a, b] of edgesIn) {
    const e = edges.get(edgeKey(a, b));
    if (e && e.faces.length === 2) selKeys.add(edgeKey(a, b));
  }
  if (!selKeys.size) return { mesh: m };
  segments = Math.max(1, Math.round(segments));
  const v = m.v.slice();
  const newV = (p: Vec3) => { const id = v.length / 3; v.push(p[0], p[1], p[2]); return id; };
  // For every (face, corner vertex) we compute a replacement vertex id.
  // Key: face*N + vertex
  const N = vcount(m) + 1;
  const corner = new Map<number, number>();
  const cornerKey = (fi: number, vi: number) => fi * N + vi;
  // per-vertex: are any incident edges bevelled?
  const vBev = new Map<number, number>();
  for (const k of selKeys) {
    const e = edges.get(k)!;
    vBev.set(e.a, (vBev.get(e.a) || 0) + 1);
    vBev.set(e.b, (vBev.get(e.b) || 0) + 1);
  }
  const faces = m.f;
  faces.forEach((face, fi) => {
    const k = face.length;
    for (let i = 0; i < k; i++) {
      const vi = face[i];
      if (!vBev.has(vi)) continue;
      const prev = face[(i + k - 1) % k], next = face[(i + 1) % k];
      const bPrev = selKeys.has(edgeKey(prev, vi)), bNext = selKeys.has(edgeKey(vi, next));
      const p = vget(m, vi);
      const dPrev = norm(sub(vget(m, prev), p)), dNext = norm(sub(vget(m, next), p));
      let q: Vec3 = p;
      if (bPrev && bNext) {
        // move inward along the bisector so both edges are offset by width
        const n = faceNormal(m, face);
        const in1 = norm(cross(n, scale(dPrev, -1))), in2 = norm(cross(n, dNext));
        const miter = norm(add(in1, in2));
        const d = dot(miter, in1);
        q = add(p, scale(miter, width / (Math.abs(d) > 0.1 ? d : 1)));
      } else if (bPrev) {
        // slide along the next edge so the prev edge is offset by width
        const n = faceNormal(m, face);
        const inward = norm(cross(n, scale(dPrev, -1)));
        const s = dot(dNext, inward);
        q = add(p, scale(dNext, width / (Math.abs(s) > 0.05 ? s : 1)));
      } else if (bNext) {
        const n = faceNormal(m, face);
        const inward = norm(cross(n, dNext));
        const s = dot(dPrev, inward);
        q = add(p, scale(dPrev, width / (Math.abs(s) > 0.05 ? s : 1)));
      } else {
        // this face only touches the bevel at a corner: it keeps an
        // intermediate vertex. Find the bevelled edge(s) around vi and slide
        // along them – handled via the shared "slide" vertices below.
        continue;
      }
      corner.set(cornerKey(fi, vi), newV(q));
    }
  });
  // vertex slide points: for a bevelled vertex, faces that don't touch a
  // bevelled edge at that vertex keep the original vertex but the outline
  // must include the slide points of neighbouring faces. We handle this by
  // giving such faces the slide vertex from the neighbour across each of its
  // two edges at vi.
  const findFaceAcross = (fi: number, a: number, b: number) => {
    const e = edges.get(edgeKey(a, b));
    return e ? e.faces.find((g) => g !== fi) : undefined;
  };
  const f: number[][] = [];
  faces.forEach((face, fi) => {
    const k = face.length;
    const out: number[] = [];
    for (let i = 0; i < k; i++) {
      const vi = face[i];
      const id = corner.get(cornerKey(fi, vi));
      if (id !== undefined) { out.push(id); continue; }
      if (!vBev.has(vi)) { out.push(vi); continue; }
      // face touches bevelled vertex only at the corner: use neighbours' points
      const prev = face[(i + k - 1) % k], next = face[(i + 1) % k];
      const gPrev = findFaceAcross(fi, prev, vi), gNext = findFaceAcross(fi, vi, next);
      const pPrev = gPrev !== undefined ? corner.get(cornerKey(gPrev, vi)) : undefined;
      const pNext = gNext !== undefined ? corner.get(cornerKey(gNext, vi)) : undefined;
      if (pPrev !== undefined) out.push(pPrev);
      if (pNext !== undefined && pNext !== pPrev) out.push(pNext);
      if (pPrev === undefined && pNext === undefined) out.push(vi);
    }
    f.push(out);
  });
  // strips along each bevelled edge
  const stripFaces: number[] = [];
  for (const k of selKeys) {
    const e = edges.get(k)!;
    const [f1, f2] = e.faces;
    // orientation: in f1 the edge runs a->b in some direction
    const F1 = faces[f1];
    const ia = F1.indexOf(e.a);
    const forward = F1[(ia + 1) % F1.length] === e.b;
    const [s, t] = forward ? [e.a, e.b] : [e.b, e.a]; // f1 has s->t
    const s1 = corner.get(cornerKey(f1, s))!, t1 = corner.get(cornerKey(f1, t))!;
    const s2 = corner.get(cornerKey(f2, s))!, t2 = corner.get(cornerKey(f2, t))!;
    if (segments === 1) {
      stripFaces.push(f.length);
      f.push([t1, s1, s2, t2]);
    } else {
      // rounded profile: quadratic Bezier between the two offset lines with the original edge as control
      const ps = vget(m, s), pt = vget(m, t);
      const rowS: number[] = [s1], rowT: number[] = [t1];
      for (let j = 1; j < segments; j++) {
        const u = j / segments;
        const bez = (p0: Vec3, c: Vec3, p1: Vec3) => add(add(scale(p0, (1 - u) * (1 - u)), scale(c, 2 * u * (1 - u))), scale(p1, u * u));
        rowS.push(newV(bez(vget({ v, f: [] }, s1), ps, vget({ v, f: [] }, s2))));
        rowT.push(newV(bez(vget({ v, f: [] }, t1), pt, vget({ v, f: [] }, t2))));
      }
      rowS.push(s2); rowT.push(t2);
      for (let j = 0; j < segments; j++) {
        stripFaces.push(f.length);
        f.push([rowT[j], rowS[j], rowS[j + 1], rowT[j + 1]]);
      }
    }
  }
  // corner patches: around each bevelled vertex with 2+ bevelled edges, the
  // corner points of the faces form a hole; fill it using boundary walk.
  let res: MeshData = compact({ v, f });
  const holes = findBoundaryLoops(res);
  const extra: number[][] = [];
  for (const loop of holes) if (loop.length >= 3 && loop.length <= 3 + segments * 6) extra.push(loop);
  res = { v: res.v, f: [...res.f, ...extra] };
  return { mesh: res, faces: stripFaces };
}

/** Closed boundary loops (holes) of a mesh, as vertex lists oriented to fill outward. */
export function findBoundaryLoops(m: MeshData): number[][] {
  const edges = buildEdges(m);
  const nextOf = new Map<number, number>();
  m.f.forEach((face) => {
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      if (edges.get(edgeKey(a, b))!.faces.length === 1) nextOf.set(b, a);
    }
  });
  const loops: number[][] = [];
  const seen = new Set<number>();
  for (const start of nextOf.keys()) {
    if (seen.has(start)) continue;
    const loop: number[] = [];
    let cur = start;
    for (let g = 0; g < 100000; g++) {
      if (seen.has(cur)) break;
      seen.add(cur);
      loop.push(cur);
      const n = nextOf.get(cur);
      if (n === undefined) break;
      cur = n;
    }
    if (cur === start && loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/** Laplacian smoothing of the selected vertices (or all). */
export function smoothVerts(m: MeshData, factor = 0.5, iterations = 1, only?: number[]): MeshData {
  let cur = m;
  const edges = buildEdges(m);
  const nb: number[][] = Array.from({ length: vcount(m) }, () => []);
  const boundary = new Uint8Array(vcount(m));
  edges.forEach((e) => { nb[e.a].push(e.b); nb[e.b].push(e.a); if (e.faces.length < 2) { boundary[e.a] = 1; boundary[e.b] = 1; } });
  const list = only ?? Array.from({ length: vcount(m) }, (_, i) => i);
  for (let it = 0; it < iterations; it++) {
    const v = cur.v.slice();
    for (const i of list) {
      if (!nb[i].length || boundary[i]) continue;
      let c: Vec3 = [0, 0, 0];
      for (const j of nb[i]) c = add(c, vget(cur, j));
      c = scale(c, 1 / nb[i].length);
      setV(v, i, lerp(vget(cur, i), c, factor));
    }
    cur = { v, f: cur.f };
  }
  return { v: cur.v, f: cur.f.map((x) => x.slice()) };
}

/** Select linked: all faces/verts connected to the given vertices. */
export function linkedVerts(m: MeshData, seed: number[]): number[] {
  const vf = vertexFaces(m);
  const seen = new Set<number>(seed);
  const stack = [...seed];
  while (stack.length) {
    const vi = stack.pop()!;
    for (const fi of vf[vi]) for (const x of m.f[fi]) if (!seen.has(x)) { seen.add(x); stack.push(x); }
  }
  return [...seen];
}

/** Edge loop through a quad mesh, starting at an edge. Returns edges. */
export function edgeLoop(m: MeshData, a: number, b: number): [number, number][] {
  const edges = buildEdges(m);
  const vf = vertexFaces(m);
  const out: [number, number][] = [[a, b]];
  const seen = new Set<number>([edgeKey(a, b)]);
  const step = (from: number, to: number) => {
    let pa = from, pb = to;
    for (let g = 0; g < 100000; g++) {
      // at pb, valence must be 4 for a clean loop
      const incident = [...edges.values()].length ? null : null; void incident;
      const fs = vf[pb];
      if (fs.length !== 4) return;
      // faces adjacent to edge (pa,pb)
      const e = edges.get(edgeKey(pa, pb));
      if (!e) return;
      // next edge: the edge at pb that shares no face with (pa,pb)
      const nbs = new Set<number>();
      for (const fi of fs) { const face = m.f[fi]; const i = face.indexOf(pb); nbs.add(face[(i + 1) % face.length]); nbs.add(face[(i + face.length - 1) % face.length]); }
      let next = -1;
      for (const c of nbs) {
        if (c === pa) continue;
        const ec = edges.get(edgeKey(pb, c));
        if (!ec) continue;
        if (ec.faces.some((x) => e.faces.includes(x))) continue;
        next = c;
      }
      if (next < 0) return;
      const k = edgeKey(pb, next);
      if (seen.has(k)) return;
      seen.add(k);
      out.push([pb, next]);
      pa = pb; pb = next;
    }
  };
  step(a, b);
  step(b, a);
  return out;
}

/** Move vertices by an offset. */
export function translateVerts(m: MeshData, verts: Iterable<number>, d: Vec3): MeshData {
  const v = m.v.slice();
  for (const i of verts) setV(v, i, add(vget(m, i), d));
  return { v, f: m.f };
}

/** Proportional ("soft") transform: selected vertices get the full matrix, others within
 *  `radius` of the nearest selected vertex get a smoothly fading share of it. */
export function proportionalTransform(m: MeshData, e: ArrayLike<number>, sel: number[], radius: number): MeshData {
  if (!(radius > 0) || !sel.length) return transformMesh(m, e, sel);
  const n = m.v.length / 3;
  const isSel = new Uint8Array(n);
  for (const i of sel) isSel[i] = 1;
  // spatial hash of the selected vertices (cell = radius)
  const cell = radius;
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const grid = new Map<string, number[]>();
  for (const i of sel) {
    const k = key(Math.floor(m.v[i * 3] / cell), Math.floor(m.v[i * 3 + 1] / cell), Math.floor(m.v[i * 3 + 2] / cell));
    let b = grid.get(k); if (!b) grid.set(k, (b = [])); b.push(i);
  }
  const v = m.v.slice();
  const tx = (x: number, y: number, z: number): [number, number, number] => {
    const w = e[3] * x + e[7] * y + e[11] * z + e[15] || 1;
    return [(e[0] * x + e[4] * y + e[8] * z + e[12]) / w, (e[1] * x + e[5] * y + e[9] * z + e[13]) / w, (e[2] * x + e[6] * y + e[10] * z + e[14]) / w];
  };
  for (let i = 0; i < n; i++) {
    const x = m.v[i * 3], y = m.v[i * 3 + 1], z = m.v[i * 3 + 2];
    let wgt = 0;
    if (isSel[i]) wgt = 1;
    else {
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
      let best = Infinity;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        const list = grid.get(key(cx + a, cy + b, cz + c));
        if (!list) continue;
        for (const j of list) { const d = Math.hypot(m.v[j * 3] - x, m.v[j * 3 + 1] - y, m.v[j * 3 + 2] - z); if (d < best) best = d; }
      }
      if (best < radius) { const t = 1 - best / radius; wgt = t * t * (3 - 2 * t); }
    }
    if (wgt <= 0) continue;
    const p = tx(x, y, z);
    v[i * 3] = x + (p[0] - x) * wgt; v[i * 3 + 1] = y + (p[1] - y) * wgt; v[i * 3 + 2] = z + (p[2] - z) * wgt;
  }
  return { v, f: m.f.map((f) => f.slice()) };
}
