// All undoable actions, written as "operations". Each one takes the current
// document and returns a new one. Operations with parameters (like extrude
// distance) can be tweaked afterwards in the "Adjust last operation" panel.

import * as THREE from 'three';
import { nanoid } from 'nanoid';
import { Doc, SceneObject, identity, Transform, defaultMaterial, PALETTE, descendants, LightType } from './doc';
import { DocDraft, OpDef, OpOutput, EditSel, emptyEditSel, OpCtx } from './store';
import { PrimitiveKind, buildPrimitive, PRIMITIVES, primitiveHalfHeight } from './primitives';
import {
  MeshData, Vec3, bounds, transformMesh, mergeMeshes, edgeFromKey, edgeKey, vget, add, scale, sub, faceNormal,
  buildEdges, compact, vcount, faceCenter, norm,
} from './mesh';
import * as M from './meshops';
import { csg, BoolOp } from './csg';
import { evaluated, evaluatedWorld } from './evaluate';
import { worldMatrix, setWorld, localMatrix, decompose } from './xform';
import { defaultModifier, ModifierType, solidify } from './modifiers';
import { textMesh, TextParams } from './text';

export const uid = (prefix = 'o') => `${prefix}_${nanoid(8)}`;

export function uniqueName(doc: Doc, base: string): string {
  const names = new Set(Object.values(doc.objects).map((o) => o.name));
  if (!names.has(base)) return base;
  const root = base.replace(/\.\d+$/, '');
  for (let i = 1; ; i++) {
    const n = `${root}.${String(i).padStart(3, '0')}`;
    if (!names.has(n)) return n;
  }
}

function colorMaterial(d: DocDraft, index: number): string {
  const color = PALETTE[index % PALETTE.length];
  const existing = Object.values(d.doc.materials).find((m) => m.color === color && m.name.startsWith('Color'));
  if (existing) return existing.id;
  const id = uid('mat');
  d.doc.materials[id] = defaultMaterial(id, `Color ${Object.keys(d.doc.materials).length}`, color);
  return id;
}

export function meshObject(name: string, mesh: MeshData, t: Transform = identity()): SceneObject {
  return { id: uid(), name, kind: 'mesh', parent: null, t, visible: true, locked: false, mesh, modifiers: [], material: null, smooth: false, smoothAngle: 40 };
}

const sel = (out: OpOutput, ids: string[]): OpOutput => ({ ...out, selected: ids, active: ids[ids.length - 1] ?? null });

// --------------------------------------------------------------- objects

/**
 * Find an empty spot on the workplane for a new shape: start at the centre
 * and step outwards until it doesn't overlap anything already there.
 */
function freeSpot(doc: Doc, mesh: MeshData, hh: number): Vec3 {
  const b = bounds(mesh);
  return freeSpotWD(doc, b.max[0] - b.min[0], b.max[1] - b.min[1], hh);
}

export function freeSpotWD(doc: Doc, w: number, d: number, hh: number): Vec3 {
  const boxes = Object.keys(doc.objects).filter((id) => doc.objects[id].mesh && doc.objects[id].visible).map((id) => bounds(evaluatedWorld(doc, id)));
  const gap = 5;
  const overlaps = (x: number, y: number) => boxes.some((o) =>
    x - w / 2 < o.max[0] + gap && x + w / 2 > o.min[0] - gap && y - d / 2 < o.max[1] + gap && y + d / 2 > o.min[1] - gap);
  if (!overlaps(0, 0)) return [0, 0, hh];
  const step = Math.max(10, Math.ceil((Math.max(w, d) + gap) / 5) * 5);
  for (let r = 1; r < 40; r++) {
    // walk a square ring of radius r, starting to the right
    for (let i = -r; i <= r; i++) for (const [x, y] of [[r, i], [-r, i], [i, r], [i, -r]]) {
      if (!overlaps(x * step, y * step)) return [x * step, y * step, hh];
    }
  }
  return [0, 0, hh];
}

/** Place an object with half-height hh on a surface point: upright, or tilted to stand on a face normal. */
function placeOn(t: Transform, at: Vec3, hh: number, normal?: Vec3) {
  if (!normal || normal[2] > 0.999) { t.p = [at[0], at[1], at[2] + hh]; return; }
  const n = new THREE.Vector3(...normal).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  const eu = new THREE.Euler().setFromQuaternion(q, 'XYZ');
  t.r = [eu.x, eu.y, eu.z].map((a) => Math.round(THREE.MathUtils.radToDeg(a) * 1000) / 1000) as Vec3;
  t.p = [at[0] + n.x * hh, at[1] + n.y * hh, at[2] + n.z * hh];
}

