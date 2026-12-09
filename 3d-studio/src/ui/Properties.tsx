// Right-hand properties panel: Object, Modifiers, Material and Scene tabs.
import React from 'react';
import * as THREE from 'three';
import { useApp, live, DocDraft } from '../core/store';
import * as Ops from '../core/ops';
import { PRIMITIVES } from '../core/primitives';
import { TEXT_FONTS } from '../core/text';
import { SceneObject, Material, Transform } from '../core/doc';
import { Modifier, ModifierType, MODIFIER_LABELS } from '../core/modifiers';
import { evaluated } from '../core/evaluate';
import { bounds, volume, surfaceArea } from '../core/mesh';
import { worldMatrix } from '../core/xform';
import { NumberField, Vec3Field, Row, Check, ColorField, Select, Section, Slider, Phase } from './widgets';
import { Icon } from './icons';
import { toggleHole } from './actions';

export function Properties() {
  const tab = useApp((s) => s.rightTab);
  const set = useApp((s) => s.set);
  const tabs: { id: typeof tab; label: string }[] = [
    { id: 'object', label: 'Object' }, { id: 'modifiers', label: 'Modifiers' }, { id: 'material', label: 'Material' }, { id: 'scene', label: 'Scene' },
  ];
  return (
    <div className="props">
      <div className="tabs">
        {tabs.map((t) => <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => set({ rightTab: t.id })}>{t.label}</button>)}
      </div>
      <div className="props-body">
        {tab === 'object' && <ObjectTab />}
        {tab === 'modifiers' && <ModifiersTab />}
        {tab === 'material' && <MaterialTab />}
        {tab === 'scene' && <SceneTab />}
      </div>
    </div>
  );
}

function useActiveObject(): SceneObject | null {
  return useApp((s) => (s.active && s.doc.objects[s.active]) || null);
}

function Empty({ text }: { text: string }) {
  return <div className="empty">{text}</div>;
}

