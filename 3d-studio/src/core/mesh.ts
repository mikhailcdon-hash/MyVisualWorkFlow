// Core polygon mesh used for modeling.
//
// A mesh is a flat list of vertex positions plus a list of polygon faces.
// Faces list vertex indices counter-clockwise when seen from outside, so the
// right-hand rule gives the outward normal. Meshes are treated as immutable
// values: every operation returns a new mesh. That keeps undo/redo cheap
// (history just keeps references) and makes the code easy to test.

export interface MeshData {
  /** x,y,z for each vertex, flattened. */
  v: number[];
  /** Polygons; each is a list of vertex indices (3 or more). */
  f: number[][];
}

export type Vec3 = [number, number, number];

export const emptyMesh = (): MeshData => ({ v: [], f: [] });

export const vcount = (m: MeshData) => m.v.length / 3;

export function vget(m: MeshData, i: number): Vec3 {
  return [m.v[i * 3], m.v[i * 3 + 1], m.v[i * 3 + 2]];
}

export function cloneMesh(m: MeshData): MeshData {
  return { v: m.v.slice(), f: m.f.map((f) => f.slice()) };
}

// ---- small vector helpers (plain arrays, no allocations of classes) ----
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
export const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

/** Newell's method: robust normal for any (even slightly non-planar) polygon. */
export function faceNormal(m: MeshData, face: number[]): Vec3 {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < face.length; i++) {
    const a = face[i] * 3, b = face[(i + 1) % face.length] * 3;
    const ax = m.v[a], ay = m.v[a + 1], az = m.v[a + 2];
    const bx = m.v[b], by = m.v[b + 1], bz = m.v[b + 2];
    nx += (ay - by) * (az + bz);
    ny += (az - bz) * (ax + bx);
    nz += (ax - bx) * (ay + by);
  }
  return norm([nx, ny, nz]);
}

export function faceArea(m: MeshData, face: number[]): number {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < face.length; i++) {
    const a = face[i] * 3, b = face[(i + 1) % face.length] * 3;
    const ax = m.v[a], ay = m.v[a + 1], az = m.v[a + 2];
    const bx = m.v[b], by = m.v[b + 1], bz = m.v[b + 2];
    nx += (ay - by) * (az + bz);
    ny += (az - bz) * (ax + bx);
    nz += (ax - bx) * (ay + by);
  }
  return Math.hypot(nx, ny, nz) / 2;
}

export function faceCenter(m: MeshData, face: number[]): Vec3 {
  let x = 0, y = 0, z = 0;
  for (const i of face) { x += m.v[i * 3]; y += m.v[i * 3 + 1]; z += m.v[i * 3 + 2]; }
  const n = face.length;
  return [x / n, y / n, z / n];
}

export const edgeKey = (a: number, b: number) => (a < b ? a * 4194304 + b : b * 4194304 + a);
export const edgeFromKey = (k: number): [number, number] => [Math.floor(k / 4194304), k % 4194304];

export interface EdgeInfo {
  a: number;
  b: number;
  /** faces using this edge */
  faces: number[];
}

/** Unique edges of the mesh, with the faces that use each one. */
export function buildEdges(m: MeshData): Map<number, EdgeInfo> {
  const map = new Map<number, EdgeInfo>();
  m.f.forEach((face, fi) => {
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      const k = edgeKey(a, b);
      let e = map.get(k);
      if (!e) { e = { a: Math.min(a, b), b: Math.max(a, b), faces: [] }; map.set(k, e); }
      e.faces.push(fi);
    }
  });
  return map;
}

/** For every vertex, the faces that use it. */
export function vertexFaces(m: MeshData): number[][] {
  const out: number[][] = Array.from({ length: vcount(m) }, () => []);
  m.f.forEach((face, fi) => { for (const v of face) out[v].push(fi); });
  return out;
}

export function bounds(m: MeshData): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.v.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (m.v[i + k] < min[k]) min[k] = m.v[i + k];
      if (m.v[i + k] > max[k]) max[k] = m.v[i + k];
    }
  }
  if (min[0] === Infinity) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

/**
 * Split a polygon into triangles. Quads are split along the shorter diagonal;
 * larger polygons use ear clipping in the polygon's own plane, so concave
 * faces (for example from imported data or the inset tool) still work.
 */
