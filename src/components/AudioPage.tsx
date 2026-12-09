// Audio page: a mixing console with one channel strip per audio track
// (fader, pan, mute, solo, live peak meter) plus the master bus.
import React, { useEffect, useRef } from 'react';
import { useStore } from '../store';
import type { Track } from '../types';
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
        {tracks.map((t) => <Strip key={t.id} track={t} />)}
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
  return (
    <div className="strip">
      <div className="strip-name">{t.name}</div>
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
