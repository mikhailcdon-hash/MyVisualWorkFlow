// Left side (tools + shape library), outliner, adjust-last-operation panel,
// navigation widget and status bar.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { bounds } from '../core/mesh';
import { evaluatedWorld } from '../core/evaluate';
import { useApp, Tool } from '../core/store';
import * as Ops from '../core/ops';
import { PRIMITIVES, PrimitiveKind } from '../core/primitives';
import { SceneObject, childrenOf } from '../core/doc';
import { Icon, ShapeIcon } from './icons';
import { NumberField, Check } from './widgets';
import { engine, toggleHole, deleteSelection, addSculptDetail, saveAsPart, insertSavedPart, deleteSavedPart, exportPartsLibrary, importPartsLibrary } from './actions';
import { loadSavedParts, SavedPart } from '../core/parts';
import { BrushType, BRUSH_LABELS } from '../viewport/sculpt';
import { isMac } from '../io/platform';

const mod = isMac ? '⌘' : 'Ctrl+';

// ------------------------------------------------------------------ toolbar

export function Toolbar() {
  const tool = useApp((s) => s.tool);
  const mode = useApp((s) => s.mode);
  const set = useApp((s) => s.set);
  const tools: { id: Tool; icon: keyof typeof Icon; label: string; key: string }[] = [
    { id: 'select', icon: 'select', label: 'Select', key: 'Q' },
    { id: 'move', icon: 'move', label: 'Move', key: 'W' },
    { id: 'rotate', icon: 'rotate', label: 'Rotate', key: 'E' },
    { id: 'scale', icon: 'scale', label: 'Scale', key: 'R' },
    { id: 'measure', icon: 'measure', label: 'Measure', key: 'M' },
    { id: 'workplane', icon: 'workplane', label: 'Workplane: click a face to build on it (click empty space to reset)', key: 'Shift+W' },
  ];
  const run = (def: any, params: any) => useApp.getState().runOp(def, params);
  return (
    <div className="toolbar">
      {tools.map((t) => {
        const I = Icon[t.icon];
        return (
          <button key={t.id} className={`tb ${tool === t.id ? 'on' : ''}`} title={`${t.label} (${t.key})`} onClick={() => set({ tool: t.id, measure: t.id === 'measure' ? useApp.getState().measure : null })}>
            <I />
          </button>
        );
      })}
      <div className="tb-sep" />
      {mode === 'sculpt' ? <BrushButtons /> : mode === 'edit' ? (
        <>
          <button className="tb" title="Extrude (X… in Blender is E; here: Shift+E)" onClick={() => run(Ops.extrude, { distance: 5 })}><Icon.extrude /></button>
          <button className="tb" title="Inset faces (I)" onClick={() => run(Ops.inset, { thickness: 2, depth: 0 })}><Icon.inset /></button>
          <button className="tb" title={`Bevel edges (${mod}B)`} onClick={() => run(Ops.bevel, { width: 1, segments: 1 })}><Icon.bevel /></button>
          <button className={`tb ${engine?.loopCutArmed ? 'on' : ''}`} title={`Loop cut: then click an edge (${mod}R)`} onClick={() => armLoopCut()}><Icon.loopcut /></button>
          <button className="tb" title="Subdivide selected faces" onClick={() => run(Ops.subdivideOp, {})}><Icon.subdivide /></button>
          <button className="tb" title="Delete (Del)" onClick={() => deleteSelection()}><Icon.trash /></button>
          <PropButton />
        </>
      ) : (
        <>
          <button className="tb" title={`Combine: solids join, holes cut (${mod}G)`} onClick={() => run(Ops.combineObjects, { op: 'auto' })}><Icon.union /></button>
          <button className="tb" title="Subtract: cut the others out of the active object" onClick={() => run(Ops.combineObjects, { op: 'subtract' })}><Icon.subtract /></button>
          <button className="tb" title="Intersect: keep only the overlap" onClick={() => run(Ops.combineObjects, { op: 'intersect' })}><Icon.intersect /></button>
          <button className="tb" title="Toggle Solid / Hole (H… is hide; use Shift+H)" onClick={() => toggleHole()}><Icon.hole /></button>
        </>
      )}
    </div>
  );
}

