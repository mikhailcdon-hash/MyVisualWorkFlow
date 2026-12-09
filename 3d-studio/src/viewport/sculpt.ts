// Sculpting brushes. Works directly on the mesh's vertex positions in the
// object's local space. A stroke is a series of "dabs"; the whole stroke is
// one undo step.

import { MeshData, vcount, buildEdges } from '../core/mesh';

export type BrushType = 'draw' | 'inflate' | 'smooth' | 'grab' | 'flatten' | 'pinch' | 'crease';

export interface BrushSettings {
  type: BrushType;
  /** radius in screen pixels */
  radius: number;
  /** 0..1 */
  strength: number;
  /** subtract instead of add (Ctrl/⌘ held) */
  invert: boolean;
  symmetryX: boolean;
}

export const BRUSH_LABELS: Record<BrushType, string> = {
  draw: 'Draw', inflate: 'Inflate', smooth: 'Smooth', grab: 'Grab', flatten: 'Flatten', pinch: 'Pinch', crease: 'Crease',
};

const falloff = (t: number) => (t >= 1 ? 0 : (1 - t * t) * (1 - t * t));

export class SculptSession {
  v: Float64Array;
  f: number[][];
  n: number;
  neighbors: Int32Array[];
  normals: Float32Array;
  tris: Uint32Array;
  private grid = new Map<string, number[]>();
  private cell = 1;
  private grabSet: { i: number; w: number; base: [number, number, number] }[] | null = null;

  constructor(m: MeshData) {
    this.v = Float64Array.from(m.v);
    this.f = m.f;
    this.n = vcount(m);
    const nb: number[][] = Array.from({ length: this.n }, () => []);
    buildEdges(m).forEach((e) => { nb[e.a].push(e.b); nb[e.b].push(e.a); });
    this.neighbors = nb.map((x) => Int32Array.from(x));
    const tris: number[] = [];
    for (const face of m.f) for (let i = 1; i < face.length - 1; i++) tris.push(face[0], face[i], face[i + 1]);
    this.tris = Uint32Array.from(tris);
    this.normals = new Float32Array(this.n * 3);
    this.computeNormals();
  }

  toMesh(): MeshData { return { v: Array.from(this.v), f: this.f }; }