function ObjectTab() {
  const o = useActiveObject();
  const doc = useApp((s) => s.doc);
  const selected = useApp((s) => s.selected);
  const mode = useApp((s) => s.mode);
  if (!o) return <Empty text="Nothing selected. Click an object in the viewport or the outliner, or drag a shape in from the Shapes panel." />;
  const t = o.t;
  const setT = (patch: Partial<Transform>, ph: Phase) => live(ph, { ...Ops.patchObject, label: 'Transform' }, { id: o.id, patch: { t: { ...t, ...patch } } });
  // world-size dimensions (Tinkercad-style): editing a dimension rescales the object
  let dims: [number, number, number] | null = null;
  let stats: { v: number; f: number; vol: number; area: number } | null = null;
  if (o.mesh) {
    const ev = evaluated(doc, o.id);
    const b = bounds(ev);
    const base: [number, number, number] = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    dims = [base[0] * Math.abs(t.s[0]), base[1] * Math.abs(t.s[1]), base[2] * Math.abs(t.s[2])];
    const sc = Math.abs(t.s[0] * t.s[1] * t.s[2]);
    stats = { v: ev.v.length / 3, f: ev.f.length, vol: volume(ev) * sc, area: surfaceArea(ev) };
  }
  const setDims = (d: [number, number, number], ph: Phase) => {
    if (!o.mesh) return;
    const b = bounds(evaluated(doc, o.id));
    const base = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    const s = t.s.map((x, i) => (base[i] > 1e-9 ? (Math.sign(x) || 1) * Math.max(1e-4, d[i]) / base[i] : x)) as [number, number, number];
    setT({ s }, ph);
  };
  const prim = o.prim ? PRIMITIVES[o.prim.kind] : null;
  return (
    <>
      <Section title="Object">
        <Row label="Name">
          <input className="text" value={o.name} onChange={(e) => live('drag', { ...Ops.patchObject, label: 'Rename' }, { id: o.id, patch: { name: e.target.value } })} onKeyDown={(e) => e.stopPropagation()} />
        </Row>
        {selected.length > 1 && <div className="hint">{selected.length} objects selected. Showing the active one (last clicked).</div>}
        {o.kind === 'mesh' && (
          <Row label="Type">
            <div className="seg">
              <button className={!o.hole ? 'on' : ''} onClick={() => o.hole && toggleHole()}>Solid</button>
              <button className={o.hole ? 'on hole' : ''} onClick={() => !o.hole && toggleHole()}><Icon.hole /> Hole</button>
            </div>
          </Row>
        )}
      </Section>
      <Section title="Transform">
        <Vec3Field label="Position" value={t.p} unit="mm" step={doc.settings.snap || 1} onChange={(p, ph) => setT({ p }, ph)} />
        <Vec3Field label="Rotation" value={t.r} unit="°" step={doc.settings.rotateSnap || 15} onChange={(r, ph) => setT({ r }, ph)} />
        <Vec3Field label="Scale" value={t.s} step={0.05} precision={3} onChange={(s, ph) => setT({ s }, ph)} />
        {dims && <Vec3Field label="Size" value={dims} unit="mm" step={1} min={0.001} onChange={setDims} />}
        {o.kind === 'mesh' && (
          <div className="btn-row">
            <button onClick={() => useApp.getState().runOp(Ops.dropToFloor, {})} title="Rest on the workplane (D)">Drop to plane</button>
            <button onClick={() => useApp.getState().runOp(Ops.applyTransform, {})} title="Bake rotation and scale into the mesh">Apply</button>
            <button onClick={() => setT({ r: [0, 0, 0], s: [1, 1, 1] }, 'set')}>Reset</button>
          </div>
        )}
      </Section>
      {prim && o.prim && mode === 'object' && (
        <Section title={`${prim.label} shape`}>
          {prim.params.map((p) => (
            <Row key={p.key} label={p.label}>
              <NumberField value={o.prim!.params[p.key]} unit={p.unit} step={p.integer ? 1 : p.step} min={p.min} max={p.max} integer={p.integer}
                onChange={(v, ph) => live(ph, Ops.setPrimParams, { id: o.id, params: { [p.key]: v } })} />
            </Row>
          ))}
          <div className="hint">This shape stays editable here until you change it in Edit mode.</div>
        </Section>
      )}
      {o.text && mode === 'object' && <TextSection o={o} />}
      {o.kind === 'mesh' && (
        <Section title="Shading">
          <Row label="Smooth">
            <Check checked={!!o.smooth} onChange={(v) => useApp.getState().runOp({ ...Ops.patchObject, label: v ? 'Shade smooth' : 'Shade flat' }, { id: o.id, patch: { smooth: v } })} />
          </Row>
          {o.smooth && (
            <Row label="Auto-smooth" hint="Edges sharper than this angle stay hard">
              <NumberField value={o.smoothAngle ?? 40} unit="°" min={0} max={180} step={5} onChange={(v, ph) => live(ph, { ...Ops.patchObject, label: 'Smooth angle' }, { id: o.id, patch: { smoothAngle: v } })} />
            </Row>
          )}
        </Section>
      )}
      {o.kind === 'light' && o.light && <LightSection o={o} />}
      {o.kind === 'camera' && o.camera && (
        <Section title="Camera">
          <Row label="Field of view"><NumberField value={o.camera.fov} unit="°" min={5} max={150} onChange={(v, ph) => live(ph, Ops.patchObject, { id: o.id, patch: { camera: { fov: v } } })} /></Row>
          <div className="btn-row"><button onClick={() => lookThrough(o)}>Look through camera</button></div>
        </Section>
      )}
      {stats && (
        <Section title="Info" defaultOpen={false}>
          <div className="stats">
            <div><span>Vertices</span><b>{stats.v.toLocaleString()}</b></div>
            <div><span>Faces</span><b>{stats.f.toLocaleString()}</b></div>
            <div><span>Volume</span><b>{(stats.vol / 1000).toFixed(2)} cm³</b></div>
            <div><span>Surface</span><b>{(stats.area / 100).toFixed(2)} cm²</b></div>
          </div>
        </Section>
      )}
    </>
  );
}

