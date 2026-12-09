// Wall thickness analysis for 3D printing: for every triangle, shoot a ray from
// its centre straight into the part and measure how far it is to the other side.
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { MeshData, triangulate } from './mesh';

export interface Thickness {
  /** flat triangulation positions (world mm), 9 numbers per triangle */
  positions: Float32Array;
  normals: Float32Array;
  /** wall thickness per triangle (Infinity when the ray escapes: open mesh) */
  perTri: Float32Array;
  /** thinnest wall, ignoring the 1% thinnest samples (noise at sharp corners) */
  min: number;
}

const cache = new WeakMap<MeshData, Thickness>();
export const MAX_THICKNESS_TRIS = 300_000;

export function wallThickness(m: MeshData): Thickness | null {
  const hit = cache.get(m);
  if (hit) return hit;
  const t = triangulate(m, false, 0);
  const n = t.positions.length / 9;
  if (!n || n > MAX_THICKNESS_TRIS) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(t.positions, 3));
  const bvh = new MeshBVH(g);
  const ray = new THREE.Ray();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), nn = new THREE.Vector3();
  const perTri = new Float32Array(n);
  const P = t.positions;
  for (let i = 0; i < n; i++) {
    a.fromArray(P, i * 9); b.fromArray(P, i * 9 + 3); c.fromArray(P, i * 9 + 6);
    nn.subVectors(c, b).cross(a.clone().sub(b)).normalize(); // outward normal (CCW)
    const ctr = a.clone().add(b).add(c).multiplyScalar(1 / 3);
    ray.origin.copy(ctr).addScaledVector(nn, -1e-4);
    ray.direction.copy(nn).negate();
    const h = bvh.raycastFirst(ray, THREE.DoubleSide);
    perTri[i] = h ? h.distance + 1e-4 : Infinity;
  }
  const finite = Array.from(perTri).filter((x) => isFinite(x) && x > 1e-3).sort((x, y) => x - y);
  const min = finite.length ? finite[Math.min(finite.length - 1, Math.floor(finite.length * 0.01))] : Infinity;
  const res = { positions: t.positions, normals: t.normals, perTri, min };
  cache.set(m, res);
  return res;
}

/** Heat colours: red below `minWall`, orange-yellow up to 2×, then green. */
export function thicknessColor(t: number, minWall: number, out: THREE.Color) {
  if (!isFinite(t)) return out.set('#8a93a3');
  const k = t / minWall;
  if (k < 1) return out.set('#e5484d');
  if (k < 2) return out.set('#e5484d').lerp(new THREE.Color('#f5c542'), k - 1);
  if (k < 3) return out.set('#f5c542').lerp(new THREE.Color('#46b37a'), k - 2);
  return out.set('#46b37a');
}
