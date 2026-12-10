// Multiple timelines per project: the timeline dropdown in the timeline toolbar
// and the "Timelines" bin at the top of the media pool. The active timeline is
// always project.tracks/clips/markers (see model.ts), so the rest of the app
// doesn't need to know about the others.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { DEFAULT_TIMELINE_NAME, activeTimeline, formatTC, listTimelines } from '../model';
import type { TimelineInfo } from '../model';
import { Icon } from './ui';
import { SOCIAL_PRESETS } from '../reframe';
import type { SocialPresetId } from '../reframe';
import { createSocialVersion } from '../socialVersion';

/** All timelines, recomputed only when timeline-related project fields change. */
function useTimelines(): TimelineInfo[] {
  const timelines = useStore((s) => s.project.timelines);
  const id = useStore((s) => s.project.activeTimelineId);
  const name = useStore((s) => s.project.activeTimelineName);
  const created = useStore((s) => s.project.activeTimelineCreated);
  const clips = useStore((s) => s.project.clips);
  const tracks = useStore((s) => s.project.tracks);
  const width = useStore((s) => s.project.width);
  const height = useStore((s) => s.project.height);
  return useMemo(() => listTimelines(useStore.getState().project), [timelines, id, name, created, clips, tracks, width, height]);
}

/** Frame sizes are shown once the project's timelines don't all share one. */
const mixedSizes = (list: TimelineInfo[]) => list.some((t) => t.width !== list[0].width || t.height !== list[0].height);

const tlInfo = (t: TimelineInfo, fps: number, size = false) =>
  `${formatTC(t.duration, fps)} · ${t.clipCount} clip${t.clipCount === 1 ? '' : 's'}${size ? ` · ${t.width}×${t.height}` : ''}`;

/** Make a social version of timeline `id` (opened first when it isn't the active one). */
function socialVersionOf(id: string, preset: SocialPresetId) {
  const s = useStore.getState();
  if (id !== activeTimeline(s.project).id) s.switchTimeline(id);
  void createSocialVersion(preset);
}

function deleteWithToast(t: TimelineInfo) {
  const s = useStore.getState();
  if (listTimelines(s.project).length <= 1) { s.toast('A project needs at least one timeline'); return; }
  s.deleteTimeline(t.id);
  const mod = /Mac/i.test(navigator.platform) ? '⌘Z' : 'Ctrl+Z';
  s.toast(`Deleted timeline “${t.name}” (${mod} to undo)`);
}

/** Inline name editor: Enter / blur saves, Escape cancels. */
function RenameInput({ initial, onDone, className }: { initial: string; onDone: (name: string | null) => void; className?: string }) {
  const [v, setV] = useState(initial);
  const done = useRef(false);
  const finish = (name: string | null) => { if (done.current) return; done.current = true; onDone(name); };
  return (
    <input
      className={`tl-rename ${className || ''}`}
      autoFocus
      value={v}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(v);
        else if (e.key === 'Escape') finish(null);
      }}
      onBlur={() => finish(v)}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    />
  );
}

/** Timeline dropdown for the timeline toolbar. */
export function TimelineSwitcher() {
  const name = useStore((s) => s.project.activeTimelineName) || DEFAULT_TIMELINE_NAME;
  const count = useStore((s) => 1 + (s.project.timelines?.length ?? 0));
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const toggle = () => {
    if (pos) { setPos(null); return; }
    const r = btn.current!.getBoundingClientRect();
    setPos({ x: r.left, y: r.bottom + 3 });
  };
  return (
    <>
      <button ref={btn} className={`tl-switcher ${pos ? 'open' : ''}`} title="Timelines: switch, create, duplicate, rename or delete"
        onPointerDown={(e) => e.stopPropagation()} onClick={toggle}>
        <Icon name="timeline" size={13} />
        <span className="tl-switcher-name">{name}</span>
        {count > 1 && <span className="tl-switcher-count">{count}</span>}
        <span className="tl-switcher-caret">▾</span>
      </button>
      {pos && <TimelineDropdown x={pos.x} y={pos.y} onClose={() => setPos(null)} />}
    </>
  );
}

function TimelineDropdown({ x, y, onClose }: { x: number; y: number; onClose: () => void }) {
  const list = useTimelines();
  const fps = useStore((s) => s.project.fps);
  const [renaming, setRenaming] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(x);
  useLayoutEffect(() => {
    const w = box.current?.offsetWidth || 0;
    setLeft(Math.max(4, Math.min(x, window.innerWidth - w - 4)));
  }, [x]);
  useEffect(() => {
    const h = () => onClose();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('pointerdown', h);
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('pointerdown', h); window.removeEventListener('keydown', k); };
  }, [onClose]);
  const s = useStore.getState;
  const active = list.find((t) => t.active)!;
  const act = (fn: () => void) => () => { fn(); onClose(); };
  const sized = mixedSizes(list);
  return (
    <div ref={box} className="ctx-menu tl-dropdown" style={{ left, top: y }} onPointerDown={(e) => e.stopPropagation()}>
      <div className="tl-dd-head">Timelines</div>
      <div className="tl-dd-list">
        {list.map((t) => (
          <div key={t.id} className={`tl-dd-row ${t.active ? 'active' : ''}`}
            onClick={() => { if (renaming) return; if (!t.active) s().switchTimeline(t.id); onClose(); }}
            onDoubleClick={() => setRenaming(t.id)}
            title={t.active ? 'Current timeline (double-click to rename)' : 'Open this timeline (double-click to rename)'}>
            <span className="tl-dd-check">{t.active ? '✓' : ''}</span>
            {renaming === t.id
              ? <RenameInput initial={t.name} onDone={(n) => { if (n != null) s().renameTimeline(t.id, n); setRenaming(null); }} />
              : <span className="tl-dd-name">{t.name}</span>}
            <span className="tl-dd-info">{tlInfo(t, fps, sized)}</span>
          </div>
        ))}
      </div>
      <div className="menu-sep" />
      <div className="menu-item" onClick={act(() => s().newTimeline())}><span>New Timeline</span></div>
      <div className="menu-item" onClick={act(() => s().duplicateTimeline())}><span>Duplicate “{active.name}”</span></div>
      <div className="menu-item" onClick={() => setRenaming(active.id)}><span>Rename…</span></div>
      <div className="menu-sep" />
      <div className="tl-dd-head" title="Copies this timeline at a social media size and reframes every video and image on its subject (smart reframe)">Make Social Version</div>
      {SOCIAL_PRESETS.map((sp) => (
        <div key={sp.id} className="menu-item" data-social={sp.id} title={`New timeline “${active.name} ${sp.id}” at ${sp.width}×${sp.height}, clips reframed on their subject`}
          onClick={act(() => { void createSocialVersion(sp.id); })}>
          <span>{sp.label}</span><span className="menu-hint" style={{ paddingLeft: 16 }}>{sp.width}×{sp.height}</span>
        </div>
      ))}
      <div className="menu-sep" />
      <div className={`menu-item ${list.length <= 1 ? 'disabled' : ''}`} title={list.length <= 1 ? 'A project needs at least one timeline' : undefined}
        onClick={() => { if (list.length > 1) { deleteWithToast(active); onClose(); } }}>
        <span>Delete “{active.name}”</span>
      </div>
    </div>
  );
}

