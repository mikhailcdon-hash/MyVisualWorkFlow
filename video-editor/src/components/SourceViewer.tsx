// Source viewer: preview a media pool clip, mark in/out, then edit it into the
// timeline with Insert / Overwrite / Append / Place on Top (3-point editing).
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { mediaUrl } from '../api';
import { playablePath } from '../engine/sources';
import { formatTC, projectDuration, snapFrame } from '../model';
import { Icon, IconButton } from './ui';

/** Lets keyboard shortcuts drive the source player. */
export const sourceCtl: { el: HTMLVideoElement | null; fps: number } = { el: null, fps: 30 };

export function sourceEdit(kind: 'insert' | 'overwrite' | 'append' | 'top') {
  const s = useStore.getState();
  const m = s.project.media.find((x) => x.id === s.sourceMediaId);
  if (!m) { s.toast('Open a clip in the Source viewer first (double-click it in the Media Pool)'); return; }
  const srcIn = s.sourceIn ?? 0;
  const srcOut = s.sourceOut ?? (m.kind === 'image' ? srcIn + 5 : m.duration);
  if (srcOut <= srcIn) { s.toast('The out point must be after the in point', 'error'); return; }
  const time = kind === 'append' ? projectDuration(s.project) : s.inPoint ?? s.playhead;
  s.addMediaToTimeline(m.id, { time, srcIn, srcOut, insert: kind === 'insert', onTop: kind === 'top' });
  if (kind !== 'top') useStore.setState({ playhead: time + (srcOut - srcIn) });
}

export default function SourceViewer({ width, height }: { width: number; height: number }) {
  const id = useStore((s) => s.sourceMediaId);
  const m = useStore((s) => s.project.media.find((x) => x.id === s.sourceMediaId));
  const fps = useStore((s) => s.project.fps);
  const inP = useStore((s) => s.sourceIn), outP = useStore((s) => s.sourceOut);
  const ref = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const dur = m ? (m.kind === 'image' ? 5 : m.duration) : 0;
  const useProxies = useStore((s) => s.useProxies);
  const src = m && m.kind !== 'image' ? mediaUrl(playablePath(m, useProxies)) : '';
  // Same clip, new file (proxy toggle / optimized media made or deleted): stay on the same frame
  const lastTime = useRef(0);
  const shown = useRef<{ id: string | null; src: string }>({ id: null, src: '' });
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && shown.current.id === id && shown.current.src && shown.current.src !== src) el.currentTime = lastTime.current;
    shown.current = { id, src };
  }, [id, src]);

  useEffect(() => {
    sourceCtl.el = ref.current;
    sourceCtl.fps = fps;
    return () => { if (sourceCtl.el === ref.current) sourceCtl.el = null; };
  }, [id, fps]);

  useEffect(() => {
    let raf = 0;
    const tick = () => { raf = requestAnimationFrame(tick); const el = ref.current; if (el) { if (el.readyState >= 1) lastTime.current = el.currentTime; setT(el.currentTime); setPlaying(!el.paused); } };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [id]);

  if (!m) {
    return (
      <div className="source-empty" style={{ width, height }}>
        <Icon name="film" size={32} />
        <p>Double-click a clip in the Media Pool to open it here.<br />Mark <b>I</b>n and <b>O</b>ut, then Insert or Overwrite it into the timeline.</p>
      </div>
    );
  }
  const seek = (x: number) => { const el = ref.current; if (el) el.currentTime = Math.max(0, Math.min(dur, x)); };
  const onBar = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const go = (cx: number) => seek(((cx - r.left) / r.width) * dur);
    go(e.clientX);
    const move = (ev: PointerEvent) => go(ev.clientX);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const setIn = () => useStore.setState({ sourceIn: snapFrame(t, fps) });
  const setOut = () => useStore.setState({ sourceOut: snapFrame(t, fps) });
  return (
    <div className="source-viewer">
      <div className="source-frame" style={{ width, height }}>
        {m.kind === 'image' ? (
          <img src={mediaUrl(m.path)} alt="" />
        ) : (
          <video ref={ref} key={m.id} src={src} preload="auto" onClick={() => { const el = ref.current!; el.paused ? el.play() : el.pause(); }} />
        )}
        {m.kind === 'audio' && <div className="source-audio-badge"><Icon name="music" size={40} /><span>{m.name}</span></div>}
      </div>
      <div className="source-bar" onPointerDown={onBar}>
        {inP != null && <div className="source-range" style={{ left: `${(inP / dur) * 100}%`, right: `${100 - ((outP ?? dur) / dur) * 100}%` }} />}
        <div className="source-head" style={{ left: `${(t / Math.max(0.001, dur)) * 100}%` }} />
      </div>
      <div className="source-controls">
        <span className="tc-small">{formatTC(t, fps)}</span>
        <div className="transport-buttons">
          <button className="small-btn" title="Mark in (I)" onClick={setIn}>In</button>
          <IconButton icon="stepBack" title="Back one frame" size={12} onClick={() => seek(t - 1 / fps)} />
          <button className="play-btn" onClick={() => { const el = ref.current; if (el) (el.paused ? el.play() : el.pause()); }}><Icon name={playing ? 'pause' : 'play'} size={18} /></button>
          <IconButton icon="stepFwd" title="Forward one frame" size={12} onClick={() => seek(t + 1 / fps)} />
          <button className="small-btn" title="Mark out (O)" onClick={setOut}>Out</button>
        </div>
        <span className="tc-small dim">{inP != null || outP != null ? `${formatTC((outP ?? dur) - (inP ?? 0), fps)} marked` : formatTC(dur, fps)}</span>
      </div>
      <div className="source-edits">
        <button onClick={() => sourceEdit('insert')} title="Insert at the timeline playhead, pushing later clips right (F9)">Insert <kbd>F9</kbd></button>
        <button onClick={() => sourceEdit('overwrite')} title="Overwrite at the timeline playhead (F10)">Overwrite <kbd>F10</kbd></button>
        <button onClick={() => sourceEdit('top')} title="Place on a free track above (F12)">Place on Top <kbd>F12</kbd></button>
        <button onClick={() => sourceEdit('append')} title="Append at the end of the timeline (Shift+F12)">Append <kbd>⇧F12</kbd></button>
      </div>
    </div>
  );
}
