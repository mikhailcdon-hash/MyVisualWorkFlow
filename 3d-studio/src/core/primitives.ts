// Parametric starting shapes. All sizes are in millimetres. Every shape is
// centred on its origin (so it rotates and scales around its middle) and
// built with clean quads where possible, so it is pleasant to edit later.

import { MeshData } from './mesh';

export type PrimitiveKind =
  | 'box' | 'roundedBox' | 'cylinder' | 'cone' | 'sphere' | 'icosphere' | 'torus'
  | 'plane' | 'pyramid' | 'wedge' | 'tube' | 'star' | 'heart';

export interface ParamSpec {
  key: string;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  unit?: 'mm' | '°' | '';
}

export interface PrimitiveDef {
  kind: PrimitiveKind;
  label: string;
  params: ParamSpec[];
  defaults: Record<string, number>;
  build: (p: Record<string, number>) => MeshData;
}

const mm = (key: string, label: string, min = 0.01): ParamSpec => ({ key, label, min, step: 1, unit: 'mm' });
const segs = (key: string, label: string, min = 3, max = 256): ParamSpec => ({ key, label, min, max, step: 1, integer: true, unit: '' });

export function grid(w: number, d: number, nx = 1, ny = 1): MeshData {
  const v: number[] = [];
  const f: number[][] = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) v.push(-w / 2 + (w * i) / nx, -d / 2 + (d * j) / ny, 0);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = j * (nx + 1) + i;
    f.push([a, a + 1, a + nx + 2, a + nx + 1]);
  }
  return { v, f };
}

export function box(w: number, d: number, h: number): MeshData {
  const x = w / 2, y = d / 2, z = h / 2;
  return {
    v: [-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z, -x, -y, z, x, -y, z, x, y, z, -x, y, z],
    f: [
      [0, 3, 2, 1], // bottom (-z)
      [4, 5, 6, 7], // top (+z)
      [0, 1, 5, 4], // front (-y)
      [1, 2, 6, 5], // right (+x)
      [2, 3, 7, 6], // back (+y)
      [3, 0, 4, 7], // left (-x)
    ],
  };
}

/** Generic "lathe": rings of (radius, z) profile points revolved around Z. */
function revolve(profile: [number, number][], n: number, capBottom: boolean, capTop: boolean): MeshData {
  const v: number[] = [];
  const f: number[][] = [];
  const ringStart: number[] = [];
  for (const [r, z] of profile) {
    if (r <= 1e-9) {
      ringStart.push(-(v.length / 3) - 1); // marker: single pole vertex
      v.push(0, 0, z);
      continue;
    }
    ringStart.push(v.length / 3);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      v.push(Math.cos(a) * r, Math.sin(a) * r, z);
    }
  }
  const idx = (ring: number, i: number) => {
    const s = ringStart[ring];
    return s < 0 ? -s - 1 : s + (i % n);
  };
  for (let k = 0; k < profile.length - 1; k++) {
    const pa = ringStart[k] < 0, pb = ringStart[k + 1] < 0;
    for (let i = 0; i < n; i++) {
      if (pa && pb) continue;
      if (pa) f.push([idx(k, 0), idx(k + 1, i), idx(k + 1, i + 1)]);
      else if (pb) f.push([idx(k, i), idx(k, i + 1), idx(k + 1, 0)]);
      else f.push([idx(k, i), idx(k, i + 1), idx(k + 1, i + 1), idx(k + 1, i)]);
    }
  }
  if (capBottom && ringStart[0] >= 0) {
    const s = ringStart[0];
    f.push(Array.from({ length: n }, (_, i) => s + n - 1 - i));
  }
  const last = profile.length - 1;
  if (capTop && ringStart[last] >= 0) {
    const s = ringStart[last];
    f.push(Array.from({ length: n }, (_, i) => s + i));
  }
  return { v, f };
}

export function cylinder(r: number, h: number, n: number): MeshData {
  return revolve([[r, -h / 2], [r, h / 2]], n, true, true);
}

export function cone(r1: number, r2: number, h: number, n: number): MeshData {
  return revolve([[r1, -h / 2], [r2, h / 2]], n, true, true);
}

export function uvSphere(r: number, n: number, rings: number): MeshData {
  const prof: [number, number][] = [];
  for (let i = 0; i <= rings; i++) {
    const t = -Math.PI / 2 + (Math.PI * i) / rings;
    prof.push([i === 0 || i === rings ? 0 : Math.cos(t) * r, Math.sin(t) * r]);
  }
  return revolve(prof, n, false, false);
}