function TextSection({ o }: { o: SceneObject }) {
  const tp = o.text!;
  const setP = (patch: Partial<typeof tp>, ph: Phase) => live(ph, Ops.setTextParams, { id: o.id, patch });
  return (
    <Section title="Text">
      <textarea className="text area" value={tp.text} rows={2} onChange={(e) => setP({ text: e.target.value }, 'drag')} onKeyDown={(e) => e.stopPropagation()} />
      <Row label="Font">
        <Select value={tp.font} options={TEXT_FONTS.map((f) => ({ value: f, label: f }))} onChange={(v) => setP({ font: v }, 'set')} />
      </Row>
      <Row label="Style">
        <div className="seg">
          <button className={tp.bold ? 'on' : ''} onClick={() => setP({ bold: !tp.bold }, 'set')}><b>B</b></button>
          <button className={tp.italic ? 'on' : ''} onClick={() => setP({ italic: !tp.italic }, 'set')}><i>I</i></button>
        </div>
      </Row>
      <Row label="Size"><NumberField value={tp.size} unit="mm" min={1} step={1} onChange={(v, ph) => setP({ size: v }, ph)} /></Row>
      <Row label="Depth"><NumberField value={tp.depth} unit="mm" min={0.2} step={0.5} onChange={(v, ph) => setP({ depth: v }, ph)} /></Row>
      <Row label="Spacing"><NumberField value={tp.spacing} min={-0.2} max={2} step={0.02} precision={2} onChange={(v, ph) => setP({ spacing: v }, ph)} /></Row>
      <div className="hint">Uses the fonts installed on this computer. Tip: make it a Hole and Combine to engrave text into a shape.</div>
    </Section>
  );
}

function lookThrough(o: SceneObject) {
  // move the viewport camera to this camera's position and direction
  import('./actions').then(({ engine }) => {
    if (!engine) return;
    const doc = useApp.getState().doc;
    const wm = worldMatrix(doc, o.id);
    const rig = engine.mainRig;
    const pos = new THREE.Vector3().setFromMatrixPosition(wm);
    const dir = new THREE.Vector3(0, 0, -1).transformDirection(wm);
    rig.persp.position.copy(pos);
    rig.target.copy(pos).addScaledVector(dir, 100);
    rig.persp.fov = o.camera!.fov;
    rig.persp.updateProjectionMatrix();
    rig.useOrtho = false;
    rig.sync();
    engine.invalidate();
  });
}

function LightSection({ o }: { o: SceneObject }) {
  const L = o.light!;
  const setL = (patch: Partial<typeof L>, ph: Phase) => live(ph, { ...Ops.patchObject, label: 'Light' }, { id: o.id, patch: { light: { ...L, ...patch } } });
  return (
    <Section title="Light">
      <Row label="Type">
        <Select value={L.type} options={[{ value: 'point', label: 'Point' }, { value: 'spot', label: 'Spot' }, { value: 'sun', label: 'Sun' }, { value: 'area', label: 'Area' }]} onChange={(v) => setL({ type: v, intensity: v === 'sun' ? 3 : v === 'area' ? 8 : 400 }, 'set')} />
      </Row>
      <Row label="Color"><ColorField value={L.color} onChange={(v, ph) => setL({ color: v }, ph)} /></Row>
      <Row label="Strength"><NumberField value={L.intensity} min={0} step={L.type === 'sun' || L.type === 'area' ? 0.25 : 25} onChange={(v, ph) => setL({ intensity: v }, ph)} /></Row>
      {L.type === 'spot' && <Row label="Cone angle"><NumberField value={L.angle} unit="°" min={1} max={89} onChange={(v, ph) => setL({ angle: v }, ph)} /></Row>}
      {L.type === 'area' && <Row label="Size"><NumberField value={L.size} unit="mm" min={1} onChange={(v, ph) => setL({ size: v }, ph)} /></Row>}
      {L.type !== 'area' && <Row label="Shadows"><Check checked={L.castShadow} onChange={(v) => setL({ castShadow: v }, 'set')} /></Row>}
      <div className="hint">Lights show in Material and Rendered shading.</div>
    </Section>
  );
}

