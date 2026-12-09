// On-viewer handles for the selected clip's power window (Color page):
// drag the center to move, the side handles to resize, the knob to rotate.
// Edits the window of the color node selected in the node strip.
import React from 'react';
import { useStore } from '../store';
import { clipBox, clipEnd, nodeCount, nodeGrade, resolveClip } from '../model';
import type { PowerWindow } from '../types';

export default function WindowOverlay({ width }: { width: number; height: number }) {
  const p = useStore((s) => s.project);
  const sel = useStore((s) => s.selection);
  const t = useStore((s) => s.playhead);
  const selNode = useStore((s) => s.colorNode);
  const vt = new Set(p.tracks.filter((x) => x.kind === 'video').map((x) => x.id));
  const raw = p.clips.find((c) => sel.includes(c.id) && vt.has(c.trackId) && c.kind !== 'title' && t >= c.start && t < clipEnd(c));
  const ni = raw ? Math.min(selNode, nodeCount(raw) - 1) : 0;
  const w = raw ? nodeGrade(raw, ni).window : undefined;
  if (!raw || !w?.enabled) return null;
  const c = resolveClip(raw, t);
  const media = c.mediaId ? p.media.find((m) => m.id === c.mediaId) : undefined;
  const k = width / p.width;
  const b = clipBox(c, media, p.width, p.height);
  const bw = b.w * k, bh = b.h * k;
  // window center in viewer pixels (clip space -> viewer, ignoring clip rotation for simplicity)
  const rad = (b.rot * Math.PI) / 180;
  const lx = (w.cx - 0.5) * bw, ly = (w.cy - 0.5) * bh;
  const wx = b.cx * k + lx * Math.cos(rad) - ly * Math.sin(rad);
  const wy = b.cy * k + lx * Math.sin(rad) + ly * Math.cos(rad);
  const rw = (w.w * bw) / 2, rh = (w.h * bh) / 2;

  const set = (patch: Partial<PowerWindow>, live: boolean) => useStore.getState().updateNodeGrade(raw.id, ni, { window: { ...w, ...patch } }, live);
  const start = (e: React.PointerEvent, mode: 'move' | 'w' | 'h' | 'rot') => {
    e.stopPropagation();
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    const host = (e.currentTarget as SVGElement).ownerSVGElement!.getBoundingClientRect();
    const center = { x: host.left + wx, y: host.top + wy };
    const w0 = { ...w };
    let last: Partial<PowerWindow> = {};
    const a0 = Math.atan2(sy - center.y, sx - center.x);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      const ux = dx * Math.cos(-rad) - dy * Math.sin(-rad), uy = dx * Math.sin(-rad) + dy * Math.cos(-rad);
      if (mode === 'move') last = { cx: w0.cx + ux / bw, cy: w0.cy + uy / bh };
      else if (mode === 'w') last = { w: Math.max(0.02, Math.hypot(ev.clientX - center.x, ev.clientY - center.y) * 2 / bw) };
      else if (mode === 'h') last = { h: Math.max(0.02, Math.hypot(ev.clientX - center.x, ev.clientY - center.y) * 2 / bh) };
      else last = { angle: w0.angle + ((Math.atan2(ev.clientY - center.y, ev.clientX - center.x) - a0) * 180) / Math.PI };
      set(last, true);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); set(last, false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const shape = w.shape === 'circle'
    ? <ellipse cx={0} cy={0} rx={rw} ry={rh} className="win-shape" />
    : w.shape === 'rect'
      ? <rect x={-rw} y={-rh} width={rw * 2} height={rh * 2} className="win-shape" />
      : <line x1={-Math.max(rw, 60)} y1={0} x2={Math.max(rw, 60)} y2={0} className="win-shape" />;
  return (
    <svg className="xf-overlay" width="100%" height="100%">
      <g transform={`translate(${wx} ${wy}) rotate(${b.rot + w.angle})`}>
        {shape}
        {w.shape !== 'linear' && (
          <>
            <ellipse cx={0} cy={0} rx={rw * (1 + w.soft * 0.5)} ry={rh * (1 + w.soft * 0.5)} className="win-soft" style={{ display: w.shape === 'circle' ? undefined : 'none' }} />
            <rect x={rw - 5} y={-5} width={10} height={10} className="xf-handle" onPointerDown={(e) => start(e, 'w')} />
            <rect x={-5} y={-rh - 5} width={10} height={10} className="xf-handle" onPointerDown={(e) => start(e, 'h')} />
          </>
        )}
        <circle cx={0} cy={0} r={7} className="win-center" onPointerDown={(e) => start(e, 'move')} />
        <circle cx={0} cy={-Math.max(rh, 30) - 22} r={6} className="xf-rot" onPointerDown={(e) => start(e, 'rot')} />
      </g>
    </svg>
  );
}
