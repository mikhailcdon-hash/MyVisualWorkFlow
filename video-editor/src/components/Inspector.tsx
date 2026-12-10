// Inspector: properties of the selected clip (transform, composite, speed,
// audio, title text, transition) or the project settings when nothing is selected.
import React from 'react';
import { useStore } from '../store';
import type { ChromaKey, Clip, KeyProp, TitleData, Transform, TransitionType, VideoFx } from '../types';
import { baseValue, formatTC, fromDb, hasSpeedRamp, keyframeTimes, kfValueAt, removeKeyframe, setKeyframe, snapFrame, speedAt, SPEED_RAMP_PRESETS, srcDurationOf, toDb } from '../model';
import type { SpeedRampPreset } from '../model';
import { Section, Select, Slider, TextField, Toggle } from './ui';
import { changeSpeed, changeSpeedRamp } from './Timeline';
import { cleanKeyer, cleanVfx, DEFAULT_KEYER, isKeyerActive, isVfxActive, KEY_BLUE, KEY_GREEN, NEUTRAL_VFX, rgb01ToHex } from '../engine/keyer';

export default function Inspector() {
  const selection = useStore((s) => s.selection);
  const clips = useStore((s) => s.project.clips);
  const sel = clips.filter((c) => selection.includes(c.id));
  // When a linked video+audio pair is selected, show the video one first
  const tracks = useStore((s) => s.project.tracks);
  const primary = sel.find((c) => tracks.find((t) => t.id === c.trackId)?.kind === 'video') || sel[0];
  return (
    <div className="panel inspector">
      <div className="panel-tabs"><button className="active">Inspector</button></div>
      <div className="inspector-body">
        {!primary ? <ProjectSettings /> : <ClipInspector clip={primary} count={sel.length} audioPartner={sel.find((c) => c !== primary && tracks.find((t) => t.id === c.trackId)?.kind === 'audio')} />}
      </div>
    </div>
  );
}

