// Application state (zustand). The document lives here together with the
// undo history, the selection and the view settings.

import { create } from 'zustand';
import { Doc, SceneObject, emptyDoc, Material, defaultMaterial, descendants } from './doc';
import { MeshData } from './mesh';

export type Mode = 'object' | 'edit' | 'sculpt';
export type SelMode = 'vert' | 'edge' | 'face';
export type Tool = 'select' | 'move' | 'rotate' | 'scale' | 'measure' | 'workplane';
/** a custom workplane: origin, normal (its Z) and X axis, in world space */
export type Workplane = { o: [number, number, number]; n: [number, number, number]; x: [number, number, number] };
export type Shading = 'wire' | 'solid' | 'material' | 'render';

export interface EditSel {
  verts: number[];
  /** edge keys (see edgeKey in mesh.ts) */
  edges: number[];
  faces: number[];
}

export interface OpDef<P = any> {
  label: string;
  /** parameter descriptions for the "Adjust last operation" panel */
  params?: { key: string; label: string; min?: number; max?: number; step?: number; integer?: boolean; unit?: string; options?: string[]; bool?: boolean }[];
  apply: (doc: Doc, params: P, ctx: OpCtx) => OpOutput | null;
}

export interface OpCtx {
  selected: string[];
  active: string | null;
  editSel: EditSel;
  selMode: SelMode;
}

export interface OpOutput {
  doc: Doc;
  selected?: string[];
  active?: string | null;
  editSel?: EditSel;
  message?: string;
}

interface HistoryEntry { doc: Doc; label: string }

export interface Measurement { a: [number, number, number]; b: [number, number, number] }

export interface AppState {
  doc: Doc;
  history: HistoryEntry[];
  hIndex: number;
  /** bumps on any doc change so views can react cheaply */
  docVersion: number;
  selected: string[];
  active: string | null;
  mode: Mode;
  selMode: SelMode;
  editSel: EditSel;
  tool: Tool;
  shading: Shading;
  layout: 'single' | 'quad';
  xray: boolean;
  showGrid: boolean;
  showBed: boolean;
  snapOn: boolean;
  lastOp: { def: OpDef; params: any; base: Doc; ctx: OpCtx } | null;
  message: string;
  messageAt: number;
  frame: number;
  playing: boolean;
  measure: Measurement | null;
  filePath: string | null;
  dirty: boolean;
  dialog: null | 'export' | 'shortcuts' | 'printCheck' | 'about' | 'settings' | 'video' | 'savePart';
  autoKey: boolean;
  timelineOpen: boolean;
  /** section view: cut the models with a plane to look inside */
  section: { axis: 'x' | 'y' | 'z'; pos: number; flip: boolean } | null;
  workplane: Workplane | null;
  /** wall-thickness heat map: minimum printable wall in mm, or null when off */
  thickView: number | null;
  /** proportional (soft) editing radius in mm; 0 = off. Toggle with O in Edit mode */
  propEdit: { on: boolean; radius: number };
  rightTab: 'object' | 'modifiers' | 'material' | 'scene';
  brush: import('../viewport/sculpt').BrushSettings;
  libraryOpen: boolean;

  // ---- actions ----
  commit: (label: string, doc: Doc, extra?: Partial<AppState>) => void;
  replaceTop: (doc: Doc, extra?: Partial<AppState>) => void;
  runOp: <P>(def: OpDef<P>, params: P) => boolean;
  adjustLastOp: (params: any) => void;
  undo: () => void;
  redo: () => void;
  jumpHistory: (i: number) => void;
  select: (ids: string[], additive?: boolean) => void;
  setActive: (id: string | null) => void;
  setEditSel: (sel: EditSel) => void;
  set: (patch: Partial<AppState>) => void;
  toast: (msg: string) => void;
  loadDoc: (doc: Doc, path?: string | null) => void;
}

const MAX_HISTORY = 200;

/** Functions called after every new undo step (used by auto-keying). */
export const commitHooks: ((label: string) => void)[] = [];

/** Swap the current document without creating an undo step (e.g. posing the scene at a frame). */
export function setDocSilently(doc: Doc) {
  const s = useApp.getState();
  if (doc === s.doc) return;
  const history = s.history.slice();
  history[s.hIndex] = { ...history[s.hIndex], doc };
  useApp.setState({ doc, history, docVersion: s.docVersion + 1 });
}

export const emptyEditSel = (): EditSel => ({ verts: [], edges: [], faces: [] });

function starterDoc(): Doc {
  const d = emptyDoc();
  const m: Material = defaultMaterial('mat_default', 'Default', '#4f8fe8');
  d.materials[m.id] = m;
  return d;
}

