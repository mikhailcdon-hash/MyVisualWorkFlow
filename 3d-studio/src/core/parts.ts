// Reusable parts: copy objects out of a document (with their children and
// materials) and insert them into any document with fresh ids. Used for
// copy/paste and for the "My parts" library.
import * as THREE from 'three';
import { Doc, SceneObject, Material, descendants } from './doc';
import { DocDraft, OpDef } from './store';
import { worldMatrix, decompose } from './xform';
import { evaluatedWorld } from './evaluate';
import { bounds, Vec3 } from './mesh';
import { uid, uniqueName, freeSpotWD } from './ops';

export interface PartData {
  version: 1;
  name: string;
  /** objects; roots have parent null and transforms relative to the part's base point */
  objects: SceneObject[];
  materials: Material[];
  /** footprint size (mm) */
  size: Vec3;
}

/** Copy the given objects (and everything under them) into a self-contained part.
 *  The part's origin is the centre of its footprint, on its lowest point. */
export function extractPart(doc: Doc, ids: string[], name?: string): PartData | null {
  const roots = ids.filter((id) => doc.objects[id] && !ids.some((p) => p !== id && descendants(doc, p).includes(id)));
  if (!roots.length) return null;
  const all = new Set<string>();
  for (const r of roots) { all.add(r); for (const c of descendants(doc, r)) all.add(c); }
  const box = new THREE.Box3();
  for (const id of all) {
    const o = doc.objects[id];
    if (o.mesh) { const b = bounds(evaluatedWorld(doc, id)); box.expandByPoint(new THREE.Vector3(...b.min)); box.expandByPoint(new THREE.Vector3(...b.max)); }
    else box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(worldMatrix(doc, id)));
  }
  const base = new THREE.Vector3((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, box.min.z);
  const shift = new THREE.Matrix4().makeTranslation(-base.x, -base.y, -base.z);
  const objects: SceneObject[] = [];
  const mats = new Set<string>();
  for (const id of all) {
    const o = doc.objects[id];
    const isRoot = roots.includes(id);
    const copy: SceneObject = JSON.parse(JSON.stringify(o));
    if (isRoot) { copy.parent = null; copy.t = decompose(shift.clone().multiply(worldMatrix(doc, id))); delete (copy as any).keys; }
    objects.push(copy);
    if (o.material) mats.add(o.material);
  }
  const materials = [...mats].map((m) => doc.materials[m]).filter(Boolean).map((m) => JSON.parse(JSON.stringify(m)));
  const size: Vec3 = box.isEmpty() ? [10, 10, 10] : [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
  return { version: 1, name: name ?? (roots.length === 1 ? doc.objects[roots[0]].name : 'Part'), objects, materials, size };
}

/** Insert a part with new ids. `at` is where its base point goes (default: a free spot). */
export const insertPart: OpDef<{ part: PartData; at?: Vec3; label?: string }> = {
  label: 'Insert part',
  apply: (doc, { part, at }) => {
    if (!part?.objects?.length) return null;
    const d = new DocDraft(doc);
    const idMap = new Map<string, string>();
    for (const o of part.objects) idMap.set(o.id, uid(o.kind === 'mesh' ? 'o' : o.kind));
    // materials: reuse identical ones already in the doc, otherwise add with new ids
    const matMap = new Map<string, string>();
    for (const m of part.materials) {
      const same = Object.values(d.doc.materials).find((x) => JSON.stringify({ ...x, id: '', name: '' }) === JSON.stringify({ ...m, id: '', name: '' }));
      if (same) { matMap.set(m.id, same.id); continue; }
      const nid = uid('mat');
      d.doc.materials = { ...d.doc.materials, [nid]: { ...m, id: nid } };
      matMap.set(m.id, nid);
    }
    const spot = at ?? freeSpotWD(doc, part.size[0], part.size[1], 0);
    const roots: string[] = [];
    for (const src of part.objects) {
      const o: SceneObject = JSON.parse(JSON.stringify(src));
      o.id = idMap.get(src.id)!;
      o.name = uniqueName(d.doc, src.name);
      o.parent = src.parent ? idMap.get(src.parent) ?? null : null;
      if (o.material) o.material = matMap.get(o.material) ?? o.material;
      if (o.modifiers) o.modifiers = o.modifiers.map((m: any) => ({ ...m, id: uid('mod'), ...(m.type === 'boolean' ? { target: m.target ? idMap.get(m.target) ?? null : null } : {}) }));
      if (!o.parent) { o.t = { ...o.t, p: [o.t.p[0] + spot[0], o.t.p[1] + spot[1], o.t.p[2] + spot[2]] }; roots.push(o.id); }
      d.add(o);
    }
    return { doc: d.doc, selected: roots, active: roots[roots.length - 1] ?? null };
  },
};

// ------------------------------------------------------------ "My parts" library

const KEY = 'facet.parts.v1';
export interface SavedPart { id: string; name: string; thumb?: string; data: PartData; created: number }

export function loadSavedParts(): SavedPart[] {
  try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
}
export function storeSavedParts(list: SavedPart[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
  window.dispatchEvent(new Event('facet-parts'));
}