const BRUSH_KEYS: Record<BrushType, string> = { draw: '1', inflate: '2', smooth: '3', grab: '4', flatten: '5', pinch: '6', crease: '7' };
const BrushIcon = ({ t }: { t: BrushType }) => {
  const paths: Record<BrushType, React.ReactNode> = {
    draw: <path d="M3 17c4 0 4-6 9-6s5 6 9 6" />,
    inflate: <><circle cx="12" cy="13" r="6" /><path d="M12 3v3M5 6l2 2M19 6l-2 2" /></>,
    smooth: <path d="M3 15c3-2 6-2 9 0s6 2 9 0" />,
    grab: <><path d="M8 13V6a1.5 1.5 0 0 1 3 0v6M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-3l-2-4a1.5 1.5 0 0 1 2.5-1.5L8 13" /></>,
    flatten: <><path d="M3 14h18" /><path d="M6 10l3 4M18 10l-3 4" /></>,
    pinch: <><path d="M4 8l6 4-6 4M20 8l-6 4 6 4" /></>,
    crease: <path d="M3 8l9 8 9-8" />,
  };
  return <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">{paths[t]}</svg>;
};

function BrushButtons() {
  const brush = useApp((s) => s.brush);
  return (
    <>
      {(Object.keys(BRUSH_LABELS) as BrushType[]).map((t) => (
        <button key={t} className={`tb ${brush.type === t ? 'on' : ''}`} title={`${BRUSH_LABELS[t]} brush (${BRUSH_KEYS[t]})`} onClick={() => useApp.getState().set({ brush: { ...brush, type: t } })}><BrushIcon t={t} /></button>
      ))}
    </>
  );
}

/** Brush settings shown across the top of the viewport in Sculpt mode. */
export function SculptBar() {
  const mode = useApp((s) => s.mode);
  const brush = useApp((s) => s.brush);
  const verts = useApp((s) => (s.active && s.doc.objects[s.active]?.mesh ? s.doc.objects[s.active].mesh!.v.length / 3 : 0));
  if (mode !== 'sculpt') return null;
  const set = (p: Partial<typeof brush>) => useApp.getState().set({ brush: { ...brush, ...p } });
  return (
    <div className="sculptbar">
      <b>{BRUSH_LABELS[brush.type]}</b>
      <label>Radius</label>
      <input type="range" min={5} max={300} value={brush.radius} onChange={(e) => set({ radius: +e.target.value })} title="[ and ] keys" />
      <span className="val">{brush.radius}px</span>
      <label>Strength</label>
      <input type="range" min={0.02} max={1} step={0.02} value={brush.strength} onChange={(e) => set({ strength: +e.target.value })} />
      <span className="val">{brush.strength.toFixed(2)}</span>
      <div className="seg">
        <button className={!brush.invert ? 'on' : ''} onClick={() => set({ invert: false })} title="Add (default)">+ Add</button>
        <button className={brush.invert ? 'on' : ''} onClick={() => set({ invert: true })} title="Subtract (or hold Ctrl/⌘)">− Sub</button>
      </div>
      <Check checked={brush.symmetryX} onChange={(v) => set({ symmetryX: v })} label="Mirror X" />
      <span className="sep" />
      <span className="val" title="More vertices = finer detail">{verts.toLocaleString()} verts</span>
      <button className="btn" onClick={() => addSculptDetail(true)} title="Subdivide and smooth: more detail, rounder shape">Add detail</button>
      <button className="btn" onClick={() => addSculptDetail(false)} title="Subdivide without changing the shape">Add detail (keep shape)</button>
    </div>
  );
}