export function icosphere(r: number, sub: number): MeshData {
  const t = (1 + Math.sqrt(5)) / 2;
  let v: number[] = [-1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, 0, 0, -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, t, 0, -1, t, 0, 1, -t, 0, -1, -t, 0, 1];
  let f: number[][] = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  for (let s = 0; s < sub; s++) {
    const cache = new Map<string, number>();
    const mid = (a: number, b: number) => {
      const k = a < b ? `${a}_${b}` : `${b}_${a}`;
      let id = cache.get(k);
      if (id === undefined) {
        id = v.length / 3;
        v.push((v[a * 3] + v[b * 3]) / 2, (v[a * 3 + 1] + v[b * 3 + 1]) / 2, (v[a * 3 + 2] + v[b * 3 + 2]) / 2);
        cache.set(k, id);
      }
      return id;
    };
    const nf: number[][] = [];
    for (const [a, b, c] of f) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    f = nf;
  }
  for (let i = 0; i < v.length; i += 3) {
    const l = Math.hypot(v[i], v[i + 1], v[i + 2]);
    v[i] = (v[i] / l) * r; v[i + 1] = (v[i + 1] / l) * r; v[i + 2] = (v[i + 2] / l) * r;
  }
  return { v, f };
}

export function torus(R: number, r: number, n: number, m: number): MeshData {
  const v: number[] = [];
  const f: number[][] = [];
  for (let i = 0; i < n; i++) {
    const u = (i / n) * Math.PI * 2;
    for (let j = 0; j < m; j++) {
      const w = (j / m) * Math.PI * 2;
      const rr = R + Math.cos(w) * r;
      v.push(Math.cos(u) * rr, Math.sin(u) * rr, Math.sin(w) * r);
    }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const a = i * m + j, b = ((i + 1) % n) * m + j;
    const c = ((i + 1) % n) * m + ((j + 1) % m), d = i * m + ((j + 1) % m);
    f.push([a, b, c, d]);
  }
  return { v, f };
}

export function pyramid(w: number, d: number, h: number): MeshData {
  const x = w / 2, y = d / 2, z = h / 2;
  return {
    v: [-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z, 0, 0, z],
    f: [[0, 3, 2, 1], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]],
  };
}

export function wedge(w: number, d: number, h: number): MeshData {
  // a ramp: full height at -y, zero height at +y
  const x = w / 2, y = d / 2, z = h / 2;
  return {
    v: [-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z, -x, -y, z, x, -y, z],
    f: [[0, 3, 2, 1], [0, 1, 5, 4], [1, 2, 5], [3, 0, 4], [4, 5, 2, 3]],
  };
}

export function tube(ro: number, ri: number, h: number, n: number): MeshData {
  ri = Math.min(ri, ro - 0.01);
  const v: number[] = [];
  const f: number[][] = [];
  // rings: 0 outer-bottom, 1 outer-top, 2 inner-top, 3 inner-bottom
  const rings: [number, number][] = [[ro, -h / 2], [ro, h / 2], [ri, h / 2], [ri, -h / 2]];
  for (const [r, z] of rings) for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    v.push(Math.cos(a) * r, Math.sin(a) * r, z);
  }
  for (let k = 0; k < 4; k++) {
    const k2 = (k + 1) % 4;
    for (let i = 0; i < n; i++) {
      const i2 = (i + 1) % n;
      f.push([k * n + i, k * n + i2, k2 * n + i2, k2 * n + i]);
    }
  }
  return { v, f };
}

