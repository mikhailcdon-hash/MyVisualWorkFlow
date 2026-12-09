// Object transforms: local and world matrices (Z is up, angles in degrees).
import * as THREE from 'three';
import { Doc, Transform, SceneObject } from './doc';

const D2R = Math.PI / 180;

export function localMatrix(t: Transform, out = new THREE.Matrix4()): THREE.Matrix4 {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(t.r[0] * D2R, t.r[1] * D2R, t.r[2] * D2R, 'XYZ'));
  return out.compose(new THREE.Vector3(...t.p), q, new THREE.Vector3(...t.s));
}

export function worldMatrix(doc: Doc, id: string): THREE.Matrix4 {
  const o = doc.objects[id];
  if (!o) return new THREE.Matrix4();
  const m = localMatrix(o.t);
  if (o.parent && doc.objects[o.parent]) return worldMatrix(doc, o.parent).multiply(m);
  return m;
}

export function decompose(m: THREE.Matrix4): Transform {
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  m.decompose(p, q, s);
  const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  return { p: [r(p.x), r(p.y), r(p.z)], r: [r(e.x / D2R), r(e.y / D2R), r(e.z / D2R)], s: [r(s.x), r(s.y), r(s.z)] };
}

/** Set an object's local transform so that its world matrix becomes `world`. */
export function setWorld(doc: Doc, o: SceneObject, world: THREE.Matrix4): Transform {
  const parentW = o.parent ? worldMatrix(doc, o.parent) : new THREE.Matrix4();
  return decompose(parentW.clone().invert().multiply(world));
}