// ------------------------------------------------------------------ modifiers

const MOD_TYPES: ModifierType[] = ['subdivision', 'mirror', 'array', 'radialArray', 'solidify', 'bevel', 'smooth', 'boolean', 'twist', 'taper', 'weld', 'triangulate'];

function ModifiersTab() {
  const o = useActiveObject();
  const doc = useApp((s) => s.doc);
  if (!o || o.kind !== 'mesh') return <Empty text="Select a mesh to add modifiers. Modifiers change the shape without destroying the original, and can be switched off or reordered any time." />;
  const mods = o.modifiers ?? [];
  const setMods = (next: Modifier[], ph: Phase = 'set', label = 'Edit modifier') => live(ph, { ...Ops.patchObject, label }, { id: o.id, patch: { modifiers: next } });
  const upd = (i: number) => (patch: Partial<Modifier>, ph: Phase) => setMods(mods.map((m, j) => (j === i ? ({ ...m, ...patch } as Modifier) : m)), ph);
  return (
    <>
      <div className="add-mod">
        <select className="select" value="" onChange={(e) => { if (e.target.value) useApp.getState().runOp(Ops.addModifier, { type: e.target.value as ModifierType }); }}>
          <option value="">+ Add modifier…</option>
          {MOD_TYPES.map((t) => <option key={t} value={t}>{MODIFIER_LABELS[t]}</option>)}
        </select>
        {mods.length > 0 && <button onClick={() => useApp.getState().runOp(Ops.convertToMesh, {})} title="Make the modifier result the real mesh">Apply all</button>}
      </div>
      {!mods.length && <div className="empty small">No modifiers yet. Try Subdivision Surface for smooth organic shapes, Mirror for symmetric models or Array for repeated parts.</div>}
      {mods.map((m, i) => (
        <Section key={m.id} title={MODIFIER_LABELS[m.type]} right={
          <span className="mod-actions">
            <Check checked={m.enabled} onChange={(v) => upd(i)({ enabled: v }, 'set')} />
            <button title="Move up" disabled={i === 0} onClick={() => { const n = mods.slice(); [n[i - 1], n[i]] = [n[i], n[i - 1]]; setMods(n, 'set', 'Reorder modifiers'); }}>↑</button>
            <button title="Move down" disabled={i === mods.length - 1} onClick={() => { const n = mods.slice(); [n[i + 1], n[i]] = [n[i], n[i + 1]]; setMods(n, 'set', 'Reorder modifiers'); }}>↓</button>
            <button title="Remove" onClick={() => setMods(mods.filter((_, j) => j !== i), 'set', 'Remove modifier')}>✕</button>
          </span>
        }>
          <ModifierFields m={m} set={upd(i)} objId={o.id} doc={doc} />
        </Section>
      ))}
    </>
  );
}