function ProjectSettings() {
  const p = useStore((s) => s.project);
  const up = useStore((s) => s.updateProjectSettings);
  const useProxies = useStore((s) => s.useProxies);
  const res = `${p.width}x${p.height}`;
  const presets = ['1280x720', '1920x1080', '2560x1440', '3840x2160', '1080x1920', '1080x1350', '1080x1080', '4096x2160'];
  return (
    <>
      <Section title="Project">
        <div className="field-row">
          <label>Name</label>
          <TextField value={p.name} onCommit={(v) => up({ name: v }, false)} />
        </div>
        <Select label="Resolution" value={presets.includes(res) ? res : 'custom'}
          options={[...presets.map((r) => ({ value: r, label: labelRes(r) })), ...(presets.includes(res) ? [] : [{ value: 'custom', label: res }])]}
          onChange={(v) => { if (v !== 'custom') { const [w, h] = v.split('x').map(Number); up({ width: w, height: h }); } }} />
        <Select label="Frame rate" value={p.fps} options={[23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map((f) => ({ value: f, label: `${f} fps` }))} onChange={(v) => up({ fps: v })} />
        <Slider label="Master vol" value={toDb(p.masterVolume)} min={-40} max={12} step={0.1} def={0} unit=" dB" format={(v) => (v <= -40 ? '-∞' : `${v.toFixed(1)} dB`)} onChange={(v, live) => up({ masterVolume: v <= -40 ? 0 : fromDb(v) }, live)} />
        <Toggle label="Use optimized media" value={useProxies} onChange={(v) => useStore.setState({ useProxies: v })} />
      </Section>
      <div className="hint-box">
        <b>Tip:</b> select a clip on the timeline to edit its transform, speed, audio, titles and transitions here.
        Grading lives on the <b>Color</b> page (Shift+5). Press <b>?</b> for all keyboard shortcuts.
      </div>
    </>
  );
}

function labelRes(r: string) {
  const names: Record<string, string> = { '1280x720': 'HD 720p', '1920x1080': 'Full HD 1080p', '2560x1440': 'QHD 1440p', '3840x2160': '4K UHD', '1080x1920': 'Vertical 9:16', '1080x1350': 'Portrait 4:5', '1080x1080': 'Square 1:1', '4096x2160': 'DCI 4K' };
  return `${names[r] || r} (${r.replace('x', '×')})`;
}

function ClipInspector({ clip: c, count, audioPartner }: { clip: Clip; count: number; audioPartner?: Clip }) {
  const p = useStore((s) => s.project);
  const track = p.tracks.find((t) => t.id === c.trackId)!;
  const media = c.mediaId ? p.media.find((m) => m.id === c.mediaId) : undefined;
  const upd = (patch: Partial<Clip>, live?: boolean) => useStore.getState().updateClip(c.id, patch, live);
  const tf = (patch: Partial<Transform>, live?: boolean) => upd({ transform: { ...c.transform, ...patch } }, live);
  const isVisual = track.kind === 'video';
  const audioClip = track.kind === 'audio' ? c : audioPartner;
  return (
    <>
      <div className="clip-head">
        <TextField key={c.id} className="clip-title-input" value={c.name} onCommit={(v) => upd({ name: v }, false)} />
        <div className="dim small">
          {count > 1 ? `${count} clips selected · ` : ''}{c.kind === 'media' ? media?.kind : c.kind} · {formatTC(c.start, p.fps)} · {c.duration.toFixed(2)}s
          {media ? ` · ${media.width ? `${media.width}×${media.height}` : ''} ${media.videoCodec || media.audioCodec || ''}` : ''}
        </div>
      </div>
      {c.kind === 'title' && c.title && <TitleEditor clip={c} />}
      {c.kind === 'solid' && (
        <Section title="Generator">
          <div className="field-row"><label>Color</label><input type="color" value={c.solidColor} onChange={(e) => upd({ solidColor: e.target.value })} /></div>
        </Section>
      )}
      {isVisual && c.kind !== 'adjustment' && (
        <Section title="Transform">
          <KeyframeNav clip={c} />
          <KFSlider clip={c} prop="scale" label="Zoom" min={0.05} max={5} step={0.01} def={1} format={(v) => `${(v * 100).toFixed(0)}%`} />
          <KFSlider clip={c} prop="x" label="Position X" min={-p.width} max={p.width} step={1} def={0} />
          <KFSlider clip={c} prop="y" label="Position Y" min={-p.height} max={p.height} step={1} def={0} />
          <KFSlider clip={c} prop="rotation" label="Rotation" min={-180} max={180} step={0.1} def={0} unit="°" />
          <div className="toggle-pair">
            <Toggle label="Flip H" value={c.transform.flipH} onChange={(v) => tf({ flipH: v })} />
            <Toggle label="Flip V" value={c.transform.flipV} onChange={(v) => tf({ flipV: v })} />
          </div>
          <button className="small-btn" onClick={() => tf({ scale: Math.max(p.width / (media?.width || p.width), p.height / (media?.height || p.height)) / Math.min(p.width / (media?.width || p.width), p.height / (media?.height || p.height)) })}>Fill frame</button>
          <button className="small-btn" onClick={() => tf({ x: 0, y: 0, scale: 1, rotation: 0, flipH: false, flipV: false })}>Reset</button>
        </Section>
      )}
      {isVisual && c.kind === 'media' && (
        <Section title="Cropping" defaultOpen={false}>
          <Slider label="Left" value={c.transform.cropL} min={0} max={0.5} step={0.001} def={0} format={(v) => `${(v * 100).toFixed(1)}%`} onChange={(v, l) => tf({ cropL: v }, l)} />
          <Slider label="Right" value={c.transform.cropR} min={0} max={0.5} step={0.001} def={0} format={(v) => `${(v * 100).toFixed(1)}%`} onChange={(v, l) => tf({ cropR: v }, l)} />
          <Slider label="Top" value={c.transform.cropT} min={0} max={0.5} step={0.001} def={0} format={(v) => `${(v * 100).toFixed(1)}%`} onChange={(v, l) => tf({ cropT: v }, l)} />
          <Slider label="Bottom" value={c.transform.cropB} min={0} max={0.5} step={0.001} def={0} format={(v) => `${(v * 100).toFixed(1)}%`} onChange={(v, l) => tf({ cropB: v }, l)} />
        </Section>
      )}
      {isVisual && (
        <Section title="Composite">
          <KFSlider clip={c} prop="opacity" label="Opacity" min={0} max={1} step={0.01} def={1} format={(v) => `${Math.round(v * 100)}%`} />
          <Select label="Blend" value={c.blend} options={[{ value: 'normal', label: 'Normal' }, { value: 'add', label: 'Add' }, { value: 'screen', label: 'Screen' }, { value: 'multiply', label: 'Multiply' }]} onChange={(v) => upd({ blend: v })} />
          <Slider label="Fade in" value={c.fadeIn} min={0} max={Math.min(10, c.duration / 2)} step={1 / p.fps} def={0} unit="s" onChange={(v, l) => upd({ fadeIn: v }, l)} />
          <Slider label="Fade out" value={c.fadeOut} min={0} max={Math.min(10, c.duration / 2)} step={1 / p.fps} def={0} unit="s" onChange={(v, l) => upd({ fadeOut: v }, l)} />
        </Section>
      )}
      {isVisual && c.kind === 'media' && <KeyerSection clip={c} />}
      {isVisual && c.kind === 'media' && <StylizeSection clip={c} />}
      {isVisual && <TransitionEditor clip={c} />}
      {c.kind === 'media' && media?.kind !== 'image' && (
        <Section title="Speed">
          <Slider label="Speed" value={c.speed * 100} min={10} max={1000} step={1} def={100} unit="%" onChange={(v, l) => { if (!l) changeSpeed([c.id], v / 100); }} />
          <div className="btn-row">
            {[25, 50, 100, 200, 400].map((v) => <button key={v} className="small-btn" onClick={() => changeSpeed([c.id], v / 100)}>{v}%</button>)}
          </div>
          <SpeedRampEditor clip={c} />
          <div className="dim small">Speed changes keep the same footage, so the clip gets longer or shorter. Audio pitch is preserved.{hasSpeedRamp(c) ? ' Setting a fixed speed turns the ramp off.' : ''}</div>
        </Section>
      )}
      {audioClip && <AudioSection clip={audioClip} />}
    </>
  );
}

/** Which preset a clip's ramp matches (keys at the preset's fractions of the clip), 'custom' after splits/trims. */
function rampPresetOf(c: Clip): SpeedRampPreset | 'custom' {
  const keys = c.speedKeys;
  if (!keys?.length) return 'off';
  const hit = SPEED_RAMP_PRESETS.find((pr) => pr.points.length === keys.length &&
    pr.points.every(([f, v], i) => Math.abs(keys[i].t - f * c.duration) < 1e-3 && Math.abs(keys[i].v - v) < 1e-3));
  return hit ? hit.id : 'custom';
}

/** Speed ramp presets plus a small graph of the clip's speed over time (dashed line = 100%). */
function SpeedRampEditor({ clip: c }: { clip: Clip }) {
  const playhead = useStore((s) => s.playhead);
  const cur = rampPresetOf(c);
  const options: { value: SpeedRampPreset | 'custom'; label: string }[] = SPEED_RAMP_PRESETS.map((pr) => ({ value: pr.id, label: pr.label }));
  if (cur === 'custom') options.push({ value: 'custom', label: 'Custom (edited)' });
  const W = 220, H = 44, N = 60;
  const ramp = hasSpeedRamp(c);
  const vals = Array.from({ length: N + 1 }, (_, i) => speedAt(c, (i / N) * c.duration));
  const top = Math.max(1.25, ...vals) * 1.1;
  const y = (v: number) => H - 2 - (v / top) * (H - 4);
  const path = vals.map((v, i) => `${i ? 'L' : 'M'}${((i / N) * W).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const ph = (playhead - c.start) / c.duration;
  return (
    <>
      <Select label="Speed ramp" value={cur} options={options} onChange={(v) => {
        const pr = SPEED_RAMP_PRESETS.find((x) => x.id === v);
        if (pr) changeSpeedRamp([c.id], pr.points);
      }} />
      {ramp && (
        <div className="speed-ramp-graph" title={`Speed over the clip · uses ${srcDurationOf(c).toFixed(2)}s of source`}>
          <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            <line x1={0} x2={W} y1={y(1)} y2={y(1)} stroke="currentColor" strokeOpacity={0.35} strokeDasharray="3 3" />
            <path d={`${path} L${W},${H} L0,${H} Z`} style={{ fill: "var(--sel)", fillOpacity: 0.18 }} />
            <path d={path} style={{ fill: "none", stroke: "var(--sel)", strokeWidth: 1.5 }} vectorEffect="non-scaling-stroke" />
            {ph >= 0 && ph <= 1 && <line x1={ph * W} x2={ph * W} y1={0} y2={H} stroke="#ff5050" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          </svg>
          <div className="dim small">{Math.round(Math.min(...vals) * 100)}% – {Math.round(Math.max(...vals) * 100)}%</div>
        </div>
      )}
    </>
  );
}

function AudioSection({ clip: c }: { clip: Clip }) {
  const upd = (patch: Partial<Clip>, live?: boolean) => useStore.getState().updateClip(c.id, patch, live);
  const fx = c.audioFx ?? { low: 0, mid: 0, high: 0, comp: 0, denoise: 0 };
  const setFx = (patch: Partial<typeof fx>, live?: boolean) => upd({ audioFx: { ...fx, ...patch } }, live);
  return (
    <Section title="Audio">
      <KeyframeNav clip={c} />
      <KFSlider clip={c} prop="volume" label="Volume" min={-40} max={18} step={0.1} def={0} format={(v) => (v <= -40 ? '-∞' : `${v.toFixed(1)} dB`)}
        toUI={(g) => Math.max(-40, toDb(g))} fromUI={(d) => (d <= -40 ? 0 : fromDb(d))} />
      <Slider label="Pan" value={c.pan} min={-1} max={1} step={0.01} def={0} format={(v) => (Math.abs(v) < 0.01 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`)} onChange={(v, l) => upd({ pan: v }, l)} />
      <Slider label="Fade in" value={c.fadeIn} min={0} max={Math.min(10, c.duration / 2)} step={0.01} def={0} unit="s" onChange={(v, l) => upd({ fadeIn: v }, l)} />
      <Slider label="Fade out" value={c.fadeOut} min={0} max={Math.min(10, c.duration / 2)} step={0.01} def={0} unit="s" onChange={(v, l) => upd({ fadeOut: v }, l)} />
      <div className="fx-sub">EQ & dynamics</div>
      <Slider label="Low (bass)" value={fx.low} min={-15} max={15} step={0.1} def={0} unit=" dB" onChange={(v, l) => setFx({ low: v }, l)} />
      <Slider label="Mid" value={fx.mid} min={-15} max={15} step={0.1} def={0} unit=" dB" onChange={(v, l) => setFx({ mid: v }, l)} />
      <Slider label="High (treble)" value={fx.high} min={-15} max={15} step={0.1} def={0} unit=" dB" onChange={(v, l) => setFx({ high: v }, l)} />
      <Slider label="Compressor" value={fx.comp} min={0} max={1} step={0.01} def={0} format={(v) => (v ? `${Math.round(v * 100)}%` : 'Off')} onChange={(v, l) => setFx({ comp: v }, l)} />
      <Slider label="Denoise" value={fx.denoise} min={0} max={1} step={0.01} def={0} format={(v) => (v ? `${Math.round(v * 100)}%` : 'Off')} onChange={(v, l) => setFx({ denoise: v }, l)} />
      <div className="btn-row">
        <button className="small-btn" onClick={() => setFx({ low: -2, mid: 2, high: 3, comp: 0.5, denoise: 0.3 })}>Voice preset</button>
        <button className="small-btn" onClick={() => setFx({ low: 0, mid: 0, high: 0, comp: 0, denoise: 0 })}>Reset</button>
      </div>
      {fx.denoise > 0 && <div className="dim small">Noise reduction is applied when you render (not in live preview).</div>}
    </Section>
  );
}