/** Scene bounds along an axis (visible meshes), for the section slider. */
function sceneRange(doc: any, axis: 'x' | 'y' | 'z'): [number, number] {
  const i = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
  let lo = Infinity, hi = -Infinity;
  for (const id of Object.keys(doc.objects)) {
    const o = doc.objects[id];
    if (!o.mesh || !o.visible) continue;
    const b = bounds(evaluatedWorld(doc, id));
    lo = Math.min(lo, b.min[i]); hi = Math.max(hi, b.max[i]);
  }
  return isFinite(lo) ? [lo, hi] : [-50, 50];
}

export function toggleSection() {
  const s = useApp.getState();
  if (s.section) { s.set({ section: null }); return; }
  const [lo, hi] = sceneRange(s.doc, 'x');
  s.set({ section: { axis: 'x', pos: Math.round(((lo + hi) / 2) * 10) / 10, flip: false } });
  s.toast('Section view: the models are cut open so you can see inside');
}

export function SectionBar() {
  const sec = useApp((s) => s.section);
  const doc = useApp((s) => s.doc);
  const mode = useApp((s) => s.mode);
  const range = useMemo(() => (sec ? sceneRange(doc, sec.axis) : [0, 0]), [doc, sec?.axis]);
  if (!sec || mode === 'sculpt') return null;
  const set = (p: Partial<NonNullable<typeof sec>>) => {
    const next = { ...sec, ...p };
    if (p.axis && p.axis !== sec.axis) { const [lo, hi] = sceneRange(doc, p.axis); next.pos = Math.round(((lo + hi) / 2) * 10) / 10; }
    useApp.getState().set({ section: next });
  };
  const [lo, hi] = range;
  return (
    <div className="sculptbar sectionbar">
      <b>Section</b>
      <div className="seg">
        {(['x', 'y', 'z'] as const).map((a) => <button key={a} className={sec.axis === a ? 'on' : ''} onClick={() => set({ axis: a })}>{a.toUpperCase()}</button>)}
      </div>
      <input type="range" min={lo - 0.01} max={hi + 0.01} step={Math.max(0.1, (hi - lo) / 400)} value={sec.pos} onChange={(e) => set({ pos: +e.target.value })} style={{ width: 200 }} />
      <span className="val">{sec.pos.toFixed(1)} mm</span>
      <button className="btn" onClick={() => set({ flip: !sec.flip })} title="Show the other side">Flip</button>
      <button className="btn" onClick={() => useApp.getState().set({ section: null })}>Done</button>
    </div>
  );
}

function PropButton() {
  const pe = useApp((s) => s.propEdit);
  return (
    <button className={`tb ${pe.on ? 'on' : ''}`} title={`Soft editing (O): moving vertices also pulls their neighbours within ${pe.radius} mm. [ and ] change the radius.`}
      onClick={() => { useApp.getState().set({ propEdit: { ...pe, on: !pe.on } }); useApp.getState().toast(`Soft editing ${!pe.on ? `on (radius ${pe.radius} mm)` : 'off'}`); }}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><circle cx="12" cy="12" r="9" strokeDasharray="2 2.4" /><circle cx="12" cy="12" r="2.5" fill="currentColor" /></svg>
    </button>
  );
}

export function HeatLegend() {
  const t = useApp((s) => s.thickView);
  if (!t) return null;
  return (
    <div className="heat-legend">
      <b>Wall thickness</b>
      <span><i style={{ background: '#e5484d' }} />under {t} mm (too thin)</span>
      <span><i style={{ background: '#f5c542' }} />{t}–{+(t * 3).toFixed(2)} mm</span>
      <span><i style={{ background: '#46b37a' }} />thick enough</span>
      <button onClick={() => useApp.getState().set({ dialog: 'printCheck' })}>Settings</button>
      <button onClick={() => useApp.getState().set({ thickView: null })}>Done</button>
    </div>
  );
}