export function triangulateFace(m: MeshData, face: number[]): [number, number, number][] {
  const n = face.length;
  if (n === 3) return [[face[0], face[1], face[2]]];
  if (n === 4) {
    const [a, b, c, d] = face;
    const ac = len(sub(vget(m, a), vget(m, c)));
    const bd = len(sub(vget(m, b), vget(m, d)));
    return ac <= bd ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]];
  }
  // project to 2D on the dominant plane of the face normal
  const nrm = faceNormal(m, face);
  const ax = Math.abs(nrm[0]), ay = Math.abs(nrm[1]), az = Math.abs(nrm[2]);
  let i0 = 0, i1 = 1, flip = 1;
  if (ax >= ay && ax >= az) { i0 = 1; i1 = 2; flip = nrm[0] > 0 ? 1 : -1; }
  else if (ay >= az) { i0 = 2; i1 = 0; flip = nrm[1] > 0 ? 1 : -1; }
  else { i0 = 0; i1 = 1; flip = nrm[2] > 0 ? 1 : -1; }
  const pts = face.map((vi) => [m.v[vi * 3 + i0], m.v[vi * 3 + i1] * flip]);
  const idx = face.map((_, i) => i);
  const tris: [number, number, number][] = [];
  const area2 = (p: number[], q: number[], r: number[]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const inside = (p: number[], a: number[], b: number[], c: number[]) =>
    area2(a, b, p) >= -1e-12 && area2(b, c, p) >= -1e-12 && area2(c, a, p) >= -1e-12;
  let guard = 0;
  while (idx.length > 3 && guard++ < 10000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const ip = idx[(i + idx.length - 1) % idx.length], ic = idx[i], inx = idx[(i + 1) % idx.length];
      const a = pts[ip], b = pts[ic], c = pts[inx];
      if (area2(a, b, c) <= 1e-14) continue; // reflex or degenerate
      let ok = true;
      for (const j of idx) {
        if (j === ip || j === ic || j === inx) continue;
        if (inside(pts[j], a, b, c)) { ok = false; break; }
      }
      if (!ok) continue;
      tris.push([face[ip], face[ic], face[inx]]);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // fall back to a fan for whatever is left
  }
  if (idx.length >= 3) {
    for (let i = 1; i < idx.length - 1; i++) tris.push([face[idx[0]], face[idx[i]], face[idx[i + 1]]]);
  }
  return tris;
}

export interface TriangulatedMesh {
  positions: Float32Array;
  normals: Float32Array;
  /** face index for each triangle (for picking) */
  triFace: Int32Array;
}

/**
 * Build render buffers. With smoothing, normals are averaged only between
 * faces whose angle is below `smoothAngle` degrees, so hard edges stay sharp.
 */
export function triangulate(m: MeshData, smooth = false, smoothAngle = 40): TriangulatedMesh {
  const faceNormals = m.f.map((f) => faceNormal(m, f));
  const tris: number[] = [];
  const triFace: number[] = [];
  m.f.forEach((face, fi) => {
    if (face.length < 3) return;
    for (const t of triangulateFace(m, face)) { tris.push(t[0], t[1], t[2]); triFace.push(fi); }
  });
  const positions = new Float32Array(tris.length * 3);
  const normals = new Float32Array(tris.length * 3);
  let vf: number[][] | null = null;
  const cosLimit = Math.cos((smoothAngle * Math.PI) / 180);
  if (smooth) vf = vertexFaces(m);
  for (let i = 0; i < tris.length; i++) {
    const vi = tris[i];
    positions[i * 3] = m.v[vi * 3];
    positions[i * 3 + 1] = m.v[vi * 3 + 1];
    positions[i * 3 + 2] = m.v[vi * 3 + 2];
    const fi = triFace[Math.floor(i / 3)];
    let n = faceNormals[fi];
    if (vf) {
      let sx = 0, sy = 0, sz = 0;
      for (const g of vf[vi]) {
        const ng = faceNormals[g];
        if (dot(ng, n) >= cosLimit) {
          const w = faceArea(m, m.f[g]) + 1e-9;
          sx += ng[0] * w; sy += ng[1] * w; sz += ng[2] * w;
        }
      }
      n = norm([sx, sy, sz]);
    }
    normals[i * 3] = n[0]; normals[i * 3 + 1] = n[1]; normals[i * 3 + 2] = n[2];
  }
  return { positions, normals, triFace: Int32Array.from(triFace) };
}

/**
 * Build a mesh from raw triangles (for example from a file or a boolean
 * result). Vertices closer than `eps` are welded so the mesh is connected.
 */