function ModifierFields({ m, set, objId, doc }: { m: Modifier; set: (p: any, ph: Phase) => void; objId: string; doc: any }) {
  switch (m.type) {
    case 'subdivision': return <>
      <Row label="Levels"><NumberField value={m.levels} integer min={0} max={5} onChange={(v, ph) => set({ levels: v }, ph)} /></Row>
      <Row label="Smooth"><Check checked={m.smooth} onChange={(v) => set({ smooth: v }, 'set')} /></Row>
    </>;
    case 'mirror': return <>
      <Row label="Axes"><div className="seg">{(['x', 'y', 'z'] as const).map((a) => <button key={a} className={m[a] ? 'on' : ''} onClick={() => set({ [a]: !m[a] }, 'set')}>{a.toUpperCase()}</button>)}</div></Row>
      <Row label="Weld seam"><Check checked={m.merge} onChange={(v) => set({ merge: v }, 'set')} /></Row>
      <div className="hint">Mirrors across the object's own origin.</div>
    </>;
    case 'array': return <>
      <Row label="Count"><NumberField value={m.count} integer min={1} max={500} onChange={(v, ph) => set({ count: v }, ph)} /></Row>
      <Row label="Relative"><Check checked={m.relative} onChange={(v) => set({ relative: v, offset: v ? [1.1, 0, 0] : [25, 0, 0] }, 'set')} /></Row>
      <Vec3Field label="Offset" value={m.offset} unit={m.relative ? '×' : 'mm'} step={m.relative ? 0.1 : 1} onChange={(v, ph) => set({ offset: v }, ph)} />
      <Row label="Weld"><Check checked={m.merge} onChange={(v) => set({ merge: v }, 'set')} /></Row>
    </>;
    case 'radialArray': return <>
      <Row label="Count"><NumberField value={m.count} integer min={1} max={500} onChange={(v, ph) => set({ count: v }, ph)} /></Row>
      <Row label="Axis"><div className="seg">{(['x', 'y', 'z'] as const).map((a) => <button key={a} className={m.axis === a ? 'on' : ''} onClick={() => set({ axis: a }, 'set')}>{a.toUpperCase()}</button>)}</div></Row>
      <Row label="Angle"><NumberField value={m.angle} unit="°" min={-360} max={360} step={15} onChange={(v, ph) => set({ angle: v }, ph)} /></Row>
      <Row label="Radius"><NumberField value={m.radius} unit="mm" step={1} onChange={(v, ph) => set({ radius: v }, ph)} /></Row>
    </>;
    case 'solidify': return <Row label="Thickness"><NumberField value={m.thickness} unit="mm" step={0.2} onChange={(v, ph) => set({ thickness: v }, ph)} /></Row>;
    case 'bevel': return <>
      <Row label="Width"><NumberField value={m.width} unit="mm" min={0} step={0.1} onChange={(v, ph) => set({ width: v }, ph)} /></Row>
      <Row label="Segments"><NumberField value={m.segments} integer min={1} max={12} onChange={(v, ph) => set({ segments: v }, ph)} /></Row>
      <Row label="Angle limit"><NumberField value={m.angle} unit="°" min={1} max={179} step={5} onChange={(v, ph) => set({ angle: v }, ph)} /></Row>
      <div className="hint">Rounds every edge sharper than the angle limit. Works best on simple, clean shapes.</div>
    </>;
    case 'smooth': return <>
      <Row label="Factor"><Slider value={m.factor} min={0} max={1} onChange={(v, ph) => set({ factor: v }, ph)} /></Row>
      <Row label="Repeat"><NumberField value={m.iterations} integer min={0} max={100} onChange={(v, ph) => set({ iterations: v }, ph)} /></Row>
    </>;
    case 'boolean': {
      const others = Object.values(doc.objects as Record<string, SceneObject>).filter((x) => x.mesh && x.id !== objId);
      return <>
        <Row label="Operation"><div className="seg">
          {(['union', 'subtract', 'intersect'] as const).map((op) => <button key={op} className={m.op === op ? 'on' : ''} onClick={() => set({ op }, 'set')}>{op === 'union' ? 'Union' : op === 'subtract' ? 'Cut' : 'Intersect'}</button>)}
        </div></Row>
        <Row label="With object">
          <Select value={m.target ?? ''} options={[{ value: '', label: '— pick an object —' }, ...others.map((x) => ({ value: x.id, label: x.name }))]} onChange={(v) => set({ target: v || null }, 'set')} />
        </Row>
        <div className="hint">Live boolean: move the other object and the result updates. Hide the cutter with H.</div>
      </>;
    }
    case 'twist': return <>
      <Row label="Angle"><NumberField value={m.angle} unit="°" step={15} onChange={(v, ph) => set({ angle: v }, ph)} /></Row>
      <Row label="Axis"><div className="seg">{(['x', 'y', 'z'] as const).map((a) => <button key={a} className={m.axis === a ? 'on' : ''} onClick={() => set({ axis: a }, 'set')}>{a.toUpperCase()}</button>)}</div></Row>
      <div className="hint">Needs enough geometry along the axis (add loop cuts or a Subdivision first).</div>
    </>;
    case 'taper': return <>
      <Row label="Top scale"><NumberField value={m.factor} step={0.05} min={0} onChange={(v, ph) => set({ factor: v }, ph)} /></Row>
      <Row label="Axis"><div className="seg">{(['x', 'y', 'z'] as const).map((a) => <button key={a} className={m.axis === a ? 'on' : ''} onClick={() => set({ axis: a }, 'set')}>{a.toUpperCase()}</button>)}</div></Row>
    </>;
    case 'weld': return <Row label="Distance"><NumberField value={m.distance} unit="mm" step={0.01} min={0} onChange={(v, ph) => set({ distance: v }, ph)} /></Row>;
    case 'triangulate': return <div className="hint">Splits every face into triangles.</div>;
  }
}

