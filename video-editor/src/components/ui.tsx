// Small reusable UI pieces: draggable number sliders, sections, icons.
import React, { useEffect, useRef, useState } from 'react';

/**
 * Text input that edits a local draft and commits once (blur or Enter; for
 * multiline Cmd/Ctrl+Enter) — one undo step per edit, no live project commits
 * per keystroke. Escape reverts. A pending draft is committed on unmount.
 * Give it a `key` of the edited object's id so it resets when that changes.
 */
export function TextField({ value, onCommit, multiline, className, rows }: { value: string; onCommit: (v: string) => void; multiline?: boolean; className?: string; rows?: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const latest = useRef({ draft, value, onCommit });
  latest.current = { draft, value, onCommit };
  const commit = () => {
    const { draft: d, value: v, onCommit: fn } = latest.current;
    if (d !== null && d !== v) fn(d);
    setDraft(null);
  };
  useEffect(() => () => {
    const { draft: d, value: v, onCommit: fn } = latest.current;
    if (d !== null && d !== v) fn(d);
  }, []);
  const props = {
    className,
    value: draft ?? value,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      e.stopPropagation();
      if (e.key === 'Enter' && (!multiline || e.metaKey || e.ctrlKey)) { e.preventDefault(); commit(); (e.target as HTMLElement).blur(); }
      else if (e.key === 'Escape') { latest.current.draft = null; setDraft(null); (e.target as HTMLElement).blur(); }
    },
  };
  return multiline ? <textarea {...props} rows={rows} /> : <input {...props} />;
}

export function Section({ title, children, right, defaultOpen = true }: { title: string; children: React.ReactNode; right?: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="section">
      <div className="section-head" onClick={() => setOpen(!open)}>
        <span className={`caret ${open ? 'open' : ''}`}>▸</span>
        <span className="section-title">{title}</span>
        <span className="section-right" onClick={(e) => e.stopPropagation()}>{right}</span>
      </div>
      {open && <div className="section-body">{children}</div>}
    </div>
  );
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  def?: number; // double-click resets to this
  unit?: string;
  format?: (v: number) => string;
  onChange: (v: number, live: boolean) => void;
}

/** Label + track slider + editable number, like the inspector controls in pro NLEs. Double-click to reset. */
export function Slider({ label, value, min, max, step = 0.01, def, unit = '', format, onChange }: SliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const frac = Math.min(1, Math.max(0, (value - min) / (max - min)));
  const zero = def != null ? Math.min(1, Math.max(0, (def - min) / (max - min))) : 0;
  const q = (v: number) => Math.round(Math.min(max, Math.max(min, v)) / step) * step;
  const fromEvent = (e: React.PointerEvent | PointerEvent) => {
    const r = trackRef.current!.getBoundingClientRect();
    return q(min + ((e.clientX - r.left) / r.width) * (max - min));
  };
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const fine = e.altKey;
    const startX = e.clientX, startV = value;
    const r = trackRef.current!.getBoundingClientRect();
    let last = fine ? value : fromEvent(e);
    onChange(last, true);
    const move = (ev: PointerEvent) => {
      last = fine || ev.altKey ? q(startV + ((ev.clientX - startX) / r.width) * (max - min) * 0.1) : fromEvent(ev);
      onChange(last, true);
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); onChange(last, false); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const text = format ? format(value) : `${Number(value.toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0))}${unit}`;
  return (
    <div className="slider-row" onDoubleClick={() => def != null && onChange(def, false)} title="Drag to change · Alt for fine control · Double-click to reset">
      <label>{label}</label>
      <div className="slider-track" ref={trackRef} onPointerDown={onDown}>
        <div className="slider-fill" style={{ left: `${Math.min(zero, frac) * 100}%`, width: `${Math.abs(frac - zero) * 100}%` }} />
        <div className="slider-thumb" style={{ left: `${frac * 100}%` }} />
      </div>
      {editing ? (
        <input
          className="slider-input"
          autoFocus
          defaultValue={String(Number(value.toFixed(3)))}
          onBlur={(e) => { setEditing(false); const v = parseFloat(e.target.value); if (!isNaN(v)) onChange(q(v), false); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(false); e.stopPropagation(); }}
        />
      ) : (
        <span className="slider-value" onClick={() => setEditing(true)}>{text}</span>
      )}
    </div>
  );
}

