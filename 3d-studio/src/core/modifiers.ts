// Non-destructive modifiers. An object keeps its original mesh and a stack of
// modifiers; the shape you see (and export) is the result of running the
// stack from top to bottom. Changing a setting re-runs the stack.

import { MeshData, Vec3, bounds, mergeMeshes, transformMesh, vget, add, scale, norm, faceNormal, buildEdges, dot, vcount } from './mesh';
import { subdivide, mergeByDistance, smoothVerts, triangulateMesh, bevelEdges, flipFaces, findBoundaryLoops } from './meshops';

export type ModifierType =
  | 'subdivision' | 'mirror' | 'array' | 'radialArray' | 'solidify' | 'bevel' | 'smooth'
  | 'triangulate' | 'boolean' | 'twist' | 'taper' | 'weld';

export interface ModifierBase { id: string; type: ModifierType; enabled: boolean; name?: string }
export interface SubdivisionMod extends ModifierBase { type: 'subdivision'; levels: number; smooth: boolean }
export interface MirrorMod extends ModifierBase { type: 'mirror'; x: boolean; y: boolean; z: boolean; merge: boolean; mergeDist: number }
export interface ArrayMod extends ModifierBase { type: 'array'; count: number; relative: boolean; offset: Vec3; merge: boolean }
export interface RadialArrayMod extends ModifierBase { type: 'radialArray'; count: number; axis: 'x' | 'y' | 'z'; angle: number; radius: number }
export interface SolidifyMod extends ModifierBase { type: 'solidify'; thickness: number }
export interface BevelMod extends ModifierBase { type: 'bevel'; width: number; segments: number; angle: number }
export interface SmoothMod extends ModifierBase { type: 'smooth'; factor: number; iterations: number }
export interface TriangulateMod extends ModifierBase { type: 'triangulate' }
export interface BooleanMod extends ModifierBase { type: 'boolean'; op: 'union' | 'subtract' | 'intersect'; target: string | null }
export interface TwistMod extends ModifierBase { type: 'twist'; angle: number; axis: 'x' | 'y' | 'z' }
export interface TaperMod extends ModifierBase { type: 'taper'; factor: number; axis: 'x' | 'y' | 'z' }
export interface WeldMod extends ModifierBase { type: 'weld'; distance: number }

export type Modifier =
  | SubdivisionMod | MirrorMod | ArrayMod | RadialArrayMod | SolidifyMod | BevelMod | SmoothMod
  | TriangulateMod | BooleanMod | TwistMod | TaperMod | WeldMod;

export const MODIFIER_LABELS: Record<ModifierType, string> = {
  subdivision: 'Subdivision Surface', mirror: 'Mirror', array: 'Array', radialArray: 'Radial Array',
  solidify: 'Solidify', bevel: 'Bevel', smooth: 'Smooth', triangulate: 'Triangulate', boolean: 'Boolean',
  twist: 'Twist', taper: 'Taper', weld: 'Weld',
};

export function defaultModifier(type: ModifierType, id: string): Modifier {
  const base = { id, enabled: true };
  switch (type) {
    case 'subdivision': return { ...base, type, levels: 2, smooth: true };
    case 'mirror': return { ...base, type, x: true, y: false, z: false, merge: true, mergeDist: 0.01 };
    case 'array': return { ...base, type, count: 3, relative: true, offset: [1.1, 0, 0], merge: false };
    case 'radialArray': return { ...base, type, count: 6, axis: 'z', angle: 360, radius: 0 };
    case 'solidify': return { ...base, type, thickness: 2 };
    case 'bevel': return { ...base, type, width: 1, segments: 3, angle: 30 };
    case 'smooth': return { ...base, type, factor: 0.5, iterations: 5 };
    case 'triangulate': return { ...base, type };
    case 'boolean': return { ...base, type, op: 'subtract', target: null };
    case 'twist': return { ...base, type, angle: 90, axis: 'z' };
    case 'taper': return { ...base, type, factor: 0.5, axis: 'z' };
    case 'weld': return { ...base, type, distance: 0.01 };
  }
}

export interface ModifierContext {
  /** Run a boolean between this object's current mesh and another object. */
  boolean?: (mesh: MeshData, mod: BooleanMod) => MeshData;
}

