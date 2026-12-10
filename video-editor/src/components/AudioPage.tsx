// Audio page: a mixing console with one channel strip per audio track
// (channel-strip fx, fader, pan, mute, solo, live peak meter) plus the master bus.
import React, { useEffect, useRef } from 'react';
import { useStore } from '../store';
import type { Track, TrackDuck, TrackFx } from '../types';
import { fromDb, toDb } from '../model';
import { getEngine } from '../engine/preview';
import type { LoudnessMeter } from '../engine/loudness';
import Viewer from './Viewer';
import Timeline from './Timeline';

export default function AudioPage() {
  return (
    <div className="page audio-page">
      <div className="audio-top">
        <Mixer />
        <Viewer />
      </div>
      <div className="audio-timeline"><Timeline /></div>
    </div>
  );
}

function Mixer() {
  const allTracks = useStore((s) => s.project.tracks);
  const tracks = allTracks.filter((t) => t.kind === 'audio');
  const master = useStore((s) => s.project.masterVolume);
  return (
    <div className="mixer">
      <div className="mixer-title">Mixer</div>
      <div className="mixer-strips">
        <div className="mixer-tracks">
          {tracks.map((t) => <Strip key={t.id} track={t} />)}
        </div>
        <div className="strip master">
          <div className="strip-name">Master</div>
          <Fader value={master} onChange={(v, l) => useStore.getState().updateProjectSettings({ masterVolume: v }, l)} meterKey="master" />
        </div>
        <LoudnessPanel />
      </div>
    </div>
  );
}

function Strip({ track: t }: { track: Track }) {
  const up = (patch: Partial<Track>, live?: boolean) => useStore.getState().updateTrack(t.id, patch, live);
  const active = fxActive(t.fx);
  return (
    <div className="strip" data-track={t.id}>
      <div className="strip-name">
        <span className="strip-title" title={t.name}>{t.name}</span>
        <span className={`fx-badge${active ? ' on' : ''}`} title={active ? 'Track effects active (double-click to bypass all)' : 'No track effects'}
          onDoubleClick={() => active && up({ fx: undefined })}>FX</span>
      </div>
      <StripFx track={t} />
      <StripDuck track={t} />
      <div className="pan-knob" title="Pan (drag, double-click to center)"
        onDoubleClick={() => up({ pan: 0 })}
        onPointerDown={(e) => {
          const sx = e.clientX, sv = t.pan;
          let last = sv;
          const move = (ev: PointerEvent) => { last = Math.max(-1, Math.min(1, sv + (ev.clientX - sx) / 80)); up({ pan: last }, true); };
          const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); up({ pan: last }, false); };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', end);
        }}>
        <div className="pan-indicator" style={{ transform: `rotate(${t.pan * 135}deg)` }} />
        <span>{Math.abs(t.pan) < 0.01 ? 'C' : t.pan < 0 ? `L${Math.round(-t.pan * 100)}` : `R${Math.round(t.pan * 100)}`}</span>
      </div>
      <div className="strip-btns">
        <button className={t.muted ? 'on-red' : ''} onClick={() => up({ muted: !t.muted })}>M</button>
        <button className={t.solo ? 'on-yellow' : ''} onClick={() => up({ solo: !t.solo })}>S</button>
      </div>
      <Fader value={t.volume} onChange={(v, l) => up({ volume: v }, l)} meterKey={t.id} />
    </div>
  );
}

const FX_NEUTRAL: TrackFx = { eqLow: 0, eqMid: 0, eqHigh: 0, comp: 0, hpf: false };

/** True when a track's channel-strip effects change the sound. */
function fxActive(fx?: TrackFx) {
  return !!fx && (!!fx.hpf || Math.abs(fx.eqLow) > 0.05 || Math.abs(fx.eqMid) > 0.05 || Math.abs(fx.eqHigh) > 0.05 || fx.comp > 0);
}

