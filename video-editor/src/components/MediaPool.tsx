// Media pool (imported files) and the effects library (transitions, titles, generators).
import React, { useEffect, useState } from 'react';
import { useStore } from '../store';
import { api, mediaUrl } from '../api';
import type { MediaItem, TransitionType, TitleData } from '../types';
import { canDeleteOptimized, canGenerateOptimized, formatTC } from '../model';
import { Icon, IconButton } from './ui';
import { exportSrt, importSrt } from '../subtitles';
import HistoryPanel from './HistoryPanel';
import { TimelinesBin } from './TimelineSwitcher';

export async function importViaDialog() {
  const paths = await api.openMediaDialog();
  if (paths.length) await useStore.getState().importPaths(paths);
}

export default function LeftPanel() {
  const [tab, setTab] = useState<'media' | 'effects' | 'history'>('media');
  return (
    <div className="panel left-panel">
      <div className="panel-tabs">
        <button className={tab === 'media' ? 'active' : ''} onClick={() => setTab('media')}>Media Pool</button>
        <button className={tab === 'effects' ? 'active' : ''} onClick={() => setTab('effects')}>Effects</button>
        <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>History</button>
      </div>
      {tab === 'media' ? <MediaPool /> : tab === 'effects' ? <EffectsLibrary /> : <HistoryPanel />}
    </div>
  );
}