const AX = { x: 0, y: 1, z: 2 } as const;

export function applyModifier(m: MeshData, mod: Modifier, ctx: ModifierContext = {}): MeshData {
  switch (mod.type) {
    case 'subdivision':
      return subdivide(m, Math.max(0, Math.min(5, Math.round(mod.levels))), mod.smooth);
    case 'mirror': {
      let cur = m;
      const axes: [boolean, number][] = [[mod.x, 0], [mod.y, 1], [mod.z, 2]];
      for (const [on, a] of axes) {
        if (!on) continue;
        const e = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        e[a * 5] = -1;
        const mirrored = transformMesh(cur, e);
        cur = mergeMeshes([cur, mirrored]);
        if (mod.merge) {
          // only weld vertices that sit on the mirror plane
          const onPlane: number[] = [];
          for (let i = 0; i < vcount(cur); i++) if (Math.abs(cur.v[i * 3 + a]) <= mod.mergeDist) onPlane.push(i);
          cur = mergeByDistance(cur, mod.mergeDist, onPlane).mesh;
        }
      }
      return cur;
    }
    case 'array': {
      const count = Math.max(1, Math.min(1000, Math.round(mod.count)));
      const b = bounds(m);
      const size: Vec3 = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
      const step: Vec3 = mod.relative
        ? [mod.offset[0] * size[0], mod.offset[1] * size[1], mod.offset[2] * size[2]]
        : mod.offset;
      const parts: MeshData[] = [];
      for (let i = 0; i < count; i++) {
        const e = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, step[0] * i, step[1] * i, step[2] * i, 1];
        parts.push(transformMesh(m, e));
      }
      let res = mergeMeshes(parts);
      if (mod.merge) res = mergeByDistance(res, 0.001).mesh;
      return res;
    }
    case 'radialArray': {
      const count = Math.max(1, Math.min(1000, Math.round(mod.count)));
      const parts: MeshData[] = [];
      const full = Math.abs(mod.angle) >= 359.999;
      for (let i = 0; i < count; i++) {
        const t = ((full ? i / count : count > 1 ? i / (count - 1) : 0) * mod.angle * Math.PI) / 180;
        const c = Math.cos(t), s = Math.sin(t);
        // offset first along the axis-perpendicular direction, then rotate
        let e: number[];
        const r = mod.radius;
        if (mod.axis === 'z') e = [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, c * r, s * r, 0, 1];
        else if (mod.axis === 'y') e = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, s * r, 0, c * r, 1];
        else e = [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, c * r, s * r, 1];
        parts.push(transformMesh(m, e));
      }
      return mergeMeshes(parts);
    }
    case 'solidify':
      return solidify(m, mod.thickness);
    case 'bevel': {
      const edges = buildEdges(m);
      const cosLimit = Math.cos((mod.angle * Math.PI) / 180);
      const normals = m.f.map((f) => faceNormal(m, f));
      const list: [number, number][] = [];
      edges.forEach((e) => {
        if (e.faces.length === 2 && dot(normals[e.faces[0]], normals[e.faces[1]]) < cosLimit) list.push([e.a, e.b]);
      });
      if (!list.length || mod.width <= 0) return m;
      try { return bevelEdges(m, list, mod.width, mod.segments).mesh; } catch { return m; }
    }
    case 'smooth':
      return smoothVerts(m, mod.factor, Math.max(0, Math.min(200, Math.round(mod.iterations))));
    case 'triangulate':
      return triangulateMesh(m);
    case 'weld':
      return mergeByDistance(m, mod.distance).mesh;
    case 'boolean':
      return ctx.boolean && mod.target ? ctx.boolean(m, mod) : m;
    case 'twist': {
      const a = AX[mod.axis];
      const b = bounds(m);
      const lo = b.min[a], hi = b.max[a];
      const span = hi - lo || 1;
      const v = m.v.slice();
      const u = (a + 1) % 3, w = (a + 2) % 3;
      for (let i = 0; i < v.length; i += 3) {
        const t = ((v[i + a] - lo) / span - 0.5) * (mod.angle * Math.PI) / 180;
        const c = Math.cos(t), s = Math.sin(t);
        const x = v[i + u], y = v[i + w];
        v[i + u] = x * c - y * s;
        v[i + w] = x * s + y * c;
      }
      return { v, f: m.f };
    }
    case 'taper': {
      const a = AX[mod.axis];
      const b = bounds(m);
      const lo = b.min[a], hi = b.max[a];
      const span = hi - lo || 1;
      const v = m.v.slice();
      const u = (a + 1) % 3, w = (a + 2) % 3;
      for (let i = 0; i < v.length; i += 3) {
        const t = (v[i + a] - lo) / span;
        const k = 1 + (mod.factor - 1) * t;
        v[i + u] *= k; v[i + w] *= k;
      }
      return { v, f: m.f };
    }
  }
}

