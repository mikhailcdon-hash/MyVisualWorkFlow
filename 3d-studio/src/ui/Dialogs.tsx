// Modal dialogs: export, print check, keyboard shortcuts, about.
import React, { useMemo, useState } from 'react';
import { useApp, DocDraft } from '../core/store';
import * as Ops from '../core/ops';
import { exportModels, printCheck, saveAsPart } from './actions';
import { ExportFormat } from '../io/formats';
import { SHORTCUTS, prettyKeys } from './shortcuts';
import { Icon } from './icons';
import { recordVideo } from './Timeline';

function Modal({ title, children, wide }: { title: string; children: React.ReactNode; wide?: boolean }) {
  const close = () => useApp.getState().set({ dialog: null });
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className={`modal ${wide ? 'wide' : ''}`}>
        <div className="modal-head"><span>{title}</span><button onClick={close}>✕</button></div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

const FORMATS: { id: ExportFormat; label: string; note: string }[] = [
  { id: 'stl', label: 'STL', note: 'Standard for 3D printing slicers. Shape only.' },
  { id: '3mf', label: '3MF', note: 'Modern 3D printing format: keeps units, names and colours.' },
  { id: 'obj', label: 'OBJ', note: 'Widely supported; keeps quads and polygons.' },
  { id: 'glb', label: 'GLB (glTF)', note: 'For games, the web, AR and other 3D apps. Keeps materials.' },
  { id: 'ply', label: 'PLY', note: 'Simple mesh format used by scanners and research tools.' },
];

export function Dialogs() {
  const dialog = useApp((s) => s.dialog);
  if (!dialog) return null;
  if (dialog === 'export') return <ExportDialog />;
  if (dialog === 'printCheck') return <PrintCheckDialog />;
  if (dialog === 'shortcuts') return <ShortcutsDialog />;
  if (dialog === 'about') return <AboutDialog />;
  if (dialog === 'video') return <VideoDialog />;
  if (dialog === 'savePart') return <SavePartDialog />;
  return null;
}

function ExportDialog() {
  const hasSel = useApp((s) => s.selected.length > 0);
  const [fmt, setFmt] = useState<ExportFormat>('stl');
  const [onlySel, setOnlySel] = useState(hasSel);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Export">
      <div className="fmt-list">
        {FORMATS.map((f) => (
          <label key={f.id} className={`fmt ${fmt === f.id ? 'on' : ''}`}>
            <input type="radio" checked={fmt === f.id} onChange={() => setFmt(f.id)} />
            <b>{f.label}</b><span>{f.note}</span>
          </label>
        ))}
      </div>
      <label className="check-line"><input type="checkbox" checked={onlySel} disabled={!hasSel} onChange={(e) => setOnlySel(e.target.checked)} /> Only selected objects</label>
      <div className="hint">Modifiers are applied, holes are left out, sizes are in millimetres. Tip: run File › Print check first.</div>
      <div className="modal-foot">
        <button onClick={() => useApp.getState().set({ dialog: 'printCheck' })}><Icon.printer /> Print check</button>
        <span className="spacer" />
        <button onClick={() => useApp.getState().set({ dialog: null })}>Cancel</button>
        <button className="primary" disabled={busy} onClick={async () => { setBusy(true); await exportModels(fmt, onlySel); setBusy(false); useApp.getState().set({ dialog: null }); }}>{busy ? 'Exporting…' : `Export ${fmt.toUpperCase()}`}</button>
      </div>
    </Modal>
  );
}

