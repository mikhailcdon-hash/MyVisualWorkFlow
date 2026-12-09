// On-viewer handles for the selected clip: drag to move, corners to scale,
// the top knob to rotate. Works with keyframes (edits the key at the playhead).
import React from 'react';
import { useStore } from '../store';
import { clipBox, clipEnd, resolveClip, setPropAt } from '../model';
import type { Clip, KeyProp } from '../types';

export default function TransformOverlay({ width, height }: { width: number; height: number }) {
  const p = useStore((s) => s.project);
  const sel = useStore((s) => s.selection);
  const t = useStore((s) => s.playhead);
  const playing = useStore((s) => s.playing);
  if (playing) return null;
  const vt = new Set(p.tracks.filter((x) => x.kind === 'video').map((x) => x.id));
  const raw = p.clips.find((c) => sel.includes(c.id) && vt.has(c.trackId) && c.kind !== 'adjustment' && t >= c.start && t < clipEnd(c));
  if (!raw) return null;
  const c = resolveClip(raw, t);
  const media = c.mediaId ? p.media.find((m) => m.id === c.mediaId) : undefined;
  const k = width / p.width;
  const b = clipBox(c, media, p.width, p.height);
  const cx = b.cx * k, cy = b.cy * k, hw = (b.w * k) / 2, hh = (b.h * k) / 2;

  const edit = (fn: (cl: Clip) => Clip, live: boolean) =>
    useStore.getState().liveCommit((pr) => ({ ...pr, clips: pr.clips.map((x) => (x.id === raw.id ? fn(x) : x)) }), live);
  const setProps = (vals: Partial<Record<KeyProp, number>>, live: boolean) =>
    edit((cl) => Object.entries(vals).reduce((acc, [pk, v]) => setPropAt(acc, pk as KeyProp, t, v as number, p.fps), cl), live);

  const start = (e: React.PointerEvent, mode: 'move' | 'scale' | 'rotate') => {
    e.stopPropagation();
    e.preventDefault();
    const host = (e.currentTarget as SVGElement).ownerSVGElement!.getBoundingClientRect();
    const sx = e.clientX, sy = e.clientY;
    const t0 = { ...c.transform };
    const center = { x: host.left + cx, y: host.top + cy };
    const d0 = Math.hypot(sx - center.x, sy - center.y) || 1;
    const a0 = Math.atan2(sy - center.y, sx - center.x);
    let last: Partial<Record<KeyProp, number>> = {};
    const move = (ev: PointerEvent) => {
      if (mode === 'move') {
        let nx = t0.x + (ev.clientX - sx) / k, ny = t0.y + (ev.clientY - sy) / k;
        if (!ev.altKey) { if (Math.abs(nx) < 12) nx = 0; if (Math.abs(ny) < 12) ny = 0; } // snap to center
        last = { x: Math.round(nx), y: Math.round(ny) };
      } else if (mode === 'scale') {
        const d = Math.hypot(ev.clientX - center.x, ev.clientY - center.y);
        last = { scale: Math.max(0.02, Math.round(t0.scale * (d / d0) * 1000) / 1000) };
      } else {
        let a = t0.rotation + ((Math.atan2(ev.clientY - center.y, ev.clientX - center.x) - a0) * 180) / Math.PI;
        if (ev.shiftKey) a = Math.round(a / 15) * 15;
        last = { rotation: Math.round(a * 10) / 10 };
      }
      setProps(last, true);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); setProps(last, false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  return (
    <svg className="xf-overlay" width={width} height={height}>
      <g transform={`translate(${cx} ${cy}) rotate(${b.rot})`}>
        <rect x={-hw} y={-hh} width={hw * 2} height={hh * 2} className="xf-box" onPointerDown={(e) => start(e, 'move')} />
        <line x1={0} y1={-hh} x2={0} y2={-hh - 22} className="xf-line" />
        <circle cx={0} cy={-hh - 26} r={6} className="xf-rot" onPointerDown={(e) => start(e, 'rotate')} />
        <line x1={-6} y1={0} x2={6} y2={0} className="xf-line" />
        <line x1={0} y1={-6} x2={0} y2={6} className="xf-line" />
        {corners.map(([x, y], i) => <rect key={i} x={x - 5} y={y - 5} width={10} height={10} className="xf-handle" onPointerDown={(e) => start(e, 'scale')} />)}
      </g>
    </svg>
  );
}