export function fromTriangles(positions: ArrayLike<number>, index?: ArrayLike<number> | null, eps = 1e-5): MeshData {
  const v: number[] = [];
  const remap = new Map<string, number>();
  const inv = 1 / eps;
  const getId = (x: number, y: number, z: number) => {
    const key = `${Math.round(x * inv)},${Math.round(y * inv)},${Math.round(z * inv)}`;
    let id = remap.get(key);
    if (id === undefined) { id = v.length / 3; v.push(x, y, z); remap.set(key, id); }
    return id;
  };
  const count = index ? index.length : positions.length / 3;
  const ids: number[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const p = index ? index[i] : i;
    ids[i] = getId(positions[p * 3], positions[p * 3 + 1], positions[p * 3 + 2]);
  }
  const f: number[][] = [];
  for (let i = 0; i + 2 < count; i += 3) {
    const a = ids[i], b = ids[i + 1], c = ids[i + 2];
    if (a === b || b === c || a === c) continue;
    f.push([a, b, c]);
  }
  return { v, f };
}

/**
 * Merge pairs of triangles that share an edge and lie in the same plane into
 * quads. Makes imported and boolean meshes much nicer to edit.
 */
export function trisToQuads(m: MeshData, angleDeg = 1): MeshData {
  const cosLimit = Math.cos((angleDeg * Math.PI) / 180);
  const normals = m.f.map((f) => faceNormal(m, f));
  const edges = buildEdges(m);
  const used = new Uint8Array(m.f.length);
  const out: number[][] = [];
  // prefer merging across the longest edge (the "diagonal" of a quad)
  const candidates: { k: number; l: number }[] = [];
  edges.forEach((e, k) => {
    if (e.faces.length !== 2) return;
    const [f1, f2] = e.faces;
    if (m.f[f1].length !== 3 || m.f[f2].length !== 3) return;
    if (dot(normals[f1], normals[f2]) < cosLimit) return;
    candidates.push({ k, l: len(sub(vget(m, e.a), vget(m, e.b))) });
  });
  candidates.sort((x, y) => y.l - x.l);
  for (const { k } of candidates) {
    const e = edges.get(k)!;
    const [f1, f2] = e.faces;
    if (used[f1] || used[f2]) continue;
    const t1 = m.f[f1], t2 = m.f[f2];
    // rotate t1 so the shared edge is t1[2]->t1[0]... find the vertex in t1 not on the edge
    const o1 = t1.find((x) => x !== e.a && x !== e.b)!;
    const o2 = t2.find((x) => x !== e.a && x !== e.b)!;
    const i = t1.indexOf(o1);
    const q = [o1, t1[(i + 1) % 3], o2, t1[(i + 2) % 3]];
    // only accept convex quads
    const n = normals[f1];
    let convex = true;
    for (let j = 0; j < 4; j++) {
      const p0 = vget(m, q[j]), p1 = vget(m, q[(j + 1) % 4]), p2 = vget(m, q[(j + 2) % 4]);
      if (dot(cross(sub(p1, p0), sub(p2, p1)), n) <= 1e-12) { convex = false; break; }
    }
    if (!convex) continue;
    used[f1] = used[f2] = 1;
    out.push(q);
  }
  m.f.forEach((f, i) => { if (!used[i]) out.push(f.slice()); });
  return { v: m.v.slice(), f: out };
}

/** Remove vertices no face uses, renumbering faces. */
export function compact(m: MeshData): MeshData {
  const n = vcount(m);
  const usedV = new Int32Array(n).fill(-1);
  const v: number[] = [];
  const f = m.f.map((face) => face.map((i) => {
    if (usedV[i] < 0) { usedV[i] = v.length / 3; v.push(m.v[i * 3], m.v[i * 3 + 1], m.v[i * 3 + 2]); }
    return usedV[i];
  }));
  return { v, f };
}

/** Apply a 4x4 column-major matrix (like THREE.Matrix4.elements) to all vertices. */
export function transformMesh(m: MeshData, e: ArrayLike<number>, verts?: Iterable<number>): MeshData {
  const v = m.v.slice();
  const apply = (i: number) => {
    const x = m.v[i * 3], y = m.v[i * 3 + 1], z = m.v[i * 3 + 2];
    const w = e[3] * x + e[7] * y + e[11] * z + e[15] || 1;
    v[i * 3] = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w;
    v[i * 3 + 1] = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w;
    v[i * 3 + 2] = (e[2] * x + e[6] * y + e[10] * z + e[14]) / w;
  };
  if (verts) for (const i of verts) apply(i);
  else for (let i = 0; i < vcount(m); i++) apply(i);
  // a mirroring matrix turns faces inside-out; flip them back
  const det = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5]);
  const f = det < 0 && !verts ? m.f.map((x) => x.slice().reverse()) : m.f.map((x) => x.slice());
  return { v, f };
}

