// Boolean (CSG) operations: union, subtract, intersect.
// Uses three-bvh-csg for the heavy lifting, then converts the triangle soup
// back into a clean, welded polygon mesh (coplanar triangles become quads).

import * as THREE from 'three';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';
import { MeshData, triangulate, fromTriangles, trisToQuads, transformMesh, fixTJunctions } from './mesh';

export type BoolOp = 'union' | 'subtract' | 'intersect';

const evaluator = new Evaluator();
evaluator.attributes = ['position', 'normal'];
evaluator.useGroups = false;

export function meshToGeometry(m: MeshData): THREE.BufferGeometry {
  const t = triangulate(m, false);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(t.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(t.normals, 3));
  return g;
}

function brush(m: MeshData): Brush {
  const b = new Brush(meshToGeometry(m));
  b.updateMatrixWorld();
  return b;
}

/** a OP b, both meshes in the same coordinate space. */
export function csg(a: MeshData, b: MeshData, op: BoolOp): MeshData {
  if (!a.f.length) return op === 'union' ? b : a;
  if (!b.f.length) return op === 'intersect' ? { v: [], f: [] } : a;
  const ba = brush(a), bb = brush(b);
  const res = evaluator.evaluate(ba, bb, op === 'union' ? ADDITION : op === 'subtract' ? SUBTRACTION : INTERSECTION);
  const pos = res.geometry.getAttribute('position');
  const idx = res.geometry.getIndex();
  const out = fromTriangles(pos.array as Float32Array, idx ? (idx.array as any) : null, 1e-4);
  ba.geometry.dispose(); bb.geometry.dispose(); res.geometry.dispose();
  return fixTJunctions(trisToQuads(out, 0.5));
}

/** Apply several booleans in a row: start with `base`, union/subtract each. */
export function csgMany(base: MeshData, ops: { mesh: MeshData; op: BoolOp }[]): MeshData {
  let cur = base;
  for (const o of ops) cur = csg(cur, o.mesh, o.op);
  return cur;
}

export { transformMesh };
