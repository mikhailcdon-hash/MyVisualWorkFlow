// Custom curves editor (master/Y plus R, G, B). Click to add a point, drag to
// move it, double-click a point to delete it. A mode switch on top swaps in the
// Resolve-style hue curves (Hue vs Hue / Sat / Lum, Lum vs Sat).
import React, { useEffect, useRef, useState } from 'react';
import type { CurvePoint, Curves, HueCurves } from '../types';
import { curveFn, identityCurves, isNeutralHueCurves } from '../engine/curves';
import HueCurvesEditor, { HUE_MODE_LABEL, type HueMode } from './HueCurvesEditor';

type Ch = keyof Curves;
const COLORS: Record<Ch, string> = { y: '#e6e6e6', r: '#ff5c5c', g: '#5cff7a', b: '#5c9dff' };
const SIZE = 200;

type Mode = 'custom' | HueMode;
const MODES: Mode[] = ['custom', 'hueHue', 'hueSat', 'hueLum', 'lumSat'];

export default function CurvesEditor({ value, onChange, hue, onHueChange }: {
  value?: Curves; onChange: (c: Curves, live: boolean) => void;
  hue?: HueCurves; onHueChange?: (h: HueCurves, live: boolean) => void;
}) {
  const [mode, setMode] = useState<Mode>('custom');
  const flat = (k: HueMode) => isNeutralHueCurves(hue && { hueHue: [], hueSat: [], hueLum: [], [k]: hue[k] });
  return (
    <div className="curves-wrap">
      {onHueChange && (
        <div className="curves-modes">
          {MODES.map((m) => (
            <button key={m} className={`small-btn${mode === m ? ' active' : ''}`} onClick={() => setMode(m)}
              title={m === 'custom' ? 'Custom Y/R/G/B curves' : `${HUE_MODE_LABEL[m]} curve`}>
              {m === 'custom' ? 'Custom' : HUE_MODE_LABEL[m]}{m !== 'custom' && !flat(m) ? ' •' : ''}
            </button>
          ))}
        </div>
      )}
      {mode === 'custom' || !onHueChange
        ? <CustomCurves value={value} onChange={onChange} />
        : <HueCurvesEditor mode={mode} value={hue} onChange={onHueChange} />}
    </div>
  );
}

function CustomCurves({ value, onChange }: { value?: Curves; onChange: (c: Curves, live: boolean) => void }) {
  const curves = value ?? identityCurves();
  const [ch, setCh] = useState<Ch>('y');
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const ctx = ref.current!.getContext('2d')!;
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.fillStyle = '#0d0e11';
    ctx.fillRect(0, 0, SIZE, SIZE);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    for (let i = 1; i < 4; i++) {
      ctx.beginPath(); ctx.moveTo((i * SIZE) / 4, 0); ctx.lineTo((i * SIZE) / 4, SIZE); ctx.moveTo(0, (i * SIZE) / 4); ctx.lineTo(SIZE, (i * SIZE) / 4); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    ctx.beginPath(); ctx.moveTo(0, SIZE); ctx.lineTo(SIZE, 0); ctx.stroke();
    // other channels faint, active one bright
    for (const k of (['y', 'r', 'g', 'b'] as Ch[]).sort((a) => (a === ch ? 1 : -1))) {
      const f = curveFn(curves[k]);
      ctx.strokeStyle = COLORS[k];
      ctx.globalAlpha = k === ch ? 1 : 0.25;
      ctx.lineWidth = k === ch ? 2 : 1;
      ctx.beginPath();
      for (let x = 0; x <= SIZE; x++) {
        const y = Math.min(1, Math.max(0, f(x / SIZE)));
        if (x === 0) ctx.moveTo(x, SIZE - y * SIZE); else ctx.lineTo(x, SIZE - y * SIZE);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    for (const [x, y] of curves[ch]) {
      ctx.fillStyle = COLORS[ch];
      ctx.strokeStyle = '#000';
      ctx.beginPath(); ctx.arc(x * SIZE, SIZE - y * SIZE, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  }, [curves, ch]);

  const toXY = (e: { clientX: number; clientY: number }): CurvePoint => {
    const r = ref.current!.getBoundingClientRect();
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height))];
  };
  const hit = (p: CurvePoint) => curves[ch].findIndex(([x, y]) => Math.hypot(x - p[0], y - p[1]) < 0.045);

  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const p = toXY(e);
    let pts = [...curves[ch]];
    let idx = hit(p);
    if (idx < 0) { pts.push(p); pts.sort((a, b) => a[0] - b[0]); idx = pts.indexOf(p); }
    const isEnd = idx === 0 || idx === pts.length - 1;
    let last: Curves = { ...curves, [ch]: pts };
    onChange(last, true);
    const move = (ev: PointerEvent) => {
      const q = toXY(ev);
      const lo = idx > 0 ? pts[idx - 1][0] + 0.01 : 0, hi = idx < pts.length - 1 ? pts[idx + 1][0] - 0.01 : 1;
      const nx = isEnd && (idx === 0 || idx === pts.length - 1) ? (idx === 0 ? Math.min(q[0], hi) : Math.max(q[0], lo)) : Math.min(hi, Math.max(lo, q[0]));
      pts = pts.map((pt, i) => (i === idx ? [nx, q[1]] as CurvePoint : pt));
      last = { ...curves, [ch]: pts };
      onChange(last, true);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); onChange(last, false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const onDbl = (e: React.MouseEvent) => {
    const idx = hit(toXY(e));
    const pts = curves[ch];
    if (idx > 0 && idx < pts.length - 1) onChange({ ...curves, [ch]: pts.filter((_, i) => i !== idx) }, false);
  };

  return (
    <div className="curves">
      <canvas ref={ref} width={SIZE} height={SIZE} onPointerDown={onDown} onDoubleClick={onDbl} title="Click to add a point, drag to shape, double-click a point to remove it" />
      <div className="curves-side">
        {(['y', 'r', 'g', 'b'] as Ch[]).map((k) => (
          <button key={k} className={ch === k ? 'active' : ''} style={{ color: COLORS[k] }} onClick={() => setCh(k)}>{k === 'y' ? 'Y' : k.toUpperCase()}</button>
        ))}
        <button className="small-btn" onClick={() => onChange({ ...curves, [ch]: [[0, 0], [1, 1]] }, false)}>Reset {ch === 'y' ? 'Y' : ch.toUpperCase()}</button>
        <button className="small-btn" onClick={() => onChange({ ...curves, y: [[0, 0], [0.25, 0.2], [0.75, 0.8], [1, 1]] }, false)}>S-curve</button>
        <button className="small-btn" onClick={() => onChange(identityCurves(), false)}>Reset all</button>
      </div>
    </div>
  );
}
