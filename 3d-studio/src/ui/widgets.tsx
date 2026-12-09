// Reusable inputs: number fields with drag-to-scrub and math expressions,
// checkboxes, colour pickers, selects, collapsible sections.
import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';

export type Phase = 'set' | 'start' | 'drag' | 'end';

/** Evaluate simple maths typed into a field: "20+5", "3*4", "1in", "2cm". */
export function evalExpr(text: string, fallback: number): number {
  let t = text.trim().toLowerCase();
  if (!t) return fallback;
  t = t.replace(/(\d+(?:\.\d+)?)\s*in\b/g, '($1*25.4)').replace(/(\d+(?:\.\d+)?)\s*cm\b/g, '($1*10)').replace(/(\d+(?:\.\d+)?)\s*mm\b/g, '($1)').replace(/(\d+(?:\.\d+)?)\s*m\b/g, '($1*1000)');
  t = t.replace(/,/g, '.');
  if (!/^[\d\s.+\-*/()]+$/.test(t)) return fallback;
  try {
    // eslint-disable-next-line no-new-func
    const v = Function(`"use strict";return (${t})`)();
    return typeof v === 'number' && isFinite(v) ? v : fallback;
  } catch { return fallback; }
}

export function NumberField(props: {
  value: number; onChange: (v: number, phase: Phase) => void; label?: string; unit?: string; step?: number;
  min?: number; max?: number; integer?: boolean; precision?: number; title?: string; axis?: 'x' | 'y' | 'z';
}) {
  const { value, onChange, label, unit, step = 1, min, max, integer, precision = 2 } = props;
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const drag = useRef<{ x: number; v: number; moved: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const clamp = (v: number) => {
    if (min !== undefined) v = Math.max(min, v);
    if (max !== undefined) v = Math.min(max, v);
    return integer ? Math.round(v) : v;
  };
  const shown = Number.isFinite(value) ? (integer ? String(Math.round(value)) : (+value.toFixed(precision)).toString()) : '–';

  useEffect(() => { if (editing) inputRef.current?.select(); }, [editing]);

  const onPointerDown = (e: React.PointerEvent) => {
    if (editing) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, v: value, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) > 3) { d.moved = true; onChange(clamp(d.v), 'start'); }
    if (!d.moved) return;
    const mult = e.shiftKey ? 0.1 : e.ctrlKey || e.metaKey ? 10 : 1;
    let v = d.v + Math.round(dx / 4) * step * mult;
    onChange(clamp(v), 'drag');
  };
  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) onChange(value, 'end');
    else { setText(shown); setEditing(true); }
  };
  const commitText = () => {
    setEditing(false);
    const v = clamp(evalExpr(text, value));
    if (v !== value) onChange(v, 'set');
  };
  return (
    <div className={`numfield ${props.axis ? 'axis-' + props.axis : ''}`} title={props.title ?? 'Drag to change, click to type (maths like 20+5 or 1in works)'}>
      {label && <span className="nf-label">{label}</span>}
      {editing ? (
        <input ref={inputRef} className="nf-input" value={text} autoFocus onChange={(e) => setText(e.target.value)}
          onBlur={commitText}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commitText(); if (e.key === 'Escape') setEditing(false); }} />
      ) : (
        <div className="nf-value" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
          <span>{shown}</span>{unit && <span className="nf-unit">{unit}</span>}
        </div>
      )}
      {!editing && (
        <div className="nf-steps">
          <button tabIndex={-1} onClick={() => onChange(clamp(value + step), 'set')}>▴</button>
          <button tabIndex={-1} onClick={() => onChange(clamp(value - step), 'set')}>▾</button>
        </div>
      )}
    </div>
  );
}

export function Vec3Field(props: { value: [number, number, number]; onChange: (v: [number, number, number], phase: Phase) => void; unit?: string; step?: number; label: string; precision?: number; min?: number }) {
  const set = (i: number) => (x: number, ph: Phase) => {
    const v = [...props.value] as [number, number, number];
    v[i] = x;
    props.onChange(v, ph);
  };
  return (
    <div className="prop-row">
      <label>{props.label}{props.unit && props.unit !== '×' ? <span className="lbl-unit"> {props.unit}</span> : null}</label>
      <div className="vec3">
        {(['x', 'y', 'z'] as const).map((a, i) => (
          <NumberField key={a} axis={a} label={a.toUpperCase()} value={props.value[i]} onChange={set(i)} unit={props.unit === '×' ? '×' : undefined} step={props.step} precision={props.precision} min={props.min} title={props.unit ? `${a.toUpperCase()} in ${props.unit}. Drag to change, click to type (maths like 20+5 or 1in works)` : undefined} />
        ))}
      </div>
    </div>
  );
}

export function Row(props: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="prop-row" title={props.hint}>
      <label>{props.label}</label>
      <div className="prop-ctrl">{props.children}</div>
    </div>
  );
}

export function Check(props: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label className="check">
      <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span className="box">{props.checked && <Icon.check />}</span>
      {props.label && <span>{props.label}</span>}
    </label>
  );
}

export function ColorField(props: { value: string; onChange: (v: string, phase: Phase) => void }) {
  return (
    <div className="colorfield">
      <input type="color" value={props.value} onChange={(e) => props.onChange(e.target.value, 'drag')} onBlur={(e) => props.onChange(e.target.value, 'end')} onFocus={() => props.onChange(props.value, 'start')} />
      <span>{props.value.toUpperCase()}</span>
    </div>
  );
}

export function Select<T extends string>(props: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <select className="select" value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
      {props.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Section(props: { title: string; children: React.ReactNode; defaultOpen?: boolean; right?: React.ReactNode }) {
  const [open, setOpen] = useState(props.defaultOpen ?? true);
  return (
    <div className={`section ${open ? 'open' : ''}`}>
      <div className="section-head" onClick={() => setOpen(!open)}>
        <span className="chev"><Icon.chevron /></span>
        <span className="title">{props.title}</span>
        <span className="right" onClick={(e) => e.stopPropagation()}>{props.right}</span>
      </div>
      {open && <div className="section-body">{props.children}</div>}
    </div>
  );
}

export function Slider(props: { value: number; min: number; max: number; step?: number; onChange: (v: number, phase: Phase) => void }) {
  return (
    <div className="slider">
      <input type="range" min={props.min} max={props.max} step={props.step ?? 0.01} value={props.value}
        onPointerDown={() => props.onChange(props.value, 'start')}
        onChange={(e) => props.onChange(+e.target.value, 'drag')}
        onPointerUp={(e) => props.onChange(+(e.target as HTMLInputElement).value, 'end')} />
      <NumberField value={props.value} min={props.min} max={props.max} step={props.step ?? 0.01} onChange={props.onChange} precision={2} />
    </div>
  );
}