export const addPrimitive: OpDef<{ kind: PrimitiveKind; at?: Vec3; normal?: Vec3; params?: Record<string, number> }> = {
  label: 'Add shape',
  apply: (doc, { kind, at, normal, params }) => {
    const d = new DocDraft(doc);
    const p = { ...PRIMITIVES[kind].defaults, ...(params || {}) };
    const mesh = buildPrimitive(kind, p);
    const t = identity();
    const hh = primitiveHalfHeight(kind, p);
    if (at) placeOn(t, at, hh, normal); else t.p = freeSpot(doc, mesh, hh);
    const o = meshObject(uniqueName(doc, PRIMITIVES[kind].label), mesh, t);
    o.prim = { kind, params: p };
    o.smooth = ['sphere', 'cylinder', 'cone', 'torus', 'tube', 'icosphere', 'roundedBox', 'heart'].includes(kind);
    o.smoothAngle = 35;
    o.material = colorMaterial(d, Object.keys(doc.objects).length);
    d.add(o);
    return sel({ doc: d.doc }, [o.id]);
  },
};

export const setPrimParams: OpDef<{ id: string; params: Record<string, number> }> = {
  label: 'Change shape',
  apply: (doc, { id, params }) => {
    const o = doc.objects[id];
    if (!o?.prim) return null;
    const d = new DocDraft(doc);
    const w = d.obj(id);
    const p = { ...o.prim.params, ...params };
    w.prim = { kind: o.prim.kind, params: p };
    w.mesh = buildPrimitive(o.prim.kind, p);
    return { doc: d.doc };
  },
};

export const addText: OpDef<{ text?: string; at?: Vec3; normal?: Vec3 }> = {
  label: 'Add text',
  apply: (doc, { text, at, normal }) => {
    const d = new DocDraft(doc);
    const tp: TextParams = { text: text ?? 'Hello', font: 'Helvetica', bold: true, italic: false, size: 20, depth: 5, spacing: 0 };
    const mesh = textMesh(tp);
    const t = identity();
    if (at) placeOn(t, at, tp.depth / 2, normal); else t.p = freeSpot(doc, mesh, tp.depth / 2);
    const o = meshObject(uniqueName(doc, 'Text'), mesh, t);
    o.text = tp;
    o.material = colorMaterial(d, Object.keys(doc.objects).length);
    d.add(o);
    return sel({ doc: d.doc }, [o.id]);
  },
};

export const setTextParams: OpDef<{ id: string; patch: Partial<TextParams> }> = {
  label: 'Edit text',
  apply: (doc, { id, patch }) => {
    const o = doc.objects[id];
    if (!o?.text) return null;
    const d = new DocDraft(doc);
    const w = d.obj(id);
    const tp = { ...o.text, ...patch };
    const oldDepth = o.text.depth;
    w.text = tp;
    w.mesh = textMesh(tp);
    // keep the bottom resting where it was when the depth changes
    if (tp.depth !== oldDepth) w.t = { ...w.t, p: [w.t.p[0], w.t.p[1], w.t.p[2] + (tp.depth - oldDepth) / 2] };
    return { doc: d.doc };
  },
};

export const addLight: OpDef<{ type: LightType }> = {
  label: 'Add light',
  apply: (doc, { type }) => {
    const d = new DocDraft(doc);
    const t = identity();
    t.p = type === 'sun' ? [60, -60, 120] : [40, -40, 60];
    if (type === 'spot' || type === 'area' || type === 'sun') t.r = [35, 0, 45];
    const o: SceneObject = {
      id: uid('light'), name: uniqueName(doc, `${type[0].toUpperCase()}${type.slice(1)} Light`), kind: 'light', parent: null, t,
      visible: true, locked: false,
      light: { type, color: '#ffffff', intensity: type === 'sun' ? 3 : type === 'area' ? 8 : 400, angle: 35, size: 40, castShadow: true },
    };
    d.add(o);
    return sel({ doc: d.doc }, [o.id]);
  },
};

export const addCamera: OpDef<{ t?: Transform }> = {
  label: 'Add camera',
  apply: (doc, { t }) => {
    const d = new DocDraft(doc);
    const o: SceneObject = {
      id: uid('cam'), name: uniqueName(doc, 'Camera'), kind: 'camera', parent: null,
      t: t ?? { p: [120, -120, 90], r: [60, 0, 45], s: [1, 1, 1] }, visible: true, locked: false, camera: { fov: 40 },
    };
    d.add(o);
    return sel({ doc: d.doc }, [o.id]);
  },
};

export const deleteSelected: OpDef<{}> = {
  label: 'Delete',
  apply: (doc, _p, ctx) => {
    if (!ctx.selected.length) return null;
    const d = new DocDraft(doc);
    for (const id of ctx.selected) if (d.doc.objects[id]) d.remove(id);
    return sel({ doc: d.doc }, []);
  },
};