export const useApp = create<AppState>((set, get) => ({
  doc: starterDoc(),
  history: [{ doc: starterDoc(), label: 'New project' }],
  hIndex: 0,
  docVersion: 0,
  selected: [],
  active: null,
  mode: 'object',
  selMode: 'vert',
  editSel: emptyEditSel(),
  tool: 'move',
  shading: 'solid',
  layout: 'single',
  xray: false,
  showGrid: true,
  showBed: false,
  snapOn: true,
  lastOp: null,
  message: '',
  messageAt: 0,
  frame: 0,
  playing: false,
  measure: null,
  filePath: null,
  dirty: false,
  dialog: null,
  rightTab: 'object',
  libraryOpen: true,
  brush: { type: 'draw', radius: 60, strength: 0.5, invert: false, symmetryX: false },
  autoKey: true,
  timelineOpen: true,
  section: null,
  workplane: null,
  thickView: null,
  propEdit: { on: false, radius: 20 },

  commit: (label, doc, extra) => {
    const s = get();
    const history = s.history.slice(0, s.hIndex + 1);
    history.push({ doc, label });
    while (history.length > MAX_HISTORY) history.shift();
    set({ doc, history, hIndex: history.length - 1, docVersion: s.docVersion + 1, dirty: true, lastOp: null, ...extra });
    for (const h of commitHooks) h(label);
  },
  replaceTop: (doc, extra) => {
    const s = get();
    const history = s.history.slice();
    history[s.hIndex] = { ...history[s.hIndex], doc };
    set({ doc, history, docVersion: s.docVersion + 1, dirty: true, ...extra });
  },
  runOp: (def, params) => {
    const s = get();
    const ctx: OpCtx = { selected: s.selected, active: s.active, editSel: s.editSel, selMode: s.selMode };
    let out: OpOutput | null = null;
    try { out = def.apply(s.doc, params, ctx); } catch (e) { console.error(e); get().toast(`${def.label} failed: ${(e as Error).message}`); return false; }
    if (!out) return false;
    if (out.doc === s.doc) { if (out.message) get().toast(out.message); return false; }
    const base = s.doc;
    get().commit(def.label, out.doc, {
      ...(out.selected ? { selected: out.selected } : {}),
      ...(out.active !== undefined ? { active: out.active } : {}),
      ...(out.editSel ? { editSel: out.editSel } : {}),
    });
    set({ lastOp: def.params?.length ? { def, params, base, ctx } : null });
    if (out.message) get().toast(out.message);
    return true;
  },
  adjustLastOp: (params) => {
    const s = get();
    if (!s.lastOp) return;
    const { def, base, ctx } = s.lastOp;
    let out: OpOutput | null = null;
    try { out = def.apply(base, params, ctx); } catch (e) { console.error(e); return; }
    if (!out) return;
    get().replaceTop(out.doc, {
      ...(out.selected ? { selected: out.selected } : {}),
      ...(out.editSel ? { editSel: out.editSel } : {}),
    });
    set({ lastOp: { ...s.lastOp, params } });
  },
  undo: () => {
    const s = get();
    if (s.hIndex <= 0) return;
    const i = s.hIndex - 1;
    set({ hIndex: i, doc: s.history[i].doc, docVersion: s.docVersion + 1, lastOp: null, ...sanitize(s, s.history[i].doc) });
    get().toast(`Undo: ${s.history[s.hIndex].label}`);
  },
  redo: () => {
    const s = get();
    if (s.hIndex >= s.history.length - 1) return;
    const i = s.hIndex + 1;
    set({ hIndex: i, doc: s.history[i].doc, docVersion: s.docVersion + 1, lastOp: null, ...sanitize(s, s.history[i].doc) });
    get().toast(`Redo: ${s.history[i].label}`);
  },
  jumpHistory: (i) => {
    const s = get();
    if (i < 0 || i >= s.history.length) return;
    set({ hIndex: i, doc: s.history[i].doc, docVersion: s.docVersion + 1, lastOp: null, ...sanitize(s, s.history[i].doc) });
  },
  select: (ids, additive) => {
    const s = get();
    if (additive) {
      const cur = new Set(s.selected);
      for (const id of ids) { if (cur.has(id)) cur.delete(id); else cur.add(id); }
      const arr = [...cur];
      set({ selected: arr, active: ids.length ? (cur.has(ids[ids.length - 1]) ? ids[ids.length - 1] : arr[arr.length - 1] ?? null) : s.active });
    } else {
      set({ selected: ids, active: ids.length ? ids[ids.length - 1] : null });
    }
  },
  setActive: (id) => set({ active: id }),
  setEditSel: (editSel) => set({ editSel }),
  set: (patch) => set(patch as any),
  toast: (msg) => set({ message: msg, messageAt: Date.now() }),
  loadDoc: (doc, path = null) => {
    set({
      doc, history: [{ doc, label: 'Open project' }], hIndex: 0, docVersion: get().docVersion + 1,
      selected: [], active: null, mode: 'object', editSel: emptyEditSel(), lastOp: null, filePath: path, dirty: false,
    });
  },
}));

