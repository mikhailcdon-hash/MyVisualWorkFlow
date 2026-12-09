// Color page: viewer + scopes on top, clip strip, then the primary color wheels
// (Lift / Gamma / Gain / Offset), primary adjustments and the LUT browser.
import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import type { Clip, ColorGrade } from '../types';
import { api, mediaUrl } from '../api';
import { defaultGrade, formatTC } from '../model';
import { builtinLuts, parseCube, registerLut } from '../engine/lut';
import Viewer from './Viewer';
import { getEngine } from '../engine/preview';
import Scopes from './Scopes';
import Timeline from './Timeline';
import { Section, Slider } from './ui';
import CurvesEditor from './CurvesEditor';
import { autoBalanceGrade, clipStats, matchGrade } from '../colorMatch';

let gradeClipboard: ColorGrade | null = null;

export default function ColorPage() {
  const sel = useStore((s) => s.selection);
  const p = useStore((s) => s.project);
  const vTracks = new Set(p.tracks.filter((t) => t.kind === 'video').map((t) => t.id));
  const clip = p.clips.find((c) => sel.includes(c.id) && vTracks.has(c.trackId) && c.kind !== 'title');
  // Auto-select the clip under the playhead when nothing is selected
  useEffect(() => {
    if (clip) return;
    const s = useStore.getState();
    const under = s.project.clips.filter((c) => vTracks.has(c.trackId) && c.kind !== 'title' && c.start <= s.playhead && c.start + c.duration > s.playhead);
    if (under.length) s.set({ selection: [under[0].id] });
  }, [clip?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="page color-page">
      <div className="color-top">
        <Viewer windowHandles title={clip ? `Grading: ${clip.name}` : 'Select a clip to grade'} />
        <Scopes />
      </div>
      <ClipStrip selectedId={clip?.id} />
      <div className="color-bottom">
        {clip ? <GradePanel clip={clip} /> : <div className="empty-hint">Select a video clip in the strip above to start grading.</div>}
      </div>
      <div className="color-timeline"><Timeline compact /></div>
    </div>
  );
}

function ClipStrip({ selectedId }: { selectedId?: string }) {
  const p = useStore((s) => s.project);
  const vt = new Set(p.tracks.filter((t) => t.kind === 'video').map((t) => t.id));
  const clips = p.clips.filter((c) => vt.has(c.trackId) && c.kind !== 'title').sort((a, b) => a.start - b.start);
  return (
    <div className="clip-strip">
      {clips.length === 0 && <div className="dim small" style={{ padding: 12 }}>No video clips on the timeline yet.</div>}
      {clips.map((c, i) => {
        const m = c.mediaId ? p.media.find((x) => x.id === c.mediaId) : undefined;
        const graded = JSON.stringify(c.color) !== JSON.stringify({ ...defaultGrade(), pivot: c.color.pivot });
        return (
          <div key={c.id} className={`strip-item ${c.id === selectedId ? 'selected' : ''}`}
            onClick={() => useStore.setState({ selection: [c.id], playhead: c.start + Math.min(c.duration / 2, 1), playing: false })}>
            <div className="strip-thumb" style={m?.thumbs ? { backgroundImage: `url("${mediaUrl(m.thumbs)}")`, backgroundSize: `${(m.thumbCount || 1) * 100}% 100%` } : { background: c.solidColor || '#333' }} />
            <div className="strip-label"><span>{String(i + 1).padStart(2, '0')}</span> {formatTC(c.start, p.fps)} {graded && <span className="graded-dot" title="Graded" />}</div>
          </div>
        );
      })}
    </div>
  );
}

function GradePanel({ clip: c }: { clip: Clip }) {
  const g = c.color;
  const [tab, setTab] = useState<'primaries' | 'curves' | 'qualifier' | 'window' | 'effects'>('primaries');
  const up = (patch: Partial<ColorGrade>, live?: boolean) => useStore.getState().updateGrade(c.id, patch, live);
  return (
    <div className="grade-panel">
      <div className="wheels">
        <ColorWheel label="Lift" value={g.lift} range={0.3} masterRange={0.5} onChange={(v, l) => up({ lift: v }, l)} />
        <ColorWheel label="Gamma" value={g.gamma} range={0.4} masterRange={1} onChange={(v, l) => up({ gamma: v }, l)} />
        <ColorWheel label="Gain" value={g.gain} range={0.5} masterRange={1} onChange={(v, l) => up({ gain: v }, l)} />
        <ColorWheel label="Offset" value={g.offset} range={0.25} masterRange={0.5} onChange={(v, l) => up({ offset: v }, l)} />
      </div>
      <div className="primaries">
        <div className="grade-tabs">
          {(['primaries', 'curves', 'qualifier', 'window', 'effects'] as const).map((t) => (
            <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
          ))}
          <span style={{ flex: 1 }} />
          <GradeActions clip={c} />
        </div>
        {tab === 'primaries' && (
          <div className="prim-grid">
            <Slider label="Exposure" value={g.exposure} min={-4} max={4} step={0.01} def={0} format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(2)} EV`} onChange={(v, l) => up({ exposure: v }, l)} />
            <Slider label="Contrast" value={g.contrast} min={0} max={2} step={0.01} def={1} onChange={(v, l) => up({ contrast: v }, l)} />
            <Slider label="Pivot" value={g.pivot} min={0} max={1} step={0.005} def={0.435} onChange={(v, l) => up({ pivot: v }, l)} />
            <Slider label="Saturation" value={g.saturation} min={0} max={2} step={0.01} def={1} format={(v) => `${Math.round(v * 100)}`} onChange={(v, l) => up({ saturation: v }, l)} />
            <Slider label="Hue" value={g.hue} min={-180} max={180} step={0.5} def={0} unit="°" onChange={(v, l) => up({ hue: v }, l)} />
            <Slider label="Temperature" value={g.temperature} min={-1} max={1} step={0.01} def={0} onChange={(v, l) => up({ temperature: v }, l)} />
            <Slider label="Tint" value={g.tint} min={-1} max={1} step={0.01} def={0} onChange={(v, l) => up({ tint: v }, l)} />
            <Slider label="Highlights" value={g.highlights} min={-1} max={1} step={0.01} def={0} onChange={(v, l) => up({ highlights: v }, l)} />
            <Slider label="Shadows" value={g.shadows} min={-1} max={1} step={0.01} def={0} onChange={(v, l) => up({ shadows: v }, l)} />
            <Slider label="Vignette" value={g.vignette} min={0} max={1} step={0.01} def={0} onChange={(v, l) => up({ vignette: v }, l)} />
          </div>
        )}
        {tab === 'curves' && <CurvesEditor value={g.curves} onChange={(cv, l) => up({ curves: cv }, l)} />}
        {tab === 'qualifier' && <QualifierPanel clip={c} />}
        {tab === 'window' && <WindowPanel clip={c} />}
        {tab === 'effects' && (
          <div className="prim-grid">
            <Slider label="Blur" value={g.blur ?? 0} min={0} max={30} step={0.1} def={0} unit=" px" onChange={(v, l) => up({ blur: v }, l)} />
            <Slider label="Sharpen" value={g.sharpen ?? 0} min={0} max={2} step={0.01} def={0} onChange={(v, l) => up({ sharpen: v }, l)} />
            <Slider label="Film grain" value={g.grain ?? 0} min={0} max={1} step={0.01} def={0} onChange={(v, l) => up({ grain: v }, l)} />
            <Slider label="Vignette" value={g.vignette} min={0} max={1} step={0.01} def={0} onChange={(v, l) => up({ vignette: v }, l)} />
          </div>
        )}
      </div>
      <LutPanel clip={c} />
    </div>
  );
}

function GradeActions({ clip: c }: { clip: Clip }) {
  const s = useStore.getState();
  const [, force] = useState(0);
  const [busy, setBusy] = useState(false);
  const p = useStore((st) => st.project);
  const vt = new Set(p.tracks.filter((t) => t.kind === 'video').map((t) => t.id));
  const matchable = p.clips.filter((x) => vt.has(x.trackId) && x.kind === 'media' && x.id !== c.id).sort((a, b) => a.start - b.start);
  return (
    <div className="grade-actions">
      <button className={`small-btn ${c.color.bypass ? 'active' : ''}`} title="Bypass grade (compare before/after)" onClick={() => s.updateGrade(c.id, { bypass: !c.color.bypass })}>Bypass</button>
      <button className="small-btn" title="Copy this grade" onClick={() => { gradeClipboard = { ...c.color, bypass: false }; force((x) => x + 1); s.toast('Grade copied'); }}>Copy</button>
      <button className="small-btn" disabled={!gradeClipboard} title="Paste grade onto selected clips" onClick={() => gradeClipboard && s.updateClips(s.selection, () => ({ color: { ...gradeClipboard! } }))}>Paste</button>
      <button className="small-btn" title="Apply this grade to every video clip" onClick={() => {
        const vt = new Set(s.project.tracks.filter((t) => t.kind === 'video').map((t) => t.id));
        s.updateClips(s.project.clips.filter((x) => vt.has(x.trackId) && x.kind === 'media').map((x) => x.id), () => ({ color: { ...c.color } }));
        s.toast('Grade applied to all video clips', 'success');
      }}>Apply to all</button>
      <button className="small-btn" title="Auto color: set black/white points per channel and neutralize the midtones" disabled={busy} onClick={async () => {
        setBusy(true);
        try {
          const st = await clipStats(s.project, c, useStore.getState().playhead);
          if (st) { useStore.getState().updateGrade(c.id, autoBalanceGrade(st, c.color)); s.toast('Auto color applied', 'success'); }
        } catch (e: any) { s.toast(`Auto color failed: ${e.message || e}`, 'error'); } finally { setBusy(false); }
      }}>Auto</button>
      <select className="match-select" value="" disabled={busy} title="Shot match: make this clip look like another clip" onChange={async (e) => {
        const ref = s.project.clips.find((x) => x.id === e.target.value);
        if (!ref) return;
        setBusy(true);
        try {
          const [a, b] = await Promise.all([clipStats(s.project, c), clipStats(s.project, ref)]);
          if (a && b) { useStore.getState().updateGrade(c.id, matchGrade(a, b, ref.color)); s.toast(`Matched to ${ref.name}`, 'success'); }
        } catch (err: any) { s.toast(`Shot match failed: ${err.message || err}`, 'error'); } finally { setBusy(false); }
      }}>
        <option value="">Match to…</option>
        {matchable.map((x, i) => <option key={x.id} value={x.id}>{String(i + 1).padStart(2, '0')} {x.name}</option>)}
      </select>
      <button className="small-btn" title="Reset grade" onClick={() => s.updateGrade(c.id, defaultGrade())}>Reset</button>
    </div>
  );
}

function LutPanel({ clip: c }: { clip: Clip }) {
  const [tab, setTab] = useState<'luts' | 'gallery'>('luts');
  return (
    <div className="lut-panel">
      <div className="grade-tabs side-tabs">
        <button className={tab === 'luts' ? 'active' : ''} onClick={() => setTab('luts')}>LUTs</button>
        <button className={tab === 'gallery' ? 'active' : ''} onClick={() => setTab('gallery')}>Gallery</button>
      </div>
      {tab === 'luts' ? <LutList clip={c} /> : <Gallery clip={c} />}
    </div>
  );
}

/** Grab the current viewer frame as a small JPEG data URL (for gallery stills). */
function grabThumb(): string {
  const src = getEngine()?.canvas;
  if (!src) return '';
  const cv = document.createElement('canvas');
  cv.width = 192; cv.height = Math.round(192 * (src.height / Math.max(1, src.width)));
  cv.getContext('2d')!.drawImage(src, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.8);
}

function Gallery({ clip: c }: { clip: Clip }) {
  const stills = useStore((s) => s.project.gallery) || [];
  const [editing, setEditing] = useState<string | null>(null);
  const s = useStore.getState();
  const save = async () => {
    const n = stills.length + 1;
    // grab the full graded frame, not the before/after split
    const split = useStore.getState().compareSplit;
    if (split != null) {
      useStore.setState({ compareSplit: null });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    const thumb = grabThumb();
    if (split != null) useStore.setState({ compareSplit: split });
    s.addStill({ id: Math.random().toString(36).slice(2, 10), name: `Look ${n}`, grade: { ...c.color, bypass: false }, thumb, created: Date.now() });
    s.toast(`Saved grade as "Look ${n}"`, 'success');
  };
  const apply = (g: ColorGrade) => {
    const ids = s.selection.length ? s.selection : [c.id];
    s.updateClips(ids, () => ({ color: { ...g } }));
  };
  return (
    <div className="gallery">
      <div className="gallery-head">
        <button className="small-btn" onClick={save} title="Save this clip's grade (with a preview) so you can reuse it on other clips">Grab Still</button>
        <span className="dim small">Click a still to apply its grade to the selected clips</span>
      </div>
      <div className="gallery-grid">
        {stills.length === 0 && <div className="dim small" style={{ padding: 8 }}>No stills yet. Grade a clip, then press Grab Still.</div>}
        {stills.map((st) => (
          <div key={st.id} className="still" title={`Apply "${st.name}"`} onClick={() => apply(st.grade)}>
            {st.thumb ? <img src={st.thumb} alt="" /> : <div className="still-blank" />}
            {editing === st.id ? (
              <input className="still-name-input" autoFocus defaultValue={st.name} onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }}
                onBlur={(e) => { const n = e.target.value.trim(); if (n && n !== st.name) s.renameStill(st.id, n); setEditing(null); }} />
            ) : (
              <div className="still-name" title="Double-click to rename" onDoubleClick={(e) => { e.stopPropagation(); setEditing(st.id); }}>{st.name}</div>
            )}
            <button className="still-del" title="Delete still" onClick={(e) => { e.stopPropagation(); s.removeStill(st.id); }}>×</button>
          </div>
        ))}
      </div>
    </div>
  );
}

function LutList({ clip: c }: { clip: Clip }) {
  const luts = useStore((s) => s.project.luts);
  const all: { id: string; name: string; path?: string }[] = [...builtinLuts, ...luts.filter((l) => !l.builtin)];
  const up = (patch: Partial<ColorGrade>, live?: boolean) => useStore.getState().updateGrade(c.id, patch, live);
  const importLut = async () => {
    try {
      const files = await api.openLutDialog();
      for (const f of files) {
        const id = 'file:' + f.path;
        registerLut(id, parseCube(f.text));
        useStore.getState().addLut({ id, name: f.name, path: f.path });
        up({ lutId: id });
      }
    } catch (e: any) {
      useStore.getState().toast(`LUT error: ${e.message || e}`, 'error');
    }
  };
  return (
    <div>
      <Section title="LUTs" right={<button className="small-btn" onClick={importLut}>Import .cube</button>}>
        <div className="lut-list">
          <div className={`lut-item ${!c.color.lutId ? 'active' : ''}`} onClick={() => up({ lutId: null })}>None</div>
          {all.map((l) => (
            <div key={l.id} className={`lut-item ${c.color.lutId === l.id ? 'active' : ''}`} onClick={() => up({ lutId: l.id })} title={l.path || 'Built-in look'}>
              {l.name}
            </div>
          ))}
        </div>
        {c.color.lutId && <Slider label="LUT mix" value={c.color.lutMix} min={0} max={1} step={0.01} def={1} format={(v) => `${Math.round(v * 100)}%`} onChange={(v, l) => up({ lutMix: v }, l)} />}
      </Section>
    </div>
  );
}

// ---------- color wheel ----------
type V4 = [number, number, number, number];

const wheelCache = new Map<number, ImageData>();
function wheelImage(size: number): ImageData {
  const cached = wheelCache.get(size);
  if (cached) return cached;
  const img = new ImageData(size, size);
  const r = size / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (x - r) / r, dy = -(y - r) / r;
    const m = Math.sqrt(dx * dx + dy * dy);
    const o = (y * size + x) * 4;
    if (m > 1) { img.data[o + 3] = 0; continue; }
    const th = Math.atan2(dy, dx);
    const rr = Math.cos(th), gg = Math.cos(th - (2 * Math.PI) / 3), bb = Math.cos(th + (2 * Math.PI) / 3);
    const sat = Math.min(1, m) * 0.55;
    img.data[o] = 255 * (0.32 + sat * rr * 0.6);
    img.data[o + 1] = 255 * (0.32 + sat * gg * 0.6);
    img.data[o + 2] = 255 * (0.32 + sat * bb * 0.6);
    img.data[o + 3] = m > 0.97 ? 255 * (1 - (m - 0.97) / 0.03) : 255;
  }
  wheelCache.set(size, img);
  return img;
}

function ColorWheel({ label, value, range, masterRange, onChange }: { label: string; value: V4; range: number; masterRange: number; onChange: (v: V4, live: boolean) => void }) {
  const size = 150;
  const ref = useRef<HTMLCanvasElement>(null);
  const [r, g, b, master] = value;
  const px = (2 * r - g - b) / 3 / range, py = (g - b) / Math.sqrt(3) / range;
  useEffect(() => {
    const ctx = ref.current!.getContext('2d')!;
    ctx.putImageData(wheelImage(size), 0, 0);
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.moveTo(size / 2, 6); ctx.lineTo(size / 2, size - 6); ctx.moveTo(6, size / 2); ctx.lineTo(size - 6, size / 2); ctx.stroke();
    const cx = size / 2 + Math.max(-1, Math.min(1, px)) * (size / 2 - 4);
    const cy = size / 2 - Math.max(-1, Math.min(1, py)) * (size / 2 - 4);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, 6, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 1;
  }, [px, py]);
  const fromXY = (x: number, y: number): V4 => {
    const m = Math.hypot(x, y);
    if (m > 1) { x /= m; y /= m; }
    const X = x * range, Y = y * range;
    // inverse of x=(2r-g-b)/3, y=(g-b)/sqrt3 with r+g+b=0
    const rr = X, gg = -X / 2 + (Y * Math.sqrt(3)) / 2, bb = -X / 2 - (Y * Math.sqrt(3)) / 2;
    return [rr, gg, bb, master];
  };
  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const rect = ref.current!.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, px, py };
    let last = value;
    const move = (ev: PointerEvent) => {
      const k = ev.altKey ? 0.15 : 1;
      const nx = start.px + ((ev.clientX - start.x) / (rect.width / 2)) * k;
      const ny = start.py - ((ev.clientY - start.y) / (rect.height / 2)) * k;
      last = fromXY(nx, ny);
      onChange(last, true);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); onChange(last, false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="wheel">
      <div className="wheel-label">{label}</div>
      <canvas ref={ref} width={size} height={size} onPointerDown={onDown} onDoubleClick={() => onChange([0, 0, 0, master], false)} title="Drag to tint · Alt = fine · Double-click to reset color" />
      <div className="wheel-values">
        <span style={{ color: '#ff7b7b' }}>{r.toFixed(2)}</span>
        <span style={{ color: '#7bff9b' }}>{g.toFixed(2)}</span>
        <span style={{ color: '#7bb5ff' }}>{b.toFixed(2)}</span>
      </div>
      <MasterWheel value={master} range={masterRange} onChange={(m, l) => onChange([r, g, b, m], l)} />
    </div>
  );
}

/** Horizontal "jog wheel" for the master (luminance) value under each color wheel. */
function MasterWheel({ value, range, onChange }: { value: number; range: number; onChange: (v: number, live: boolean) => void }) {
  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const sx = e.clientX, sv = value;
    let last = value;
    const move = (ev: PointerEvent) => {
      const k = ev.altKey ? 0.1 : 1;
      last = Math.max(-range, Math.min(range, sv + ((ev.clientX - sx) / 300) * range * k));
      onChange(last, true);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); onChange(last, false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="master-wheel" onPointerDown={onDown} onDoubleClick={() => onChange(0, false)} title="Drag left/right · Double-click to reset">
      <div className="master-ticks" style={{ backgroundPositionX: `${value * 300}px` }} />
      <span className="master-val">{value >= 0 ? '+' : ''}{value.toFixed(2)}</span>
    </div>
  );
}

const DEFAULT_Q = { enabled: true, hue: 25, hueWidth: 40, satMin: 0.15, lumMin: 0.1, lumMax: 0.95, soft: 0.3, adjHue: 0, adjSat: 1, adjExp: 0, showMask: false };
const Q_PRESETS: { name: string; q: Partial<typeof DEFAULT_Q> }[] = [
  { name: 'Skin tones', q: { hue: 22, hueWidth: 36, satMin: 0.12, lumMin: 0.15, lumMax: 0.92 } },
  { name: 'Sky blue', q: { hue: 210, hueWidth: 50, satMin: 0.15, lumMin: 0.2, lumMax: 1 } },
  { name: 'Foliage', q: { hue: 100, hueWidth: 70, satMin: 0.12, lumMin: 0.05, lumMax: 0.9 } },
  { name: 'Reds', q: { hue: 0, hueWidth: 30, satMin: 0.3, lumMin: 0.05, lumMax: 0.95 } },
];

function QualifierPanel({ clip: c }: { clip: Clip }) {
  const q = { ...DEFAULT_Q, enabled: false, ...c.color.qualifier };
  const set = (patch: Partial<typeof DEFAULT_Q>, live?: boolean) => useStore.getState().updateGrade(c.id, { qualifier: { ...q, ...patch } }, live);
  return (
    <div className="qual">
      <div className="qual-top">
        <label className="toggle-row"><span>Enable qualifier</span><input type="checkbox" checked={q.enabled} onChange={(e) => set({ enabled: e.target.checked })} /></label>
        <label className="toggle-row"><span>Highlight selection</span><input type="checkbox" checked={q.showMask} onChange={(e) => set({ showMask: e.target.checked, enabled: true })} /></label>
        <div className="btn-row">{Q_PRESETS.map((p) => <button key={p.name} className="small-btn" onClick={() => set({ ...p.q, enabled: true })}>{p.name}</button>)}</div>
      </div>
      <div className="hue-bar" style={{ ['--h' as any]: q.hue, ['--w' as any]: q.hueWidth }}>
        <div className="hue-sel" style={{ left: `${((q.hue - q.hueWidth / 2 + 360) % 360) / 3.6}%`, width: `${q.hueWidth / 3.6}%` }} />
      </div>
      <div className="prim-grid">
        <Slider label="Hue center" value={q.hue} min={0} max={360} step={1} def={25} unit="°" onChange={(v, l) => set({ hue: v }, l)} />
        <Slider label="Hue width" value={q.hueWidth} min={2} max={180} step={1} def={40} unit="°" onChange={(v, l) => set({ hueWidth: v }, l)} />
        <Slider label="Min saturation" value={q.satMin} min={0} max={1} step={0.01} def={0.15} onChange={(v, l) => set({ satMin: v }, l)} />
        <Slider label="Softness" value={q.soft} min={0} max={1} step={0.01} def={0.3} onChange={(v, l) => set({ soft: v }, l)} />
        <Slider label="Luma low" value={q.lumMin} min={0} max={1} step={0.01} def={0.1} onChange={(v, l) => set({ lumMin: v }, l)} />
        <Slider label="Luma high" value={q.lumMax} min={0} max={1} step={0.01} def={0.95} onChange={(v, l) => set({ lumMax: v }, l)} />
        <Slider label="→ Hue shift" value={q.adjHue} min={-90} max={90} step={0.5} def={0} unit="°" onChange={(v, l) => set({ adjHue: v }, l)} />
        <Slider label="→ Saturation" value={q.adjSat} min={0} max={2} step={0.01} def={1} format={(v) => `${Math.round(v * 100)}`} onChange={(v, l) => set({ adjSat: v }, l)} />
        <Slider label="→ Exposure" value={q.adjExp} min={-2} max={2} step={0.01} def={0} unit=" EV" onChange={(v, l) => set({ adjExp: v }, l)} />
      </div>
    </div>
  );
}

const DEFAULT_W = { enabled: true, shape: 'circle' as const, cx: 0.5, cy: 0.5, w: 0.6, h: 0.6, angle: 0, soft: 0.4, invert: false };

function WindowPanel({ clip: c }: { clip: Clip }) {
  const w = { ...DEFAULT_W, enabled: false, ...c.color.window };
  const set = (patch: Partial<typeof w>, live?: boolean) => useStore.getState().updateGrade(c.id, { window: { ...w, ...patch } as any }, live);
  return (
    <div className="qual">
      <div className="qual-top">
        <label className="toggle-row"><span>Enable window</span><input type="checkbox" checked={w.enabled} onChange={(e) => set({ enabled: e.target.checked })} /></label>
        <label className="toggle-row"><span>Invert (grade outside)</span><input type="checkbox" checked={w.invert} onChange={(e) => set({ invert: e.target.checked, enabled: true })} /></label>
        <div className="btn-row">
          {(['circle', 'rect', 'linear'] as const).map((sh) => (
            <button key={sh} className={`small-btn ${w.shape === sh && w.enabled ? 'active' : ''}`} onClick={() => set({ shape: sh, enabled: true })}>{sh === 'rect' ? 'Rectangle' : sh === 'linear' ? 'Gradient' : 'Circle'}</button>
          ))}
        </div>
      </div>
      <div className="dim small">The whole grade on this clip (wheels, primaries, curves, LUT…) only applies inside the window. Tip: grade a face brighter with a soft circle, or darken the sky with a gradient.</div>
      <div className="prim-grid">
        <Slider label="Center X" value={w.cx} min={-0.5} max={1.5} step={0.005} def={0.5} onChange={(v, l) => set({ cx: v }, l)} />
        <Slider label="Center Y" value={w.cy} min={-0.5} max={1.5} step={0.005} def={0.5} onChange={(v, l) => set({ cy: v }, l)} />
        <Slider label="Width" value={w.w} min={0.02} max={2} step={0.005} def={0.6} onChange={(v, l) => set({ w: v }, l)} />
        <Slider label="Height" value={w.h} min={0.02} max={2} step={0.005} def={0.6} onChange={(v, l) => set({ h: v }, l)} />
        <Slider label="Rotation" value={w.angle} min={-180} max={180} step={0.5} def={0} unit="°" onChange={(v, l) => set({ angle: v }, l)} />
        <Slider label="Softness" value={w.soft} min={0} max={1} step={0.01} def={0.4} onChange={(v, l) => set({ soft: v }, l)} />
      </div>
    </div>
  );
}
