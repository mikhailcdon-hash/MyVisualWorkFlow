// Top bar: app menus, mode switch, selection mode, shading, layout and snapping.
import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../core/store';
import * as Ops from '../core/ops';
import { Icon } from './icons';
import * as A from './actions';
import { armLoopCut, toggleSection } from './Panels';
import { isMac, desktop } from '../io/platform';
import { PrimitiveKind, PRIMITIVES } from '../core/primitives';
import { ModifierType, MODIFIER_LABELS } from '../core/modifiers';

const M = isMac ? '⌘' : 'Ctrl+';
const SH = isMac ? '⇧' : 'Shift+';

type Item = { label: string; key?: string; run: () => void; disabled?: boolean } | '-';

function Menu({ label, items }: { label: string; items: Item[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button className={`menu-btn ${open ? 'on' : ''}`} onClick={() => setOpen(!open)}>{label}</button>
      {open && (
        <div className="menu-pop">
          {items.map((it, i) => it === '-' ? <div key={i} className="menu-sep" /> : (
            <button key={i} className="menu-item" disabled={it.disabled} onClick={() => { setOpen(false); it.run(); }}>
              <span>{it.label}</span>{it.key && <span className="menu-key">{it.key}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const run = (def: any, params: any = {}) => () => useApp.getState().runOp(def, params);

export function TopBar() {
  const mode = useApp((s) => s.mode);
  const selMode = useApp((s) => s.selMode);
  const shading = useApp((s) => s.shading);
  const layout = useApp((s) => s.layout);
  const snapOn = useApp((s) => s.snapOn);
  const xray = useApp((s) => s.xray);
  const snap = useApp((s) => s.doc.settings.snap);
  const filePath = useApp((s) => s.filePath);
  const dirty = useApp((s) => s.dirty);
  const hasSel = useApp((s) => s.selected.length > 0);
  const set = useApp((s) => s.set);
  const fileName = filePath ? filePath.split(/[\\/]/).pop() : 'Untitled';
  useEffect(() => {
    const t = `${fileName}${dirty ? ' •' : ''} — Facet Studio`;
    document.title = t;
    desktop?.setTitle(t);
  }, [fileName, dirty]);

  const fileItems: Item[] = [
    { label: 'New project', key: `${M}N`, run: A.newProject },
    { label: 'Open…', key: `${M}O`, run: A.openProject },
    { label: 'Save', key: `${M}S`, run: () => A.saveProject(false) },
    { label: 'Save as…', key: `${SH}${M}S`, run: () => A.saveProject(true) },
    '-',
    { label: 'Import model (STL, OBJ, GLB, 3MF, PLY)…', key: `${M}I`, run: A.importModels },
    { label: 'Export…', key: `${M}E`, run: () => set({ dialog: 'export' }) },
    { label: 'Save image of viewport…', run: A.saveSnapshot },
    '-',
    { label: 'Print check…', run: () => set({ dialog: 'printCheck' }) },
  ];
  const editItems: Item[] = [
    { label: 'Undo', key: `${M}Z`, run: A.undo },
    { label: 'Redo', key: `${SH}${M}Z`, run: A.redo },
    '-',
    { label: 'Duplicate', key: `${M}D`, run: A.duplicate },
    { label: 'Copy', key: `${M}C`, run: () => A.copySelection() },
    { label: 'Paste', key: `${M}V`, run: () => A.paste() },
    { label: 'Save selection to My parts…', run: () => A.saveAsPart() },
    { label: 'Delete', key: 'Del', run: A.deleteSelection },
    { label: 'Select all / none', key: `${M}A`, run: A.selectAll },
    '-',
    { label: 'Hide selected', key: 'H', run: () => A.hideSelected() },
    { label: 'Show all hidden', key: 'Alt+H', run: () => A.hideSelected(true) },
  ];
  const addItems: Item[] = [
    ...(Object.keys(PRIMITIVES) as PrimitiveKind[]).map((k) => ({ label: PRIMITIVES[k].label, run: run(Ops.addPrimitive, { kind: k }) })),
    { label: 'Text', run: run(Ops.addText, {}) },
    '-',
    { label: 'Point light', run: run(Ops.addLight, { type: 'point' }) },
    { label: 'Sun light', run: run(Ops.addLight, { type: 'sun' }) },
    { label: 'Spot light', run: run(Ops.addLight, { type: 'spot' }) },
    { label: 'Area light', run: run(Ops.addLight, { type: 'area' }) },
    { label: 'Camera', run: run(Ops.addCamera, {}) },
  ];
  const objectItems: Item[] = [
    { label: 'Combine (solids join, holes cut)', key: `${M}G`, run: run(Ops.combineObjects, { op: 'auto' }) },
    { label: 'Union', run: run(Ops.combineObjects, { op: 'union' }) },
    { label: 'Subtract from active', run: run(Ops.combineObjects, { op: 'subtract' }) },
    { label: 'Intersect', run: run(Ops.combineObjects, { op: 'intersect' }) },
    { label: 'Solid ⇄ Hole', key: `${SH}H`, run: A.toggleHole },
    '-',
    { label: 'Group', key: `${M}K`, run: run(Ops.groupObjects) },
    { label: 'Ungroup', key: `${SH}${M}K`, run: run(Ops.ungroup) },
    { label: 'Join meshes (no boolean)', key: `${M}J`, run: run(Ops.joinObjects) },
    { label: 'Separate loose pieces', run: run(Ops.separateLoose) },
    '-',
    { label: 'Align left (min X)', run: run(Ops.alignObjects, { axis: 0, mode: 'min' }) },
    { label: 'Align centre X', run: run(Ops.alignObjects, { axis: 0, mode: 'center' }) },
    { label: 'Align right (max X)', run: run(Ops.alignObjects, { axis: 0, mode: 'max' }) },
    { label: 'Align front (min Y)', run: run(Ops.alignObjects, { axis: 1, mode: 'min' }) },
    { label: 'Align centre Y', run: run(Ops.alignObjects, { axis: 1, mode: 'center' }) },
    { label: 'Align back (max Y)', run: run(Ops.alignObjects, { axis: 1, mode: 'max' }) },
    { label: 'Align bottom (min Z)', run: run(Ops.alignObjects, { axis: 2, mode: 'min' }) },
    { label: 'Align centre Z', run: run(Ops.alignObjects, { axis: 2, mode: 'center' }) },
    { label: 'Align top (max Z)', run: run(Ops.alignObjects, { axis: 2, mode: 'max' }) },
    '-',
    { label: 'Mirror X', run: run(Ops.mirrorObjects, { axis: 0 }) },
    { label: 'Mirror Y', run: run(Ops.mirrorObjects, { axis: 1 }) },
    { label: 'Mirror Z', run: run(Ops.mirrorObjects, { axis: 2 }) },
    '-',
    { label: 'Drop to workplane', key: 'D', run: run(Ops.dropToFloor) },
    { label: 'Hollow for printing…', run: () => useApp.getState().runOp(Ops.hollow, { thickness: 2, drain: 0 }) },
    { label: 'Apply rotation & scale', key: `${M}T`, run: run(Ops.applyTransform) },
    { label: 'Origin to centre', run: run(Ops.originToGeometry, { base: false }) },
    { label: 'Origin to bottom centre', run: run(Ops.originToGeometry, { base: true }) },
    { label: 'Apply all modifiers', run: run(Ops.convertToMesh) },
    '-',
    ...(['subdivision', 'mirror', 'array', 'radialArray', 'solidify', 'bevel', 'boolean'] as ModifierType[]).map((t) => ({ label: `Add ${MODIFIER_LABELS[t]}`, run: run(Ops.addModifier, { type: t }) })),
  ];
  const meshItems: Item[] = [
    { label: 'Extrude', key: `${SH}E`, run: run(Ops.extrude, { distance: 5 }) },
    { label: 'Extrude individual faces', run: run(Ops.extrude, { distance: 5, individual: true }) },
    { label: 'Inset', key: 'I', run: run(Ops.inset, { thickness: 2, depth: 0 }) },
    { label: 'Bevel edges', key: `${M}B`, run: run(Ops.bevel, { width: 1, segments: 1 }) },
    { label: 'Loop cut (click an edge)', key: `${M}R`, run: armLoopCut },
    { label: 'Subdivide', run: run(Ops.subdivideOp) },
    '-',
    { label: 'Fill / make face', key: 'F', run: run(Ops.fillOp) },
    { label: 'Merge at centre', key: 'Alt+M', run: run(Ops.mergeCenter) },
    { label: 'Merge by distance', run: run(Ops.mergeDistance, { distance: 0.01 }) },
    { label: 'Dissolve edges', run: run(Ops.dissolve) },
    { label: 'Smooth vertices', run: run(Ops.smoothOp, { factor: 0.5, iterations: 1 }) },
    { label: 'Duplicate faces', key: `${M}D`, run: A.duplicate },
    { label: 'Separate selection to new object', key: 'P', run: run(Ops.separateSelection) },
    '-',
    { label: 'Flip normals', run: run(Ops.flipOp) },
    { label: 'Recalculate normals (outside)', key: `${SH}N`, run: run(Ops.recalcOp) },
    { label: 'Triangulate', run: run(Ops.triangulateOp) },
    '-',
    { label: 'Delete', key: 'Del', run: A.deleteSelection },
    { label: 'Delete vertices', run: run(Ops.deleteElems, { what: 'verts' }) },
    { label: 'Delete edges', run: run(Ops.deleteElems, { what: 'edges' }) },
    { label: 'Delete faces', run: run(Ops.deleteElems, { what: 'faces' }) },
    '-',
    { label: 'Select linked', key: 'L', run: () => editSelect('linked') },
    { label: 'Grow selection', key: `${M}+`, run: () => editSelect('grow') },
    { label: 'Invert selection', key: `${M}I`, run: () => editSelect('invert') },
  ];
  const viewItems: Item[] = [
    { label: 'Frame selection', key: 'F', run: () => A.engine?.frameSelection() },
    { label: 'Top', key: '7', run: () => A.engine?.setView('top') },
    { label: 'Front', key: '1', run: () => A.engine?.setView('front') },
    { label: 'Right', key: '3', run: () => A.engine?.setView('right') },
    { label: 'Back', run: () => A.engine?.setView('back') },
    { label: 'Left', run: () => A.engine?.setView('left') },
    { label: 'Bottom', run: () => A.engine?.setView('bottom') },
    { label: 'Home view', key: '0', run: () => A.engine?.setView('iso') },
    { label: 'Perspective / orthographic', key: '5', run: () => A.engine?.toggleOrtho() },
    '-',
    { label: 'Single / quad view', key: `${M}\\`, run: () => set({ layout: layout === 'quad' ? 'single' : 'quad' }) },
    { label: 'X-ray', key: 'Alt+Z', run: () => set({ xray: !xray }) },
    { label: 'Toggle grid', run: () => set({ showGrid: !useApp.getState().showGrid }) },
    { label: 'Reset workplane', run: () => { set({ workplane: null }); } },
    { label: 'Section view (cut open)', key: 'Alt+X', run: () => toggleSection() },
    { label: 'Toggle timeline', run: () => set({ timelineOpen: !useApp.getState().timelineOpen }) },
    { label: 'Toggle print bed', run: () => set({ showBed: !useApp.getState().showBed }) },
  ];
  const helpItems: Item[] = [
    { label: 'Keyboard shortcuts', key: `${M}/`, run: () => set({ dialog: 'shortcuts' }) },
    { label: 'About Facet Studio', run: () => set({ dialog: 'about' }) },
  ];

  return (
    <div className={`topbar ${isMac && desktop ? 'mac-inset' : ''}`}>
      <div className="brand"><span className="logo">◆</span> Facet<span className="brand-2">Studio</span></div>
      <Menu label="File" items={fileItems} />
      <Menu label="Edit" items={editItems} />
      <Menu label="Add" items={addItems} />
      {mode === 'edit' ? <Menu label="Mesh" items={meshItems} /> : <Menu label="Object" items={objectItems} />}
      <Menu label="View" items={viewItems} />
      <Menu label="Help" items={helpItems} />
      <div className="tb-gap" />
      <div className="seg mode-seg" title="Tab switches modes">
        <button className={mode === 'object' ? 'on' : ''} onClick={() => A.setMode('object')}>Object</button>
        <button className={mode === 'edit' ? 'on' : ''} disabled={!hasSel} onClick={() => A.setMode('edit')}>Edit</button>
        <button className={mode === 'sculpt' ? 'on' : ''} disabled={!hasSel} onClick={() => A.setMode('sculpt')}>Sculpt</button>
      </div>
      {mode === 'edit' && (
        <div className="seg icon-seg">
          <button className={selMode === 'vert' ? 'on' : ''} title="Vertex select (1)" onClick={() => A.setSelMode('vert')}><Icon.vert /></button>
          <button className={selMode === 'edge' ? 'on' : ''} title="Edge select (2)" onClick={() => A.setSelMode('edge')}><Icon.edge /></button>
          <button className={selMode === 'face' ? 'on' : ''} title="Face select (3)" onClick={() => A.setSelMode('face')}><Icon.face /></button>
        </div>
      )}
      <div className="tb-gap" />
      <div className="seg icon-seg">
        <button className={snapOn ? 'on' : ''} title="Snap to grid (hold Ctrl/⌘ while dragging a value for big steps)" onClick={() => set({ snapOn: !snapOn })}><Icon.magnet /></button>
        <select className="select tiny" value={String(snap)} title="Grid snap step" onChange={(e) => useApp.getState().runOp(Ops.patchSettings, { patch: { snap: +e.target.value } })}>
          {['0.1', '0.25', '0.5', '1', '2', '5', '10'].map((v) => <option key={v} value={v}>{v} mm</option>)}
        </select>
      </div>
      <div className="seg icon-seg">
        <button className={xray ? 'on' : ''} title="X-ray: see and select through (Alt+Z)" onClick={() => set({ xray: !xray })}><Icon.xray /></button>
      </div>
      <div className="seg icon-seg" title="Shading (Z)">
        <button className={shading === 'wire' ? 'on' : ''} title="Wireframe" onClick={() => set({ shading: 'wire' })}><Icon.wire /></button>
        <button className={shading === 'solid' ? 'on' : ''} title="Solid" onClick={() => set({ shading: 'solid' })}><Icon.solid /></button>
        <button className={shading === 'material' ? 'on' : ''} title="Material preview" onClick={() => set({ shading: 'material' })}><Icon.material /></button>
        <button className={shading === 'render' ? 'on' : ''} title="Rendered: soft shadows, reflections and ambient occlusion" onClick={() => set({ shading: 'render', layout: 'single' })}><Icon.render /></button>
      </div>
      <div className="seg icon-seg">
        <button className={layout === 'single' ? 'on' : ''} title="Single view" onClick={() => set({ layout: 'single' })}><Icon.single /></button>
        <button className={layout === 'quad' ? 'on' : ''} title="Four views" onClick={() => set({ layout: 'quad', shading: shading === 'render' ? 'material' : shading })}><Icon.quad /></button>
      </div>
      <div className="seg icon-seg">
        <button title="Undo" onClick={A.undo}><Icon.undo /></button>
        <button title="Redo" onClick={A.redo}><Icon.redo /></button>
      </div>
      <button className="primary" onClick={() => set({ dialog: 'export' })}>Export</button>
    </div>
  );
}

export function editSelect(kind: 'linked' | 'grow' | 'invert') {
  const s = useApp.getState();
  if (s.mode !== 'edit' || !s.active) return;
  const o = s.doc.objects[s.active];
  if (!o?.mesh) return;
  const fn = kind === 'linked' ? Ops.linkedEdit : kind === 'grow' ? Ops.growEdit : Ops.invertEdit;
  s.setEditSel(fn(o.mesh, s.selMode, s.editSel));
}