export function armLoopCut() {
  if (!engine) return;
  const s = useApp.getState();
  if (s.mode !== 'edit') return;
  engine.loopCutArmed = !engine.loopCutArmed;
  s.toast(engine.loopCutArmed ? 'Loop cut: hover an edge to preview, click to cut (Esc cancels)' : 'Loop cut cancelled');
}

// ------------------------------------------------------------------ shape library

const SHAPES: PrimitiveKind[] = ['box', 'roundedBox', 'cylinder', 'sphere', 'cone', 'pyramid', 'wedge', 'torus', 'tube', 'icosphere', 'plane', 'star', 'heart'];

export function Library() {
  const [asHole, setAsHole] = useState(false);
  const add = (kind: PrimitiveKind) => {
    const s = useApp.getState();
    if (s.mode === 'edit') s.set({ mode: 'object' });
    // place next to existing things so new shapes don't pile up invisibly inside each other
    const wp = s.workplane;
    s.runOp(Ops.addPrimitive, wp ? { kind, at: wp.o, normal: wp.n } : { kind });
    if (asHole) toggleHole();
  };
  return (
    <div className="library">
      <div className="panel-title">Shapes <span className="muted">drag or click</span></div>
      <div className="shape-grid">
        {SHAPES.map((k) => (
          <button key={k} className="shape" draggable title={`${PRIMITIVES[k].label}: click to add at the centre, or drag onto the workplane`}
            onDragStart={(e) => { e.dataTransfer.setData('application/x-facet-shape', k); e.dataTransfer.effectAllowed = 'copy'; }}
            onClick={() => add(k)}>
            <ShapeIcon kind={k} size={38} />
            <span>{PRIMITIVES[k].label}</span>
          </button>
        ))}
        <button className="shape" draggable title="3D text: click to add, then type in the panel on the right"
          onDragStart={(e) => { e.dataTransfer.setData('application/x-facet-shape', 'text'); e.dataTransfer.effectAllowed = 'copy'; }}
          onClick={() => { const s = useApp.getState(); if (s.mode === 'edit') s.set({ mode: 'object' }); const wp = s.workplane; s.runOp(Ops.addText, wp ? { at: wp.o, normal: wp.n } : {}); if (asHole) toggleHole(); s.set({ rightTab: 'object' }); }}>
          <svg width={38} height={38} viewBox="0 0 40 40"><text x="20" y="29" textAnchor="middle" fontSize="24" fontWeight="700" fill="#8fb6f2" stroke="#1f2b3d" strokeWidth="0.6" fontFamily="Helvetica, Arial">Aa</text></svg>
          <span>Text</span>
        </button>
      </div>
      <div className="lib-opts"><Check checked={asHole} onChange={setAsHole} label="Add as hole" /></div>
      <MyParts />
      <div className="panel-title">Add</div>
      <div className="add-list">
        <button onClick={() => useApp.getState().runOp(Ops.addLight, { type: 'point' })}><Icon.light /> Point light</button>
        <button onClick={() => useApp.getState().runOp(Ops.addLight, { type: 'sun' })}><Icon.light /> Sun light</button>
        <button onClick={() => useApp.getState().runOp(Ops.addLight, { type: 'spot' })}><Icon.light /> Spot light</button>
        <button onClick={() => useApp.getState().runOp(Ops.addLight, { type: 'area' })}><Icon.light /> Area light</button>
        <button onClick={() => useApp.getState().runOp(Ops.addCamera, {})}><Icon.camera /> Camera</button>
      </div>
    </div>
  );
}