// ------------------------------------------------------------------ material

const PRESETS: { name: string; patch: Partial<Material> }[] = [
  { name: 'Plastic', patch: { metalness: 0, roughness: 0.4, transmission: 0, clearcoat: 0 } },
  { name: 'Matte', patch: { metalness: 0, roughness: 0.9, transmission: 0, clearcoat: 0 } },
  { name: 'Metal', patch: { metalness: 1, roughness: 0.25, transmission: 0 } },
  { name: 'Brushed', patch: { metalness: 1, roughness: 0.55, transmission: 0 } },
  { name: 'Glass', patch: { metalness: 0, roughness: 0.02, transmission: 1, ior: 1.5, color: '#ffffff' } },
  { name: 'Car paint', patch: { metalness: 0.4, roughness: 0.35, clearcoat: 1 } },
  { name: 'Glow', patch: { emissive: '#ffffff', emissiveIntensity: 2 } },
];

function MaterialTab() {
  const o = useActiveObject();
  const doc = useApp((s) => s.doc);
  const selected = useApp((s) => s.selected);
  if (!o || o.kind !== 'mesh') return <Empty text="Select a mesh to give it a material (colour, metal, glass…). Switch the viewport to Material or Rendered shading to see it fully." />;
  const mat = o.material ? doc.materials[o.material] : null;
  const ids = selected.filter((id) => doc.objects[id]?.mesh);
  const setM = (patch: Partial<Material>, ph: Phase) => mat && live(ph, Ops.patchMaterial, { id: mat.id, patch });
  const users = mat ? Object.values(doc.objects).filter((x) => x.material === mat.id).length : 0;
  return (
    <>
      <Section title="Material">
        <Row label="Use">
          <Select value={mat?.id ?? ''} options={[{ value: '', label: '— none —' }, ...Object.values(doc.materials).map((m) => ({ value: m.id, label: m.name }))]}
            onChange={(v) => useApp.getState().runOp({ ...Ops.patchObjects, label: 'Assign material' }, { ids, patch: { material: v || null } })} />
        </Row>
        <div className="btn-row">
          <button onClick={() => useApp.getState().runOp(Ops.assignNewMaterial, { ids })}>+ New material</button>
        </div>
        {mat && users > 1 && <div className="hint">Shared by {users} objects: changes affect all of them.</div>}
      </Section>
      {mat && (
        <>
          <Section title="Surface">
            <Row label="Name"><input className="text" value={mat.name} onChange={(e) => setM({ name: e.target.value }, 'drag')} onKeyDown={(e) => e.stopPropagation()} /></Row>
            <Row label="Color"><ColorField value={mat.color} onChange={(v, ph) => setM({ color: v }, ph)} /></Row>
            <Row label="Metallic"><Slider value={mat.metalness} min={0} max={1} onChange={(v, ph) => setM({ metalness: v }, ph)} /></Row>
            <Row label="Roughness"><Slider value={mat.roughness} min={0} max={1} onChange={(v, ph) => setM({ roughness: v }, ph)} /></Row>
            <Row label="Clearcoat"><Slider value={mat.clearcoat} min={0} max={1} onChange={(v, ph) => setM({ clearcoat: v }, ph)} /></Row>
            <Row label="Glass"><Slider value={mat.transmission} min={0} max={1} onChange={(v, ph) => setM({ transmission: v }, ph)} /></Row>
            {mat.transmission > 0 && <Row label="IOR"><NumberField value={mat.ior} min={1} max={2.5} step={0.05} onChange={(v, ph) => setM({ ior: v }, ph)} /></Row>}
            <Row label="Opacity"><Slider value={mat.opacity} min={0} max={1} onChange={(v, ph) => setM({ opacity: v }, ph)} /></Row>
            <Row label="Emission"><ColorField value={mat.emissive} onChange={(v, ph) => setM({ emissive: v }, ph)} /></Row>
            <Row label="Glow"><NumberField value={mat.emissiveIntensity} min={0} step={0.25} onChange={(v, ph) => setM({ emissiveIntensity: v }, ph)} /></Row>
          </Section>
          <Section title="Presets">
            <div className="presets">
              {PRESETS.map((p) => <button key={p.name} onClick={() => setM(p.patch, 'set')}>{p.name}</button>)}
            </div>
          </Section>
        </>
      )}
    </>
  );
}