/** Combine several meshes into one (no welding). */
export function mergeMeshes(list: MeshData[]): MeshData {
  const v: number[] = [];
  const f: number[][] = [];
  for (const m of list) {
    const off = v.length / 3;
    for (const x of m.v) v.push(x);
    for (const face of m.f) f.push(face.map((i) => i + off));
  }
  return { v, f };
}

/** Signed volume (positive for a closed mesh with outward faces). In mm³ when units are mm. */
export function volume(m: MeshData): number {
  let vol = 0;
  for (const face of m.f) {
    for (const [a, b, c] of triangulateFace(m, face)) {
      const p = vget(m, a), q = vget(m, b), r = vget(m, c);
      vol += dot(p, cross(q, r)) / 6;
    }
  }
  return vol;
}

export function surfaceArea(m: MeshData): number {
  let s = 0;
  for (const face of m.f) s += faceArea(m, face);
  return s;
}

/**
 * Repair "T-junctions": a vertex that lies in the middle of a neighbour's
 * edge (common after booleans). The vertex is inserted into that edge so the
 * surface becomes properly connected (watertight for 3D printing).
 */
export function fixTJunctions(m: MeshData, eps = 1e-4): MeshData {
  const edges = buildEdges(m);
  const open: EdgeInfo[] = [];
  const bverts = new Set<number>();
  edges.forEach((e) => { if (e.faces.length === 1) { open.push(e); bverts.add(e.a); bverts.add(e.b); } });
  if (!open.length) return m;
  // spatial hash of boundary vertices
  const cell = 1;
  let maxLen = 0;
  for (const e of open) maxLen = Math.max(maxLen, len(sub(vget(m, e.a), vget(m, e.b))));
  const cs = Math.max(cell, maxLen / 4);
  const gridMap = new Map<string, number[]>();
  for (const vi of bverts) {
    const p = vget(m, vi);
    const k = `${Math.floor(p[0] / cs)},${Math.floor(p[1] / cs)},${Math.floor(p[2] / cs)}`;
    if (!gridMap.has(k)) gridMap.set(k, []);
    gridMap.get(k)!.push(vi);
  }
  // for each open edge, vertices strictly inside it, sorted along the edge
  const inserts = new Map<number, number[]>(); // edgeKey -> verts ordered from min(a,b) to max
  for (const e of open) {
    const A = vget(m, e.a), B = vget(m, e.b);
    const d = sub(B, A);
    const L2 = dot(d, d);
    if (L2 < 1e-16) continue;
    const lo = [Math.min(A[0], B[0]), Math.min(A[1], B[1]), Math.min(A[2], B[2])];
    const hi = [Math.max(A[0], B[0]), Math.max(A[1], B[1]), Math.max(A[2], B[2])];
    const found: [number, number][] = [];
    for (let x = Math.floor((lo[0] - eps) / cs); x <= Math.floor((hi[0] + eps) / cs); x++)
      for (let y = Math.floor((lo[1] - eps) / cs); y <= Math.floor((hi[1] + eps) / cs); y++)
        for (let z = Math.floor((lo[2] - eps) / cs); z <= Math.floor((hi[2] + eps) / cs); z++) {
          const list = gridMap.get(`${x},${y},${z}`);
          if (!list) continue;
          for (const vi of list) {
            if (vi === e.a || vi === e.b) continue;
            const P = vget(m, vi);
            const t = dot(sub(P, A), d) / L2;
            if (t <= 1e-6 || t >= 1 - 1e-6) continue;
            const Q = add(A, scale(d, t));
            if (len(sub(P, Q)) <= eps) found.push([t, vi]);
          }
        }
    if (found.length) {
      found.sort((p, q) => p[0] - q[0]);
      inserts.set(edgeKey(e.a, e.b), found.map((x) => x[1]));
    }
  }
  if (!inserts.size) return m;
  const f = m.f.map((face) => {
    const out: number[] = [];
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      out.push(a);
      const ins = inserts.get(edgeKey(a, b));
      if (ins) {
        // stored in order from e.a (min) to e.b (max)
        if (a < b) out.push(...ins); else out.push(...ins.slice().reverse());
      }
    }
    return out;
  });
  return { v: m.v.slice(), f };
}