/** Channel-strip effects: 3-band EQ, compressor amount and 80 Hz high-pass. */
function StripFx({ track: t }: { track: Track }) {
  const fx = { ...FX_NEUTRAL, ...t.fx };
  const set = (patch: Partial<TrackFx>, live?: boolean) => {
    const next = { ...fx, ...patch };
    // store nothing when every effect is neutral (keeps old projects / exports identical)
    useStore.getState().updateTrack(t.id, { fx: fxActive(next) ? next : undefined }, live);
  };
  const db = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`;
  return (
    <div className="strip-fx">
      <div className="fx-row">
        <MiniKnob label="Lo" value={fx.eqLow} min={-12} max={12} fmt={db} title="Low shelf 120 Hz" onChange={(v, l) => set({ eqLow: v }, l)} />
        <MiniKnob label="Mid" value={fx.eqMid} min={-12} max={12} fmt={db} title="Mid peak 1 kHz" onChange={(v, l) => set({ eqMid: v }, l)} />
        <MiniKnob label="Hi" value={fx.eqHigh} min={-12} max={12} fmt={db} title="High shelf 6 kHz" onChange={(v, l) => set({ eqHigh: v }, l)} />
      </div>
      <div className="fx-row">
        <button className={`fx-hpf${fx.hpf ? ' on' : ''}`} title="High-pass filter at 80 Hz (removes rumble)" onClick={() => set({ hpf: !fx.hpf })}>HPF</button>
        <MiniKnob label="Comp" value={fx.comp} min={0} max={1} fmt={(v) => `${Math.round(v * 100)}%`} title="Compressor amount" onChange={(v, l) => set({ comp: v }, l)} />
      </div>
    </div>
  );
}

/** Default auto-duck depth (dB) when Duck is switched on. */
const DUCK_DEFAULT_DB = 12;

/**
 * Auto-duck: while any other, non-ducked audio track has sound, this track is
 * lowered by `amount` dB (music under dialogue). Export: FFmpeg sidechaincompress;
 * preview: an envelope follower in the Web Audio graph.
 */
function StripDuck({ track: t }: { track: Track }) {
  const duck = t.duck;
  const set = (d: TrackDuck | undefined, live?: boolean) => useStore.getState().updateTrack(t.id, { duck: d }, live);
  return (
    <div className="strip-fx strip-duck" data-duck={duck ? 'on' : 'off'}>
      <div className="fx-row">
        <button className={`fx-hpf${duck ? ' on' : ''}`} title="Auto-duck: lower this track while the other (non-ducked) audio tracks have sound, e.g. music under dialogue"
          onClick={() => set(duck ? undefined : { amount: DUCK_DEFAULT_DB })}>Duck</button>
        {duck ? (
          <MiniKnob label="Amt" value={duck.amount} min={1} max={30} reset={DUCK_DEFAULT_DB} showValue fmt={(v) => `-${v.toFixed(1)} dB`} title="Duck amount (how far the track is lowered)"
            onChange={(v, l) => set({ ...duck, amount: Math.round(v * 2) / 2 }, l)} />
        ) : <div className="mini-knob" style={{ opacity: 0.3, cursor: 'default' }} title="Switch Duck on to set the amount"><div className="mk-dial" /><span>Amt</span></div>}
      </div>
    </div>
  );
}

/** Small rotary knob: drag up/down (Alt = fine), double-click resets to the neutral value (`reset`, default 0 clamped to the range). */
function MiniKnob({ label, value, min, max, fmt, title, onChange, reset, showValue }: { label: string; value: number; min: number; max: number; fmt: (v: number) => string; title: string; onChange: (v: number, live: boolean) => void; reset?: number; showValue?: boolean }) {
  const zero = Math.max(min, Math.min(max, reset ?? 0));
  const frac = (value - min) / (max - min);
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sy = e.clientY, sv = value;
    let last = sv, moved = false;
    const move = (ev: PointerEvent) => {
      moved = true;
      const k = ev.altKey ? 0.2 : 1;
      const raw = Math.max(min, Math.min(max, sv - ((ev.clientY - sy) / 120) * (max - min) * k));
      last = Math.round(raw * 100) / 100;
      onChange(last, true);
    };
    const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); if (moved) onChange(last, false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
  };
  const changed = Math.abs(value - zero) > 0.005;
  return (
    <div className={`mini-knob${changed ? ' changed' : ''}`} title={`${title}: ${fmt(value)} · drag · Alt = fine · double-click = reset`}
      data-fx={label.toLowerCase()} onPointerDown={onDown} onDoubleClick={() => onChange(zero, false)}>
      <div className="mk-dial"><div className="mk-ind" style={{ transform: `rotate(${(frac - 0.5) * 270}deg)` }} /></div>
      <span>{changed || showValue ? fmt(value).replace(' dB', '') : label}</span>
    </div>
  );
}

const DB_MIN = -60, DB_MAX = 12;
const dbToPos = (db: number) => (Math.max(DB_MIN, Math.min(DB_MAX, db)) - DB_MIN) / (DB_MAX - DB_MIN);

function Fader({ value, onChange, meterKey }: { value: number; onChange: (v: number, live: boolean) => void; meterKey: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const db = toDb(value);
  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const r = ref.current!.getBoundingClientRect();
    const sy = e.clientY, sv = Number.isFinite(db) ? db : DB_MIN;
    let last = value;
    const move = (ev: PointerEvent) => {
      const k = ev.altKey ? 0.2 : 1;
      const ndb = Math.max(DB_MIN, Math.min(DB_MAX, sv - ((ev.clientY - sy) / r.height) * (DB_MAX - DB_MIN) * k));
      last = ndb <= DB_MIN + 0.01 ? 0 : fromDb(ndb);
      onChange(last, true);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); onChange(last, false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="fader-wrap">
      <div className="fader" ref={ref} onDoubleClick={() => onChange(1, false)} title="Drag · Alt = fine · Double-click = 0 dB">
        <div className="fader-scale">
          {[12, 6, 0, -6, -12, -24, -40, -60].map((d) => <span key={d} style={{ bottom: `${dbToPos(d) * 100}%` }}>{d}</span>)}
        </div>
        <div className="fader-slot" />
        <div className="fader-cap" style={{ bottom: `calc(${dbToPos(Number.isFinite(db) ? db : DB_MIN) * 100}% - 9px)` }} onPointerDown={onDown} />
      </div>
      <Meter k={meterKey} />
      <div className="fader-db">{Number.isFinite(db) && db > DB_MIN ? `${db.toFixed(1)} dB` : '-∞'}</div>
    </div>
  );
}

function Meter({ k }: { k: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    const peaks = [0, 0];
    const hold = [0, 0];
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const e = getEngine();
      const cv = ref.current;
      if (!cv) return;
      const ctx = cv.getContext('2d')!;
      const lv = e ? e.levels() : { master: [0, 0] as [number, number], tracks: {} as Record<string, number> };
      const vals = k === 'master' ? lv.master : [lv.tracks[k] || 0, lv.tracks[k] || 0];
      const W = cv.width, H = cv.height;
      ctx.fillStyle = '#0d0e11';
      ctx.fillRect(0, 0, W, H);
      for (let ch = 0; ch < 2; ch++) {
        const v = vals[ch];
        peaks[ch] = Math.max(v, peaks[ch] * 0.92);
        hold[ch] = Math.max(peaks[ch], hold[ch] - 0.004);
        const pos = dbToPos(toDb(peaks[ch]));
        const x = ch * (W / 2) + 1, w = W / 2 - 2;
        const grad = ctx.createLinearGradient(0, H, 0, 0);
        grad.addColorStop(0, '#2fbf5f');
        grad.addColorStop(dbToPos(-12), '#2fbf5f');
        grad.addColorStop(dbToPos(-6), '#d8c33a');
        grad.addColorStop(dbToPos(0), '#e0483f');
        grad.addColorStop(1, '#e0483f');
        ctx.fillStyle = grad;
        ctx.fillRect(x, H - pos * H, w, pos * H);
        const hp = dbToPos(toDb(hold[ch]));
        ctx.fillStyle = toDb(hold[ch]) > 0 ? '#ff5544' : '#ddd';
        ctx.fillRect(x, H - hp * H, w, 2);
      }
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [k]);
  return <canvas ref={ref} className="meter" width={14} height={240} />;
}

const TARGETS = [{ v: -14, label: 'YouTube / Spotify' }, { v: -16, label: 'Apple / podcasts' }, { v: -23, label: 'EBU R128 broadcast' }];

/** Live loudness (LUFS) readout: momentary, short-term and integrated, like a broadcast loudness meter. */
function LoudnessPanel() {
  const [r, setR] = React.useState<ReturnType<LoudnessMeter['read']> | null>(null);
  const [target, setTarget] = React.useState(-14);
  useEffect(() => {
    const id = setInterval(() => { const m = getEngine()?.loudness; setR(m ? m.read() : null); }, 200);
    return () => clearInterval(id);
  }, []);
  const f = (x?: number) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(1));
  const I = r?.integrated ?? -Infinity;
  const diff = Number.isFinite(I) ? I - target : null;
  const pos = (x: number) => Math.max(0, Math.min(1, (x + 40) / 40)); // -40..0 LUFS bar
  return (
    <div className="loudness">
      <div className="strip-name">Loudness</div>
      <div className="lu-bar">
        <div className="lu-fill" style={{ height: `${pos(Number.isFinite(r?.shortTerm ?? -Infinity) ? r!.shortTerm : -60) * 100}%` }} />
        <div className="lu-target" style={{ bottom: `${pos(target) * 100}%` }} title={`Target ${target} LUFS`} />
        <div className="lu-mom" style={{ bottom: `${pos(Number.isFinite(r?.momentary ?? -Infinity) ? r!.momentary : -60) * 100}%` }} />
      </div>
      <div className="lu-read">
        <div><span>M</span><b>{f(r?.momentary)}</b></div>
        <div><span>S</span><b>{f(r?.shortTerm)}</b></div>
        <div><span>I</span><b className={diff == null ? '' : Math.abs(diff) <= 1 ? 'ok' : 'warn'}>{f(I)}</b></div>
        <div className="dim">LUFS</div>
      </div>
      <select value={target} onChange={(e) => setTarget(+e.target.value)} title="Loudness target to compare against">
        {TARGETS.map((t) => <option key={t.v} value={t.v}>{t.v} {t.label}</option>)}
      </select>
      <div className="dim small lu-hint">
        {diff == null ? 'Play the timeline to measure' : Math.abs(diff) <= 1 ? 'On target' : diff > 0 ? `${diff.toFixed(1)} LU too loud` : `${(-diff).toFixed(1)} LU too quiet`}
      </div>
      <button className="small-btn" onClick={() => getEngine()?.loudness?.reset()} title="Clear the integrated measurement">Reset</button>
    </div>
  );
}
