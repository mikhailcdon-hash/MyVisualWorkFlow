// Resolve-style hue curves: Hue vs Hue, Hue vs Sat, Hue vs Lum (periodic in hue)
// and Lum vs Sat. The flat line in the middle is neutral. Click to add a point on
// the curve, drag to shape (Shift = vertical only), double-click or Alt-click a
// point to remove it. Hue curves wrap around: the left and right edges are the
// same hue (red), so points near one edge also shape the other.
import React, { useEffect, useRef, useState } from 'react';
import type { CurvePoint, HueCurves } from '../types';
import { curveFn, identityHueCurves, neutralHuePoints, neutralLumSatPoints, periodicCurveFn, type HueCurveKey } from '../engine/curves';

export type HueMode = HueCurveKey;
const W = 256, H = 160;
const STRIP = 10; // input/output color strips at the bottom

export const HUE_MODE_LABEL: Record<HueMode, string> = { hueHue: 'Hue vs Hue', hueSat: 'Hue vs Sat', hueLum: 'Hue vs Lum', lumSat: 'Lum vs Sat' };

const fmt = (mode: HueMode, x: number, y: number) => {
  const inp = mode === 'lumSat' ? `Lum ${Math.round(x * 100)}%` : `Hue ${Math.round(x * 360)}°`;
  const d = y - 0.5;
  const out = mode === 'hueHue' ? `${d >= 0 ? '+' : ''}${Math.round(d * 360)}°`
    : mode === 'hueLum' ? `${d >= 0 ? '+' : ''}${(d * 2).toFixed(2)} stop`
    : `Sat ×${(y * 2).toFixed(2)}`;
  return `${inp} → ${out}`;
};