  computeNormals() {
    const N = this.normals;
    N.fill(0);
    const v = this.v, t = this.tris;
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
      const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
      const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      for (const k of [a, b, c]) { N[k] += nx; N[k + 1] += ny; N[k + 2] += nz; }
    }
    for (let i = 0; i < N.length; i += 3) {
      const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1;
      N[i] /= l; N[i + 1] /= l; N[i + 2] /= l;
    }
  }

  /** Spatial hash for fast "vertices within radius" queries. */
  rebuildGrid(radius: number) {
    this.cell = Math.max(radius, 1e-3);
    this.grid.clear();
    const v = this.v, c = this.cell;
    for (let i = 0; i < this.n; i++) {
      const k = `${Math.floor(v[i * 3] / c)},${Math.floor(v[i * 3 + 1] / c)},${Math.floor(v[i * 3 + 2] / c)}`;
      let l = this.grid.get(k);
      if (!l) { l = []; this.grid.set(k, l); }
      l.push(i);
    }
  }

  inRadius(p: [number, number, number], r: number): { i: number; w: number }[] {
    const out: { i: number; w: number }[] = [];
    const c = this.cell, v = this.v;
    const span = Math.ceil(r / c);
    const cx = Math.floor(p[0] / c), cy = Math.floor(p[1] / c), cz = Math.floor(p[2] / c);
    for (let x = cx - span; x <= cx + span; x++) for (let y = cy - span; y <= cy + span; y++) for (let z = cz - span; z <= cz + span; z++) {
      const l = this.grid.get(`${x},${y},${z}`);
      if (!l) continue;
      for (const i of l) {
        const d = Math.hypot(v[i * 3] - p[0], v[i * 3 + 1] - p[1], v[i * 3 + 2] - p[2]);
        if (d < r) out.push({ i, w: falloff(d / r) });
      }
    }
    return out;
  }

  /** One dab of the brush at point p (local space) with world radius r. */
  dab(b: BrushSettings, p: [number, number, number], r: number, mirror = false) {
    if (b.symmetryX && !mirror) this.dab(b, [-p[0], p[1], p[2]], r, true);
    const hits = this.inRadius(p, r);
    if (!hits.length) return;
    const v = this.v, N = this.normals;
    const sgn = b.invert ? -1 : 1;
    const s = b.strength;
    // average normal and centre of the area under the brush
    let ax = 0, ay = 0, az = 0, cx = 0, cy = 0, cz = 0, tw = 0;
    for (const { i, w } of hits) {
      ax += N[i * 3] * w; ay += N[i * 3 + 1] * w; az += N[i * 3 + 2] * w;
      cx += v[i * 3] * w; cy += v[i * 3 + 1] * w; cz += v[i * 3 + 2] * w; tw += w;
    }
    const al = Math.hypot(ax, ay, az) || 1;
    ax /= al; ay /= al; az /= al;
    cx /= tw; cy /= tw; cz /= tw;
    const amount = r * 0.08 * s;
    switch (b.type) {
      case 'draw':
        for (const { i, w } of hits) { const k = amount * w * sgn; v[i * 3] += ax * k; v[i * 3 + 1] += ay * k; v[i * 3 + 2] += az * k; }
        break;
      case 'inflate':
        for (const { i, w } of hits) { const k = amount * w * sgn; v[i * 3] += N[i * 3] * k; v[i * 3 + 1] += N[i * 3 + 1] * k; v[i * 3 + 2] += N[i * 3 + 2] * k; }
        break;
      case 'crease': {
        // pinch towards the centre and push in: makes sharp grooves (or ridges when inverted)
        for (const { i, w } of hits) {
          const k = amount * w * 0.6;
          v[i * 3] += (cx - v[i * 3]) * w * s * 0.15 - ax * k * sgn;
          v[i * 3 + 1] += (cy - v[i * 3 + 1]) * w * s * 0.15 - ay * k * sgn;
          v[i * 3 + 2] += (cz - v[i * 3 + 2]) * w * s * 0.15 - az * k * sgn;
        }
        break;
      }
      case 'pinch':
        for (const { i, w } of hits) {
          const k = w * s * 0.2 * sgn;
          v[i * 3] += (p[0] - v[i * 3]) * k; v[i * 3 + 1] += (p[1] - v[i * 3 + 1]) * k; v[i * 3 + 2] += (p[2] - v[i * 3 + 2]) * k;
        }
        break;
      case 'flatten':
        for (const { i, w } of hits) {
          const d = (v[i * 3] - cx) * ax + (v[i * 3 + 1] - cy) * ay + (v[i * 3 + 2] - cz) * az;
          const k = d * w * s * 0.5;
          v[i * 3] -= ax * k; v[i * 3 + 1] -= ay * k; v[i * 3 + 2] -= az * k;
        }
        break;
      case 'smooth':
        this.smooth(hits, s);
        break;
      case 'grab':
        break;
    }
  }

  smooth(hits: { i: number; w: number }[], s: number) {
    const v = this.v;
    const next = hits.map(({ i, w }) => {
      const nb = this.neighbors[i];
      if (!nb.length) return null;
      let x = 0, y = 0, z = 0;
      for (const j of nb) { x += v[j * 3]; y += v[j * 3 + 1]; z += v[j * 3 + 2]; }
      const k = Math.min(1, w * s);
      return [v[i * 3] + (x / nb.length - v[i * 3]) * k, v[i * 3 + 1] + (y / nb.length - v[i * 3 + 1]) * k, v[i * 3 + 2] + (z / nb.length - v[i * 3 + 2]) * k];
    });
    hits.forEach(({ i }, k) => { const p = next[k]; if (p) { v[i * 3] = p[0]; v[i * 3 + 1] = p[1]; v[i * 3 + 2] = p[2]; } });
  }

  /** Grab: remember the vertices under the brush at the start of the stroke. */
  grabStart(p: [number, number, number], r: number, sym: boolean) {
    const list = this.inRadius(p, r).map(({ i, w }) => ({ i, w, base: [this.v[i * 3], this.v[i * 3 + 1], this.v[i * 3 + 2]] as [number, number, number], m: false }));
    if (sym) {
      const seen = new Set(list.map((x) => x.i));
      for (const h of this.inRadius([-p[0], p[1], p[2]], r)) if (!seen.has(h.i)) list.push({ i: h.i, w: h.w, base: [this.v[h.i * 3], this.v[h.i * 3 + 1], this.v[h.i * 3 + 2]], m: true });
    }
    this.grabSet = list as any;
  }

  grabMove(delta: [number, number, number]) {
    if (!this.grabSet) return;
    for (const g of this.grabSet as any[]) {
      const dx = g.m ? -delta[0] : delta[0];
      this.v[g.i * 3] = g.base[0] + dx * g.w;
      this.v[g.i * 3 + 1] = g.base[1] + delta[1] * g.w;
      this.v[g.i * 3 + 2] = g.base[2] + delta[2] * g.w;
    }
  }
}
