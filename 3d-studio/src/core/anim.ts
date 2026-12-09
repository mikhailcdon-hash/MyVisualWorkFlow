// Animation basics: transform keyframes per object, eased interpolation,
// and helpers to add/remove keys and to pose the scene at a frame.

import { Doc, SceneObject, Transform } from './doc';
import { DocDraft, OpDef } from './store';

export type Key = { frame: number; t: Transform; ease?: 'smooth' | 'linear' };

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Transform of an object at a (possibly fractional) frame. */
export function sampleKeys(keys: Key[], frame: number): Transform | null {
  if (!keys.length) return null;
  const ks = keys;
  if (frame <= ks[0].frame) return ks[0].t;
  if (frame >= ks[ks.length - 1].frame) return ks[ks.length - 1].t;
  let i = 0;
  while (i < ks.length - 1 && ks[i + 1].frame < frame) i++;
  const a = ks[i], b = ks[i + 1];
  const raw = (frame - a.frame) / Math.max(1e-9, b.frame - a.frame);
  const t = (b.ease ?? 'smooth') === 'linear' ? raw : smooth(raw);
  const mix = (x: number[], y: number[]) => x.map((v, k) => lerp(v, y[k], t)) as [number, number, number];
  return { p: mix(a.t.p, b.t.p), r: mix(a.t.r, b.t.r), s: mix(a.t.s, b.t.s) };
}

export const isAnimated = (o: SceneObject) => !!o.keys && o.keys.length > 0;

/** Pose every animated object at `frame` (returns a new doc, or the same doc if nothing changes). */
export function poseAt(doc: Doc, frame: number): Doc {
  let changed = false;
  const objects = { ...doc.objects };
  for (const o of Object.values(doc.objects)) {
    if (!isAnimated(o)) continue;
    const t = sampleKeys(o.keys as Key[], frame)!;
    if (sameT(t, o.t)) continue;
    objects[o.id] = { ...o, t };
    changed = true;
  }
  return changed ? { ...doc, objects } : doc;
}

export function sameT(a: Transform, b: Transform) {
  for (const k of ['p', 'r', 's'] as const) for (let i = 0; i < 3; i++) if (Math.abs(a[k][i] - b[k][i]) > 1e-9) return false;
  return true;
}

function upsert(keys: Key[] | undefined, frame: number, t: Transform): Key[] {
  const out = (keys ?? []).filter((k) => k.frame !== frame);
  out.push({ frame, t: { p: [...t.p] as any, r: [...t.r] as any, s: [...t.s] as any } });
  out.sort((a, b) => a.frame - b.frame);
  return out;
}

export const insertKey: OpDef<{ ids: string[]; frame: number }> = {
  label: 'Insert keyframe',
  apply: (doc, { ids, frame }) => {
    const list = ids.filter((id) => doc.objects[id]);
    if (!list.length) return null;
    const d = new DocDraft(doc);
    for (const id of list) { const o = d.obj(id); o.keys = upsert(o.keys as Key[], frame, o.t); }
    return { doc: d.doc, message: `Keyframe at frame ${frame}` };
  },
};

export const deleteKey: OpDef<{ ids: string[]; frame: number }> = {
  label: 'Delete keyframe',
  apply: (doc, { ids, frame }) => {
    const d = new DocDraft(doc);
    let n = 0;
    for (const id of ids) {
      const o = doc.objects[id];
      if (!o?.keys?.some((k) => k.frame === frame)) continue;
      d.obj(id).keys = o.keys.filter((k) => k.frame !== frame);
      n++;
    }
    return n ? { doc: d.doc } : null;
  },
};

export const clearKeys: OpDef<{ ids: string[] }> = {
  label: 'Clear animation',
  apply: (doc, { ids }) => {
    const d = new DocDraft(doc);
    for (const id of ids) if (doc.objects[id]?.keys?.length) d.obj(id).keys = [];
    return { doc: d.doc };
  },
};

export const moveKey: OpDef<{ ids: string[]; from: number; to: number }> = {
  label: 'Move keyframe',
  apply: (doc, { ids, from, to }) => {
    if (from === to) return null;
    const d = new DocDraft(doc);
    for (const id of ids) {
      const o = doc.objects[id];
      const k = o?.keys?.find((x) => x.frame === from);
      if (!k) continue;
      const rest = o.keys!.filter((x) => x.frame !== from && x.frame !== to);
      d.obj(id).keys = [...rest, { ...k, frame: to }].sort((a, b) => a.frame - b.frame);
    }
    return { doc: d.doc };
  },
};

/** After a transform edit on an animated object, store it as a key at `frame`. */
export function autoKeyDoc(doc: Doc, ids: string[], frame: number): Doc | null {
  let changed = false;
  const objects = { ...doc.objects };
  for (const id of ids) {
    const o = doc.objects[id];
    if (!o || !isAnimated(o)) continue;
    const cur = sampleKeys(o.keys as Key[], frame)!;
    if (sameT(cur, o.t)) continue;
    objects[id] = { ...o, keys: upsert(o.keys as Key[], frame, o.t) };
    changed = true;
  }
  return changed ? { ...doc, objects } : null;
}
