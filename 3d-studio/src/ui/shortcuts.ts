// Keyboard shortcuts. One table drives both the key handling and the
// "Keyboard shortcuts" help dialog.
import { insertKey, deleteKey } from '../core/anim';
import { goToFrame } from './Timeline';
import { toggleSection } from './Panels';
import { useApp } from '../core/store';
import * as Ops from '../core/ops';
import * as A from './actions';
import { armLoopCut } from './Panels';
import { editSelect } from './TopBar';
import { isMac } from '../io/platform';

export interface Shortcut { keys: string; label: string; group: string; when?: 'object' | 'edit' }

export const SHORTCUTS: Shortcut[] = [
  { group: 'File', keys: 'Mod+N', label: 'New project' },
  { group: 'File', keys: 'Mod+O', label: 'Open project' },
  { group: 'File', keys: 'Mod+S', label: 'Save (Shift for Save As)' },
  { group: 'File', keys: 'Mod+I', label: 'Import model', when: 'object' },
  { group: 'File', keys: 'Mod+E', label: 'Export' },
  { group: 'General', keys: 'Mod+Z', label: 'Undo' },
  { group: 'General', keys: 'Mod+Shift+Z', label: 'Redo' },
  { group: 'General', keys: 'Tab', label: 'Object / Edit mode' },
  { group: 'General', keys: 'Q W E R', label: 'Select / Move / Rotate / Scale tool' },
  { group: 'General', keys: 'M', label: 'Measure tool' },
  { group: 'General', keys: 'Mod+A', label: 'Select all / none' },
  { group: 'General', keys: 'Mod+D', label: 'Duplicate' },
  { group: 'General', keys: 'Delete', label: 'Delete' },
  { group: 'General', keys: 'Z', label: 'Cycle shading (wire / solid / material)' },
  { group: 'General', keys: 'Alt+Z', label: 'X-ray' },
  { group: 'General', keys: 'Mod+/', label: 'Show shortcuts' },
  { group: 'View', keys: 'Right-drag', label: 'Orbit (or Alt+left drag, or two-finger scroll)' },
  { group: 'View', keys: 'Shift+Right-drag', label: 'Pan (or Shift+two-finger scroll)' },
  { group: 'View', keys: 'Scroll / pinch', label: 'Zoom to cursor' },
  { group: 'View', keys: 'F', label: 'Frame selection', when: 'object' },
  { group: 'View', keys: '.', label: 'Frame selection (any mode)' },
  { group: 'View', keys: '1 3 7', label: 'Front / Right / Top view (numpad in Edit mode)' },
  { group: 'View', keys: '5', label: 'Perspective / orthographic' },
  { group: 'View', keys: '0', label: 'Home view' },
  { group: 'View', keys: 'Mod+\\', label: 'Single / quad view' },
  { group: 'Objects', keys: 'Arrows', label: 'Nudge by snap step (Shift ×10, Mod+↑↓ = Z)', when: 'object' },
  { group: 'Objects', keys: 'D', label: 'Drop to workplane', when: 'object' },
  { group: 'Objects', keys: 'Shift+H', label: 'Solid ⇄ Hole', when: 'object' },
  { group: 'Objects', keys: 'Mod+G', label: 'Combine (solids join, holes cut)', when: 'object' },
  { group: 'Objects', keys: 'Mod+K', label: 'Group (Shift to ungroup)', when: 'object' },
  { group: 'Objects', keys: 'Mod+J', label: 'Join meshes', when: 'object' },
  { group: 'Objects', keys: 'Mod+T', label: 'Apply rotation & scale', when: 'object' },
  { group: 'Objects', keys: 'H', label: 'Hide (Alt+H shows all)' },
  { group: 'Mesh editing', keys: '1 2 3', label: 'Vertex / Edge / Face select', when: 'edit' },
  { group: 'Sculpting', keys: 'Drag', label: 'Sculpt with the current brush' },
  { group: 'Sculpting', keys: 'Shift+Drag', label: 'Smooth' },
  { group: 'Sculpting', keys: 'Mod+Drag', label: 'Subtract (dig in)' },
  { group: 'Sculpting', keys: '1 … 7', label: 'Draw, Inflate, Smooth, Grab, Flatten, Pinch, Crease' },
  { group: 'Sculpting', keys: '[ ]', label: 'Smaller / bigger brush' },
  { group: 'Sculpting', keys: 'X', label: 'Mirror X on/off' },
  { group: 'Mesh editing', keys: 'Shift+E', label: 'Extrude', when: 'edit' },
  { group: 'Mesh editing', keys: 'I', label: 'Inset', when: 'edit' },
  { group: 'Mesh editing', keys: 'Mod+B', label: 'Bevel', when: 'edit' },
  { group: 'Mesh editing', keys: 'Mod+R', label: 'Loop cut (click an edge)', when: 'edit' },
  { group: 'Mesh editing', keys: 'F', label: 'Fill / make face', when: 'edit' },
  { group: 'Mesh editing', keys: 'Alt+M', label: 'Merge at centre', when: 'edit' },
  { group: 'Mesh editing', keys: 'L', label: 'Select linked', when: 'edit' },
  { group: 'Mesh editing', keys: 'Mod+I', label: 'Invert selection', when: 'edit' },
  { group: 'Mesh editing', keys: 'Mod+=', label: 'Grow selection', when: 'edit' },
  { group: 'Mesh editing', keys: 'P', label: 'Separate selection', when: 'edit' },
  { group: 'Mesh editing', keys: 'Shift+N', label: 'Recalculate normals', when: 'edit' },
  { group: 'Mesh editing', keys: 'Alt+click edge', label: 'Select edge loop', when: 'edit' },
  { group: 'Mesh editing', keys: 'O', label: 'Soft (proportional) editing on/off; [ ] change radius', when: 'edit' },
  { group: 'Objects', keys: 'Mod+C / Mod+X / Mod+V', label: 'Copy / cut / paste (works between projects)', when: 'object' },
  { group: 'Objects', keys: 'Shift+W', label: 'Workplane tool (click a face to build on it)', when: 'object' },
  { group: 'View', keys: 'Alt+X', label: 'Section view (cut models open)' },
  { group: 'Animation', keys: 'Space', label: 'Play / pause' },
  { group: 'Animation', keys: 'K', label: 'Insert keyframe for selection' },
  { group: 'Animation', keys: 'Alt+K', label: 'Delete keyframe at current frame' },
  { group: 'Animation', keys: 'Home / End', label: 'Go to first / last frame' },
];