/** Average a 5×5 patch of the program viewer canvas under a click. Escape / clicking elsewhere cancels (null). */
function pickFromViewer(onDone: (hex: string | null) => void): boolean {
  const canvas = document.querySelector<HTMLCanvasElement>('.viewer-canvas canvas');
  if (!canvas) return false;
  document.body.classList.add('picking-color');
  const finish = (hex: string | null) => {
    window.removeEventListener('pointerdown', down, true);
    window.removeEventListener('keydown', key, true);
    document.body.classList.remove('picking-color');
    onDone(hex);
  };
  const down = (e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = canvas.getBoundingClientRect();
    if (e.button !== 0 || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) { finish(null); return; }
    const x = ((e.clientX - r.left) / r.width) * canvas.width, y = ((e.clientY - r.top) / r.height) * canvas.height;
    const tmp = document.createElement('canvas');
    tmp.width = tmp.height = 5;
    const ctx = tmp.getContext('2d', { willReadFrequently: true });
    if (!ctx) { finish(null); return; }
    ctx.drawImage(canvas, Math.round(x) - 2, Math.round(y) - 2, 5, 5, 0, 0, 5, 5);
    const d = ctx.getImageData(0, 0, 5, 5).data;
    let rs = 0, gs = 0, bs = 0;
    for (let i = 0; i < d.length; i += 4) { rs += d[i]; gs += d[i + 1]; bs += d[i + 2]; }
    const n = (d.length / 4) * 255;
    finish(rgb01ToHex(rs / n, gs / n, bs / n));
  };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); finish(null); } };
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('keydown', key, true);
  return true;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const pctOff = (v: number) => (v > 0 ? pct(v) : 'Off');