function PrintCheckDialog() {
  const doc = useApp((s) => s.doc);
  const selected = useApp((s) => s.selected);
  const report = useMemo(() => printCheck(doc, selected.length ? selected : null), [doc, selected]);
  const ok = (b: boolean) => b ? <span className="ok"><Icon.check /></span> : <span className="bad"><Icon.warn /></span>;
  const fixable = report.some((r) => !r.watertight || r.inverted);
  const thickView = useApp((s) => s.thickView);
  const [minWall, setMinWall] = useState(thickView ?? 0.8);
  return (
    <Modal title="Print check" wide>
      {!report.length && <div className="empty">No solid meshes to check.</div>}
      {report.length > 0 && (
        <table className="report">
          <thead><tr><th>Object</th><th>Watertight</th><th>Faces out</th><th>On plate</th><th>Fits bed</th><th>Thinnest wall</th><th>Size (mm)</th><th>Volume</th><th>PLA (100%)</th></tr></thead>
          <tbody>
            {report.map((r, i) => (
              <tr key={i}>
                <td>{r.name}</td>
                <td>{ok(r.watertight)} {!r.watertight && <small>{r.openEdges} open, {r.nonManifold} non-manifold edges</small>}</td>
                <td>{ok(!r.inverted)}</td>
                <td>{ok(!r.floating && !r.belowPlate)} {r.floating && <small>floating</small>}{r.belowPlate && <small>below plate</small>}</td>
                <td>{ok(r.fitsBed)}</td>
                <td>{r.thinnest == null ? <small>–</small> : isFinite(r.thinnest) ? <>{ok(r.thinnest >= minWall)} {r.thinnest.toFixed(2)} mm</> : <small>–</small>}</td>
                <td>{r.size.map((x) => x.toFixed(1)).join(' × ')}</td>
                <td>{(r.volume / 1000).toFixed(2)} cm³</td>
                <td>{r.weightPLA.toFixed(1)} g</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="thick-row">
        <span>Thinnest printable wall</span>
        <input type="number" min={0.1} max={10} step={0.1} value={minWall} onChange={(e) => { const v = Math.max(0.1, +e.target.value || 0.8); setMinWall(v); if (thickView) useApp.getState().set({ thickView: v }); }} style={{ width: 64 }} /> mm
        <small className="muted">about 2× your nozzle (0.4 mm nozzle → 0.8 mm)</small>
        <span className="spacer" />
        <button onClick={() => useApp.getState().set({ thickView: thickView ? null : minWall, dialog: null })}>{thickView ? 'Hide thickness map' : 'Show thickness map'}</button>
      </div>
      <div className="hint">
        <b>Watertight</b> means the surface is fully closed (slicers need this). <b>Faces out</b> means normals point outward.
        Weight is for a solid print; with typical 15–20% infill expect roughly a third to a half of it.
      </div>
      <div className="modal-foot">
        {report.some((r) => r.floating || r.belowPlate) && <button onClick={() => { useApp.getState().runOp(Ops.dropToFloor, {}); }}>Drop selected to plate</button>}
        {fixable && <button onClick={() => fixAll()}>Try automatic repair</button>}
        <button title="Save material: keep a 2 mm wall and empty the inside (adjust wall and drain hole afterwards)"
          onClick={() => { useApp.getState().runOp(Ops.hollow, { thickness: 2, drain: 0 }); useApp.getState().set({ dialog: null }); }}>Hollow selected</button>
        <span className="spacer" />
        <button className="primary" onClick={() => useApp.getState().set({ dialog: 'export' })}>Continue to export</button>
      </div>
    </Modal>
  );
}

/** Repair: weld close vertices, fill holes, make normals point outward. */
function fixAll() {
  const s = useApp.getState();
  const ids = (s.selected.length ? s.selected : Object.keys(s.doc.objects)).filter((id) => s.doc.objects[id]?.mesh);
  import('../core/meshops').then((M) => {
    import('../core/mesh').then(({ fixTJunctions }) => {
      s.runOp({
        label: 'Repair mesh',
        apply: (doc) => {
          const d = new DocDraft(doc);
          for (const id of ids) {
            let m = doc.objects[id].mesh!;
            m = M.mergeByDistance(m, 0.001).mesh;
            m = fixTJunctions(m);
            const loops = M.findBoundaryLoops(m);
            if (loops.length) m = { v: m.v, f: [...m.f, ...loops] };
            m = M.recalcNormals(m);
            d.setMesh(id, m);
          }
          return { doc: d.doc, message: 'Repaired: welded vertices, closed holes, fixed normals' };
        },
      }, {});
    });
  });
}


function ShortcutsDialog() {
  const groups = [...new Set(SHORTCUTS.map((s) => s.group))];
  return (
    <Modal title="Keyboard shortcuts" wide>
      <div className="shortcut-cols">
        {groups.map((g) => (
          <div key={g} className="sc-group">
            <h4>{g}</h4>
            {SHORTCUTS.filter((s) => s.group === g).map((s, i) => (
              <div key={i} className="sc-row"><kbd>{prettyKeys(s.keys)}</kbd><span>{s.label}</span></div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}

function AboutDialog() {
  return (
    <Modal title="About Facet Studio">
      <div className="about">
        <div className="about-logo">◆</div>
        <h2>Facet Studio <small>0.1</small></h2>
        <p>A 3D modeling studio: quick design with shapes and holes, real mesh editing, modifiers, materials, path-traced rendering and 3D-print export.</p>
        <p className="muted">Built with Electron, React and three.js. Units are millimetres, Z is up.</p>
      </div>
    </Modal>
  );
}

function VideoDialog() {
  const anyAnimated = useApp((s) => Object.values(s.doc.objects).some((o) => o.keys && o.keys.length > 0));
  const settings = useApp((s) => s.doc.settings);
  const [kind, setKind] = useState<'animation' | 'turntable'>(anyAnimated ? 'animation' : 'turntable');
  const [seconds, setSeconds] = useState(6);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { await recordVideo(kind, seconds, 1280); } finally { setBusy(false); useApp.getState().set({ dialog: null }); }
  };
  return (
    <Modal title="Record video">
      <div className="fmt-list">
        <label className={`fmt ${kind === 'animation' ? 'on' : ''}`}>
          <input type="radio" checked={kind === 'animation'} disabled={!anyAnimated} onChange={() => setKind('animation')} />
          <b>Animation</b><span>{anyAnimated ? `Plays frames 0–${settings.frameEnd} at ${settings.fps} fps from the current view.` : 'Add keyframes first (select an object, press K).'}</span>
        </label>
        <label className={`fmt ${kind === 'turntable' ? 'on' : ''}`}>
          <input type="radio" checked={kind === 'turntable'} onChange={() => setKind('turntable')} />
          <b>Turntable</b><span>The camera circles the model once. Great for showing off a design.</span>
        </label>
      </div>
      {kind === 'turntable' && <label className="check-line">Length (seconds) <input type="number" min={1} max={60} value={seconds} onChange={(e) => setSeconds(Math.max(1, Math.min(60, +e.target.value || 6)))} style={{ width: 60 }} /></label>}
      <div className="hint">Records what the viewport shows as a WebM video (plays in browsers, VLC, and imports into most editors). Tip: switch to Rendered shading first for the best look.</div>
      <div className="modal-foot">
        <span className="spacer" />
        <button onClick={() => useApp.getState().set({ dialog: null })} disabled={busy}>Cancel</button>
        <button className="primary" onClick={go} disabled={busy}>{busy ? 'Recording…' : 'Record'}</button>
      </div>
    </Modal>
  );
}

function SavePartDialog() {
  const first = useApp((s) => (s.active ? s.doc.objects[s.active]?.name : '') || 'My part');
  const count = useApp((s) => s.selected.length);
  const [name, setName] = useState(first);
  const ok = () => { const n = name.trim(); if (!n) return; useApp.getState().set({ dialog: null }); saveAsPart(n); };
  return (
    <Modal title="Save to My parts">
      <div className="hint">Saves the {count} selected object{count === 1 ? '' : 's'} (with materials, holes and modifiers) so you can add {count === 1 ? 'it' : 'them'} to any project from the Shapes panel.</div>
      <label className="check-line">Name <input autoFocus className="text" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') ok(); }} style={{ flex: 1 }} /></label>
      <div className="modal-foot">
        <span className="spacer" />
        <button onClick={() => useApp.getState().set({ dialog: null })}>Cancel</button>
        <button className="primary" onClick={ok} disabled={!name.trim()}>Save part</button>
      </div>
    </Modal>
  );
}