export const prettyKeys = (k: string) => k.replace(/Mod\+/g, isMac ? '⌘' : 'Ctrl+').replace(/Shift\+/g, isMac ? '⇧' : 'Shift+').replace(/Alt\+/g, isMac ? '⌥' : 'Alt+');

const runOp = (def: any, p: any = {}) => useApp.getState().runOp(def, p);

export function handleKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  const s = useApp.getState();
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  const edit = s.mode === 'edit';
  const handled = () => { e.preventDefault(); e.stopPropagation(); };

  if (s.dialog && k === 'escape') { s.set({ dialog: null }); return handled(); }

  if (mod) {
    switch (k) {
      case 'z': if (e.shiftKey) A.redo(); else A.undo(); return handled();
      case 'y': A.redo(); return handled();
      case 's': A.saveProject(e.shiftKey); return handled();
      case 'o': A.openProject(); return handled();
      case 'n': A.newProject(); return handled();
      case 'e': s.set({ dialog: 'export' }); return handled();
      case 'd': A.duplicate(); return handled();
      case 'c': if (!edit) { A.copySelection(); return handled(); } return;
      case 'x': if (!edit) { A.copySelection(true); return handled(); } return;
      case 'v': if (!edit) { A.paste(); return handled(); } return;
      case 'a': A.selectAll(); return handled();
      case 'g': if (!edit) runOp(Ops.combineObjects, { op: 'auto' }); return handled();
      case 'k': if (!edit) runOp(e.shiftKey ? Ops.ungroup : Ops.groupObjects); return handled();
      case 'j': if (!edit) runOp(Ops.joinObjects); return handled();
      case 't': if (!edit) runOp(Ops.applyTransform); return handled();
      case 'b': if (edit) runOp(Ops.bevel, { width: 1, segments: 1 }); return handled();
      case 'r': if (edit) armLoopCut(); return handled();
      case 'i': if (edit) editSelect('invert'); else A.importModels(); return handled();
      case '=': case '+': if (edit) { editSelect('grow'); return handled(); } return;
      case '/': s.set({ dialog: 'shortcuts' }); return handled();
      case '\\': s.set({ layout: s.layout === 'quad' ? 'single' : 'quad', shading: s.shading === 'render' ? 'material' : s.shading }); return handled();
    }
    if (!edit && e.key.startsWith('Arrow') && (k === 'arrowup' || k === 'arrowdown')) { nudge(e); return handled(); }
    return;
  }

  // numpad views work in every mode
  if (e.code.startsWith('Numpad')) {
    const n = e.code.slice(6);
    const map: Record<string, any> = { '1': 'front', '3': 'right', '7': 'top', '0': 'iso' };
    if (map[n]) { A.engine?.setView(e.ctrlKey ? ({ front: 'back', right: 'left', top: 'bottom' } as any)[map[n]] ?? map[n] : map[n]); return handled(); }
    if (n === '5') { A.engine?.toggleOrtho(); return handled(); }
    if (n === 'Decimal') { A.engine?.frameSelection(); return handled(); }
  }

  if (e.altKey) {
    if (e.code === 'KeyZ') { s.set({ xray: !s.xray }); return handled(); }
    if (e.code === 'KeyX') { toggleSection(); return handled(); }
    if (e.code === 'KeyH') { A.hideSelected(true); return handled(); }
    if (e.code === 'KeyM' && edit) { runOp(Ops.mergeCenter); return handled(); }
    if (e.code === 'KeyK' && !edit && s.selected.length) { runOp(deleteKey, { ids: s.selected, frame: s.frame }); return handled(); }
    return;
  }

  if (s.mode === 'sculpt') {
    const brushes = ['draw', 'inflate', 'smooth', 'grab', 'flatten', 'pinch', 'crease'] as const;
    if (/^[1-7]$/.test(k)) { s.set({ brush: { ...s.brush, type: brushes[+k - 1] } }); return handled(); }
    if (k === '[' || k === ']') { s.set({ brush: { ...s.brush, radius: Math.max(5, Math.min(300, Math.round(s.brush.radius * (k === ']' ? 1.15 : 1 / 1.15)))) } }); return handled(); }
    if (k === 'x') { s.set({ brush: { ...s.brush, symmetryX: !s.brush.symmetryX } }); s.toast(`Mirror X ${!s.brush.symmetryX ? 'on' : 'off'}`); return handled(); }
  }
  switch (k) {
    case 'tab': A.toggleEditMode(); return handled();
    case ' ': if (s.mode === 'object') { s.set({ playing: !s.playing }); return handled(); } return;
    case 'escape':
      if (A.engine?.loopCutArmed) { A.engine.loopCutArmed = false; s.toast('Loop cut cancelled'); return handled(); }
      if (s.tool === 'measure') { s.set({ measure: null }); return handled(); }
      if (edit) s.setEditSel({ verts: [], edges: [], faces: [] }); else s.select([]);
      return handled();
    case 'delete': case 'backspace': A.deleteSelection(); return handled();
    case 'q': s.set({ tool: 'select' }); return handled();
    case 'w': s.set({ tool: e.shiftKey ? 'workplane' : 'move' }); if (e.shiftKey) s.toast('Workplane: click a face to build on it, or empty space to reset'); return handled();
    case 'e': if (edit && e.shiftKey) { runOp(Ops.extrude, { distance: 5 }); return handled(); } s.set({ tool: 'rotate' }); return handled();
    case 'r': s.set({ tool: 'scale' }); return handled();
    case 'm': s.set({ tool: 'measure' }); s.toast('Measure: click two points (snaps to corners). Esc clears.'); return handled();
    case 'z': {
      const order = ['solid', 'material', 'wire'] as const;
      const i = order.indexOf(s.shading as any);
      s.set({ shading: order[(i + 1) % order.length] });
      return handled();
    }
    case '.': A.engine?.frameSelection(); return handled();
    case 'h': if (e.shiftKey) { if (!edit) A.toggleHole(); } else A.hideSelected(); return handled();
    case 'n': if (edit && e.shiftKey) { runOp(Ops.recalcOp); return handled(); } return;
  }
  if (edit) {
    switch (k) {
      case '1': A.setSelMode('vert'); return handled();
      case '2': A.setSelMode('edge'); return handled();
      case '3': A.setSelMode('face'); return handled();
      case 'i': runOp(Ops.inset, { thickness: 2, depth: 0 }); return handled();
      case 'f': runOp(Ops.fillOp); return handled();
      case 'l': editSelect('linked'); return handled();
      case 'p': runOp(Ops.separateSelection); return handled();
      case 'o': { const pe = s.propEdit; s.set({ propEdit: { ...pe, on: !pe.on } }); s.toast(`Soft editing ${!pe.on ? `on (radius ${pe.radius} mm, [ ] to change)` : 'off'}`); return handled(); }
      case '[': case ']': if (s.propEdit.on) { const r = Math.max(1, Math.min(2000, Math.round(s.propEdit.radius * (k === ']' ? 1.25 : 0.8)))); s.set({ propEdit: { ...s.propEdit, radius: r } }); s.toast(`Soft editing radius ${r} mm`); return handled(); } return;
    }
  } else {
    switch (k) {
      case 'f': A.engine?.frameSelection(); return handled();
      case 'd': runOp(Ops.dropToFloor); return handled();
      case 'k': if (s.selected.length) runOp(insertKey, { ids: s.selected, frame: s.frame }); return handled();
      case 'home': goToFrame(0); return handled();
      case 'end': goToFrame(s.doc.settings.frameEnd); return handled();
      case '1': A.engine?.setView('front'); return handled();
      case '3': A.engine?.setView('right'); return handled();
      case '7': A.engine?.setView('top'); return handled();
      case '5': A.engine?.toggleOrtho(); return handled();
      case '0': A.engine?.setView('iso'); return handled();
      case 'arrowleft': case 'arrowright': case 'arrowup': case 'arrowdown': nudge(e); return handled();
    }
  }
}