export const duplicateSelected: OpDef<{ offset: Vec3 }> = {
  label: 'Duplicate',
  params: [
    { key: 'ox', label: 'Offset X', unit: 'mm', step: 1 },
    { key: 'oy', label: 'Offset Y', unit: 'mm', step: 1 },
    { key: 'oz', label: 'Offset Z', unit: 'mm', step: 1 },
  ],
  apply: (doc, p: any, ctx) => {
    if (!ctx.selected.length) return null;
    const off: Vec3 = p.offset ?? [p.ox ?? 0, p.oy ?? 0, p.oz ?? 0];
    const d = new DocDraft(doc);
    const newIds: string[] = [];
    const map = new Map<string, string>();
    const roots = ctx.selected.filter((id) => !ctx.selected.includes(doc.objects[id]?.parent ?? ''));
    const copy = (id: string, parent: string | null, isRoot: boolean) => {
      const o = doc.objects[id];
      const nid = uid(o.kind === 'mesh' ? 'o' : o.kind);
      map.set(id, nid);
      const t: Transform = { p: [...o.t.p] as Vec3, r: [...o.t.r] as Vec3, s: [...o.t.s] as Vec3 };
      if (isRoot) t.p = add(t.p, off);
      d.add({ ...o, id: nid, name: uniqueName(d.doc, o.name), parent, t, modifiers: o.modifiers?.map((m) => ({ ...m, id: uid('mod') })) });
      for (const c of descendants(doc, id).filter((c) => doc.objects[c].parent === id)) copy(c, nid, false);
      return nid;
    };
    for (const id of roots) newIds.push(copy(id, doc.objects[id].parent, true));
    return sel({ doc: d.doc }, newIds);
  },
};

export const setTransform: OpDef<{ ids: string[]; t: Transform[] }> = {
  label: 'Transform',
  apply: (doc, { ids, t }) => {
    const d = new DocDraft(doc);
    ids.forEach((id, i) => { if (d.doc.objects[id]) d.obj(id).t = t[i]; });
    return { doc: d.doc };
  },
};

export const patchObject: OpDef<{ id: string; patch: Partial<SceneObject>; label?: string }> = {
  label: 'Change property',
  apply: (doc, { id, patch }) => {
    if (!doc.objects[id]) return null;
    const d = new DocDraft(doc);
    Object.assign(d.obj(id), patch);
    return { doc: d.doc };
  },
};

export const patchObjects: OpDef<{ ids: string[]; patch: Partial<SceneObject> }> = {
  label: 'Change property',
  apply: (doc, { ids, patch }) => {
    const d = new DocDraft(doc);
    for (const id of ids) if (d.doc.objects[id]) Object.assign(d.obj(id), patch);
    return { doc: d.doc };
  },
};

/** Hollow out solid objects for 3D printing: keep a wall of `thickness` mm, optionally
 *  with a drain hole through the bottom (for resin printers). Modifiers are applied first. */
export const hollow: OpDef<{ thickness: number; drain: number }> = {
  label: 'Hollow',
  params: [
    { key: 'thickness', label: 'Wall', unit: 'mm', min: 0.2, max: 100, step: 0.5 },
    { key: 'drain', label: 'Drain hole Ø', unit: 'mm', min: 0, max: 100, step: 0.5 },
  ],
  apply: (doc, { thickness, drain }, ctx) => {
    const ids = (ctx?.selected ?? []).filter((id) => doc.objects[id]?.kind === 'mesh' && !doc.objects[id].hole);
    if (!ids.length) return null;
    const d = new DocDraft(doc);
    let skipped = 0;
    for (const id of ids) {
      const base = evaluated(doc, id);
      if (M.findBoundaryLoops(base).length) { skipped++; continue; }
      const b = bounds(base);
      const minSide = Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
      if (thickness * 2 >= minSide) { skipped++; continue; }
      let m = solidify(base, thickness);
      if (drain > 0) {
        const h = thickness * 2 + 2;
        const cyl = transformMesh(buildPrimitive('cylinder', { r: drain / 2, h, n: 32 }),
          new THREE.Matrix4().makeTranslation((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, b.min[2] + h / 2 - 1).elements);
        m = csg(m, cyl, 'subtract');
      }
      const w = d.obj(id);
      d.setMesh(id, m);
      w.modifiers = [];
    }
    if (skipped === ids.length) return { doc, message: 'Hollow needs a closed solid that is thicker than two walls' } as any;
    return { doc: d.doc, message: skipped ? `Hollowed ${ids.length - skipped}, skipped ${skipped} (open or too thin)` : undefined } as any;
  },
};

/** Make an object rest on the workplane (its lowest point at Z = 0). */
export const dropToFloor: OpDef<{}> = {
  label: 'Drop to workplane',
  apply: (doc, _p, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]?.kind === 'mesh');
    if (!ids.length) return null;
    const d = new DocDraft(doc);
    for (const id of ids) {
      const w = evaluatedWorld(doc, id);
      if (!w.v.length) continue;
      const minZ = bounds(w).min[2];
      const o = d.obj(id);
      // shift in world space; for root objects local == world translation
      const wm = worldMatrix(doc, id);
      wm.premultiply(new THREE.Matrix4().makeTranslation(0, 0, -minZ));
      o.t = setWorld(doc, o, wm);
    }
    return { doc: d.doc };
  },
};