function MyParts() {
  const [parts, setParts] = useState<SavedPart[]>(() => loadSavedParts());
  const hasSel = useApp((s) => s.selected.length > 0 && s.mode === 'object');
  useEffect(() => {
    const on = () => setParts(loadSavedParts());
    window.addEventListener('facet-parts', on);
    window.addEventListener('storage', on);
    return () => { window.removeEventListener('facet-parts', on); window.removeEventListener('storage', on); };
  }, []);
  return (
    <>
      <div className="panel-title">My parts <span className="muted">
        <button className="linkish" title="Import a parts library file" onClick={() => importPartsLibrary()}>Import</button>
        {parts.length > 0 && <button className="linkish" title="Save all your parts to a file (backup or share)" onClick={() => exportPartsLibrary()}>Export</button>}
      </span></div>
      {parts.length > 0 && (
        <div className="shape-grid parts">
          {parts.map((p) => (
            <div key={p.id} className="shape part" draggable title={`${p.name}: click to add, or drag onto the workplane`}
              onDragStart={(e) => { e.dataTransfer.setData('application/x-facet-part', p.id); e.dataTransfer.effectAllowed = 'copy'; }}
              onClick={() => insertSavedPart(p.id)}>
              {p.thumb ? <img src={p.thumb} width={44} height={44} alt="" draggable={false} /> : <Icon.cube />}
              <span>{p.name}</span>
              <button className="del" title="Remove from My parts" onClick={(e) => { e.stopPropagation(); deleteSavedPart(p.id); }}>✕</button>
            </div>
          ))}
        </div>
      )}
      <button className="save-part" disabled={!hasSel} onClick={() => saveAsPart()}
        title="Save the selected objects as a reusable part">＋ Save selection as part</button>
    </>
  );
}

// ------------------------------------------------------------------ outliner

