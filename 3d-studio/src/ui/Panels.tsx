// Left side (tools + shape library), outliner, adjust-last-operation panel,
// navigation widget and status bar.
import React, { useEffect, useRef, useState } from 'react';
import { useApp, Tool } from '../core/store';
import * as Ops from '../core/ops';
import { PRIMITIVES, PrimitiveKind } from '../core/primitives';
import { SceneObject, childrenOf } from '../core/doc';
import { Icon, ShapeIcon } from './icons';
import { NumberField, Check } from './widgets';
import { engine, toggleHole, deleteSelection } from './actions';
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
      {mode === 'edit' ? (
        <>
          <button className="tb" title="Extrude (X… in Blender is E; here: Shift+E)" onClick={() => run(Ops.extrude, { distance: 5 })}><Icon.extrude /></button>
          <button className="tb" title="Inset faces (I)" onClick={() => run(Ops.inset, { thickness: 2, depth: 0 })}><Icon.inset /></button>
          <button className="tb" title={`Bevel edges (${mod}B)`} onClick={() => run(Ops.bevel, { width: 1, segments: 1 })}><Icon.bevel /></button>
          <button className={`tb ${engine?.loopCutArmed ? 'on' : ''}`} title={`Loop cut: then click an edge (${mod}R)`} onClick={() => armLoopCut()}><Icon.loopcut /></button>
          <button className="tb" title="Subdivide selected faces" onClick={() => run(Ops.subdivideOp, {})}><Icon.subdivide /></button>
          <button className="tb" title="Delete (Del)" onClick={() => deleteSelection()}><Icon.trash /></button>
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
    s.runOp(Ops.addPrimitive, { kind });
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
      </div>
      <div className="lib-opts"><Check checked={asHole} onChange={setAsHole} label="Add as hole" /></div>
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
  const selInfo = mode === 'edit'
    ? `${selMode === 'vert' ? editSel.verts.length + ' vertices' : selMode === 'edge' ? editSel.edges.length + ' edges' : editSel.faces.length + ' faces'} selected`
    : `${selected.length} selected`;
  const hint = mode === 'edit'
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