export type AlignMode = 'min' | 'center' | 'max';
export const alignObjects: OpDef<{ axis: 0 | 1 | 2; mode: AlignMode }> = {
  label: 'Align',
  apply: (doc, { axis, mode }, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]?.kind === 'mesh');
    if (ids.length < 2) return null;
    const bb = ids.map((id) => bounds(evaluatedWorld(doc, id)));
    const lo = Math.min(...bb.map((b) => b.min[axis])), hi = Math.max(...bb.map((b) => b.max[axis]));
    const target = mode === 'min' ? lo : mode === 'max' ? hi : (lo + hi) / 2;
    const d = new DocDraft(doc);
    ids.forEach((id, i) => {
      const b = bb[i];
      const cur = mode === 'min' ? b.min[axis] : mode === 'max' ? b.max[axis] : (b.min[axis] + b.max[axis]) / 2;
      const delta: Vec3 = [0, 0, 0];
      delta[axis] = target - cur;
      const o = d.obj(id);
      const wm = worldMatrix(doc, id).premultiply(new THREE.Matrix4().makeTranslation(...delta));
      o.t = setWorld(doc, o, wm);
    });
    return { doc: d.doc };
  },
};

/** Mirror objects across one of their axes (flip). */
export const mirrorObjects: OpDef<{ axis: 0 | 1 | 2 }> = {
  label: 'Mirror',
  apply: (doc, { axis }, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]?.mesh);
    if (!ids.length) return null;
    const d = new DocDraft(doc);
    for (const id of ids) {
      const e = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      e[axis * 5] = -1;
      d.setMesh(id, transformMesh(doc.objects[id].mesh!, e));
    }
    return { doc: d.doc };
  },
};

function applyTransformToMesh(doc: Doc, d: DocDraft, id: string) {
  const o = doc.objects[id];
  if (!o.mesh) return;
  const m = localMatrix(o.t);
  d.setMesh(id, transformMesh(o.mesh, m.elements));
  d.obj(id).t = identity();
}

export const applyTransform: OpDef<{}> = {
  label: 'Apply transform',
  apply: (doc, _p, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]?.mesh);
    if (!ids.length) return null;
    const d = new DocDraft(doc);
    for (const id of ids) applyTransformToMesh(doc, d, id);
    return { doc: d.doc, message: 'Scale and rotation baked into the mesh' };
  },
};

/** Move the object's origin to the centre of its geometry (or its base). */
export const originToGeometry: OpDef<{ base: boolean }> = {
  label: 'Set origin',
  apply: (doc, { base }, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]?.mesh);
    if (!ids.length) return null;
    const d = new DocDraft(doc);
    for (const id of ids) {
      const o = doc.objects[id];
      const b = bounds(o.mesh!);
      const c: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, base ? b.min[2] : (b.min[2] + b.max[2]) / 2];
      d.setMesh(id, transformMesh(o.mesh!, new THREE.Matrix4().makeTranslation(-c[0], -c[1], -c[2]).elements), true);
      const wm = localMatrix(o.t).multiply(new THREE.Matrix4().makeTranslation(...c));
      d.obj(id).t = decompose(wm);
    }
    return { doc: d.doc };
  },
};

export const convertToMesh: OpDef<{}> = {
  label: 'Apply modifiers',
  apply: (doc, _p, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]?.mesh);
    if (!ids.length) return null;
    const d = new DocDraft(doc);
    for (const id of ids) {
      const ev = evaluated(doc, id);
      d.setMesh(id, ev);
      d.obj(id).modifiers = [];
    }
    return { doc: d.doc, message: 'Modifiers applied: the result is now a plain mesh' };
  },
};

/**
 * Combine (Tinkercad-style group): all selected solids are united, and any
 * selected "hole" objects are cut out of them. The result is a single mesh.
 */
export const combineObjects: OpDef<{ op: 'auto' | BoolOp }> = {
  label: 'Combine',
  apply: (doc, { op }, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]?.mesh);
    if (ids.length < 2) return null;
    const active = ctx.active && ids.includes(ctx.active) ? ctx.active : ids[0];
    const first = doc.objects[active];
    const toLocal = worldMatrix(doc, active).invert();
    const inLocal = (id: string) => transformMesh(evaluatedWorld(doc, id), toLocal.elements);
    let result: MeshData;
    if (op === 'auto') {
      const solids = ids.filter((id) => !doc.objects[id].hole);
      const holes = ids.filter((id) => doc.objects[id].hole);
      const baseIds = solids.length ? solids : [ids[0]];
      result = inLocal(baseIds[0]);
      for (const id of baseIds.slice(1)) result = csg(result, inLocal(id), 'union');
      for (const id of holes) if (!baseIds.includes(id)) result = csg(result, inLocal(id), 'subtract');
    } else {
      // active object is A, the others are B (unioned first)
      result = inLocal(active);
      const others = ids.filter((id) => id !== active);
      if (op === 'intersect') for (const id of others) result = csg(result, inLocal(id), 'intersect');
      else for (const id of others) result = csg(result, inLocal(id), op);
    }
    const d = new DocDraft(doc);
    for (const id of ids) if (id !== active) d.remove(id);
    d.setMesh(active, result);
    const w = d.obj(active);
    w.modifiers = [];
    w.hole = false;
    w.smooth = false;
    w.name = op === 'auto' ? uniqueName(d.doc, 'Combined') : w.name;
    return sel({ doc: d.doc }, [active]);
  },
};