export function Outliner() {
  const doc = useApp((s) => s.doc);
  const selected = useApp((s) => s.selected);
  const active = useApp((s) => s.active);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const sel = new Set(selected);
  const roots = childrenOf(doc, null);
  const iconFor = (o: SceneObject) => o.kind === 'light' ? <Icon.light /> : o.kind === 'camera' ? <Icon.camera /> : o.kind === 'group' ? <Icon.group /> : o.hole ? <Icon.hole /> : <Icon.cube />;
  const flat: string[] = [];
  const walk = (ids: string[]) => { for (const id of ids) { flat.push(id); if (!collapsed[id]) walk(childrenOf(doc, id)); } };
  walk(roots);
  const lastClick = useRef<string | null>(null);
  const click = (id: string, e: React.MouseEvent) => {
    const s = useApp.getState();
    if (s.mode === 'edit' && id !== s.active) s.set({ mode: 'object' });
    if (e.shiftKey && lastClick.current) {
      const a = flat.indexOf(lastClick.current), b = flat.indexOf(id);
      if (a >= 0 && b >= 0) { s.select(flat.slice(Math.min(a, b), Math.max(a, b) + 1)); return; }
    }
    s.select([id], e.metaKey || e.ctrlKey);
    lastClick.current = id;
  };
  const row = (id: string, depth: number): React.ReactNode => {
    const o = doc.objects[id];
    if (!o) return null;
    const kids = childrenOf(doc, id);
    return (
      <React.Fragment key={id}>
        <div className={`ol-row ${sel.has(id) ? 'sel' : ''} ${active === id ? 'active' : ''} ${!o.visible ? 'hidden' : ''} ${dragOver === id ? 'drop' : ''}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          draggable
          onDragStart={(e) => { e.dataTransfer.setData('application/x-facet-obj', id); }}
          onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-facet-obj')) { e.preventDefault(); setDragOver(id); } }}
          onDragLeave={() => setDragOver(null)}
          onDrop={(e) => {
            setDragOver(null);
            const src = e.dataTransfer.getData('application/x-facet-obj');
            if (!src || src === id) return;
            const ids = sel.has(src) ? selected : [src];
            // drop on a group: put inside; drop on anything else: place next to it
            const target = doc.objects[id];
            useApp.getState().runOp(Ops.reparent, target.kind === 'group' ? { ids, parent: id } : { ids, parent: target.parent, before: id });
          }}
          onClick={(e) => click(id, e)}
          onDoubleClick={() => setRenaming(id)}>
          <span className="ol-twist" onClick={(e) => { e.stopPropagation(); setCollapsed({ ...collapsed, [id]: !collapsed[id] }); }}>
            {kids.length ? (collapsed[id] ? '▸' : '▾') : ''}
          </span>
          <span className={`ol-icon ${o.kind}`}>{iconFor(o)}</span>
          {renaming === id ? (
            <input className="ol-rename" autoFocus defaultValue={o.name}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null); }}
              onBlur={(e) => { setRenaming(null); if (e.target.value && e.target.value !== o.name) useApp.getState().runOp({ ...Ops.patchObject, label: 'Rename' }, { id, patch: { name: e.target.value } }); }} />
          ) : <span className="ol-name">{o.name}</span>}
          {o.modifiers && o.modifiers.length > 0 && <span className="ol-badge" title="Has modifiers">⚙</span>}
          <span className="ol-btns">
            <button title={o.locked ? 'Unlock' : 'Lock (can\'t be selected in the viewport or moved)'} className={o.locked ? 'on' : ''} onClick={(e) => { e.stopPropagation(); useApp.getState().runOp({ ...Ops.patchObject, label: o.locked ? 'Unlock' : 'Lock' }, { id, patch: { locked: !o.locked } }); }}>
              {o.locked ? <Icon.lock /> : <Icon.unlock />}
            </button>
            <button title={o.visible ? 'Hide' : 'Show'} onClick={(e) => { e.stopPropagation(); useApp.getState().runOp({ ...Ops.patchObject, label: o.visible ? 'Hide' : 'Show' }, { id, patch: { visible: !o.visible } }); }}>
              {o.visible ? <Icon.eye /> : <Icon.eyeOff />}
            </button>
          </span>
        </div>
        {!collapsed[id] && kids.map((k) => row(k, depth + 1))}
      </React.Fragment>
    );
  };
  return (
    <div className="outliner">
      <div className="panel-title">Scene <span className="muted">{Object.keys(doc.objects).length} objects</span></div>
      <div className="ol-list"
        onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-facet-obj')) e.preventDefault(); }}
        onDrop={(e) => {
          if (e.defaultPrevented) return;
          const src = e.dataTransfer.getData('application/x-facet-obj');
          if (src && e.target === e.currentTarget) useApp.getState().runOp(Ops.reparent, { ids: sel.has(src) ? selected : [src], parent: null, before: null });
        }}
        onClick={(e) => { if (e.target === e.currentTarget) useApp.getState().select([]); }}>
        {roots.map((id) => row(id, 0))}
        {!roots.length && <div className="empty small">Empty scene. Add a shape from the left.</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ adjust last operation

export function AdjustPanel() {
  const lastOp = useApp((s) => s.lastOp);
  const [open, setOpen] = useState(true);
  if (!lastOp || !lastOp.def.params?.length) return null;
  const { def, params } = lastOp;
  return (
    <div className="adjust">
      <div className="adjust-head" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} {def.label}</div>
      {open && (
        <div className="adjust-body">
          {def.params!.map((p) => (
            <div className="prop-row" key={p.key}>
              <label>{p.label}</label>
              <div className="prop-ctrl">
                {p.bool ? (
                  <Check checked={!!params[p.key]} onChange={(v) => useApp.getState().adjustLastOp({ ...params, [p.key]: v })} />
                ) : (
                  <NumberField value={params[p.key] ?? 0} unit={p.unit} step={p.step} min={p.min} max={p.max} integer={p.integer}
                    onChange={(v) => useApp.getState().adjustLastOp({ ...params, [p.key]: v })} />
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ navigation widget

export function NavWidget() {
  const drag = useRef<{ kind: 'orbit' | 'pan' | 'zoom'; x: number; y: number } | null>(null);
  const down = (kind: 'orbit' | 'pan' | 'zoom') => (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { kind, x: e.clientX, y: e.clientY };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !engine) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.x = e.clientX; d.y = e.clientY;
    if (d.kind === 'orbit') engine.navOrbit(dx * 1.5, dy * 1.5);
    else if (d.kind === 'pan') engine.navPan(dx, dy);
    else engine.navZoom(Math.pow(1.01, dy));
  };
  const up = () => { drag.current = null; };
  const view = (v: Parameters<NonNullable<typeof engine>['setView']>[0]) => engine?.setView(v);
  return (
    <div className="navwidget">
      <div className="nav-cube">
        <button className="nc nc-top" onClick={() => view('top')} title="Top (7)">Top</button>
        <button className="nc nc-front" onClick={() => view('front')} title="Front (1)">Front</button>
        <button className="nc nc-right" onClick={() => view('right')} title="Right (3)">Right</button>
        <button className="nc nc-iso" onClick={() => view('iso')} title="Home view (0)">⌂</button>
      </div>
      <div className="nav-pads">
        <div className="pad" title="Drag to orbit" onPointerDown={down('orbit')} onPointerMove={move} onPointerUp={up}><Icon.rotate /></div>
        <div className="pad" title="Drag to pan" onPointerDown={down('pan')} onPointerMove={move} onPointerUp={up}><Icon.move /></div>
        <div className="pad" title="Drag up/down to zoom" onPointerDown={down('zoom')} onPointerMove={move} onPointerUp={up}>±</div>
        <div className="pad" title="Frame selection (F)" onClick={() => engine?.frameSelection()}><Icon.frame /></div>
        <div className="pad" title="Perspective / orthographic (5)" onClick={() => engine?.toggleOrtho()}>⊡</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ status bar

export function StatusBar() {
  const message = useApp((s) => s.message);
  const messageAt = useApp((s) => s.messageAt);
  const doc = useApp((s) => s.doc);
  const mode = useApp((s) => s.mode);
  const selected = useApp((s) => s.selected);
  const editSel = useApp((s) => s.editSel);
  const selMode = useApp((s) => s.selMode);
  const shading = useApp((s) => s.shading);
  const [, force] = useState(0);
  const [samples, setSamples] = useState(0);
  useEffect(() => {
    const t = setInterval(() => { force((x) => x + 1); if (engine) setSamples(engine.renderSamples); }, 500);
    return () => clearInterval(t);
  }, []);
  const fresh = Date.now() - messageAt < 5000;
  const counts = (() => {
    let v = 0, f = 0;
    for (const o of Object.values(doc.objects)) if (o.mesh) { v += o.mesh.v.length / 3; f += o.mesh.f.length; }
    return { v, f };
  })();
  const selInfo = mode === 'sculpt' ? 'Sculpting' : mode === 'edit'
    ? `${selMode === 'vert' ? editSel.verts.length + ' vertices' : selMode === 'edge' ? editSel.edges.length + ' edges' : editSel.faces.length + ' faces'} selected`
    : `${selected.length} selected`;
  const hint = mode === 'sculpt'
    ? 'Sculpt mode · drag on the surface · Shift = smooth · Ctrl/⌘ = subtract · [ ] brush size · 1–7 brushes · Tab to leave'
    : mode === 'edit'
    ? 'Edit mode · 1/2/3 vertex/edge/face · click / Shift-click / drag box · Option-click edge loop · Tab to leave'
    : 'Right-drag orbit · Shift+right-drag pan · scroll zoom · double-click to edit a mesh · Tab edit mode';
  return (
    <div className="statusbar">
      <span className={`msg ${fresh ? 'fresh' : ''}`}>{fresh ? message : hint}</span>
      <span className="spacer" />
      {shading === 'render' && <span className="pill">Rendered view</span>}
      <span>{selInfo}</span>
      <span>{Object.keys(doc.objects).length} objects · {counts.v.toLocaleString()} verts · {counts.f.toLocaleString()} faces</span>
    </div>
  );
}