function MediaPool() {
  const media = useStore((s) => s.project.media);
  const selected = useStore((s) => s.selectedMedia);
  const fps = useStore((s) => s.project.fps);
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [filter, setFilter] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  const shown = media.filter((m) => m.name.toLowerCase().includes(filter.toLowerCase()));
  const select = (id: string, e: React.MouseEvent) => {
    const s = useStore.getState();
    if (e.metaKey || e.ctrlKey) s.set({ selectedMedia: selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id] });
    else s.set({ selectedMedia: [id] });
  };
  const openMenu = (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    // right-click on a selected item acts on the whole selection, otherwise on that item alone
    const ids = selected.includes(id) ? selected : [id];
    if (!selected.includes(id)) useStore.getState().set({ selectedMedia: [id] });
    setMenu({ x: e.clientX, y: e.clientY, ids });
  };
  return (
    <div className="media-pool">
      <div className="pool-toolbar">
        <button className="primary-btn" onClick={importViaDialog}><Icon name="plus" size={14} /> Import</button>
        <input className="search" placeholder="Search…" value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <IconButton icon="grid" title="Grid / list view" onClick={() => setView(view === 'grid' ? 'list' : 'grid')} />
        <IconButton icon="trash" title="Remove selected from project" disabled={!selected.length} onClick={() => useStore.getState().removeMedia(selected)} />
      </div>
      <TimelinesBin filter={filter} />
      {media.length === 0 ? (
        <div className="empty-hint" onClick={importViaDialog}>
          <Icon name="folder" size={36} />
          <p>Drop video, audio or images here<br />or click to import.</p>
          <p className="dim">Then drag clips onto the timeline, or double-click one to open it in the Source viewer.</p>
        </div>
      ) : (
        <div className={`pool-items ${view}`}>
          {shown.map((m) => <MediaCard key={m.id} m={m} fps={fps} selected={selected.includes(m.id)} onSelect={select} onMenu={openMenu} />)}
        </div>
      )}
      {menu && <MediaMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** Right-click menu of media pool items (acts on every item in `ids`). */
function MediaMenu({ x, y, ids, onClose }: { x: number; y: number; ids: string[]; onClose: () => void }) {
  const media = useStore((s) => s.project.media);
  useEffect(() => {
    const close = () => onClose();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', close); };
  }, [onClose]);
  const items = media.filter((m) => ids.includes(m.id));
  if (!items.length) return null;
  const s = useStore.getState;
  const optimizable = items.filter(canGenerateOptimized);
  const deletable = items.filter(canDeleteOptimized);
  const n = (k: number) => (items.length > 1 && k ? ` (${k})` : '');
  const item = (label: string, fn: () => void, disabled = false, title?: string) => (
    <div className={`menu-item ${disabled ? 'disabled' : ''}`} title={title}
      onPointerDown={(e) => { e.stopPropagation(); if (disabled) return; onClose(); fn(); }}>
      <span>{label}</span>
    </div>
  );
  const why = items.some((m) => m.status === 'proxy') ? 'Optimizing…'
    : items.every((m) => m.kind !== 'video') ? 'Only video clips can be optimized'
    : 'Already has optimized media or a proxy';
  return (
    <div className="ctx-menu media-menu" style={{ left: Math.min(x, window.innerWidth - 230), top: Math.min(y, window.innerHeight - 160) }}
      onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {item(`Generate Optimized Media${n(optimizable.length)}`, () => s().generateOptimized(optimizable.map((m) => m.id)), !optimizable.length,
        optimizable.length ? 'Make a half-resolution (max 1920 wide) all-intra H.264 copy for smooth playback and scrubbing. Export still uses the original.' : why)}
      {item(`Delete Optimized Media${n(deletable.length)}`, () => s().deleteOptimized(deletable.map((m) => m.id)), !deletable.length,
        deletable.length ? 'Delete the generated copy and play the original file' : 'No optimized media made on request (required proxies are kept)')}
      <div className="menu-sep" />
      {item(/Mac/i.test(navigator.platform) ? 'Reveal in Finder' : 'Show in Folder', () => { api.reveal(items[0].path).catch(() => {}); })}
      {item(`Remove from Project${n(items.length)}`, () => s().removeMedia(items.map((m) => m.id)))}
    </div>
  );
}

function MediaCard({ m, fps, selected, onSelect, onMenu }: { m: MediaItem; fps: number; selected: boolean; onSelect: (id: string, e: React.MouseEvent) => void; onMenu: (id: string, e: React.MouseEvent) => void }) {
  const icon = m.kind === 'audio' ? 'music' : m.kind === 'image' ? 'image' : 'film';
  const ready = m.status === 'ready' || m.status === 'proxy';
  const [hover, setHover] = React.useState<number | null>(null); // 0..1 skim position
  const count = m.thumbCount || 1;
  const idx = hover == null ? 0 : Math.min(count - 1, Math.floor(hover * count));
  return (
    <div
      className={`media-card ${selected ? 'selected' : ''} ${m.status}`}
      draggable={ready}
      onDragStart={(e) => {
        const sel = useStore.getState().selectedMedia;
        const ids = sel.includes(m.id) ? sel : [m.id];
        e.dataTransfer.setData('application/x-myvideo-media', ids.join(','));
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={(e) => onSelect(m.id, e)}
      onContextMenu={(e) => onMenu(m.id, e)}
      onDoubleClick={() => ready && useStore.getState().openInSource(m.id)}
      title={`${m.path}\n${m.width ? `${m.width}×${m.height} ` : ''}${m.videoCodec || ''} ${m.audioCodec || ''}${m.fps ? ` ${m.fps.toFixed(2)}fps` : ''}`}
    >
      <div className="media-thumb"
        onMouseMove={(e) => { if (m.kind !== 'video' || !m.thumbs) return; const r = e.currentTarget.getBoundingClientRect(); setHover(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))); }}
        onMouseLeave={() => setHover(null)}>
        {m.thumbs ? <div className="media-thumb-img" style={{ backgroundImage: `url("${mediaUrl(m.thumbs)}")`, backgroundSize: `${count * 100}% 100%`, backgroundPosition: count > 1 ? `${(idx / (count - 1)) * 100}% 0` : '0 0' }} /> : <Icon name={icon} size={28} />}
        {hover != null && <div className="skim-line" style={{ left: `${hover * 100}%` }} />}
        {hover != null && <span className="media-skim-tc">{formatTC(hover * m.duration, fps)}</span>}
        {m.kind !== 'image' && m.duration > 0 && <span className="media-dur">{formatTC(m.duration, fps)}</span>}
        {m.status === 'loading' && <span className="media-badge">Analyzing…</span>}
        {m.status === 'proxy' && <span className="media-badge">Optimizing {Math.round((m.progress || 0) * 100)}%</span>}
        {m.status === 'ready' && m.proxyPath && <span className="media-badge proxy-tag" title={m.proxyOptional ? 'Optimized media available (toggle with Proxy in the viewer)' : 'Plays from a proxy (this codec cannot be previewed directly)'}>{m.proxyOptional ? 'Optimized' : 'Proxy'}</span>}
        {m.status === 'missing' && <span className="media-badge error">Offline</span>}
        {m.status === 'error' && <span className="media-badge error" title={m.error}>Error</span>}
      </div>
      <div className="media-name"><Icon name={icon} size={12} /> {m.name}</div>
    </div>
  );
}

const TRANSITIONS: { type: TransitionType; name: string }[] = [
  { type: 'dissolve', name: 'Cross Dissolve' },
  { type: 'dipBlack', name: 'Dip to Black' },
  { type: 'dipWhite', name: 'Dip to White' },
  { type: 'wipeLeft', name: 'Wipe Left → Right' },
  { type: 'wipeRight', name: 'Wipe Right → Left' },
  { type: 'wipeUp', name: 'Wipe Up' },
  { type: 'slideLeft', name: 'Push Left' },
  { type: 'slideRight', name: 'Push Right' },
  { type: 'zoom', name: 'Zoom In' },
  { type: 'circle', name: 'Iris Circle' },
];

const TITLES: { name: string; data: Partial<TitleData> }[] = [
  { name: 'Big Title', data: { text: 'BIG TITLE', size: 140, bold: true, animation: 'pop' } },
  { name: 'Lower Third', data: { text: 'Name Surname\nRole / Location', size: 54, align: 'left', posY: 0.82, background: true, bgOpacity: 0.55, animation: 'slideUp' } },
  { name: 'Subtitle', data: { text: 'Subtitle text goes here', size: 46, bold: false, posY: 0.9, outline: 4, shadow: 0.8, animation: 'none' } },
  { name: 'Typewriter', data: { text: 'Once upon a time…', size: 72, font: 'Courier New', bold: false, animation: 'typewriter' } },
  { name: 'Fade Title', data: { text: 'Chapter One', size: 110, italic: true, bold: false, font: 'Georgia', animation: 'fade' } },
];

function EffectsLibrary() {
  const sel = useStore((s) => s.selection);
  const drag = (data: string) => (e: React.DragEvent) => {
    e.dataTransfer.setData('application/x-myvideo-effect', data);
    e.dataTransfer.effectAllowed = 'copy';
  };
  const s = useStore.getState;
  return (
    <div className="effects">
      <div className="fx-group">
        <div className="fx-title">Video Transitions</div>
        <div className="fx-hint">Drag onto a clip, or double-click to apply to selected clips.</div>
        {TRANSITIONS.map((t) => (
          <div key={t.type} className="fx-item" draggable onDragStart={drag(`transition:${t.type}`)}
            onDoubleClick={() => sel.forEach((id) => s().setTransition(id, { type: t.type, duration: 1 }))}>
            <span className={`fx-icon tr-${t.type}`} /> {t.name}
          </div>
        ))}
      </div>
      <div className="fx-group">
        <div className="fx-title">Titles</div>
        {TITLES.map((t) => (
          <div key={t.name} className="fx-item" draggable onDragStart={drag(`title:${encodeURIComponent(JSON.stringify(t.data))}`)}
            onDoubleClick={() => s().addTitle(undefined, undefined, t.data)}>
            <span className="fx-icon title">T</span> {t.name}
          </div>
        ))}
      </div>
      <div className="fx-group">
        <div className="fx-title">Subtitles</div>
        <div className="btn-row">
          <button className="small-btn" onClick={importSrt}>Import .srt</button>
          <button className="small-btn" onClick={exportSrt}>Export titles as .srt</button>
        </div>
      </div>
      <div className="fx-group">
        <div className="fx-title">Generators</div>
        {['#000000', '#ffffff', '#1d3557', '#e63946'].map((c) => (
          <div key={c} className="fx-item" draggable onDragStart={drag(`solid:${c}`)} onDoubleClick={() => s().addSolid(c)}>
            <span className="fx-icon" style={{ background: c }} /> Solid Color {c}
          </div>
        ))}
        <div className="fx-item" draggable onDragStart={drag('adjustment:1')} onDoubleClick={() => s().addAdjustment()}>
          <span className="fx-icon adj" /> Adjustment Clip
        </div>
      </div>
    </div>
  );
}