/** Move selected objects with the arrow keys (relative to the view direction). */
function nudge(e: KeyboardEvent) {
  const s = useApp.getState();
  const ids = s.selected.filter((id) => s.doc.objects[id] && !s.doc.objects[id].locked);
  if (!ids.length) return;
  const step = (s.doc.settings.snap || 1) * (e.shiftKey ? 10 : 1);
  const k = e.key;
  let d: [number, number, number] = [0, 0, 0];
  if (e.metaKey || e.ctrlKey) d = [0, 0, k === 'ArrowUp' ? step : -step];
  else {
    // pick the world axis that best matches screen right/up
    const cam = A.engine?.mainRig.persp;
    let rx = 1, ry = 0, ux = 0, uy = 1;
    if (cam) {
      const m = cam.matrixWorld.elements;
      rx = m[0]; ry = m[1];
      ux = -m[8]; uy = -m[9]; // forward projected on the ground
      if (Math.hypot(ux, uy) < 1e-3) { ux = m[4]; uy = m[5]; }
    }
    const snapAxis = (x: number, y: number): [number, number] => Math.abs(x) > Math.abs(y) ? [Math.sign(x), 0] : [0, Math.sign(y)];
    const [ax, ay] = snapAxis(rx, ry), [bx, by] = snapAxis(ux, uy);
    if (k === 'ArrowRight') d = [ax * step, ay * step, 0];
    if (k === 'ArrowLeft') d = [-ax * step, -ay * step, 0];
    if (k === 'ArrowUp') d = [bx * step, by * step, 0];
    if (k === 'ArrowDown') d = [-bx * step, -by * step, 0];
  }
  const ts = ids.map((id) => {
    const t = s.doc.objects[id].t;
    return { ...t, p: [t.p[0] + d[0], t.p[1] + d[1], t.p[2] + d[2]] as [number, number, number] };
  });
  s.runOp({ ...Ops.setTransform, label: 'Nudge' }, { ids, t: ts });
}