// ------------------------------------------------------------------ scene

function SceneTab() {
  const doc = useApp((s) => s.doc);
  const history = useApp((s) => s.history);
  const hIndex = useApp((s) => s.hIndex);
  const showBed = useApp((s) => s.showBed);
  const S = doc.settings;
  const setS = (patch: Partial<typeof S>, ph: Phase) => live(ph, Ops.patchSettings, { patch });
  return (
    <>
      <Section title="Units & snapping">
        <Row label="Units"><span className="muted">Millimetres (mm)</span></Row>
        <Row label="Grid snap"><Select value={String(S.snap)} options={['0', '0.1', '0.25', '0.5', '1', '2', '5', '10'].map((v) => ({ value: v, label: v === '0' ? 'Off' : `${v} mm` }))} onChange={(v) => setS({ snap: +v }, 'set')} /></Row>
        <Row label="Angle snap"><Select value={String(S.rotateSnap)} options={['1', '5', '15', '22.5', '45', '90'].map((v) => ({ value: v, label: `${v}°` }))} onChange={(v) => setS({ rotateSnap: +v }, 'set')} /></Row>
      </Section>
      <Section title="3D printer">
        <Row label="Show bed"><Check checked={showBed} onChange={(v) => useApp.getState().set({ showBed: v })} /></Row>
        <Vec3Field label="Bed size" value={S.bed} unit="mm" step={10} min={1} onChange={(v, ph) => setS({ bed: v }, ph)} />
        <Row label="Preset">
          <Select value="" options={[{ value: '', label: 'Choose a printer…' }, { value: '220,220,250', label: 'Ender-3 class (220×220×250)' }, { value: '256,256,256', label: 'Bambu X1/P1 (256³)' }, { value: '180,180,180', label: 'Bambu A1 mini (180³)' }, { value: '250,210,220', label: 'Prusa MK4 (250×210×220)' }, { value: '350,350,350', label: 'Voron 350 (350³)' }]}
            onChange={(v) => v && setS({ bed: v.split(',').map(Number) as any }, 'set')} />
        </Row>
      </Section>
      <Section title="World">
        <Row label="Background"><ColorField value={S.background} onChange={(v, ph) => setS({ background: v }, ph)} /></Row>
      </Section>
      <Section title={`History (${history.length})`} defaultOpen={false}>
        <div className="history">
          {history.map((h, i) => (
            <div key={i} className={`h-item ${i === hIndex ? 'cur' : ''} ${i > hIndex ? 'future' : ''}`} onClick={() => useApp.getState().jumpHistory(i)}>{h.label}</div>
          )).reverse()}
        </div>
      </Section>
    </>
  );
}

export { DocDraft };