/** Right-click menu for a timeline in the media pool. */
function TimelineContextMenu({ x, y, t, count, onRename, onClose }: { x: number; y: number; t: TimelineInfo; count: number; onRename: () => void; onClose: () => void }) {
  useEffect(() => {
    const h = () => onClose();
    window.addEventListener('pointerdown', h);
    return () => window.removeEventListener('pointerdown', h);
  }, [onClose]);
  const s = useStore.getState();
  const item = (label: string, fn: () => void, disabled = false) => (
    <div className={`menu-item ${disabled ? 'disabled' : ''}`} onPointerDown={(e) => { e.stopPropagation(); if (disabled) return; fn(); onClose(); }}>
      <span>{label}</span>
    </div>
  );
  return (
    <div className="ctx-menu" style={{ left: Math.min(x, window.innerWidth - 220), top: Math.max(4, Math.min(y, window.innerHeight - 250)) }} onPointerDown={(e) => e.stopPropagation()}>
      {item('Open Timeline', () => s.switchTimeline(t.id), t.active)}
      {item('Rename…', onRename)}
      {item('Duplicate Timeline', () => s.duplicateTimeline(t.id))}
      {item('Delete Timeline', () => deleteWithToast(t), count <= 1)}
      <div className="menu-sep" />
      {SOCIAL_PRESETS.map((sp) => <React.Fragment key={sp.id}>{item(`Social Version: ${sp.label}`, () => socialVersionOf(t.id, sp.id))}</React.Fragment>)}
      <div className="menu-sep" />
      {item('New Timeline', () => s.newTimeline())}
    </div>
  );
}

/** "Timelines" section at the top of the media pool. Double-click a timeline to open it. */
export function TimelinesBin({ filter = '' }: { filter?: string }) {
  const list = useTimelines();
  const fps = useStore((s) => s.project.fps);
  const [open, setOpen] = useState(true);
  const [sel, setSel] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const f = filter.toLowerCase();
  const shown = f ? list.filter((t) => t.name.toLowerCase().includes(f)) : list;
  const sized = mixedSizes(list);
  const menuT = menu && list.find((t) => t.id === menu.id);
  return (
    <div className="tl-bin">
      <div className="tl-bin-head" onClick={() => setOpen(!open)}>
        <span className="tl-bin-caret">{open ? '▾' : '▸'}</span>
        <span>Timelines</span>
        <span className="tl-bin-count">{list.length}</span>
        <button className="icon-btn" title="New timeline" onClick={(e) => { e.stopPropagation(); useStore.getState().newTimeline(); }}>
          <Icon name="plus" size={13} />
        </button>
      </div>
      {open && (
        <div className="tl-bin-list">
          {shown.map((t) => (
            <div key={t.id} className={`tl-bin-row ${t.active ? 'active' : ''} ${sel === t.id ? 'selected' : ''}`}
              title={t.active ? `${t.name} (open in the timeline)` : `Double-click to open ${t.name}`}
              onClick={() => setSel(t.id)}
              onDoubleClick={() => { if (!renaming) useStore.getState().switchTimeline(t.id); }}
              onContextMenu={(e) => { e.preventDefault(); setSel(t.id); setMenu({ x: e.clientX, y: e.clientY, id: t.id }); }}>
              <span className="tl-bin-icon"><Icon name="timeline" size={18} /></span>
              <div className="tl-bin-text">
                {renaming === t.id
                  ? <RenameInput initial={t.name} onDone={(n) => { if (n != null) useStore.getState().renameTimeline(t.id, n); setRenaming(null); }} />
                  : <span className="tl-bin-name">{t.name}</span>}
                <span className="tl-bin-info">{tlInfo(t, fps, sized)}</span>
              </div>
              {t.active && <span className="tl-bin-badge">Open</span>}
            </div>
          ))}
          {!shown.length && <div className="dim small" style={{ padding: '4px 8px' }}>No matching timelines</div>}
        </div>
      )}
      {menu && menuT && (
        <TimelineContextMenu x={menu.x} y={menu.y} t={menuT} count={list.length}
          onRename={() => setRenaming(menuT.id)} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}