/** Rounded box: a box whose edges and corners are rounded with radius r. */
export function roundedBox(w: number, d: number, h: number, r: number, seg: number): MeshData {
  r = Math.max(0, Math.min(r, w / 2 - 1e-4, d / 2 - 1e-4, h / 2 - 1e-4));
  seg = Math.max(1, Math.round(seg));
  // Sample each axis densely near the ends (the rounded part), then push
  // every grid point out from the inner box to distance r.
  const line = (half: number) => {
    const inner = half - r;
    const a: number[] = [];
    for (let i = 0; i <= seg; i++) a.push(-inner - r + (r * i) / seg);
    if (inner > 1e-6) for (let i = 0; i <= seg; i++) a.push(inner + (r * i) / seg);
    else for (let i = 1; i <= seg; i++) a.push((r * i) / seg);
    return a;
  };
  const xs = line(w / 2), ys = line(d / 2), zs = line(h / 2);
  const ix = w / 2 - r, iy = d / 2 - r, iz = h / 2 - r;
  const v: number[] = [];
  const f: number[][] = [];
  const key = new Map<string, number>();
  const vid = (x: number, y: number, z: number) => {
    const k = `${x.toFixed(6)},${y.toFixed(6)},${z.toFixed(6)}`;
    let id = key.get(k);
    if (id !== undefined) return id;
    // project onto rounded surface
    const cx = Math.max(-ix, Math.min(ix, x)), cy = Math.max(-iy, Math.min(iy, y)), cz = Math.max(-iz, Math.min(iz, z));
    let dx = x - cx, dy = y - cy, dz = z - cz;
    const l = Math.hypot(dx, dy, dz);
    let px = x, py = y, pz = z;
    if (l > 1e-9 && r > 0) { px = cx + (dx / l) * r; py = cy + (dy / l) * r; pz = cz + (dz / l) * r; }
    id = v.length / 3;
    v.push(px, py, pz);
    key.set(k, id);
    return id;
  };
  // six faces of the grid cube
  const face = (
    us: number[], vs: number[], pt: (a: number, b: number) => [number, number, number], flip: boolean,
  ) => {
    for (let j = 0; j < vs.length - 1; j++) for (let i = 0; i < us.length - 1; i++) {
      const q = [
        vid(...pt(us[i], vs[j])), vid(...pt(us[i + 1], vs[j])),
        vid(...pt(us[i + 1], vs[j + 1])), vid(...pt(us[i], vs[j + 1])),
      ];
      f.push(flip ? q.reverse() : q);
    }
  };
  const X = w / 2, Y = d / 2, Z = h / 2;
  face(xs, ys, (a, b) => [a, b, Z], false);
  face(xs, ys, (a, b) => [a, b, -Z], true);
  face(xs, zs, (a, b) => [a, -Y, b], false);
  face(xs, zs, (a, b) => [a, Y, b], true);
  face(ys, zs, (a, b) => [X, a, b], false);
  face(ys, zs, (a, b) => [-X, a, b], true);
  // remove degenerate quads (collapsed when r covers a whole side)
  const clean = f.filter((q) => new Set(q).size >= 3).map((q) => q.filter((x, i) => x !== q[(i + 1) % q.length]));
  return { v, f: clean.filter((q) => q.length >= 3) };
}

export function star(ro: number, ri: number, h: number, points: number): MeshData {
  const n = Math.max(3, Math.round(points)) * 2;
  const v: number[] = [];
  for (const z of [-h / 2, h / 2]) for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.PI / 2;
    const r = i % 2 === 0 ? ro : ri;
    v.push(Math.cos(a) * r, Math.sin(a) * r, z);
  }
  const f: number[][] = [];
  f.push(Array.from({ length: n }, (_, i) => n - 1 - i));
  f.push(Array.from({ length: n }, (_, i) => n + i));
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; f.push([i, j, n + j, n + i]); }
  return { v, f };
}

export function heart(size: number, h: number, n: number): MeshData {
  const pts: [number, number][] = [];
  const count = Math.max(16, Math.round(n));
  for (let i = 0; i < count; i++) {
    const t = (i / count) * Math.PI * 2;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    pts.push([(x / 34) * size, ((y + 2.5) / 34) * size]);
  }
  // the parametric curve runs clockwise; reverse to counter-clockwise
  pts.reverse();
  const v: number[] = [];
  for (const z of [-h / 2, h / 2]) for (const [x, y] of pts) v.push(x, y, z);
  const f: number[][] = [];
  const m = pts.length;
  f.push(Array.from({ length: m }, (_, i) => m - 1 - i));
  f.push(Array.from({ length: m }, (_, i) => m + i));
  for (let i = 0; i < m; i++) { const j = (i + 1) % m; f.push([i, j, m + j, m + i]); }
  return { v, f };
}