function sanitize(s: AppState, doc: Doc): Partial<AppState> {
  const selected = s.selected.filter((id) => doc.objects[id]);
  const active = s.active && doc.objects[s.active] ? s.active : selected[selected.length - 1] ?? null;
  const patch: Partial<AppState> = { selected, active };
  if (s.mode === 'sculpt') {
    const o = active ? doc.objects[active] : null;
    if (!o || !o.mesh) patch.mode = 'object';
  }
  if (s.mode === 'edit') {
    const o = active ? doc.objects[active] : null;
    if (!o || !o.mesh) { patch.mode = 'object'; patch.editSel = emptyEditSel(); }
    else {
      const nv = o.mesh.v.length / 3, nf = o.mesh.f.length;
      patch.editSel = {
        verts: s.editSel.verts.filter((v) => v < nv),
        faces: s.editSel.faces.filter((f) => f < nf),
        edges: s.editSel.edges.filter((k) => Math.floor(k / 4194304) < nv && k % 4194304 < nv),
      };
    }
  }
  return patch;
}

// ---- immutable update helpers ----

/** Copy-on-write editing of a document. */
export class DocDraft {
  doc: Doc;
  private touched = new Set<string>();
  constructor(base: Doc) {
    this.doc = { ...base, objects: { ...base.objects }, order: base.order.slice(), materials: { ...base.materials }, settings: { ...base.settings } };
  }
  obj(id: string): SceneObject {
    const o = this.doc.objects[id];
    if (!o) throw new Error(`No object ${id}`);
    if (!this.touched.has(id)) {
      this.doc.objects[id] = { ...o, t: { p: [...o.t.p] as any, r: [...o.t.r] as any, s: [...o.t.s] as any }, modifiers: o.modifiers ? o.modifiers.map((m) => ({ ...m })) : o.modifiers };
      this.touched.add(id);
    }
    return this.doc.objects[id];
  }
  add(o: SceneObject, index?: number) {
    this.doc.objects[o.id] = o;
    this.touched.add(o.id);
    if (index === undefined) this.doc.order.push(o.id);
    else this.doc.order.splice(index, 0, o.id);
  }
  remove(id: string) {
    for (const d of [id, ...descendants(this.doc, id)]) {
      delete this.doc.objects[d];
      this.doc.order = this.doc.order.filter((x) => x !== d);
    }
    // anything referencing it in boolean modifiers keeps a dangling target; clear it
    for (const oid of Object.keys(this.doc.objects)) {
      const o = this.doc.objects[oid];
      if (o.modifiers?.some((m) => m.type === 'boolean' && m.target === id)) {
        const w = this.obj(oid);
        w.modifiers = w.modifiers!.map((m) => (m.type === 'boolean' && m.target === id ? { ...m, target: null } : m));
      }
    }
  }
  setMesh(id: string, mesh: MeshData, keepPrim = false) {
    const o = this.obj(id);
    o.mesh = mesh;
    if (!keepPrim) { o.prim = undefined; o.text = undefined; }
  }
  material(id: string): Material {
    const m = this.doc.materials[id];
    this.doc.materials[id] = { ...m };
    return this.doc.materials[id];
  }
}

export const getState = () => useApp.getState();

// ---- live editing (drag a value: one undo step for the whole drag) ----
let liveBase: Doc | null = null;
let liveLabel = '';
let liveDoc: Doc | null = null;
export function live<P>(phase: 'set' | 'start' | 'drag' | 'end', def: OpDef<P>, params: P) {
  const s = useApp.getState();
  const ctx: OpCtx = { selected: s.selected, active: s.active, editSel: s.editSel, selMode: s.selMode };
  if (phase === 'set') { liveBase = null; s.runOp(def, params); return; }
  if (phase === 'end') { liveBase = null; return; }
  // start a new undo step unless we are continuing the same live edit
  const key = `${def.label}|${(params as any)?.id ?? ''}|${Object.keys((params as any)?.patch ?? (params as any)?.params ?? {}).join(',')}`;
  if (phase === 'start' || !liveBase || liveLabel !== key || s.doc !== liveDoc) {
    liveBase = s.doc;
    liveLabel = key;
    s.runOp(def, params);
    useApp.setState({ lastOp: null });
    liveDoc = useApp.getState().doc;
    return;
  }
  const out = def.apply(liveBase, params, ctx);
  if (out) { s.replaceTop(out.doc); liveDoc = out.doc; }
}