/** Green / blue screen keyer: the key color becomes transparent so the tracks below show through. */
function KeyerSection({ clip: c }: { clip: Clip }) {
  const [picking, setPicking] = React.useState(false);
  const k: ChromaKey = c.keyer ?? { ...DEFAULT_KEYER, enabled: false };
  const on = isKeyerActive(c.keyer);
  const set = (patch: Partial<ChromaKey>, live?: boolean) => useStore.getState().updateClip(c.id, { keyer: cleanKeyer({ ...k, ...patch }) }, live);
  const pick = () => {
    if (picking) return;
    // show the unkeyed image while picking (a live edit, so pick + key is one undo step)
    if (on) useStore.getState().updateClip(c.id, { keyer: { ...k, enabled: false } }, true);
    const ok = pickFromViewer((hex) => {
      setPicking(false);
      if (hex) useStore.getState().updateClip(c.id, { keyer: { ...k, color: hex, enabled: true } }, false);
      else if (on) useStore.getState().cancelEdit();
    });
    if (!ok) {
      if (on) useStore.getState().cancelEdit();
      useStore.getState().toast('Open the viewer to pick a key color');
      return;
    }
    setPicking(true);
    useStore.getState().toast('Click the screen color in the viewer (Esc cancels)');
  };
  return (
    <Section title="Keyer" defaultOpen={on}>
      <Toggle label="Enable" value={on} onChange={(v) => set({ enabled: v })} />
      <div className="field-row">
        <label>Key color</label>
        <div className="keyer-color">
          <input type="color" value={k.color} onChange={(e) => set({ color: e.target.value, enabled: true })} />
          <button className={`small-btn ${k.color === KEY_GREEN ? 'active' : ''}`} onClick={() => set({ color: KEY_GREEN, enabled: true })}>Green</button>
          <button className={`small-btn ${k.color === KEY_BLUE ? 'active' : ''}`} onClick={() => set({ color: KEY_BLUE, enabled: true })}>Blue</button>
          <button className={`small-btn ${picking ? 'active' : ''}`} title="Pick the key color from the viewer" onClick={pick}>Pick</button>
        </div>
      </div>
      {on && (
        <>
          <Slider label="Tolerance" value={k.tolerance} min={0} max={1} step={0.01} def={DEFAULT_KEYER.tolerance} format={pct} onChange={(v, l) => set({ tolerance: v }, l)} />
          <Slider label="Softness" value={k.softness} min={0} max={1} step={0.01} def={DEFAULT_KEYER.softness} format={pct} onChange={(v, l) => set({ softness: v }, l)} />
          <Slider label="Spill" value={k.spill} min={0} max={1} step={0.01} def={DEFAULT_KEYER.spill} format={pctOff} onChange={(v, l) => set({ spill: v }, l)} />
          <Slider label="Shrink" value={k.shrink ?? 0} min={0} max={1} step={0.01} def={0} format={pctOff} onChange={(v, l) => set({ shrink: v }, l)} />
          <Toggle label="Show matte" value={!!k.matte} onChange={(v) => set({ matte: v })} />
          <div className="btn-row">
            <button className="small-btn" onClick={() => useStore.getState().updateClip(c.id, { keyer: undefined })}>Reset</button>
          </div>
        </>
      )}
      <div className="dim small">
        {on ? 'Raise Tolerance until the screen is gone, add Softness for clean edges, Spill removes the colored fringe. Put the background on a track below.'
          : 'Makes a green or blue screen transparent so the tracks below show through.'}
      </div>
    </Section>
  );
}

