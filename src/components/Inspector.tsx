// Inspector: properties of the selected clip (transform, composite, speed,
// audio, title text, transition) or the project settings when nothing is selected.
import React from 'react';
import { useStore } from '../store';
import type { Clip, TitleData, Transform, TransitionType } from '../types';
import { formatTC, fromDb, toDb } from '../model';
import { Section, Select, Slider, Toggle } from './ui';
import { changeSpeed } from './Timeline';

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
  const res = `${p.width}x${p.height}`;
  const presets = ['1280x720', '1920x1080', '2560x1440', '3840x2160', '1080x1920', '1080x1350', '1080x1080', '4096x2160'];
  return (
    <>
      <Section title="Project">
        <div className="field-row">
          <label>Name</label>
          <input value={p.name} onChange={(e) => up({ name: e.target.value }, true)} onBlur={(e) => up({ name: e.target.value }, false)} onKeyDown={(e) => e.stopPropagation()} />
        </div>
        <Select label="Resolution" value={presets.includes(res) ? res : 'custom'}
          options={[...presets.map((r) => ({ value: r, label: labelRes(r) })), ...(presets.includes(res) ? [] : [{ value: 'custom', label: res }])]}
          onChange={(v) => { if (v !== 'custom') { const [w, h] = v.split('x').map(Number); up({ width: w, height: h }); } }} />
        <Select label="Frame rate" value={p.fps} options={[23.976, 24, 25, 29.97, 30, 50, 59.94, 60].map((f) => ({ value: f, label: `${f} fps` }))} onChange={(v) => up({ fps: v })} />
        <Slider label="Master vol" value={toDb(p.masterVolume)} min={-40} max={12} step={0.1} def={0} unit=" dB" format={(v) => (v <= -40 ? '-∞' : `${v.toFixed(1)} dB`)} onChange={(v, live) => up({ masterVolume: v <= -40 ? 0 : fromDb(v) }, live)} />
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
        <input className="clip-title-input" value={c.name} onChange={(e) => upd({ name: e.target.value }, true)} onBlur={(e) => upd({ name: e.target.value }, false)} onKeyDown={(e) => e.stopPropagation()} />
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
          <Slider label="Zoom" value={c.transform.scale} min={0.05} max={5} step={0.01} def={1} format={(v) => `${(v * 100).toFixed(0)}%`} onChange={(v, l) => tf({ scale: v }, l)} />
          <Slider label="Position X" value={c.transform.x} min={-p.width} max={p.width} step={1} def={0} onChange={(v, l) => tf({ x: v }, l)} />
          <Slider label="Position Y" value={c.transform.y} min={-p.height} max={p.height} step={1} def={0} onChange={(v, l) => tf({ y: v }, l)} />
          <Slider label="Rotation" value={c.transform.rotation} min={-180} max={180} step={0.1} def={0} unit="°" onChange={(v, l) => tf({ rotation: v }, l)} />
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
          <Slider label="Opacity" value={c.transform.opacity} min={0} max={1} step={0.01} def={1} format={(v) => `${Math.round(v * 100)}%`} onChange={(v, l) => tf({ opacity: v }, l)} />
          <Select label="Blend" value={c.blend} options={[{ value: 'normal', label: 'Normal' }, { value: 'add', label: 'Add' }, { value: 'screen', label: 'Screen' }, { value: 'multiply', label: 'Multiply' }]} onChange={(v) => upd({ blend: v })} />
          <Slider label="Fade in" value={c.fadeIn} min={0} max={Math.min(10, c.duration / 2)} step={1 / p.fps} def={0} unit="s" onChange={(v, l) => upd({ fadeIn: v }, l)} />
          <Slider label="Fade out" value={c.fadeOut} min={0} max={Math.min(10, c.duration / 2)} step={1 / p.fps} def={0} unit="s" onChange={(v, l) => upd({ fadeOut: v }, l)} />
        </Section>
      )}
      {isVisual && <TransitionEditor clip={c} />}
      {c.kind === 'media' && media?.kind !== 'image' && (
        <Section title="Speed">
          <Slider label="Speed" value={c.speed * 100} min={10} max={1000} step={1} def={100} unit="%" onChange={(v, l) => { if (!l) changeSpeed([c.id], v / 100); }} />
          <div className="btn-row">
            {[25, 50, 100, 200, 400].map((v) => <button key={v} className="small-btn" onClick={() => changeSpeed([c.id], v / 100)}>{v}%</button>)}
          </div>
          <div className="dim small">Speed changes keep the same footage, so the clip gets longer or shorter. Audio pitch is preserved.</div>
        </Section>
      )}
      {audioClip && <AudioSection clip={audioClip} />}
    </>
  );
}

function AudioSection({ clip: c }: { clip: Clip }) {
  const upd = (patch: Partial<Clip>, live?: boolean) => useStore.getState().updateClip(c.id, patch, live);
  return (
    <Section title="Audio">
      <Slider label="Volume" value={toDb(c.volume)} min={-40} max={18} step={0.1} def={0} format={(v) => (v <= -40 ? '-∞' : `${v.toFixed(1)} dB`)} onChange={(v, l) => upd({ volume: v <= -40 ? 0 : fromDb(v) }, l)} />
      <Slider label="Pan" value={c.pan} min={-1} max={1} step={0.01} def={0} format={(v) => (Math.abs(v) < 0.01 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`)} onChange={(v, l) => upd({ pan: v }, l)} />
      <Slider label="Fade in" value={c.fadeIn} min={0} max={Math.min(10, c.duration / 2)} step={0.01} def={0} unit="s" onChange={(v, l) => upd({ fadeIn: v }, l)} />
      <Slider label="Fade out" value={c.fadeOut} min={0} max={Math.min(10, c.duration / 2)} step={0.01} def={0} unit="s" onChange={(v, l) => upd({ fadeOut: v }, l)} />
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
      <textarea className="title-text" value={t.text} rows={3} onChange={(e) => up({ text: e.target.value }, true)} onBlur={(e) => up({ text: e.target.value }, false)} onKeyDown={(e) => e.stopPropagation()} />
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