/** Give a surface thickness: offset a copy inward and join the open edges. */
/** Offset direction for each vertex so that every adjacent face moves by exactly 1
 *  (least squares over the distinct face normals; exact at box corners and edges). */
export function evenOffsetDirs(m: MeshData): Vec3[] {
  const n = vcount(m);
  const normals: Vec3[][] = Array.from({ length: n }, () => []);
  for (const f of m.f) {
    const fn = norm(faceNormal(m, f));
    if (!isFinite(fn[0]) || (fn[0] === 0 && fn[1] === 0 && fn[2] === 0)) continue;
    for (const vi of f) {
      const list = normals[vi];
      if (!list.some((q) => q[0] * fn[0] + q[1] * fn[1] + q[2] * fn[2] > 0.9999)) list.push(fn);
    }
  }
  return normals.map((list) => {
    if (!list.length) return [0, 0, 0] as Vec3;
    const A = [1e-7, 0, 0, 0, 1e-7, 0, 0, 0, 1e-7];
    const b: Vec3 = [0, 0, 0];
    for (const q of list) {
      for (let r = 0; r < 3; r++) { b[r] += q[r]; for (let c = 0; c < 3; c++) A[r * 3 + c] += q[r] * q[c]; }
    }
    const det = A[0] * (A[4] * A[8] - A[5] * A[7]) - A[1] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * A[7] - A[4] * A[6]);
    let o: Vec3;
    if (Math.abs(det) < 1e-16) o = norm(b);
    else {
      const inv = [
        A[4] * A[8] - A[5] * A[7], A[2] * A[7] - A[1] * A[8], A[1] * A[5] - A[2] * A[4],
        A[5] * A[6] - A[3] * A[8], A[0] * A[8] - A[2] * A[6], A[2] * A[3] - A[0] * A[5],
        A[3] * A[7] - A[4] * A[6], A[1] * A[6] - A[0] * A[7], A[0] * A[4] - A[1] * A[3],
      ].map((x) => x / det);
      o = [inv[0] * b[0] + inv[1] * b[1] + inv[2] * b[2], inv[3] * b[0] + inv[4] * b[1] + inv[5] * b[2], inv[6] * b[0] + inv[7] * b[1] + inv[8] * b[2]];
    }
    const L = Math.hypot(o[0], o[1], o[2]);
    if (L > 3) o = scale(o, 3 / L);
    return o;
  });
}

export function solidify(m: MeshData, thickness: number): MeshData {
  const n = vcount(m);
  const dirs = evenOffsetDirs(m);
  const inner: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = add(vget(m, i), scale(dirs[i], -thickness));
    inner.push(p[0], p[1], p[2]);
  }
  const back = flipFaces({ v: inner, f: m.f });
  const res = mergeMeshes([m, back]);
  // rim: connect boundary loops of the outer shell with their inner copies
  const loops = findBoundaryLoops(m);
  for (const loop of loops) {
    // loop is oriented for filling (reverse of face direction)
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      res.f.push([a, b, b + n, a + n]);
    }
  }
  return res;
}

export function evaluateModifiers(m: MeshData, mods: Modifier[], ctx: ModifierContext = {}): MeshData {
  let cur = m;
  for (const mod of mods) {
    if (!mod.enabled) continue;
    try { cur = applyModifier(cur, mod, ctx); } catch (e) { console.warn('modifier failed', mod.type, e); }
  }
  return cur;
}
