// Evaluated ("final") meshes: the object's mesh with its modifier stack run,
// cached so the viewport only recomputes what changed.
import { Doc, SceneObject } from './doc';
import { MeshData, transformMesh, emptyMesh } from './mesh';
import { evaluateModifiers, BooleanMod } from './modifiers';
import { csg } from './csg';
import { worldMatrix } from './xform';

interface CacheEntry { key: string; mesh: MeshData; deps: string[] }
const cache = new Map<string, CacheEntry>();
const meshIds = new WeakMap<object, number>();
let nextMeshId = 1;
const refId = (o: object | undefined) => {
  if (!o) return 0;
  let id = meshIds.get(o);
  if (!id) { id = nextMeshId++; meshIds.set(o, id); }
  return id;
};

function transformKey(doc: Doc, id: string): string {
  return worldMatrix(doc, id).elements.map((x) => x.toFixed(5)).join(',');
}

function keyFor(doc: Doc, o: SceneObject, depth: number): string {
  let k = `${refId(o.mesh)}|${JSON.stringify(o.modifiers || [])}`;
  for (const m of o.modifiers || []) {
    if (m.type === 'boolean' && m.enabled && m.target && doc.objects[m.target] && depth < 8) {
      const t = doc.objects[m.target];
      k += `|B${m.target}:${keyFor(doc, t, depth + 1)}:${transformKey(doc, m.target)}:${transformKey(doc, o.id)}`;
    }
  }
  return k;
}

export function evaluated(doc: Doc, id: string, depth = 0): MeshData {
  const o = doc.objects[id];
  if (!o || !o.mesh) return emptyMesh();
  if (!o.modifiers?.length) return o.mesh;
  const key = keyFor(doc, o, depth);
  const hit = cache.get(id);
  if (hit && hit.key === key) return hit.mesh;
  const mesh = evaluateModifiers(o.mesh, o.modifiers, {
    boolean: (m: MeshData, mod: BooleanMod) => {
      if (!mod.target || mod.target === id || depth > 6) return m;
      const target = doc.objects[mod.target];
      if (!target?.mesh) return m;
      const tm = evaluated(doc, mod.target, depth + 1);
      // bring the target into this object's local space
      const toLocal = worldMatrix(doc, id).invert().multiply(worldMatrix(doc, mod.target));
      const tLocal = transformMesh(tm, toLocal.elements);
      try { return csg(m, tLocal, mod.op); } catch (e) { console.warn('boolean failed', e); return m; }
    },
  });
  cache.set(id, { key, mesh, deps: [] });
  return mesh;
}

/** Evaluated mesh in world space (for export, booleans across objects, print checks). */
export function evaluatedWorld(doc: Doc, id: string): MeshData {
  return transformMesh(evaluated(doc, id), worldMatrix(doc, id).elements);
}

export function clearEvalCache() { cache.clear(); }