export default function HueCurvesEditor({ mode, value, onChange }: { mode: HueMode; value?: HueCurves; onChange: (h: HueCurves, live: boolean) => void }) {
  const curves: HueCurves = value ?? identityHueCurves();
  const periodic = mode !== 'lumSat';
  const pts: CurvePoint[] = curves[mode] ?? (periodic ? neutralHuePoints() : neutralLumSatPoints());
  const ref = useRef<HTMLCanvasElement>(null);
  const [readout, setReadout] = useState('');

  useEffect(() => {
    const ctx = ref.current!.getContext('2d')!;
    const f = periodic ? periodicCurveFn(pts) : curveFn(pts);
    const plotH = H - STRIP * 2;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#0d0e11';
    ctx.fillRect(0, 0, W, H);
    // faint background gradient along x: rainbow (hue) or black→white (luma)
    for (let x = 0; x < W; x++) {
      const t = x / W;
      ctx.fillStyle = periodic ? `hsla(${t * 360},90%,50%,0.16)` : `hsla(0,0%,${t * 100}%,0.14)`;
      ctx.fillRect(x, 0, 1, plotH);
      // output strip (what the curve does) above the input strip
      const y = Math.min(1, Math.max(0, f(t)));
      let out: string;
      if (mode === 'hueHue') out = `hsl(${(t + y - 0.5) * 360},90%,50%)`;
      else if (mode === 'hueSat') out = `hsl(${t * 360},${Math.min(100, 45 * y * 2)}%,50%)`;
      else if (mode === 'hueLum') out = `hsl(${t * 360},90%,${Math.min(95, Math.max(5, 50 * Math.pow(2, (y - 0.5) * 2)))}%)`;
      else out = `hsl(210,${Math.min(100, 45 * y * 2)}%,${10 + t * 80}%)`;
      ctx.fillStyle = out;
      ctx.fillRect(x, plotH, 1, STRIP);
      ctx.fillStyle = periodic ? `hsl(${t * 360},90%,50%)` : `hsl(210,45%,${10 + t * 80}%)`;
      ctx.fillRect(x, plotH + STRIP, 1, STRIP);
    }
    // grid + neutral line
    ctx.strokeStyle = 'rgba(255,255,255,0.07)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) { const gx = Math.round((i * W) / 6) + 0.5; ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, plotH); ctx.stroke(); }
    for (const fy of [0.25, 0.75]) { ctx.beginPath(); ctx.moveTo(0, fy * plotH); ctx.lineTo(W, fy * plotH); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(0, plotH / 2 + 0.5); ctx.lineTo(W, plotH / 2 + 0.5); ctx.stroke();
    ctx.setLineDash([]);
    // curve
    ctx.strokeStyle = '#e6e6e6';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= W; x++) {
      const y = Math.min(1, Math.max(0, f(x / W)));
      if (x === 0) ctx.moveTo(x, (1 - y) * plotH); else ctx.lineTo(x, (1 - y) * plotH);
    }
    ctx.stroke();
    // points (hue curves also show wrapped "ghost" copies at the opposite edge)
    ctx.lineWidth = 1;
    for (const [x, y] of pts) {
      const copies = periodic ? [x - 1, x, x + 1] : [x];
      for (const cx of copies) {
        if (cx < -0.05 || cx > 1.05) continue;
        const ghost = cx !== x;
        ctx.globalAlpha = ghost ? 0.4 : 1;
        ctx.fillStyle = periodic ? `hsl(${x * 360},90%,60%)` : '#e6e6e6';
        ctx.strokeStyle = '#000';
        ctx.beginPath(); ctx.arc(cx * W, (1 - y) * plotH, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }, [pts, mode, periodic]);

  const plotFrac = (H - STRIP * 2) / H;
  const toXY = (e: { clientX: number; clientY: number }): CurvePoint => {
    const r = ref.current!.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = 1 - (e.clientY - r.top) / (r.height * plotFrac);
    return [Math.min(periodic ? 0.999 : 1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
  };
  /** Index of the point under the cursor (in screen pixels; hue wraps). */
  const hit = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    const mx = (e.clientX - r.left) / r.width, my = 1 - (e.clientY - r.top) / (r.height * plotFrac);
    let best = -1, bestD = 8;
    pts.forEach(([x, y], i) => {
      let dx = Math.abs(x - mx);
      if (periodic) dx = Math.min(dx, 1 - dx);
      const d = Math.hypot(dx * r.width, (y - my) * r.height * plotFrac);
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  };
  const deletable = (i: number) => periodic || (i > 0 && i < pts.length - 1);
  const emit = (next: CurvePoint[], live: boolean) => onChange({ ...curves, [mode]: next }, live);

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    let idx = hit(e);
    if (e.altKey) { // Alt-click removes
      if (idx >= 0 && deletable(idx)) emit(pts.filter((_, i) => i !== idx), false);
      return;
    }
    let list = [...pts].sort((a, b) => a[0] - b[0]);
    let cur: CurvePoint;
    let changed = false;
    if (idx < 0) {
      // new point sits on the current curve, so a plain click does not change the image
      const p = toXY(e);
      const f = periodic ? periodicCurveFn(pts) : curveFn(pts);
      cur = [p[0], Math.min(1, Math.max(0, f(p[0])))];
      list.push(cur);
      list.sort((a, b) => a[0] - b[0]);
      changed = true;
      emit(list, true);
    } else cur = pts[idx];
    idx = list.indexOf(cur);
    const fixedX = !periodic && (idx === 0 || idx === list.length - 1); // Lum vs Sat endpoints stay at 0 / 1
    const startX = cur[0];
    setReadout(fmt(mode, cur[0], cur[1]));
    const move = (ev: PointerEvent) => {
      const q = toXY(ev);
      let nx = fixedX || ev.shiftKey ? startX : q[0];
      if (!periodic && !fixedX) {
        const i = list.indexOf(cur);
        nx = Math.min(list[i + 1][0] - 0.01, Math.max(list[i - 1][0] + 0.01, nx));
      }
      // keep x unique so the spline stays well defined
      if (list.some((p) => p !== cur && Math.abs(p[0] - nx) < 0.002)) nx = Math.min(periodic ? 0.999 : 1, nx + 0.004);
      const next: CurvePoint = [nx, q[1]];
      list = list.map((p) => (p === cur ? next : p)).sort((a, b) => a[0] - b[0]);
      cur = next;
      changed = true;
      setReadout(fmt(mode, nx, q[1]));
      emit(list, true);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (changed) emit(list, false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const onDbl = (e: React.MouseEvent) => {
    const idx = hit(e);
    if (idx >= 0 && deletable(idx)) emit(pts.filter((_, i) => i !== idx), false);
  };
  const onHover = (e: React.PointerEvent) => {
    if (e.buttons) return;
    const i = hit(e);
    if (i >= 0) setReadout(fmt(mode, pts[i][0], pts[i][1]));
    else {
      const [x] = toXY(e);
      const f = periodic ? periodicCurveFn(pts) : curveFn(pts);
      setReadout(fmt(mode, x, f(x)));
    }
  };

  return (
    <div className="hue-curves">
      <canvas ref={ref} width={W} height={H} onPointerDown={onDown} onPointerMove={onHover} onPointerLeave={() => setReadout('')} onDoubleClick={onDbl}
        title="Click to add a point, drag to shape (Shift: vertical only), double-click or Alt-click a point to remove it. The middle line is neutral." />
      <div className="hue-curves-side">
        <div className="hue-curves-readout dim small">{readout || HUE_MODE_LABEL[mode]}</div>
        <button className="small-btn" onClick={() => emit(periodic ? neutralHuePoints() : neutralLumSatPoints(), false)}>Reset {HUE_MODE_LABEL[mode]}</button>
        <button className="small-btn" onClick={() => onChange(identityHueCurves(), false)}>Reset all hue curves</button>
      </div>
    </div>
  );
}