/** Join meshes into one object without booleans (just merged geometry). */
export const joinObjects: OpDef<{}> = {
  label: 'Join',
  apply: (doc, _p, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]?.mesh);
    if (ids.length < 2) return null;
    const active = ctx.active && ids.includes(ctx.active) ? ctx.active : ids[0];
    const toLocal = worldMatrix(doc, active).invert();
    const parts = ids.map((id) => transformMesh(evaluatedWorld(doc, id), toLocal.elements));
    const d = new DocDraft(doc);
    for (const id of ids) if (id !== active) d.remove(id);
    d.setMesh(active, mergeMeshes(parts));
    d.obj(active).modifiers = [];
    return sel({ doc: d.doc }, [active]);
  },
};

/** Split a mesh into one object per connected piece. */
export const separateLoose: OpDef<{}> = {
  label: 'Separate pieces',
  apply: (doc, _p, ctx) => {
    const id = ctx.active;
    const o = id ? doc.objects[id] : null;
    if (!o?.mesh) return null;
    const m = o.mesh;
    const seen = new Uint8Array(vcount(m));
    const pieces: number[][] = [];
    const vf = (() => { const r: number[][] = Array.from({ length: vcount(m) }, () => []); m.f.forEach((f, i) => f.forEach((v) => r[v].push(i))); return r; })();
    for (let s = 0; s < vcount(m); s++) {
      if (seen[s] || !vf[s].length) continue;
      const faces = new Set<number>();
      const stack = [s]; seen[s] = 1;
      while (stack.length) {
        const v = stack.pop()!;
        for (const fi of vf[v]) { faces.add(fi); for (const x of m.f[fi]) if (!seen[x]) { seen[x] = 1; stack.push(x); } }
      }
      pieces.push([...faces]);
    }
    if (pieces.length < 2) return { doc, message: 'Only one piece: nothing to separate' };
    const d = new DocDraft(doc);
    const ids: string[] = [id!];
    d.setMesh(id!, compact({ v: m.v, f: pieces[0].map((i) => m.f[i]) }));
    for (const p of pieces.slice(1)) {
      const no = { ...o, id: uid(), name: uniqueName(d.doc, o.name), mesh: compact({ v: m.v, f: p.map((i) => m.f[i]) }), prim: undefined, modifiers: [] };
      d.add(no);
      ids.push(no.id);
    }
    return sel({ doc: d.doc, message: `Separated into ${pieces.length} objects` }, ids);
  },
};

export const groupObjects: OpDef<{}> = {
  label: 'Group',
  apply: (doc, _p, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]);
    if (!ids.length) return null;
    const d = new DocDraft(doc);
    // group origin at the centre of the selection
    const c: Vec3 = [0, 0, 0];
    for (const id of ids) { const p = new THREE.Vector3().setFromMatrixPosition(worldMatrix(doc, id)); c[0] += p.x; c[1] += p.y; c[2] += p.z; }
    const t = identity(); t.p = scale(c, 1 / ids.length);
    const g: SceneObject = { id: uid('grp'), name: uniqueName(doc, 'Group'), kind: 'group', parent: null, t, visible: true, locked: false };
    d.add(g, Math.min(...ids.map((id) => d.doc.order.indexOf(id))));
    const gm = localMatrix(t).invert();
    for (const id of ids) {
      if (ids.includes(doc.objects[id].parent ?? '')) continue;
      const o = d.obj(id);
      o.t = decompose(gm.clone().multiply(worldMatrix(doc, id)));
      o.parent = g.id;
    }
    return sel({ doc: d.doc }, [g.id]);
  },
};

export const ungroup: OpDef<{}> = {
  label: 'Ungroup',
  apply: (doc, _p, ctx) => {
    const groups = ctx.selected.filter((id) => doc.objects[id]?.kind === 'group');
    if (!groups.length) return null;
    const d = new DocDraft(doc);
    const freed: string[] = [];
    for (const g of groups) {
      const gp = doc.objects[g].parent;
      for (const c of Object.values(doc.objects).filter((o) => o.parent === g)) {
        const o = d.obj(c.id);
        o.parent = gp;
        const pw = gp ? worldMatrix(doc, gp).invert() : new THREE.Matrix4();
        o.t = decompose(pw.multiply(worldMatrix(doc, c.id)));
        freed.push(c.id);
      }
      d.remove(g);
    }
    return sel({ doc: d.doc }, freed);
  },
};

export const reparent: OpDef<{ ids: string[]; parent: string | null; before?: string | null }> = {
  label: 'Re-parent',
  apply: (doc, { ids, parent, before }) => {
    const d = new DocDraft(doc);
    for (const id of ids) {
      if (parent && (parent === id || descendants(doc, id).includes(parent))) continue;
      const o = d.obj(id);
      const pw = parent ? worldMatrix(doc, parent).invert() : new THREE.Matrix4();
      o.t = decompose(pw.multiply(worldMatrix(doc, id)));
      o.parent = parent;
      if (before !== undefined) {
        d.doc.order = d.doc.order.filter((x) => x !== id);
        const i = before ? d.doc.order.indexOf(before) : -1;
        if (i >= 0) d.doc.order.splice(i, 0, id); else d.doc.order.push(id);
      }
    }
    return { doc: d.doc };
  },
};

