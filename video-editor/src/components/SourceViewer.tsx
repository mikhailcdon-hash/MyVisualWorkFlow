// Source viewer: preview a media pool clip, mark in/out, then edit it into the
// timeline with Insert / Overwrite / Append / Place on Top (3-point editing).
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { mediaUrl } from '../api';
import { playablePath } from '../engine/sources';
import { clipEnd, fitToFill, formatTC, matchFrameClip, matchFrameRange, projectDuration, replaceEdit, snapFrame } from '../model';
import type { Clip } from '../types';
import { Icon, IconButton } from './ui';

/**
 * Lets keyboard shortcuts drive the source player. `mediaId` / `time` remember
 * the last frame shown (also while the Timeline viewer is up); `pending` is a
 * seek (match frame) to apply as soon as that clip is loaded in the player.
 */
export const sourceCtl: {
  el: HTMLVideoElement | null; fps: number; mediaId: string | null; time: number; pending: { mediaId: string; time: number } | null;
} = { el: null, fps: 30, mediaId: null, time: 0, pending: null };

/** The Source viewer's playhead: seconds into the clip open in it. */
export function sourcePlayhead(): number {
  const s = useStore.getState();
  const id = s.sourceMediaId, el = sourceCtl.el;
  if (sourceCtl.pending?.mediaId === id) return sourceCtl.pending.time;
  if (el && sourceCtl.mediaId === id && el.readyState >= 1) return el.currentTime;
  if (sourceCtl.mediaId === id) return sourceCtl.time;
  return s.sourceIn ?? 0;
}

/** Parks the source playhead on `time` of `mediaId`: now if it is loaded in the player, else when it loads. */
function parkSource(mediaId: string, time: number) {
  sourceCtl.pending = { mediaId, time };
  const el = sourceCtl.el;
  if (el && sourceCtl.mediaId === mediaId && el.readyState >= 1) {
    el.pause();
    el.currentTime = time;
    sourceCtl.time = time;
    sourceCtl.pending = null;
  }
}

/**
 * Match frame (F): open the media of the timeline clip under the playhead
 * (selected clip preferred, else the topmost one) in the Source viewer, on the
 * same source frame, with source In / Out set to the part the clip uses.
 */
export function matchFrame() {
  const s = useStore.getState();
  const p = s.project;
  const c = matchFrameClip(p.tracks, p.clips, s.selection, s.playhead);
  const m = c && p.media.find((x) => x.id === c.mediaId);
  if (!c || !m) { s.toast('Match frame: no media clip under the playhead'); return; }
  const r = matchFrameRange(c, s.playhead, m.kind === 'image' ? Infinity : m.duration);
  s.openInSource(m.id);
  useStore.setState({ sourceIn: r.in, sourceOut: r.out, page: 'edit' });
  parkSource(m.id, m.kind === 'image' ? 0 : r.time);
}

/** Replace (F11): the timeline clip to replace with a source of this kind: selected first, else under the playhead on the target track. */
function replaceTarget(visual: boolean): Clip | undefined {
  const s = useStore.getState();
  const p = s.project, t = s.playhead;
  const tracks = p.tracks.filter((tr) => !tr.locked && (tr.kind === 'video') === visual);
  const okTrack = new Set(tracks.map((tr) => tr.id));
  const under = (c: Clip) => c.start <= t + 1e-6 && clipEnd(c) > t + 1e-6;
  const sel = p.clips.filter((c) => s.selection.includes(c.id) && okTrack.has(c.trackId));
  if (sel.length) return sel.find(under) ?? sel[0];
  // the target track an edit goes to (see addMediaToTimeline): V1 / A1, then any track top-first
  const target = visual ? tracks[tracks.length - 1] : tracks[0];
  for (const tr of [target, ...tracks]) {
    const c = tr && p.clips.find((x) => x.trackId === tr.id && under(x));
    if (c) return c;
  }
  return undefined;
}

export function sourceEdit(kind: 'insert' | 'overwrite' | 'append' | 'top' | 'replace' | 'fit') {
  const s = useStore.getState();
  const m = s.project.media.find((x) => x.id === s.sourceMediaId);
  if (!m) { s.toast('Open a clip in the Source viewer first (double-click it in the Media Pool)'); return; }
  if (m.status === 'loading' || m.status === 'error') { s.toast(`${m.name} can't be edited into the timeline yet`, 'error'); return; }
  const fps = s.project.fps;
  if (kind === 'replace') {
    const target = replaceTarget(m.kind !== 'audio');
    if (!target) { s.toast(`Replace: select a ${m.kind === 'audio' ? 'audio' : 'video'} clip or park the playhead over one`); return; }
    const r = replaceEdit(s.project.tracks, s.project.clips, target.id, m, snapFrame(sourcePlayhead(), fps), snapFrame(s.playhead, fps));
    if ('error' in r) { s.toast(r.error, 'error'); return; }
    s.commit((p) => ({ ...p, clips: r.clips }));
    useStore.setState({ selection: r.ids });
    return;
  }
  if (kind === 'fit') {
    if (s.sourceIn == null || s.sourceOut == null || s.inPoint == null || s.outPoint == null) {
      s.toast('Fit to Fill needs In and Out marks in both the Source viewer and the timeline');
      return;
    }
    const f = fitToFill(s.sourceIn, s.sourceOut, s.inPoint, s.outPoint, fps);
    if (!f) { s.toast('Fit to Fill: both marked ranges must be at least one frame long', 'error'); return; }
    const still = m.kind === 'image';
    s.addMediaToTimeline(m.id, { time: s.inPoint, srcIn: still ? 0 : s.sourceIn, srcOut: still ? f.duration : s.sourceOut, speed: still ? 1 : f.speed });
    useStore.setState({ playhead: s.inPoint + f.duration });
    if (!still) s.toast(`Fit to Fill: ${Math.round(f.speed * 1000) / 10}% speed`, 'success');
    return;
  }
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
    if (sourceCtl.pending && sourceCtl.pending.mediaId !== id) sourceCtl.pending = null; // another clip was opened instead
    return () => { if (sourceCtl.el === ref.current) sourceCtl.el = null; };
  }, [id, fps]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const el = ref.current;
      if (!el) return;
      if (el.readyState >= 1 && sourceCtl.pending?.mediaId !== id) {
        lastTime.current = el.currentTime;
        sourceCtl.mediaId = id;
        sourceCtl.time = el.currentTime;
      }
      setT(el.currentTime);
      setPlaying(!el.paused);
    };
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
  // a pending match frame, or (same clip shown again) the frame it was left on
  const onLoaded = () => {
    const el = ref.current;
    if (!el) return;
    const pd = sourceCtl.pending;
    if (pd && pd.mediaId === m.id) { el.currentTime = pd.time; sourceCtl.pending = null; }
    else if (sourceCtl.mediaId === m.id && !el.currentTime && sourceCtl.time) el.currentTime = sourceCtl.time;
  };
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
          <video ref={ref} key={m.id} src={src} preload="auto" onLoadedMetadata={onLoaded} onClick={() => { const el = ref.current!; el.paused ? el.play() : el.pause(); }} />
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
        <button onClick={() => sourceEdit('replace')} title={'Replace the selected timeline clip (or the one under the playhead) with this source, keeping its position and length.\nThe source playhead frame lands on the timeline playhead (F11)'}>Replace <kbd>F11</kbd></button>
        <button onClick={() => sourceEdit('fit')} title={'Fit to Fill: fill the timeline In–Out range with the source In–Out range by changing its speed (Shift+F11)'}>Fit to Fill <kbd>⇧F11</kbd></button>
      </div>
    </div>
  );
}
