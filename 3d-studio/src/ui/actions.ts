// Commands shared by menus, keyboard shortcuts and the native app menu.

import { useApp, emptyEditSel } from '../core/store';
import * as Ops from '../core/ops';
import { Engine, enterEditMode, exitEditMode, enterSculptMode } from '../viewport/engine';
import { subdivide } from '../core/meshops';
import { openFiles, saveFile, desktop } from '../io/platform';
import { importFile, exportScene, ExportFormat, serializeProject, parseProject, PROJECT_EXT } from '../io/formats';
import { DocDraft } from '../core/store';
import { emptyDoc, defaultMaterial, Doc } from '../core/doc';
import { bounds, mergeMeshes } from '../core/mesh';
import { evaluatedWorld } from '../core/evaluate';
import { clearEvalCache } from '../core/evaluate';

export let engine: Engine | null = null;
export const setEngine = (e: Engine | null) => { engine = e; };

const st = () => useApp.getState();

export function newProject() {
  if (st().dirty && !confirm('Discard unsaved changes and start a new project?')) return;
  const d = emptyDoc();
  const m = defaultMaterial('mat_default', 'Default');
  d.materials[m.id] = m;
  clearEvalCache();
  st().loadDoc(d, null);
}

export async function openProject() {
  if (st().dirty && !confirm('Discard unsaved changes and open another project?')) return;
  const files = await openFiles([{ name: 'Facet Studio project', extensions: [PROJECT_EXT] }]);
  if (!files.length) return;
  try {
    const doc = parseProject(new TextDecoder().decode(files[0].data));
    clearEvalCache();
    st().loadDoc(doc, files[0].path);
    if (files[0].path) desktop?.addRecent(files[0].path);
    st().toast(`Opened ${files[0].name}`);
    setTimeout(() => engine?.frameSelection(), 50);
  } catch (e) {
    alert(`Could not open the project: ${(e as Error).message}`);
  }
}

export async function saveProject(as = false) {
  const s = st();
  const text = serializeProject(s.doc);
  const path = await saveFile(`Untitled.${PROJECT_EXT}`, text, [{ name: 'Facet Studio project', extensions: [PROJECT_EXT] }], as ? null : s.filePath);
  if (path) {
    s.set({ filePath: desktop ? path : s.filePath, dirty: false });
    if (desktop) desktop.addRecent(path);
    s.toast(`Saved ${path.split(/[\\/]/).pop()}`);
  }
}

export async function importModels() {
  const files = await openFiles([{ name: '3D models', extensions: ['stl', 'obj', 'glb', 'gltf', '3mf', 'ply', 'svg'] }], true);
  for (const f of files) await importData(f.name, f.data);
}

export async function importData(name: string, data: ArrayBuffer) {
  const s = st();
  try {
    const res = await importFile(name, data);
    if (!res.objects.length) { s.toast(`${name}: no meshes found`); return; }
    const d = new DocDraft(s.doc);
    for (const m of res.materials) d.doc.materials[m.id] = m;
    for (const o of res.objects) {
      if (!o.material) o.material = 'mat_default' in d.doc.materials ? 'mat_default' : null;
      d.add(o);
    }
    // place imported things on the workplane, keeping their layout
    const all = mergeMeshes(res.objects.map((o) => o.mesh!));
    const b = bounds(all);
    const cx = (b.min[0] + b.max[0]) / 2, cy = (b.min[1] + b.max[1]) / 2;
    for (const o of res.objects) { const w = d.obj(o.id); w.t = { ...w.t, p: [-cx, -cy, -b.min[2]] }; }
    s.commit(`Import ${name}`, d.doc, { selected: res.objects.map((o) => o.id), active: res.objects[res.objects.length - 1].id });
    const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]].map((x) => x.toFixed(1)).join(' × ');
    s.toast(`Imported ${name}: ${res.objects.length} object(s), ${size} mm`);
    setTimeout(() => engine?.frameSelection(), 50);
  } catch (e) {
    alert(`Could not import ${name}: ${(e as Error).message}`);
  }
}

export async function exportModels(format: ExportFormat, onlySelected: boolean) {
  const s = st();
  try {
    const { data } = await exportScene(s.doc, onlySelected ? s.selected : null, format);
    const base = (s.filePath?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? 'model');
    const path = await saveFile(`${base}.${format}`, data, [{ name: format.toUpperCase(), extensions: [format] }]);
    if (path) s.toast(`Exported ${path.split(/[\\/]/).pop()}`);
  } catch (e) {
    alert((e as Error).message);
  }
}