export const addModifier: OpDef<{ type: ModifierType }> = {
  label: 'Add modifier',
  apply: (doc, { type }, ctx) => {
    const ids = ctx.selected.filter((id) => doc.objects[id]?.mesh);
    if (!ids.length) return null;
    const d = new DocDraft(doc);
    for (const id of ids) {
      const o = d.obj(id);
      const mod = defaultModifier(type, uid('mod'));
      if (mod.type === 'boolean') {
        const other = ctx.selected.find((x) => x !== id && doc.objects[x]?.mesh);
        if (other) mod.target = other;
      }
      o.modifiers = [...(o.modifiers || []), mod];
      // smooth surfaces look faceted with flat shading
      if (type === 'subdivision' || type === 'smooth') { o.smooth = true; o.smoothAngle = Math.max(o.smoothAngle ?? 40, 60); }
    }
    return { doc: d.doc };
  },
};

// --------------------------------------------------------------- materials

export const assignNewMaterial: OpDef<{ ids: string[] }> = {
  label: 'New material',
  apply: (doc, { ids }) => {
    const d = new DocDraft(doc);
    const id = uid('mat');
    const base = ids.length && doc.objects[ids[0]].material ? doc.materials[doc.objects[ids[0]].material!] : null;
    d.doc.materials[id] = { ...(base ?? defaultMaterial(id)), id, name: `Material ${Object.keys(doc.materials).length + 1}` };
    for (const oid of ids) d.obj(oid).material = id;
    return { doc: d.doc };
  },
};

export const patchMaterial: OpDef<{ id: string; patch: Partial<import('./doc').Material> }> = {
  label: 'Edit material',
  apply: (doc, { id, patch }) => {
    if (!doc.materials[id]) return null;
    const d = new DocDraft(doc);
    Object.assign(d.material(id), patch);
    return { doc: d.doc };
  },
};

export const patchSettings: OpDef<{ patch: Partial<Doc['settings']> }> = {
  label: 'Settings',
  apply: (doc, { patch }) => {
    const d = new DocDraft(doc);
    Object.assign(d.doc.settings, patch);
    return { doc: d.doc };
  },
};

// --------------------------------------------------------------- edit mode

/** Selection helpers for edit mode: convert the current selection to faces/verts/edges. */
export function selFaces(m: MeshData, s: EditSel, mode: string): number[] {
  if (mode === 'face') return s.faces.filter((f) => f < m.f.length);
  return M.facesFromVerts(m, new Set(selVerts(m, s, mode)));
}
export function selVerts(m: MeshData, s: EditSel, mode: string): number[] {
  if (mode === 'vert') return s.verts;
  if (mode === 'edge') { const out = new Set<number>(); for (const k of s.edges) { const [a, b] = edgeFromKey(k); out.add(a); out.add(b); } return [...out]; }
  return M.vertsOfFaces(m, s.faces.filter((f) => f < m.f.length));
}
export function selEdges(m: MeshData, s: EditSel, mode: string): [number, number][] {
  if (mode === 'edge') return s.edges.map(edgeFromKey);
  const vs = new Set(selVerts(m, s, mode));
  const out: [number, number][] = [];
  buildEdges(m).forEach((e) => { if (vs.has(e.a) && vs.has(e.b)) out.push([e.a, e.b]); });
  return out;
}

/** Build an EditSel for a mode from op results. */
export function toEditSel(m: MeshData, mode: string, r: { verts?: number[]; faces?: number[]; edges?: [number, number][] }): EditSel {
  const s = emptyEditSel();
  if (mode === 'face') s.faces = r.faces ?? M.facesFromVerts(m, new Set(r.verts ?? []));
  else if (mode === 'edge') {
    if (r.edges) s.edges = r.edges.map(([a, b]) => edgeKey(a, b));
    else {
      const vs = new Set(r.verts ?? (r.faces ? M.vertsOfFaces(m, r.faces) : []));
      buildEdges(m).forEach((e, k) => { if (vs.has(e.a) && vs.has(e.b)) s.edges.push(k); });
    }
  } else s.verts = r.verts ?? (r.faces ? M.vertsOfFaces(m, r.faces) : (r.edges ? [...new Set(r.edges.flat())] : []));
  return s;
}

function editOp<P>(label: string, fn: (m: MeshData, p: P, ctx: OpCtx) => M.OpResult | null, params?: OpDef['params']): OpDef<P> {
  return {
    label,
    params,
    apply: (doc, p, ctx) => {
      const id = ctx.active;
      const o = id ? doc.objects[id] : null;
      if (!o?.mesh) return null;
      const r = fn(o.mesh, p, ctx);
      if (!r) return null;
      const d = new DocDraft(doc);
      d.setMesh(id!, r.mesh);
      const hasSel = r.verts || r.faces || r.edges;
      return { doc: d.doc, editSel: hasSel ? toEditSel(r.mesh, ctx.selMode, r) : emptyEditSel() };
    },
  };
}