export const PRIMITIVES: Record<PrimitiveKind, PrimitiveDef> = {
  box: {
    kind: 'box', label: 'Box',
    params: [mm('w', 'Width'), mm('d', 'Depth'), mm('h', 'Height')],
    defaults: { w: 20, d: 20, h: 20 },
    build: (p) => box(p.w, p.d, p.h),
  },
  roundedBox: {
    kind: 'roundedBox', label: 'Rounded Box',
    params: [mm('w', 'Width'), mm('d', 'Depth'), mm('h', 'Height'), mm('r', 'Radius', 0), segs('seg', 'Segments', 1, 16)],
    defaults: { w: 20, d: 20, h: 20, r: 3, seg: 4 },
    build: (p) => roundedBox(p.w, p.d, p.h, p.r, p.seg),
  },
  cylinder: {
    kind: 'cylinder', label: 'Cylinder',
    params: [mm('r', 'Radius'), mm('h', 'Height'), segs('n', 'Sides')],
    defaults: { r: 10, h: 20, n: 48 },
    build: (p) => cylinder(p.r, p.h, p.n),
  },
  cone: {
    kind: 'cone', label: 'Cone',
    params: [mm('r1', 'Base radius', 0), mm('r2', 'Top radius', 0), mm('h', 'Height'), segs('n', 'Sides')],
    defaults: { r1: 10, r2: 0, h: 20, n: 48 },
    build: (p) => cone(p.r1, p.r2, p.h, p.n),
  },
  sphere: {
    kind: 'sphere', label: 'Sphere',
    params: [mm('r', 'Radius'), segs('n', 'Segments'), segs('rings', 'Rings', 2)],
    defaults: { r: 10, n: 48, rings: 24 },
    build: (p) => uvSphere(p.r, p.n, p.rings),
  },
  icosphere: {
    kind: 'icosphere', label: 'Geo Sphere',
    params: [mm('r', 'Radius'), segs('sub', 'Detail', 0, 6)],
    defaults: { r: 10, sub: 3 },
    build: (p) => icosphere(p.r, p.sub),
  },
  torus: {
    kind: 'torus', label: 'Torus',
    params: [mm('R', 'Ring radius'), mm('r', 'Tube radius'), segs('n', 'Ring sides'), segs('m', 'Tube sides')],
    defaults: { R: 12, r: 4, n: 48, m: 24 },
    build: (p) => torus(p.R, p.r, p.n, p.m),
  },
  plane: {
    kind: 'plane', label: 'Plane',
    params: [mm('w', 'Width'), mm('d', 'Depth'), segs('nx', 'Cuts X', 1), segs('ny', 'Cuts Y', 1)],
    defaults: { w: 40, d: 40, nx: 1, ny: 1 },
    build: (p) => grid(p.w, p.d, p.nx, p.ny),
  },
  pyramid: {
    kind: 'pyramid', label: 'Pyramid',
    params: [mm('w', 'Width'), mm('d', 'Depth'), mm('h', 'Height')],
    defaults: { w: 20, d: 20, h: 20 },
    build: (p) => pyramid(p.w, p.d, p.h),
  },
  wedge: {
    kind: 'wedge', label: 'Wedge',
    params: [mm('w', 'Width'), mm('d', 'Depth'), mm('h', 'Height')],
    defaults: { w: 20, d: 20, h: 20 },
    build: (p) => wedge(p.w, p.d, p.h),
  },
  tube: {
    kind: 'tube', label: 'Tube',
    params: [mm('ro', 'Outer radius'), mm('ri', 'Inner radius'), mm('h', 'Height'), segs('n', 'Sides')],
    defaults: { ro: 10, ri: 7, h: 20, n: 48 },
    build: (p) => tube(p.ro, p.ri, p.h, p.n),
  },
  star: {
    kind: 'star', label: 'Star',
    params: [mm('ro', 'Outer radius'), mm('ri', 'Inner radius'), mm('h', 'Height'), segs('points', 'Points', 3, 64)],
    defaults: { ro: 12, ri: 5, h: 5, points: 5 },
    build: (p) => star(p.ro, p.ri, p.h, p.points),
  },
  heart: {
    kind: 'heart', label: 'Heart',
    params: [mm('size', 'Size'), mm('h', 'Height'), segs('n', 'Smoothness', 16, 256)],
    defaults: { size: 24, h: 5, n: 64 },
    build: (p) => heart(p.size, p.h, p.n),
  },
};

export function buildPrimitive(kind: PrimitiveKind, params: Record<string, number>): MeshData {
  const def = PRIMITIVES[kind];
  return def.build({ ...def.defaults, ...params });
}

/** Height of a primitive (to drop it so it rests on the workplane). */
export function primitiveHalfHeight(kind: PrimitiveKind, p: Record<string, number>): number {
  const q = { ...PRIMITIVES[kind].defaults, ...p };
  switch (kind) {
    case 'sphere': case 'icosphere': return q.r;
    case 'torus': return q.r;
    case 'plane': return 0;
    default: return (q.h ?? 0) / 2;
  }
}