export async function saveSnapshot() {
  if (!engine) return;
  const url = engine.snapshot();
  const bin = atob(url.split(',')[1]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const p = await saveFile('render.png', bytes, [{ name: 'PNG image', extensions: ['png'] }]);
  if (p) st().toast('Snapshot saved');
}

export function undo() { st().undo(); }
export function redo() { st().redo(); }

export function deleteSelection() {
  const s = st();
  if (s.mode === 'edit') s.runOp(Ops.deleteElems, { what: 'auto' });
  else s.runOp(Ops.deleteSelected, {});
}

export function duplicate() {
  const s = st();
  if (s.mode === 'edit') { s.runOp(Ops.duplicateElems, {}); return; }
  const snap = s.doc.settings.snap || 1;
  s.runOp(Ops.duplicateSelected, { ox: snap * 10, oy: 0, oz: 0 } as any);
}

export function selectAll() {
  const s = st();
  if (s.mode === 'edit' && s.active) {
    const o = s.doc.objects[s.active];
    if (o?.mesh) s.setEditSel(Ops.selectAllEdit(o.mesh, s.selMode, s.editSel));
    return;
  }
  const all = s.doc.order.filter((id) => { const o = s.doc.objects[id]; return o && !o.locked && o.visible && (!o.parent || s.doc.objects[o.parent]?.kind !== 'group'); });
  s.select(s.selected.length === all.length ? [] : all);
}

export function toggleEditMode() {
  const s = st();
  if (s.mode !== 'object') exitEditMode();
  else enterEditMode();
}

export function setMode(m: 'object' | 'edit' | 'sculpt') {
  const s = st();
  if (m === s.mode) return;
  if (m === 'object') exitEditMode();
  else if (m === 'edit') { if (s.mode !== 'object') s.set({ mode: 'object' }); enterEditMode(); }
  else { if (s.mode !== 'object') s.set({ mode: 'object' }); enterSculptMode(); }
}

/** Add detail for sculpting: subdivide until the mesh has about `target` vertices. */
export function addSculptDetail(smooth: boolean) {
  const s = st();
  const id = s.active;
  const o = id ? s.doc.objects[id] : null;
  if (!o?.mesh) return;
  s.runOp({
    label: smooth ? 'Subdivide (smooth)' : 'Subdivide (keep shape)',
    apply: (doc) => {
      const d = new DocDraft(doc);
      let m = doc.objects[id!].mesh!;
      // one level at a time, at most ~300k vertices
      if (m.v.length / 3 * 4 > 300000) return { doc, message: 'Already very detailed' };
      m = subdivide(m, 1, smooth);
      d.setMesh(id!, m);
      return { doc: d.doc, message: `Now ${(m.v.length / 3).toLocaleString()} vertices` };
    },
  }, {});
}

export function setSelMode(m: 'vert' | 'edge' | 'face') {
  const s = st();
  if (s.mode !== 'edit') return;
  // convert the selection to the new mode
  const o = s.active ? s.doc.objects[s.active] : null;
  if (!o?.mesh) { s.set({ selMode: m }); return; }
  const verts = Ops.selVerts(o.mesh, s.editSel, s.selMode);
  const next = Ops.toEditSel(o.mesh, m, { verts });
  s.set({ selMode: m, editSel: next });
}

export function toggleHole() {
  const s = st();
  const ids = s.selected.filter((id) => s.doc.objects[id]?.mesh);
  if (!ids.length) return;
  const makeHole = !s.doc.objects[ids[0]].hole;
  s.runOp({ ...Ops.patchObjects, label: makeHole ? 'Make hole' : 'Make solid' }, { ids, patch: { hole: makeHole } });
}

export function hideSelected(unhideAll = false) {
  const s = st();
  if (unhideAll) {
    const ids = Object.values(s.doc.objects).filter((o) => !o.visible).map((o) => o.id);
    if (ids.length) s.runOp({ ...Ops.patchObjects, label: 'Show all' }, { ids, patch: { visible: true } });
    return;
  }
  if (!s.selected.length) return;
  s.runOp({ ...Ops.patchObjects, label: 'Hide' }, { ids: s.selected, patch: { visible: false } });
  s.select([]);
}

/** Print-readiness report for the selected objects (or everything). */
export interface PrintReport {
  name: string; watertight: boolean; openEdges: number; nonManifold: number; volume: number; area: number;
  size: [number, number, number]; fitsBed: boolean; belowPlate: boolean; floating: boolean; inverted: boolean; weightPLA: number; thinnest: number | null;
}

export function printCheck(doc: Doc, ids: string[] | null): PrintReport[] {
  // local import to avoid a cycle at module load
  const { buildEdges, volume, surfaceArea } = meshMod;
  const list = (ids && ids.length ? ids : Object.keys(doc.objects)).filter((id) => doc.objects[id]?.mesh && !doc.objects[id].hole && doc.objects[id].visible);
  return list.map((id) => {
    const m = evaluatedWorld(doc, id);
    let open = 0, nonMan = 0;
    buildEdges(m).forEach((e) => { if (e.faces.length === 1) open++; else if (e.faces.length > 2) nonMan++; });
    const vol = volume(m);
    const b = bounds(m);
    const size: [number, number, number] = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    const bed = doc.settings.bed;
    return {
      name: doc.objects[id].name,
      watertight: open === 0 && nonMan === 0,
      openEdges: open,
      nonManifold: nonMan,
      volume: Math.abs(vol),
      area: surfaceArea(m),
      size,
      fitsBed: size[0] <= bed[0] && size[1] <= bed[1] && size[2] <= bed[2],
      belowPlate: b.min[2] < -0.01,
      floating: b.min[2] > 0.01,
      inverted: vol < 0,
      weightPLA: (Math.abs(vol) / 1000) * 1.24,
      thinnest: open === 0 ? (wallThickness(m)?.min ?? null) : null,
    };
  });
}

import * as meshMod from '../core/mesh';
import { wallThickness } from '../core/analysis';
export { emptyEditSel };

// ------------------------------------------------------------ copy / paste and "My parts"
import { extractPart, insertPart, PartData, loadSavedParts, storeSavedParts } from '../core/parts';

const CLIP_KEY = 'facet.clipboard.v1';

export function copySelection(cut = false) {
  const s = st();
  if (s.mode !== 'object' || !s.selected.length) return;
  const part = extractPart(s.doc, s.selected);
  if (!part) return;
  // keep the original spot so pasting into the same place is possible later
  localStorage.setItem(CLIP_KEY, JSON.stringify(part));
  if (cut) deleteSelection();
  s.toast(`${cut ? 'Cut' : 'Copied'} ${s.selected.length} object(s). Paste with ${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl+'}V, also in another project.`);
}

export function paste() {
  const s = st();
  let part: PartData | null = null;
  try { part = JSON.parse(localStorage.getItem(CLIP_KEY) || 'null'); } catch { part = null; }
  if (!part) { s.toast('Nothing to paste'); return; }
  if (s.mode !== 'object') s.set({ mode: 'object' });
  s.runOp({ ...insertPart, label: 'Paste' }, { part });
}

export function saveAsPart(name?: string) {
  const s = st();
  if (!s.selected.length) { s.toast('Select what you want to save as a part'); return; }
  if (!name) { s.set({ dialog: 'savePart' }); return; }
  const part = extractPart(s.doc, s.selected, name);
  if (!part) return;
  const items: { mesh: any; color: string }[] = [];
  const ids = new Set<string>();
  for (const id of s.selected) { ids.add(id); for (const c of descendantsOf(s.doc, id)) ids.add(c); }
  for (const id of ids) {
    const o = s.doc.objects[id];
    if (o?.mesh && o.visible && !o.hole) items.push({ mesh: evaluatedWorld(s.doc, id), color: (o.material && s.doc.materials[o.material]?.color) || '#9aa3ae' });
  }
  const thumb = engine?.thumbnail(items) || undefined;
  const list = loadSavedParts();
  list.unshift({ id: Ops.uid('part'), name, thumb, data: part, created: Date.now() });
  storeSavedParts(list);
  s.set({ libraryOpen: true });
  s.toast(`Saved "${name}" to My parts (left panel)`);
}

export function insertSavedPart(id: string, at?: [number, number, number]) {
  const p = loadSavedParts().find((x) => x.id === id);
  if (!p) return;
  const s = st();
  if (s.mode !== 'object') s.set({ mode: 'object' });
  s.runOp({ ...insertPart, label: `Insert ${p.name}` }, { part: p.data, at });
}

export function deleteSavedPart(id: string) {
  storeSavedParts(loadSavedParts().filter((x) => x.id !== id));
}

/** Export / import the whole parts library as a file (to back it up or share it). */
export async function exportPartsLibrary() {
  const list = loadSavedParts();
  if (!list.length) { st().toast('My parts is empty'); return; }
  await saveFile('my-parts.facetparts', JSON.stringify({ facetParts: 1, parts: list }), [{ name: 'Facet parts library', extensions: ['facetparts'] }]);
}
export async function importPartsLibrary() {
  const files = await openFiles([{ name: 'Facet parts library', extensions: ['facetparts'] }]);
  for (const f of files) {
    try {
      const j = JSON.parse(new TextDecoder().decode(f.data));
      const incoming = (j.parts ?? []) as ReturnType<typeof loadSavedParts>;
      const list = loadSavedParts();
      const have = new Set(list.map((p) => p.id));
      storeSavedParts([...incoming.filter((p) => !have.has(p.id)), ...list]);
      st().toast(`Added ${incoming.length} part(s)`);
    } catch (e) { alert(`Could not read ${f.name}: ${(e as Error).message}`); }
  }
}
import { descendants as descendantsOf } from '../core/doc';