export const extrude = editOp<{ distance: number; individual?: boolean }>('Extrude', (m, p, ctx) => {
  const faces = selFaces(m, ctx.editSel, ctx.selMode);
  if (faces.length) return p.individual ? M.extrudeIndividual(m, faces, p.distance) : M.extrudeFaces(m, faces, p.distance);
  // loose edges/verts: extrude along Z (or their average normal)
  const verts = selVerts(m, ctx.editSel, ctx.selMode);
  if (!verts.length) return null;
  const edges = selEdges(m, ctx.editSel, ctx.selMode);
  // direction: average of adjacent face normals, else +Z
  let n: Vec3 = [0, 0, 0];
  const vs = new Set(verts);
  m.f.forEach((f) => { if (f.some((v) => vs.has(v))) n = add(n, faceNormal(m, f)); });
  n = Math.hypot(...n) > 1e-6 ? norm(n) : [0, 0, 1];
  return M.extrudeVerts(m, verts, edges, scale(n, p.distance));
}, [
  { key: 'distance', label: 'Distance', unit: 'mm', step: 0.5 },
  { key: 'individual', label: 'Individual faces', bool: true },
]);

export const inset = editOp<{ thickness: number; depth: number; individual?: boolean }>('Inset', (m, p, ctx) => {
  const faces = selFaces(m, ctx.editSel, ctx.selMode);
  if (!faces.length) return null;
  return p.individual ? M.insetFaces(m, faces, p.thickness, p.depth) : M.insetRegion(m, faces, p.thickness, p.depth);
}, [
  { key: 'thickness', label: 'Thickness', unit: 'mm', step: 0.25, min: 0 },
  { key: 'depth', label: 'Depth', unit: 'mm', step: 0.25 },
  { key: 'individual', label: 'Individual faces', bool: true },
]);

export const bevel = editOp<{ width: number; segments: number }>('Bevel', (m, p, ctx) => {
  const edges = selEdges(m, ctx.editSel, ctx.selMode);
  if (!edges.length) return null;
  return M.bevelEdges(m, edges, p.width, p.segments);
}, [
  { key: 'width', label: 'Width', unit: 'mm', step: 0.25, min: 0 },
  { key: 'segments', label: 'Segments', integer: true, min: 1, max: 16, step: 1 },
]);

export const loopCutOp = editOp<{ edge: [number, number]; cuts: number; t: number }>('Loop cut', (m, p) => {
  return M.loopCut(m, p.edge, p.cuts, p.t);
}, [
  { key: 'cuts', label: 'Number of cuts', integer: true, min: 1, max: 64, step: 1 },
  { key: 't', label: 'Slide', min: 0.01, max: 0.99, step: 0.05 },
]);

export const subdivideOp = editOp<{}>('Subdivide', (m, _p, ctx) => {
  const faces = selFaces(m, ctx.editSel, ctx.selMode);
  if (!faces.length) return null;
  return M.subdivideFaces(m, faces);
});

export const deleteElems = editOp<{ what: 'verts' | 'edges' | 'faces' | 'auto' }>('Delete', (m, p, ctx) => {
  const what = p.what === 'auto' ? (ctx.selMode === 'vert' ? 'verts' : ctx.selMode === 'edge' ? 'edges' : 'faces') : p.what;
  if (what === 'verts') { const v = selVerts(m, ctx.editSel, ctx.selMode); return v.length ? M.deleteVerts(m, v) : null; }
  if (what === 'edges') { const e = selEdges(m, ctx.editSel, ctx.selMode); return e.length ? M.deleteEdges(m, e) : null; }
  const f = selFaces(m, ctx.editSel, ctx.selMode);
  return f.length ? M.deleteFaces(m, f) : null;
});

export const dissolve = editOp<{}>('Dissolve edges', (m, _p, ctx) => {
  const e = selEdges(m, ctx.editSel, ctx.selMode);
  return e.length ? M.dissolveEdges(m, e) : null;
});

export const mergeCenter = editOp<{}>('Merge at center', (m, _p, ctx) => {
  const v = selVerts(m, ctx.editSel, ctx.selMode);
  return v.length > 1 ? M.mergeAtCenter(m, v) : null;
});

export const mergeDistance = editOp<{ distance: number }>('Merge by distance', (m, p, ctx) => {
  const v = selVerts(m, ctx.editSel, ctx.selMode);
  const r = M.mergeByDistance(m, p.distance, v.length ? v : undefined);
  return r;
}, [{ key: 'distance', label: 'Distance', unit: 'mm', step: 0.01, min: 0 }]);

export const fillOp = editOp<{}>('Fill', (m, _p, ctx) => {
  const v = selVerts(m, ctx.editSel, ctx.selMode);
  if (v.length >= 3) return M.fill(m, v);
  // nothing selected: fill all holes
  const loops = M.findBoundaryLoops(m);
  if (!loops.length) return null;
  return { mesh: { v: m.v.slice(), f: [...m.f.map((x) => x.slice()), ...loops] } };
});

export const flipOp = editOp<{}>('Flip normals', (m, _p, ctx) => {
  const f = selFaces(m, ctx.editSel, ctx.selMode);
  return { mesh: M.flipFaces(m, f.length ? f : undefined), faces: f };
});

export const recalcOp = editOp<{}>('Recalculate normals', (m) => ({ mesh: M.recalcNormals(m) }));

export const triangulateOp = editOp<{}>('Triangulate', (m, _p, ctx) => {
  const f = selFaces(m, ctx.editSel, ctx.selMode);
  return { mesh: M.triangulateMesh(m, f.length ? f : undefined) };
});