const MIRROR_OPTIONS: { value: NonNullable<VideoFx['mirror']>; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'h', label: 'Left ↔ right' },
  { value: 'v', label: 'Top ↕ bottom' },
  { value: 'quad', label: 'Kaleidoscope (4)' },
];

/** Stylize effects (glow, pixelate, color fringe, lens distortion, posterize, mirror, invert). */
function StylizeSection({ clip: c }: { clip: Clip }) {
  const fx: Required<VideoFx> = { ...NEUTRAL_VFX, ...c.vfx };
  const set = (patch: Partial<VideoFx>, live?: boolean) => useStore.getState().updateClip(c.id, { vfx: cleanVfx({ ...c.vfx, ...patch }) }, live);
  const active = isVfxActive(c.vfx);
  return (
    <Section title="Stylize" defaultOpen={active}>
      <Slider label="Glow" value={fx.glow} min={0} max={1} step={0.01} def={0} format={pctOff} onChange={(v, l) => set({ glow: v }, l)} />
      {fx.glow > 0 && <Slider label="Glow threshold" value={fx.glowThreshold} min={0} max={1} step={0.01} def={NEUTRAL_VFX.glowThreshold} format={pct} onChange={(v, l) => set({ glowThreshold: v }, l)} />}
      <Slider label="Pixelate" value={fx.pixelate} min={0} max={80} step={1} def={0} format={(v) => (v >= 1 ? `${v} px` : 'Off')} onChange={(v, l) => set({ pixelate: v < 1 ? 0 : v }, l)} />
      <Slider label="Color fringe" value={fx.aberration} min={0} max={1} step={0.01} def={0} format={pctOff} onChange={(v, l) => set({ aberration: v }, l)} />
      <Slider label="Lens distort" value={fx.lensDistort} min={-1} max={1} step={0.01} def={0}
        format={(v) => (Math.abs(v) < 0.005 ? 'Off' : `${v > 0 ? 'Barrel' : 'Pinch'} ${Math.round(Math.abs(v) * 100)}%`)} onChange={(v, l) => set({ lensDistort: Math.abs(v) < 0.005 ? 0 : v }, l)} />
      <Slider label="Posterize" value={fx.posterize} min={0} max={16} step={1} def={0} format={(v) => (v >= 2 ? `${v} levels` : 'Off')} onChange={(v, l) => set({ posterize: v < 2 ? 0 : v }, l)} />
      <Select label="Mirror" value={fx.mirror} options={MIRROR_OPTIONS} onChange={(v) => set({ mirror: v })} />
      <Toggle label="Invert colors" value={fx.invert} onChange={(v) => set({ invert: v })} />
      {active && <div className="btn-row"><button className="small-btn" onClick={() => useStore.getState().updateClip(c.id, { vfx: undefined })}>Reset</button></div>}
    </Section>
  );
}