export function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle-row">
      <span>{label}</span>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Select<T extends string | number>({ label, value, options, onChange }: { label?: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="select-row">
      {label && <label>{label}</label>}
      <select value={String(value)} onChange={(e) => { const o = options.find((x) => String(x.value) === e.target.value); if (o) onChange(o.value); }}>
        {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
      </select>
    </div>
  );
}

const paths: Record<string, string> = {
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  stop: 'M6 6h12v12H6z',
  prev: 'M6 5h2v14H6zM9.5 12L19 5v14z',
  next: 'M16 5h2v14h-2zM14.5 12L5 19V5z',
  stepBack: 'M11 6v12l-8-6zM20 6v12l-8-6z',
  stepFwd: 'M13 6v12l8-6zM4 6v12l8-6z',
  loop: 'M7 7h10v3l4-4-4-4v3H5v6h2zM17 17H7v-3l-4 4 4 4v-3h12v-6h-2z',
  select: 'M5 3l14 9-6 1.5L16 20l-2.5 1-3-6.5L6 18z',
  blade: 'M3 17l9-9 3 3-9 9H3zM14 6l2-2 4 4-2 2z',
  trim: 'M8 3v18M16 3v18M8 12h8M4 8l4 4-4 4M20 8l-4 4 4 4',
  magnet: 'M5 3v8a7 7 0 0 0 14 0V3h-4v8a3 3 0 0 1-6 0V3z',
  link: 'M10 14a4 4 0 0 0 5.6 0l3-3a4 4 0 0 0-5.6-5.6l-1 1M14 10a4 4 0 0 0-5.6 0l-3 3a4 4 0 0 0 5.6 5.6l1-1',
  marker: 'M6 3h12v13l-6 5-6-5z',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  eye: 'M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeOff: 'M3 3l18 18M10.6 5.1A11 11 0 0 1 12 5c7 0 11 7 11 7a18 18 0 0 1-3.2 3.9M6.6 6.6A18 18 0 0 0 1 12s4 7 11 7a10 10 0 0 0 5.4-1.6',
  lock: 'M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0v3',
  unlock: 'M6 10h12v11H6zM8 10V7a4 4 0 0 1 7.5-2',
  speaker: 'M4 9h4l5-4v14l-5-4H4zM16 8a5 5 0 0 1 0 8',
  mute: 'M4 9h4l5-4v14l-5-4H4zM16 9l6 6M22 9l-6 6',
  plus: 'M12 5v14M5 12h14',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  folder: 'M3 6h6l2 2h10v11H3z',
  film: 'M4 4h16v16H4zM8 4v16M16 4v16M4 8h4M4 12h4M4 16h4M16 8h4M16 12h4M16 16h4',
  music: 'M9 18V5l12-2v13M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3zM21 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3z',
  image: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6',
  text: 'M5 5h14M12 5v14M9 19h6',
  sparkle: 'M12 2l2 7 7 3-7 3-2 7-2-7-7-3 7-3z',
  zoomIn: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM21 21l-6.5-6.5M10 7v6M7 10h6',
  zoomOut: 'M10 4a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM21 21l-6.5-6.5M7 10h6',
  fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  save: 'M5 3h11l4 4v14H5zM8 3v5h7V3M8 21v-7h8v7',
  export: 'M12 3v12M7 8l5-5 5 5M5 14v6h14v-6',
  grid: 'M4 4h16v16H4zM4 12h16M12 4v16',
  scissors: 'M6 6a3 3 0 1 0 0 .1M6 18a3 3 0 1 0 0 .1M8.5 7.5L20 18M8.5 16.5L20 6',
  timeline: 'M3 4h18v16H3zM6 8h7M9 12h9M6 16h5M15 4v16',
};

export function Icon({ name, size = 16, fill }: { name: keyof typeof paths | string; size?: number; fill?: boolean }) {
  const solid = fill ?? ['play', 'pause', 'stop', 'prev', 'next', 'stepBack', 'stepFwd', 'marker', 'sparkle'].includes(name);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className="icon" aria-hidden>
      <path d={paths[name] || ''} fill={solid ? 'currentColor' : 'none'} stroke={solid ? 'none' : 'currentColor'} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function IconButton({ icon, title, onClick, active, size = 16, disabled }: { icon: string; title: string; onClick?: () => void; active?: boolean; size?: number; disabled?: boolean }) {
  return (
    <button className={`icon-btn ${active ? 'active' : ''}`} title={title} onClick={onClick} disabled={disabled}>
      <Icon name={icon} size={size} />
    </button>
  );
}