export const duplicateElems = editOp<{}>('Duplicate faces', (m, _p, ctx) => {
  const f = selFaces(m, ctx.editSel, ctx.selMode);
  return f.length ? M.duplicateFaces(m, f) : null;
});

export const smoothOp = editOp<{ factor: number; iterations: number }>('Smooth vertices', (m, p, ctx) => {
  const v = selVerts(m, ctx.editSel, ctx.selMode);
  return { mesh: M.smoothVerts(m, p.factor, p.iterations, v.length ? v : undefined), verts: v };
}, [
  { key: 'factor', label: 'Factor', min: 0, max: 1, step: 0.05 },
  { key: 'iterations', label: 'Repeat', integer: true, min: 1, max: 100, step: 1 },
]);

/** Move/rotate/scale selected vertices with a matrix (in object space). */
export const transformVerts: OpDef<{ matrix: number[]; radius?: number; label?: string }> = {
  label: 'Move vertices',
  params: [{ key: 'radius', label: 'Soft radius', unit: 'mm', min: 0, max: 10000, step: 1 }],
  apply: (doc, { matrix, radius = 0 }, ctx) => {
    const id = ctx.active;
    const o = id ? doc.objects[id] : null;
    if (!o?.mesh) return null;
    const vs = selVerts(o.mesh, ctx.editSel, ctx.selMode);
    if (!vs.length) return null;
    const d = new DocDraft(doc);
    d.setMesh(id!, radius > 0 ? M.proportionalTransform(o.mesh, matrix, vs, radius) : transformMesh(o.mesh, matrix, vs));
    return { doc: d.doc };
  },
};

export const separateSelection: OpDef<{}> = {
  label: 'Separate selection',
  apply: (doc, _p, ctx) => {
    const id = ctx.active;
    const o = id ? doc.objects[id] : null;
    if (!o?.mesh) return null;
    const faces = selFaces(o.mesh, ctx.editSel, ctx.selMode);
    if (!faces.length || faces.length === o.mesh.f.length) return null;
    const [rest, part] = M.splitOff(o.mesh, faces);
    const d = new DocDraft(doc);
    d.setMesh(id!, rest);
    const no: SceneObject = { ...o, id: uid(), name: uniqueName(doc, o.name), mesh: part, prim: undefined, modifiers: [] };
    d.add(no);
    return { doc: d.doc, editSel: emptyEditSel(), message: `Separated into "${no.name}"` };
  },
};

/** Select all / none / invert / linked in edit mode (not undoable, returns selection). */
export function selectAllEdit(m: MeshData, mode: string, current: EditSel): EditSel {
  const s = emptyEditSel();
  const any = current.verts.length + current.edges.length + current.faces.length > 0;
  if (any) return s;
  if (mode === 'vert') s.verts = Array.from({ length: vcount(m) }, (_, i) => i);
  else if (mode === 'face') s.faces = m.f.map((_, i) => i);
  else s.edges = [...buildEdges(m).keys()];
  return s;
}

export function invertEdit(m: MeshData, mode: string, current: EditSel): EditSel {
  const s = emptyEditSel();
  if (mode === 'vert') { const c = new Set(current.verts); s.verts = Array.from({ length: vcount(m) }, (_, i) => i).filter((i) => !c.has(i)); }
  else if (mode === 'face') { const c = new Set(current.faces); s.faces = m.f.map((_, i) => i).filter((i) => !c.has(i)); }
  else { const c = new Set(current.edges); s.edges = [...buildEdges(m).keys()].filter((k) => !c.has(k)); }
  return s;
}

export function linkedEdit(m: MeshData, mode: string, current: EditSel): EditSel {
  const v = M.linkedVerts(m, selVerts(m, current, mode));
  return toEditSel(m, mode, { verts: v, faces: M.facesFromVerts(m, new Set(v)) });
}

/** Grow selection by one ring of neighbours. */
export function growEdit(m: MeshData, mode: string, current: EditSel): EditSel {
  const vs = new Set(selVerts(m, current, mode));
  const grown = new Set(vs);
  for (const f of m.f) if (f.some((v) => vs.has(v))) for (const v of f) grown.add(v);
  return toEditSel(m, mode, { verts: [...grown], faces: M.facesFromVerts(m, grown) });
}

/** Centre of the current edit selection in object space. */
export function editSelCenter(m: MeshData, s: EditSel, mode: string): Vec3 | null {
  const vs = selVerts(m, s, mode);
  if (!vs.length) return null;
  let c: Vec3 = [0, 0, 0];
  for (const v of vs) c = add(c, vget(m, v));
  return scale(c, 1 / vs.length);
}

/** Average normal of the selection (for orienting the gizmo). */
export function editSelNormal(m: MeshData, s: EditSel, mode: string): Vec3 {
  const faces = selFaces(m, s, mode);
  let n: Vec3 = [0, 0, 0];
  for (const f of faces) n = add(n, faceNormal(m, m.f[f]));
  return Math.hypot(...n) > 1e-6 ? norm(n) : [0, 0, 1];
}

export { faceCenter, sub };