const TR_OPTIONS: { value: TransitionType | 'none'; label: string }[] = [
  { value: 'none', label: 'None (cut)' },
  { value: 'dissolve', label: 'Cross Dissolve' },
  { value: 'dipBlack', label: 'Dip to Black' },
  { value: 'dipWhite', label: 'Dip to White' },
  { value: 'wipeLeft', label: 'Wipe Left → Right' },
  { value: 'wipeRight', label: 'Wipe Right → Left' },
  { value: 'wipeUp', label: 'Wipe Up' },
  { value: 'slideLeft', label: 'Push Left' },
  { value: 'slideRight', label: 'Push Right' },
  { value: 'zoom', label: 'Zoom In' },
  { value: 'circle', label: 'Iris Circle' },
];

function TransitionEditor({ clip: c }: { clip: Clip }) {
  const s = useStore.getState();
  const tr = c.transitionIn;
  return (
    <Section title="Transition In">
      <Select label="Type" value={tr?.type ?? 'none'} options={TR_OPTIONS} onChange={(v) => s.setTransition(c.id, v === 'none' ? undefined : { type: v, duration: tr?.duration ?? Math.min(1, c.duration / 2) })} />
      {tr && <Slider label="Duration" value={tr.duration} min={0.1} max={Math.min(5, c.duration)} step={0.05} def={1} unit="s"
        onChange={(v, l) => useStore.getState().updateClip(c.id, { transitionIn: { ...tr, duration: v } }, l)} />}
      <div className="dim small">Plays at the start of this clip, blending from the clip just before it on the same track (or from what's underneath).</div>
    </Section>
  );
}

const FONTS = ['Helvetica Neue', 'Arial', 'Avenir Next', 'Futura', 'Georgia', 'Times New Roman', 'Courier New', 'Impact', 'Gill Sans', 'Menlo', 'Didot', 'Baskerville'];

function TitleEditor({ clip: c }: { clip: Clip }) {
  const t = c.title!;
  const up = (patch: Partial<TitleData>, live?: boolean) => useStore.getState().updateClip(c.id, { title: { ...t, ...patch }, name: (patch.text ?? t.text).split('\n')[0] || 'Title' }, live);
  return (
    <Section title="Title">
      <TextField key={c.id} multiline className="title-text" rows={3} value={t.text} onCommit={(v) => useStore.getState().updateClip(c.id, { title: { ...(useStore.getState().project.clips.find((x) => x.id === c.id)?.title ?? t), text: v }, name: v.split('\n')[0] || 'Title' }, false)} />
      <Select label="Font" value={t.font} options={FONTS.map((f) => ({ value: f, label: f }))} onChange={(v) => up({ font: v })} />
      <Slider label="Size" value={t.size} min={10} max={400} step={1} def={96} onChange={(v, l) => up({ size: v }, l)} />
      <div className="field-row"><label>Color</label><input type="color" value={t.color} onChange={(e) => up({ color: e.target.value })} /></div>
      <div className="toggle-pair">
        <Toggle label="Bold" value={t.bold} onChange={(v) => up({ bold: v })} />
        <Toggle label="Italic" value={t.italic} onChange={(v) => up({ italic: v })} />
      </div>
      <Select label="Align" value={t.align} options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Center' }, { value: 'right', label: 'Right' }]} onChange={(v) => up({ align: v })} />
      <Slider label="Vertical" value={t.posY} min={0} max={1} step={0.005} def={0.5} format={(v) => `${Math.round(v * 100)}%`} onChange={(v, l) => up({ posY: v }, l)} />
      <Slider label="Outline" value={t.outline} min={0} max={20} step={0.5} def={0} onChange={(v, l) => up({ outline: v }, l)} />
      {t.outline > 0 && <div className="field-row"><label>Outline color</label><input type="color" value={t.outlineColor} onChange={(e) => up({ outlineColor: e.target.value })} /></div>}
      <Slider label="Shadow" value={t.shadow} min={0} max={1} step={0.01} def={0} onChange={(v, l) => up({ shadow: v }, l)} />
      <Toggle label="Background box" value={t.background} onChange={(v) => up({ background: v })} />
      {t.background && (
        <>
          <div className="field-row"><label>Box color</label><input type="color" value={t.bgColor} onChange={(e) => up({ bgColor: e.target.value })} /></div>
          <Slider label="Box opacity" value={t.bgOpacity} min={0} max={1} step={0.01} def={0.6} onChange={(v, l) => up({ bgOpacity: v }, l)} />
        </>
      )}
      <Select label="Animation" value={t.animation} options={[{ value: 'none', label: 'None' }, { value: 'fade', label: 'Fade in/out' }, { value: 'slideUp', label: 'Slide up' }, { value: 'pop', label: 'Pop' }, { value: 'typewriter', label: 'Typewriter' }]} onChange={(v) => up({ animation: v })} />
    </Section>
  );
}

/** Slider for a property that can be animated with keyframes (◆ button toggles a key at the playhead). */
function KFSlider({ clip: c, prop, label, min, max, step, def, unit, format, toUI = (v) => v, fromUI = (v) => v }: {
  clip: Clip; prop: KeyProp; label: string; min: number; max: number; step: number; def: number; unit?: string;
  format?: (v: number) => string; toUI?: (v: number) => number; fromUI?: (v: number) => number;
}) {
  const playhead = useStore((s) => s.playhead);
  const fps = useStore((s) => s.project.fps);
  const lt = snapFrame(playhead - c.start, fps);
  const inside = lt >= -1e-6 && lt <= c.duration + 1e-6;
  const kfs = c.keyframes?.[prop];
  const has = !!kfs?.length;
  const onKey = has && kfs!.some((k) => Math.abs(k.t - lt) < 1e-4);
  const raw = has ? kfValueAt(kfs!, Math.min(c.duration, Math.max(0, lt))) : baseValue(c, prop);
  const applyBase = (cl: Clip, v: number): Clip => (prop === 'volume' ? { ...cl, volume: v } : { ...cl, transform: { ...cl.transform, [prop]: v } });
  const edit = (fn: (cl: Clip) => Clip, live?: boolean) =>
    useStore.getState().liveCommit((p) => ({ ...p, clips: p.clips.map((x) => (x.id === c.id ? fn(x) : x)) }), live);
  const onChange = (u: number, live: boolean) => {
    const v = fromUI(u);
    if (has && inside) edit((cl) => setKeyframe(cl, prop, Math.max(0, lt), v), live);
    else edit((cl) => applyBase(cl, v), live);
  };
  const toggle = () => {
    if (!inside) { useStore.getState().toast('Move the playhead over this clip to add a keyframe'); return; }
    edit((cl) => (onKey ? removeKeyframe(cl, prop, lt) : setKeyframe(cl, prop, Math.max(0, lt), raw)));
  };
  return (
    <div className="kf-row">
      <Slider label={label} value={toUI(raw)} min={min} max={max} step={step} def={def} unit={unit} format={format} onChange={onChange} />
      <button className={`kf-btn ${onKey ? 'on' : has ? 'has' : ''}`} title={onKey ? 'Remove keyframe' : 'Add keyframe at playhead'} onClick={toggle}>{onKey ? '◆' : '◇'}</button>
    </div>
  );
}

function KeyframeNav({ clip: c }: { clip: Clip }) {
  const playhead = useStore((s) => s.playhead);
  const times = keyframeTimes(c);
  if (!times.length) return <div className="kf-nav">◇ = add a keyframe at the playhead to animate a value</div>;
  const prev = [...times].reverse().find((t) => t < playhead - 1e-4);
  const next = times.find((t) => t > playhead + 1e-4);
  return (
    <div className="kf-nav">
      <button className="small-btn" disabled={prev == null} onClick={() => prev != null && useStore.setState({ playhead: prev, playing: false })}>◀ key</button>
      <button className="small-btn" disabled={next == null} onClick={() => next != null && useStore.setState({ playhead: next, playing: false })}>key ▶</button>
      <span>{times.length} keyframe{times.length > 1 ? 's' : ''}</span>
      <button className="small-btn" onClick={() => useStore.getState().updateClip(c.id, { keyframes: undefined })}>Clear all</button>
    </div>
  );
}
