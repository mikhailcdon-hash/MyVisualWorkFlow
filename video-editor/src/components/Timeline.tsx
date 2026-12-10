// Multi-track timeline: ruler, track headers, clips (with thumbnails and
// waveforms), playhead, markers, and all the mouse editing: move, trim,
// ripple trim, roll (Alt+drag an edit point), slip / slide, blade, fades,
// audio volume rubber band, marquee select, drag-and-drop from the media pool.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore, withLinked } from '../store';
import type { Clip, MediaItem, Project, Track } from '../types';
import { applySpeedRamp, clearRange, clipEnd, defaultGrade, hasSpeedRamp, headShift, relinkedId, keyframeTimes, formatTC, sourceTime, srcDurationOf, timeForSrcOffset, projectDuration, snapFrame, snapTime, maxSourceDuration, offsetGainDb, propAt, rollEdit, rollPairs, setKeyframe, slideEdit, toDb, VOL_MAX_DB, VOL_MIN_DB } from '../model';
import type { RollPair } from '../model';
import { mediaUrl } from '../api';
import { Icon, IconButton, TextField } from './ui';
import { canDetectScenes, detectSceneCuts, freezeFrame, removeSilences, reverseClip, silenceSource, stabilizeClip } from '../tools';
import { gapAt } from '../model';
import { useJobs } from '../jobs';
import { TimelineSwitcher } from './TimelineSwitcher';

const HEADER_W = 178;
const RULER_H = 26;
const ROW_H: Record<Track['kind'], number> = { video: 62, audio: 54 };
const SIZE_MUL = [0.62, 1, 1.6];
const EDGE_PX = 7;

interface Row { track: Track; y: number; h: number }

function useRows(p: Project): Row[] {
  const size = useStore((s) => s.trackSize);
  return useMemo(() => {
    const H = (k: Track['kind']) => Math.round(ROW_H[k] * SIZE_MUL[size]);
    let y = 0;
    const out: Row[] = [];
    const ordered = [...p.tracks.filter((t) => t.kind === 'video'), ...p.tracks.filter((t) => t.kind === 'audio')];
    for (const t of ordered) { out.push({ track: t, y, h: H(t.kind) }); y += H(t.kind) + (t.kind === 'video' && ordered[out.length]?.kind === 'audio' ? 6 : 0); }
    return out;
  }, [p.tracks, size]);
}

type Drag =
  | { kind: 'move'; clipId: string; startX: number; startY: number; ids: string[]; dupe: boolean; linkMap: Map<string, string> }
  | { kind: 'trim'; clipId: string; edge: 'l' | 'r'; startX: number; ripple: boolean }
  | { kind: 'fade'; clipId: string; which: 'in' | 'out' }
  | { kind: 'slip'; clipId: string; startX: number; ids: string[] }
  | { kind: 'trans'; clipId: string }
  | { kind: 'roll'; clipId: string; startX: number; cut: number; pairs: RollPair[]; ids: string[] }
  | { kind: 'slide'; clipId: string; startX: number; ids: string[] }
  | { kind: 'vol'; clipId: string; startY: number; pxPerDb: number }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'scrub' };

export default function Timeline({ compact = false }: { compact?: boolean }) {
  const p = useStore((s) => s.project);
  const zoom = useStore((s) => s.zoom);
  const scrollX = useStore((s) => s.scrollX);
  const selection = useStore((s) => s.selection);
  const tool = useStore((s) => s.tool);
  const snapping = useStore((s) => s.snapping);
  const waveforms = useStore((s) => s.waveforms);
  const set = useStore((s) => s.set);
  const rows = useRows(p);
  const lanesRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const [viewW, setViewW] = useState(800);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [hoverT, setHoverT] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; clipId: string } | null>(null);
  const [trackMenu, setTrackMenu] = useState<{ x: number; y: number; trackId: string; t: number | null } | null>(null);
  const [hint, setHint] = useState<{ x: number; y: number; text: string } | null>(null);
  const totalH = rows.length ? rows[rows.length - 1].y + rows[rows.length - 1].h + 40 : 200;
  const duration = projectDuration(p);
  const contentW = Math.max(viewW, (duration + 30) * zoom);

  useLayoutEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // follow playhead while playing
  useEffect(() => useStore.subscribe((s, prev) => {
    if (!s.playing || s.playhead === prev.playhead) return;
    const x = s.playhead * s.zoom - s.scrollX;
    const w = viewRef.current?.clientWidth || 800;
    if (x > w * 0.92 || x < 0) useStore.setState({ scrollX: Math.max(0, s.playhead * s.zoom - w * 0.1) });
  }), []);

  const tAt = useCallback((clientX: number) => {
    const r = lanesRef.current!.getBoundingClientRect();
    return Math.max(0, (clientX - r.left + useStore.getState().scrollX) / useStore.getState().zoom);
  }, []);
  const rowAt = useCallback((clientY: number) => {
    const r = lanesRef.current!.getBoundingClientRect();
    const y = clientY - r.top;
    return rows.find((row) => y >= row.y && y < row.y + row.h) || null;
  }, [rows]);

  const snapPoints = useCallback((exclude: Set<string>) => {
    const s = useStore.getState();
    const pts = [0, s.playhead, ...s.project.markers.map((m) => m.time)];
    for (const c of s.project.clips) if (!exclude.has(c.id)) pts.push(c.start, clipEnd(c));
    if (s.inPoint != null) pts.push(s.inPoint);
    if (s.outPoint != null) pts.push(s.outPoint);
    return pts;
  }, []);

  const onWheel = (e: React.WheelEvent) => {
    const s = useStore.getState();
    if (e.ctrlKey || e.metaKey) {
      const r = lanesRef.current!.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const tMouse = (mx + s.scrollX) / s.zoom;
      const nz = Math.min(800, Math.max(2, s.zoom * Math.exp(-e.deltaY * 0.01)));
      set({ zoom: nz, scrollX: Math.max(0, tMouse * nz - mx) });
      return;
    }
    const dx = e.shiftKey ? e.deltaY : e.deltaX;
    if (Math.abs(dx) > 0) set({ scrollX: Math.max(0, Math.min(contentW - viewW + 200, s.scrollX + dx)) });
  };

  // ---------- pointer editing ----------
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    setMenu(null);
    setTrackMenu(null);
    const target = e.target as HTMLElement;
    const clipEl = target.closest('[data-clip]') as HTMLElement | null;
    const s = useStore.getState();
    const t = tAt(e.clientX);
    if (!clipEl) {
      if (!e.shiftKey) set({ selection: [] });
      setDrag({ kind: 'marquee', x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY });
      if (tool !== 'blade') s.setPlayhead(snapFrame(t, p.fps));
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    const clipId = clipEl.dataset.clip!;
    const clip = s.project.clips.find((c) => c.id === clipId)!;
    const track = s.project.tracks.find((x) => x.id === clip.trackId)!;
    if (track.locked) return;
    // linked partners, without clips on locked tracks (those never move or trim)
    const lockedTracks = new Set(s.project.tracks.filter((x) => x.locked).map((x) => x.id));
    const unlockedLinked = (ids: string[]) => withLinked(s.project, ids).filter((id) => !lockedTracks.has(s.project.clips.find((x) => x.id === id)?.trackId || ''));
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const fade = target.closest('[data-fade]') as HTMLElement | null;
    if (fade) {
      s.beginEdit();
      setDrag({ kind: 'fade', clipId, which: fade.dataset.fade as 'in' | 'out' });
      return;
    }
    if (target.closest('[data-trans]')) {
      s.beginEdit();
      setDrag({ kind: 'trans', clipId });
      return;
    }
    if (tool === 'slip' && e.altKey) {
      // Slide: move the clip between its neighbours (they get trimmed to fit)
      if (!s.selection.includes(clipId)) s.selectClip(clipId, false);
      s.beginEdit();
      setDrag({ kind: 'slide', clipId, startX: e.clientX, ids: unlockedLinked([clipId]) });
      return;
    }
    if (tool === 'slip' && clip.kind === 'media') {
      if (!s.selection.includes(clipId)) s.selectClip(clipId, false);
      s.beginEdit();
      setDrag({ kind: 'slip', clipId, startX: e.clientX, ids: unlockedLinked([clipId]) });
      return;
    }
    if (tool === 'blade') {
      const pts = snapping ? snapTime(t, [s.playhead], 8 / zoom).t : t;
      s.splitAt(pts, [clipId]);
      return;
    }
    const vol = target.closest('[data-vol]') as SVGElement | null;
    if (vol && (tool === 'select' || tool === 'trim')) {
      if (!s.selection.includes(clipId)) s.selectClip(clipId, false);
      if (e.altKey) {
        // Alt+click on the volume line: add a keyframe with the current value
        const lt = Math.min(clip.duration, Math.max(0, snapFrame(t - clip.start, p.fps)));
        const v = propAt(clip, 'volume', clip.start + lt);
        s.commit((pr) => ({ ...pr, clips: pr.clips.map((x) => (x.id === clipId ? setKeyframe(x, 'volume', lt, v) : x)) }));
        return;
      }
      const bandH = Number(vol.dataset.vol) || 30;
      s.beginEdit();
      setDrag({ kind: 'vol', clipId, startY: e.clientY, pxPerDb: bandH / (VOL_MAX_DB - VOL_MIN_DB) });
      return;
    }
    const edge = target.closest('[data-edge]') as HTMLElement | null;
    if (!s.selection.includes(clipId) || e.shiftKey) s.selectClip(clipId, e.shiftKey);
    if (edge && e.altKey) {
      // Roll: Alt+drag an edit point (two touching clips) moves the cut
      const side = edge.dataset.edge as 'l' | 'r';
      const locked = new Set(s.project.tracks.filter((x) => x.locked).map((x) => x.id));
      const trackOf = (id: string) => s.project.clips.find((x) => x.id === id)?.trackId || '';
      const pairs = rollPairs(s.project.clips, clipId, side).filter((pr) => !locked.has(trackOf(pr.left)));
      if (pairs.length) {
        s.beginEdit();
        setDrag({ kind: 'roll', clipId, startX: e.clientX, cut: side === 'r' ? clipEnd(clip) : clip.start, pairs, ids: pairs.flatMap((pr) => [pr.left, pr.right]) });
        return;
      }
    }
    if (edge) {
      s.beginEdit();
      setDrag({ kind: 'trim', clipId, edge: edge.dataset.edge as 'l' | 'r', startX: e.clientX, ripple: tool === 'trim' });
      return;
    }
    const sel = useStore.getState().selection;
    const ids = unlockedLinked(sel.includes(clipId) ? sel : [clipId]);
    s.beginEdit();
    setDrag({ kind: 'move', clipId, startX: e.clientX, startY: e.clientY, ids, dupe: e.altKey, linkMap: new Map() });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const t = tAt(e.clientX);
    setHoverT(t);
    if (!drag) return;
    const s = useStore.getState();
    const tol = snapping ? 8 / zoom : 0;
    const fps = p.fps;
    if (drag.kind === 'marquee') {
      setDrag({ ...drag, x1: e.clientX, y1: e.clientY });
      return;
    }
    const base = s.dragBase;
    if (!base) return;
    if (drag.kind === 'fade') {
      const c = base.clips.find((x) => x.id === drag.clipId)!;
      const v = drag.which === 'in' ? t - c.start : clipEnd(c) - t;
      const val = snapFrame(Math.max(0, Math.min(c.duration / 2, v)), fps);
      const lockedT = new Set(base.tracks.filter((x) => x.locked).map((x) => x.id));
      s.previewEdit((b) => ({ ...b, clips: b.clips.map((x) => (x.id === c.id || (c.linkId && x.linkId === c.linkId && !lockedT.has(x.trackId)) ? { ...x, [drag.which === 'in' ? 'fadeIn' : 'fadeOut']: val } : x)) }));
      return;
    }
    if (drag.kind === 'slip') {
      // Slip: keep the clip where it is, but change which part of the source it shows
      const c = base.clips.find((x) => x.id === drag.clipId)!;
      const m = base.media.find((x) => x.id === c.mediaId);
      const srcLen = m && m.kind !== 'image' ? m.duration : Infinity;
      const ids = new Set(drag.ids);
      let d = -((e.clientX - drag.startX) / zoom) * c.speed;
      const group = base.clips.filter((x) => ids.has(x.id));
      const minD = Math.max(...group.map((x) => -x.in));
      const maxD = Math.min(...group.map((x) => srcLen - srcDurationOf(x) - x.in));
      d = Math.max(minD, Math.min(maxD, Math.round(d * fps) / fps));
      s.previewEdit((b) => ({ ...b, clips: b.clips.map((x) => (ids.has(x.id) ? { ...x, in: Math.max(0, x.in + d) } : x)) }));
      setHint({ x: e.clientX, y: e.clientY, text: `Slip ${d >= 0 ? '+' : '−'}${formatTC(Math.abs(d), fps)}  ·  in ${formatTC(c.in + d, fps)}` });
      return;
    }
    if (drag.kind === 'trans') {
      const c = base.clips.find((x) => x.id === drag.clipId)!;
      if (!c.transitionIn) return;
      const max = Math.max(1 / fps, c.duration / 2);
      const v = snapFrame(Math.max(1 / fps, Math.min(max, t - c.start)), fps);
      s.previewEdit((b) => ({ ...b, clips: b.clips.map((x) => (x.id === c.id ? { ...x, transitionIn: { ...x.transitionIn!, duration: v } } : x)) }));
      setHint({ x: e.clientX, y: e.clientY, text: `${c.transitionIn.type} ${v.toFixed(2)}s` });
      return;
    }
    const srcOf = (c: Clip) => maxSourceDuration(c, base.media.find((m) => m.id === c.mediaId));
    const signTC = (d: number) => `${d >= 0 ? '+' : '−'}${formatTC(Math.abs(d), fps)}`;
    if (drag.kind === 'roll') {
      let nt = drag.cut + (e.clientX - drag.startX) / zoom;
      let snapAt: number | null = null;
      if (tol) { const r = snapTime(nt, snapPoints(new Set(drag.ids)), tol); if (r.snapped) { nt = r.t; snapAt = r.t; } }
      if (snapAt == null) nt = snapFrame(nt, fps);
      const res = rollEdit(base.clips, drag.pairs, nt - drag.cut, fps, srcOf);
      s.previewEdit((b) => ({ ...b, clips: res.clips }));
      setSnapLine(snapAt != null && Math.abs(drag.cut + res.delta - snapAt) < 1e-6 ? snapAt : null);
      setHint({ x: e.clientX, y: e.clientY, text: `Roll ${signTC(res.delta)}${drag.pairs.length > 1 ? `  ·  ${drag.pairs.length} tracks` : ''}` });
      return;
    }
    if (drag.kind === 'slide') {
      const c = base.clips.find((x) => x.id === drag.clipId)!;
      const group = base.clips.filter((x) => drag.ids.includes(x.id));
      let dt = (e.clientX - drag.startX) / zoom;
      let snapAt: number | null = null;
      if (tol) {
        // neighbours' touching edges move with the slide, so don't snap to them
        const excl = new Set(drag.ids);
        for (const g of group) for (const x of base.clips) if (x.trackId === g.trackId && (Math.abs(clipEnd(x) - g.start) < 1e-3 || Math.abs(x.start - clipEnd(g)) < 1e-3)) excl.add(x.id);
        const pts = snapPoints(excl);
        const a = snapTime(c.start + dt, pts, tol), b = snapTime(clipEnd(c) + dt, pts, tol);
        if (a.snapped && (!b.snapped || Math.abs(a.t - c.start - dt) <= Math.abs(b.t - clipEnd(c) - dt))) { dt = a.t - c.start; snapAt = a.t; }
        else if (b.snapped) { dt = b.t - clipEnd(c); snapAt = b.t; }
      }
      if (snapAt == null) dt = snapFrame(dt, fps);
      const res = slideEdit(base.clips, drag.ids, dt, fps, srcOf);
      s.previewEdit((b) => ({ ...b, clips: res.clips }));
      setSnapLine(snapAt != null && Math.abs(res.delta - dt) < 1e-6 ? snapAt : null);
      setHint({ x: e.clientX, y: e.clientY, text: `Slide ${signTC(res.delta)}  ·  start ${formatTC(c.start + res.delta, fps)}` });
      return;
    }
    if (drag.kind === 'vol') {
      const c = base.clips.find((x) => x.id === drag.clipId)!;
      const db = Math.round((-(e.clientY - drag.startY) / drag.pxPerDb) * 10) / 10;
      const kfs = c.keyframes?.volume;
      if (kfs?.length) {
        // keyframed volume: offset the whole curve by the same amount of dB
        const volume = kfs.map((k) => ({ ...k, v: offsetGainDb(k.v, db) }));
        s.previewEdit((b) => ({ ...b, clips: b.clips.map((x) => (x.id === c.id ? { ...x, keyframes: { ...x.keyframes, volume } } : x)) }));
        setHint({ x: e.clientX, y: e.clientY, text: `Volume ${fmtDb(db)} (all keyframes)` });
      } else {
        let g = offsetGainDb(c.volume, db);
        if (snapping && g > 0 && Math.abs(toDb(g)) < 0.35) g = 1; // gentle snap to 0 dB
        s.previewEdit((b) => ({ ...b, clips: b.clips.map((x) => (x.id === c.id ? { ...x, volume: g } : x)) }));
        setHint({ x: e.clientX, y: e.clientY, text: `Volume ${g <= 0 ? '−∞ dB' : fmtDb(toDb(g))}` });
      }
      return;
    }
    if (drag.kind === 'move') {
      const c = base.clips.find((x) => x.id === drag.clipId)!;
      const moving = new Set(drag.ids);
      let dt = (e.clientX - drag.startX) / zoom;
      let snapAt: number | null = null;
      if (tol) {
        const pts = snapPoints(moving);
        const a = snapTime(c.start + dt, pts, tol), b = snapTime(clipEnd(c) + dt, pts, tol);
        if (a.snapped && (!b.snapped || Math.abs(a.t - c.start - dt) <= Math.abs(b.t - clipEnd(c) - dt))) { dt = a.t - c.start; snapAt = a.t; }
        else if (b.snapped) { dt = b.t - clipEnd(c); snapAt = b.t; }
      }
      const minStart = Math.min(...base.clips.filter((x) => moving.has(x.id)).map((x) => x.start));
      dt = Math.max(-minStart, dt);
      if (snapAt == null) dt = snapFrame(dt, fps);
      setSnapLine(snapAt);
      // vertical: move between tracks of the same kind
      const fromTrack = base.tracks.find((x) => x.id === c.trackId)!;
      const sameKind = base.tracks.filter((x) => x.kind === fromTrack.kind);
      const row = rowAt(e.clientY);
      let dIdx = 0;
      if (row && row.track.kind === fromTrack.kind) dIdx = sameKind.findIndex((x) => x.id === row.track.id) - sameKind.findIndex((x) => x.id === fromTrack.id);
      const movedKind = base.clips.filter((x) => moving.has(x.id) && base.tracks.find((tr) => tr.id === x.trackId)?.kind === fromTrack.kind);
      const idxs = movedKind.map((x) => sameKind.findIndex((tr) => tr.id === x.trackId));
      dIdx = Math.max(-Math.min(...idxs), Math.min(sameKind.length - 1 - Math.max(...idxs), dIdx));
      s.previewEdit((b) => {
        let clips = b.clips;
        const newIds = new Map<string, string>();
        if (drag.dupe) {
          // Alt-drag: leave the originals in place and move copies
          // copies are linked to each other, not to the originals (same new link ids on every move)
          const copies = b.clips.filter((x) => moving.has(x.id)).map((x) => {
            const id = Math.random().toString(36).slice(2, 12);
            newIds.set(x.id, id);
            return { ...x, id, linkId: relinkedId(x.linkId, drag.linkMap) };
          });
          clips = [...clips, ...copies];
        }
        const target = new Set(drag.dupe ? [...newIds.values()] : drag.ids);
        clips = clips.map((x) => {
          if (!target.has(x.id)) return x;
          const tr = b.tracks.find((q) => q.id === x.trackId)!;
          let trackId = x.trackId;
          if (tr.kind === fromTrack.kind && dIdx) {
            const list = b.tracks.filter((q) => q.kind === tr.kind);
            const ni = list.findIndex((q) => q.id === x.trackId) + dIdx;
            if (list[ni] && !list[ni].locked) trackId = list[ni].id;
          }
          return { ...x, start: x.start + dt, trackId };
        });
        const relink = new Map<string, string>();
        for (const x of clips.filter((q) => target.has(q.id))) clips = clearRange(clips, x.trackId, x.start, clipEnd(x), target, relink);
        return { ...b, clips };
      });
      return;
    }
    if (drag.kind === 'trim') {
      const c = base.clips.find((x) => x.id === drag.clipId)!;
      const m = base.media.find((x) => x.id === c.mediaId);
      const srcLimit = c.kind === 'media' && m && m.kind !== 'image' ? m.duration : Infinity;
      const minDur = 1 / fps;
      const lockedT = new Set(base.tracks.filter((x) => x.locked).map((x) => x.id));
      const partners = base.clips.filter((x) => x.id === c.id || (c.linkId && x.linkId === c.linkId && !lockedT.has(x.trackId)));
      const partnerIds = new Set(partners.map((x) => x.id));
      let edgeT = drag.edge === 'l' ? c.start : clipEnd(c);
      let nt = edgeT + (e.clientX - drag.startX) / zoom;
      let snapAt: number | null = null;
      if (tol) { const r = snapTime(nt, snapPoints(partnerIds), tol); if (r.snapped) { nt = r.t; snapAt = r.t; } }
      if (snapAt == null) nt = snapFrame(nt, fps);
      // limits from source media and neighbours
      if (drag.edge === 'l') {
        let lo = c.start + timeForSrcOffset(c, -c.in);
        if (!drag.ripple) for (const pc of partners) {
          const prev = base.clips.filter((x) => x.trackId === pc.trackId && !partnerIds.has(x.id) && clipEnd(x) <= pc.start + 1e-6);
          for (const x of prev) lo = Math.max(lo, clipEnd(x));
        }
        nt = Math.max(lo, Math.min(clipEnd(c) - minDur, nt));
      } else {
        let hi = c.start + timeForSrcOffset(c, srcLimit - c.in);
        if (!drag.ripple) for (const pc of partners) {
          const next = base.clips.filter((x) => x.trackId === pc.trackId && !partnerIds.has(x.id) && x.start >= clipEnd(pc) - 1e-6);
          for (const x of next) hi = Math.min(hi, x.start);
        }
        nt = Math.min(hi, Math.max(c.start + minDur, nt));
      }
      setSnapLine(snapAt);
      const delta = nt - edgeT;
      s.previewEdit((b) => {
        let clips = b.clips.map((x) => {
          if (!partnerIds.has(x.id)) return x;
          if (drag.edge === 'l') {
            if (Math.abs(x.start - c.start) > 1e-3) return x;
            const h = headShift(x, delta); // in point, keyframes and speed ramp follow the head
            if (drag.ripple) return { ...x, ...h, in: Math.max(0, h.in), duration: x.duration - delta };
            return { ...x, ...h, start: x.start + delta, in: Math.max(0, h.in), duration: x.duration - delta };
          }
          if (Math.abs(clipEnd(x) - clipEnd(c)) > 1e-3) return x;
          return { ...x, duration: x.duration + delta };
        });
        if (drag.ripple) {
          const tracks = new Set(partners.map((x) => x.trackId));
          const from = drag.edge === 'l' ? c.start : clipEnd(c);
          const shift = drag.edge === 'l' ? -delta : delta;
          clips = clips.map((x) => (tracks.has(x.trackId) && !partnerIds.has(x.id) && x.start >= from - 1e-6 ? { ...x, start: Math.max(0, x.start + shift) } : x));
        }
        return { ...b, clips };
      });
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const s = useStore.getState();
    if (drag?.kind === 'marquee') {
      const x0 = Math.min(drag.x0, drag.x1), x1 = Math.max(drag.x0, drag.x1);
      const y0 = Math.min(drag.y0, drag.y1), y1 = Math.max(drag.y0, drag.y1);
      if (x1 - x0 > 4 || y1 - y0 > 4) {
        const t0 = tAt(x0), t1 = tAt(x1);
        const r = lanesRef.current!.getBoundingClientRect();
        const hitRows = rows.filter((row) => row.y + r.top < y1 && row.y + row.h + r.top > y0).map((row) => row.track.id);
        const ids = s.project.clips.filter((c) => hitRows.includes(c.trackId) && c.start < t1 && clipEnd(c) > t0).map((c) => c.id);
        set({ selection: e.shiftKey ? [...new Set([...s.selection, ...ids])] : ids });
      }
    } else if (drag && drag.kind !== 'scrub') {
      s.endEdit();
    }
    setDrag(null);
    setSnapLine(null);
    setHint(null);
  };

  // ---------- drop from media pool ----------
  const onDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('application/x-myvideo-media') || e.dataTransfer.types.includes('application/x-myvideo-effect')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setHoverT(tAt(e.clientX));
    }
  };
  const onDrop = (e: React.DragEvent) => {
    const s = useStore.getState();
    const t = snapping ? snapTime(tAt(e.clientX), snapPoints(new Set()), 10 / zoom).t : tAt(e.clientX);
    const row = rowAt(e.clientY);
    const mediaId = e.dataTransfer.getData('application/x-myvideo-media');
    if (mediaId) {
      e.preventDefault();
      for (const id of mediaId.split(',')) {
        const before = projectDuration(useStore.getState().project);
        s.addMediaToTimeline(id, { trackId: row?.track.id, time: id === mediaId.split(',')[0] ? t : before });
      }
      return;
    }
    const fx = e.dataTransfer.getData('application/x-myvideo-effect');
    if (fx) {
      e.preventDefault();
      const [kind, value] = fx.split(':');
      if (kind === 'transition') {
        // apply to the clip under the cursor (at its start)
        const c = s.project.clips.find((x) => x.trackId === row?.track.id && t >= x.start && t < clipEnd(x));
        if (c) s.setTransition(c.id, { type: value as any, duration: Math.min(1, c.duration / 2) });
      } else if (kind === 'title') s.addTitle(t, row?.track.kind === 'video' ? row.track.id : undefined, JSON.parse(decodeURIComponent(value)));
      else if (kind === 'solid') s.addSolid(value, t);
      else if (kind === 'adjustment') s.addAdjustment(t);
    }
  };

  const onContextMenu = (e: React.MouseEvent) => {
    const clipEl = (e.target as HTMLElement).closest('[data-clip]') as HTMLElement | null;
    e.preventDefault();
    if (!clipEl) {
      // empty track area: track menu (close gaps)
      const row = rowAt(e.clientY);
      setMenu(null);
      setTrackMenu(row ? { x: e.clientX, y: e.clientY, trackId: row.track.id, t: tAt(e.clientX) } : null);
      return;
    }
    setTrackMenu(null);
    const id = clipEl.dataset.clip!;
    if (!useStore.getState().selection.includes(id)) useStore.getState().selectClip(id, false);
    setMenu({ x: e.clientX, y: e.clientY, clipId: id });
  };

  const fitZoom = () => set({ zoom: Math.max(2, (viewW - 40) / Math.max(10, duration)), scrollX: 0 });

  const cursor = tool === 'blade' ? 'crosshair' : tool === 'slip' ? 'col-resize' : undefined;

  return (
    <div className={`timeline ${compact ? 'compact' : ''}`}>
      <TimelineToolbar onFit={fitZoom} />
      <div className="tl-top">
        <div className="tl-corner" style={{ width: HEADER_W }}>
          <TimecodeDisplay />
        </div>
        <Ruler viewW={viewW} />
      </div>
      <div className="tl-scroll">
        <div className="tl-inner" style={{ height: totalH }}>
          <div className="tl-headers" style={{ width: HEADER_W }}>
            {rows.map((r) => <TrackHeader key={r.track.id} row={r} onMenu={(e) => { e.preventDefault(); setMenu(null); setTrackMenu({ x: e.clientX, y: e.clientY, trackId: r.track.id, t: null }); }} />)}
            <div className="tl-add-tracks" style={{ top: totalH - 34 }}>
              <button onClick={() => useStore.getState().addTrack('video')}>+ Video</button>
              <button onClick={() => useStore.getState().addTrack('audio')}>+ Audio</button>
            </div>
          </div>
          <div
            className={`tl-lanes tool-${tool}`}
            ref={(el) => { (lanesRef as any).current = el; (viewRef as any).current = el; }}
            style={{ cursor }}
            onWheel={onWheel}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerLeave={() => setHoverT(null)}
            onDragOver={onDragOver}
            onDrop={onDrop}
            onContextMenu={onContextMenu}
          >
            {rows.map((r) => (
              <div key={r.track.id} className={`tl-lane ${r.track.kind} ${r.track.locked ? 'locked' : ''} ${r.track.muted ? 'muted' : ''}`} style={{ top: r.y, height: r.h }} />
            ))}
            {p.clips.length === 0 && <div className="tl-empty">Drag clips here from the Media Pool (or double-click a clip to open it in the Source viewer and press F9)</div>}
            <ClipsLayer rows={rows} p={p} zoom={zoom} scrollX={scrollX} viewW={viewW} selection={selection} waveforms={waveforms} />
            {p.markers.map((m) => (
              <div key={m.id} className="tl-marker-line" style={{ left: m.time * zoom - scrollX, background: m.color }} />
            ))}
            <InOutShade zoom={zoom} scrollX={scrollX} />
            {snapLine != null && <div className="tl-snap" style={{ left: snapLine * zoom - scrollX }} />}
            {tool === 'blade' && hoverT != null && <div className="tl-blade" style={{ left: hoverT * zoom - scrollX }} />}
            <Playhead zoom={zoom} scrollX={scrollX} />
            {drag?.kind === 'marquee' && <Marquee d={drag} lanes={lanesRef.current} />}
          </div>
        </div>
      </div>
      <HScroll contentW={contentW} viewW={viewW} />
      {menu && <ClipMenu {...menu} onClose={() => setMenu(null)} />}
      {trackMenu && <TrackMenu {...trackMenu} onClose={() => setTrackMenu(null)} />}
      {hint && <div className="tl-hint" style={{ left: hint.x + 14, top: hint.y - 30 }}>{hint.text}</div>}
    </div>
  );
}

function Marquee({ d, lanes }: { d: { x0: number; y0: number; x1: number; y1: number }; lanes: HTMLDivElement | null }) {
  if (!lanes) return null;
  const r = lanes.getBoundingClientRect();
  const x = Math.min(d.x0, d.x1) - r.left, y = Math.min(d.y0, d.y1) - r.top;
  const w = Math.abs(d.x1 - d.x0), h = Math.abs(d.y1 - d.y0);
  if (w < 4 && h < 4) return null;
  return <div className="tl-marquee" style={{ left: x, top: y, width: w, height: h }} />;
}

function ClipsLayer({ rows, p, zoom, scrollX, viewW, selection, waveforms }: { rows: Row[]; p: Project; zoom: number; scrollX: number; viewW: number; selection: string[]; waveforms: Record<string, number[]> }) {
  const sel = new Set(selection);
  const t0 = scrollX / zoom - 1, t1 = (scrollX + viewW) / zoom + 1;
  return (
    <>
      {rows.map((r) =>
        p.clips
          .filter((c) => c.trackId === r.track.id && clipEnd(c) > t0 && c.start < t1)
          .map((c) => (
            <ClipView key={c.id} clip={c} row={r} zoom={zoom} scrollX={scrollX} viewW={viewW} selected={sel.has(c.id)}
              media={c.mediaId ? p.media.find((m) => m.id === c.mediaId) : undefined} wave={c.mediaId ? waveforms[c.mediaId] : undefined} />
          )),
      )}
    </>
  );
}

const LABEL_COLORS: Record<string, string> = { video: '#3b6fa8', audio: '#3f8f5f', title: '#8a5bb5', solid: '#a8743b', adjustment: '#6b6b7a', image: '#4a7f9a' };

function ClipView({ clip: c, row, zoom, scrollX, viewW, selected, media, wave }: { clip: Clip; row: Row; zoom: number; scrollX: number; viewW: number; selected: boolean; media?: MediaItem; wave?: number[] }) {
  const x = c.start * zoom - scrollX;
  const w = Math.max(2, c.duration * zoom);
  const kind = row.track.kind === 'audio' ? 'audio' : c.kind === 'media' ? (media?.kind === 'image' ? 'image' : 'video') : c.kind;
  const color = c.label || LABEL_COLORS[kind];
  const missing = media && (media.status === 'missing' || media.status === 'error');
  return (
    <div
      data-clip={c.id}
      className={`clip ${kind} ${selected ? 'selected' : ''} ${c.enabled ? '' : 'disabled'} ${missing ? 'missing' : ''}`}
      style={{ left: x, width: w, top: row.y + 2, height: row.h - 4, ['--clip-color' as any]: color }}
    >
      {kind === 'video' || kind === 'image' ? <Thumbs clip={c} media={media} w={w} h={row.h - 20} x={x} viewW={viewW} /> : null}
      {kind === 'audio' && wave && media ? <Waveform clip={c} wave={wave} w={w} h={row.h - 18} x={x} viewW={viewW} /> : null}
      {kind === 'audio' && <VolumeLine clip={c} w={w} h={row.h - 4} x={x} viewW={viewW} zoom={zoom} />}
      {kind === 'solid' && <div className="clip-solid" style={{ background: c.solidColor }} />}
      <div className="clip-name">
        {c.linkId && <span className="clip-link">⛓</span>}
        {hasSpeedRamp(c) ? <span className="clip-speed" title="Speed ramp">ramp</span> : c.speed !== 1 && <span className="clip-speed">{Math.round(c.speed * 100)}%</span>}
        {kind === 'title' && 'T  '}
        {c.name}
        {missing && ' (media offline)'}
      </div>
      {c.transitionIn && (
        <div className="clip-transition" style={{ width: Math.min(w, c.transitionIn.duration * zoom) }} title={`${c.transitionIn.type} ${c.transitionIn.duration.toFixed(2)}s`}>
          <div data-trans="1" className="clip-trans-handle" title="Drag to change transition length" />
        </div>
      )}
      {(c.fadeIn > 0 || selected) && <FadeShape dur={c.fadeIn} zoom={zoom} side="in" />}
      {(c.fadeOut > 0 || selected) && <FadeShape dur={c.fadeOut} zoom={zoom} side="out" />}
      {c.keyframes && keyframeTimes(c).map((kt) => <div key={kt} className="clip-kf" style={{ left: (kt - c.start) * zoom - 4 }} />)}
      {w > 18 && <div data-edge="l" className="clip-edge l" style={{ width: EDGE_PX }} />}
      {w > 18 && <div data-edge="r" className="clip-edge r" style={{ width: EDGE_PX }} />}
    </div>
  );
}

const fmtDb = (db: number) => `${db >= 0 ? '+' : '−'}${Math.abs(db).toFixed(1)} dB`;
const VOL_TOP = 15, VOL_BOTTOM = 3;

/**
 * Volume "rubber band" over an audio clip: the clip gain (or its keyframed
 * curve) on a dB scale from VOL_MIN_DB (bottom) to VOL_MAX_DB (top). The wide
 * transparent stroke (data-vol = band height in px) is the drag target.
 */
function VolumeLine({ clip: c, w, h, x, viewW, zoom }: { clip: Clip; w: number; h: number; x: number; viewW: number; zoom: number }) {
  const bandH = Math.max(8, h - 2 - VOL_TOP - VOL_BOTTOM);
  const visL = Math.max(0, -x), visR = Math.min(w, viewW - x);
  if (visR <= visL || w < 6) return null;
  const yOf = (g: number) => {
    const db = g <= 0 ? VOL_MIN_DB : Math.max(VOL_MIN_DB, Math.min(VOL_MAX_DB, toDb(g)));
    return ((VOL_MAX_DB - db) / (VOL_MAX_DB - VOL_MIN_DB)) * bandH;
  };
  const kfs = c.keyframes?.volume?.length ? c.keyframes.volume : null;
  const width = visR - visL;
  let d: string;
  if (!kfs) {
    const y = yOf(c.volume).toFixed(1);
    d = `M0 ${y} L${width.toFixed(1)} ${y}`;
  } else {
    // sample the interpolated curve (linear gain looks curved on a dB scale) plus exact keyframe positions
    const xs: number[] = [];
    for (let px = visL; px < visR; px += 3) xs.push(px);
    xs.push(visR);
    for (const k of kfs) { const px = k.t * zoom; if (px >= visL && px <= visR) xs.push(px, Math.min(visR, px + 0.01)); }
    xs.sort((a, b) => a - b);
    d = 'M' + xs.map((px) => `${(px - visL).toFixed(2)} ${yOf(propAt(c, 'volume', c.start + px / zoom)).toFixed(1)}`).join(' L');
  }
  return (
    <svg className="clip-vol" style={{ left: visL, top: VOL_TOP, width, height: bandH }}>
      <line className="clip-vol-zero" x1={0} x2={width} y1={yOf(1)} y2={yOf(1)} />
      <path className="clip-vol-hit" d={d} data-vol={bandH}>
        <title>Volume: drag up/down to change (keyframes move together) · Alt+click to add a keyframe</title>
      </path>
      <path className="clip-vol-line" d={d} />
      {kfs?.filter((k) => k.t * zoom >= visL - 3 && k.t * zoom <= visR + 3).map((k) => (
        <circle key={k.t} className="clip-vol-kf" cx={k.t * zoom - visL} cy={yOf(k.v)} r={2.5} />
      ))}
    </svg>
  );
}

function FadeShape({ dur, zoom, side }: { dur: number; zoom: number; side: 'in' | 'out' }) {
  const w = dur * zoom;
  return (
    <>
      {w > 1 && (
        <svg className={`clip-fade ${side}`} style={{ width: w }} viewBox="0 0 100 100" preserveAspectRatio="none">
          <path d={side === 'in' ? 'M0 0 L100 0 L0 100 Z' : 'M0 0 L100 0 L100 100 Z'} />
        </svg>
      )}
      <div data-fade={side} className={`fade-handle ${side}`} style={side === 'in' ? { left: Math.max(0, w - 5) } : { right: Math.max(0, w - 5) }} title={`Fade ${side}`} />
    </>
  );
}

function Thumbs({ clip: c, media, w, h, x, viewW }: { clip: Clip; media?: MediaItem; w: number; h: number; x: number; viewW: number }) {
  if (!media?.thumbs || !media.thumbCount) return null;
  const aspect = media.width && media.height ? media.width / media.height : 16 / 9;
  const tw = Math.max(20, h * aspect);
  const count = media.thumbCount;
  const tiles: React.ReactNode[] = [];
  const first = Math.max(0, Math.floor(-x / tw));
  const last = Math.min(Math.ceil(w / tw), Math.ceil((viewW - x) / tw) + 1, first + 80);
  for (let i = first; i < last; i++) {
    const tl = (i * tw) / (w || 1);
    const src = sourceTime(c, c.start + tl * c.duration);
    const idx = media.kind === 'image' ? 0 : Math.min(count - 1, Math.max(0, Math.floor((src / Math.max(0.01, media.duration)) * count)));
    tiles.push(
      <div key={i} className="thumb" style={{ left: i * tw, width: tw, height: h, backgroundImage: `url("${mediaUrl(media.thumbs)}")`, backgroundSize: `${count * tw}px ${h}px`, backgroundPosition: `${-idx * tw}px 0` }} />,
    );
  }
  return <div className="thumbs">{tiles}</div>;
}

function Waveform({ clip: c, wave, w, h, x, viewW }: { clip: Clip; wave: number[]; w: number; h: number; x: number; viewW: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const visL = Math.max(0, -x), visR = Math.min(w, viewW - x);
  const cw = Math.max(1, Math.ceil(visR - visL));
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = cw * dpr;
    cv.height = h * dpr;
    const ctx = cv.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cw, h);
    ctx.fillStyle = 'rgba(190,255,210,0.85)';
    const mid = h / 2;
    const pxPerSec = w / c.duration;
    const g = Math.min(4, c.volume);
    for (let px = 0; px < cw; px++) {
      const tl = (visL + px) / pxPerSec;
      const s0 = sourceTime(c, c.start + tl);
      const s1 = sourceTime(c, c.start + tl + 1 / pxPerSec);
      let m = 0;
      for (let i = Math.floor(s0 * 100); i <= Math.ceil(s1 * 100) && i < wave.length; i++) if (i >= 0 && wave[i] > m) m = wave[i];
      const a = Math.min(1, m * g) * mid;
      ctx.fillRect(px, mid - a, 1, a * 2 || 0.5);
    }
  }, [wave, cw, h, visL, w, c.in, c.start, c.speed, c.speedKeys, c.duration, c.volume]);
  if (visR <= visL) return null;
  return <canvas ref={ref} className="waveform" style={{ left: visL, width: cw, height: h }} />;
}

function Playhead({ zoom, scrollX }: { zoom: number; scrollX: number }) {
  const t = useStore((s) => s.playhead);
  return <div className="tl-playhead" style={{ left: t * zoom - scrollX }} />;
}

function InOutShade({ zoom, scrollX }: { zoom: number; scrollX: number }) {
  const i = useStore((s) => s.inPoint), o = useStore((s) => s.outPoint);
  if (i == null && o == null) return null;
  const a = (i ?? 0) * zoom - scrollX, b = o != null ? o * zoom - scrollX : 1e6;
  return <div className="tl-inout" style={{ left: a, width: Math.max(0, b - a) }} />;
}

function TimecodeDisplay() {
  const t = useStore((s) => s.playhead);
  const fps = useStore((s) => s.project.fps);
  return <div className="tc-display">{formatTC(t, fps)}</div>;
}

function Ruler({ viewW }: { viewW: number }) {
  const zoom = useStore((s) => s.zoom);
  const scrollX = useStore((s) => s.scrollX);
  const fps = useStore((s) => s.project.fps);
  const markers = useStore((s) => s.project.markers);
  const inP = useStore((s) => s.inPoint), outP = useStore((s) => s.outPoint);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = viewW * dpr;
    cv.height = RULER_H * dpr;
    const ctx = cv.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, viewW, RULER_H);
    const steps = [1 / fps, 2 / fps, 5 / fps, 10 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
    const major = steps.find((s) => s * zoom >= 90) || 3600;
    const minor = steps.find((s) => s * zoom >= 12) || major;
    const t0 = scrollX / zoom, t1 = (scrollX + viewW) / zoom;
    ctx.strokeStyle = '#5a5d66';
    ctx.fillStyle = '#9aa0ab';
    ctx.font = '10px -apple-system, Helvetica, sans-serif';
    ctx.beginPath();
    for (let t = Math.floor(t0 / minor) * minor; t <= t1; t += minor) {
      const x = Math.round(t * zoom - scrollX) + 0.5;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      ctx.moveTo(x, RULER_H);
      ctx.lineTo(x, isMajor ? 8 : RULER_H - 6);
      if (isMajor) ctx.fillText(formatTC(t, fps), x + 3, 11);
    }
    ctx.stroke();
  }, [zoom, scrollX, viewW, fps]);
  const onDown = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const s = useStore.getState();
    const go = (cx: number) => s.setPlayhead(snapFrame(Math.max(0, (cx - r.left + useStore.getState().scrollX) / useStore.getState().zoom), fps));
    useStore.setState({ playing: false });
    go(e.clientX);
    const move = (ev: PointerEvent) => go(ev.clientX);
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="tl-ruler" onPointerDown={onDown} style={{ height: RULER_H }}>
      <canvas ref={ref} style={{ width: viewW, height: RULER_H }} />
      {inP != null && <div className="ruler-in" style={{ left: inP * zoom - scrollX }}>I</div>}
      {outP != null && <div className="ruler-out" style={{ left: outP * zoom - scrollX }}>O</div>}
      {markers.map((m) => (
        <div key={m.id} className="ruler-marker" title={m.note || 'Marker (double-click to remove)'} style={{ left: m.time * zoom - scrollX - 5, color: m.color }}
          onPointerDown={(e) => { e.stopPropagation(); useStore.getState().setPlayhead(m.time); }}
          onDoubleClick={(e) => { e.stopPropagation(); useStore.getState().removeMarker(m.id); }}>
          <Icon name="marker" size={11} />
        </div>
      ))}
      <RulerPlayhead />
    </div>
  );
}

function RulerPlayhead() {
  const t = useStore((s) => s.playhead);
  const zoom = useStore((s) => s.zoom);
  const scrollX = useStore((s) => s.scrollX);
  return <div className="ruler-playhead" style={{ left: t * zoom - scrollX - 6 }} />;
}

function HScroll({ contentW, viewW }: { contentW: number; viewW: number }) {
  const scrollX = useStore((s) => s.scrollX);
  const frac = Math.min(1, viewW / contentW);
  const pos = scrollX / Math.max(1, contentW);
  const onDown = (e: React.PointerEvent) => {
    const bar = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const startX = e.clientX, startS = scrollX;
    const move = (ev: PointerEvent) => useStore.setState({ scrollX: Math.max(0, Math.min(contentW - viewW, startS + ((ev.clientX - startX) / bar.width) * contentW)) });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <div className="tl-hscroll" style={{ marginLeft: HEADER_W }} onPointerDown={onDown}>
      <div className="tl-hscroll-thumb" style={{ left: `${pos * 100}%`, width: `${frac * 100}%` }} />
    </div>
  );
}

function TrackHeader({ row, onMenu }: { row: Row; onMenu: (e: React.MouseEvent) => void }) {
  const t = row.track;
  const up = (patch: Partial<Track>) => useStore.getState().updateTrack(t.id, patch);
  return (
    <div className={`track-header ${t.kind}`} style={{ top: row.y, height: row.h }} onContextMenu={onMenu}>
      <div className="th-name">
        <TextField key={t.id} value={t.name} onCommit={(v) => useStore.getState().updateTrack(t.id, { name: v }, false)} />
      </div>
      <div className="th-buttons">
        <IconButton icon={t.locked ? 'lock' : 'unlock'} title={t.locked ? 'Unlock track' : 'Lock track'} active={t.locked} onClick={() => up({ locked: !t.locked })} size={13} />
        {t.kind === 'video' ? (
          <IconButton icon={t.muted ? 'eyeOff' : 'eye'} title="Toggle track visibility" active={t.muted} onClick={() => up({ muted: !t.muted })} size={13} />
        ) : (
          <>
            <button className={`th-btn ${t.muted ? 'on-red' : ''}`} title="Mute" onClick={() => up({ muted: !t.muted })}>M</button>
            <button className={`th-btn ${t.solo ? 'on-yellow' : ''}`} title="Solo" onClick={() => up({ solo: !t.solo })}>S</button>
          </>
        )}
        <IconButton icon="trash" title="Delete track" onClick={() => useStore.getState().removeTrack(t.id)} size={13} />
      </div>
    </div>
  );
}

function TimelineToolbar({ onFit }: { onFit: () => void }) {
  const tool = useStore((s) => s.tool);
  const snapping = useStore((s) => s.snapping);
  const ripple = useStore((s) => s.rippleDelete);
  const zoom = useStore((s) => s.zoom);
  const sel = useStore((s) => s.selection);
  const set = useStore((s) => s.set);
  const st = useStore.getState;
  const trackSize = useStore((s) => s.trackSize);
  return (
    <div className="tl-toolbar">
      <div className="tl-tools">
        <TimelineSwitcher />
        <span className="tl-sep" />
        <IconButton icon="select" title="Selection mode (A) · Alt+drag an edit point between two clips to roll the cut" active={tool === 'select'} onClick={() => set({ tool: 'select' })} />
        <IconButton icon="trim" title="Ripple trim mode (T)" active={tool === 'trim'} onClick={() => set({ tool: 'trim' })} />
        <IconButton icon="blade" title="Blade mode (B)" active={tool === 'blade'} onClick={() => set({ tool: 'blade' })} />
        <button className={`tl-text-btn ${tool === 'slip' ? 'active' : ''}`} title="Slip mode (Y): drag a clip to change which part of the source it shows, without moving it. Alt+drag to slide the clip between its neighbours" onClick={() => set({ tool: 'slip' })}>Slip</button>
        <span className="tl-sep" />
        <IconButton icon="scissors" title="Split at playhead (Cmd+B)" onClick={() => st().splitAt(st().playhead, sel.length ? sel : undefined)} />
        <IconButton icon="magnet" title="Snapping (N)" active={snapping} onClick={() => set({ snapping: !snapping })} />
        <button className={`tl-text-btn ${ripple ? 'active' : ''}`} title="When on, Delete closes the gap (Shift+Delete always ripples)" onClick={() => set({ rippleDelete: !ripple })}>Ripple Delete</button>
        <IconButton icon="link" title="Link / unlink selected clips (Cmd+L)" onClick={() => st().linkToggle(sel)} />
        <IconButton icon="marker" title="Add marker (M)" onClick={() => st().addMarker(st().playhead)} />
        <JobIndicator />
      </div>
      <div className="tl-zoom">
        <button className="tl-text-btn" title="Track height (small / medium / large)" onClick={() => set({ trackSize: ((st().trackSize + 1) % 3) as 0 | 1 | 2 })}>{['S', 'M', 'L'][trackSize]} tracks</button>
        <IconButton icon="zoomOut" title="Zoom out (Cmd+-)" onClick={() => set({ zoom: Math.max(2, zoom / 1.4) })} />
        <input type="range" min={0} max={100} value={(Math.log(zoom / 2) / Math.log(400)) * 100} onChange={(e) => set({ zoom: 2 * Math.pow(400, +e.target.value / 100) })} />
        <IconButton icon="zoomIn" title="Zoom in (Cmd+=)" onClick={() => set({ zoom: Math.min(800, zoom * 1.4) })} />
        <IconButton icon="fit" title="Zoom to fit (Shift+Z)" onClick={onFit} />
      </div>
    </div>
  );
}

function ClipMenu({ x, y, clipId, onClose }: { x: number; y: number; clipId: string; onClose: () => void }) {
  const s = useStore.getState();
  const c = s.project.clips.find((q) => q.id === clipId);
  useEffect(() => {
    const h = () => onClose();
    window.addEventListener('pointerdown', h);
    return () => window.removeEventListener('pointerdown', h);
  }, [onClose]);
  if (!c) return null;
  const sel = s.selection.length ? s.selection : [clipId];
  const item = (label: string, fn: () => void, hint?: string) => (
    <div className="menu-item" onPointerDown={(e) => { e.stopPropagation(); fn(); onClose(); }}>
      <span>{label}</span>{hint && <span className="menu-hint">{hint}</span>}
    </div>
  );
  const labels = ['#3b6fa8', '#3f8f5f', '#b5485b', '#c29a2b', '#8a5bb5', '#2f9c9c', '#b86b2f', ''];
  return (
    <div className="ctx-menu" style={{ left: Math.min(x, window.innerWidth - 230), top: Math.min(y, window.innerHeight - 440) }} onPointerDown={(e) => e.stopPropagation()}>
      {item('Split at Playhead', () => s.splitAt(s.playhead, sel), '⌘B')}
      {item('Delete', () => s.deleteClips(sel, false), '⌫')}
      {item('Ripple Delete', () => s.deleteClips(sel, true), '⇧⌫')}
      {item('Duplicate', () => s.duplicateClips(sel), '⌘D')}
      {item(c.linkId ? 'Unlink' : 'Link Clips', () => s.linkToggle(sel), '⌘L')}
      {item(c.enabled ? 'Disable Clip' : 'Enable Clip', () => s.updateClips(sel, (q) => ({ enabled: !q.enabled })), 'D')}
      <div className="menu-sep" />
      {item('Add Cross Dissolve', () => sel.forEach((id) => s.setTransition(id, { type: 'dissolve', duration: 1 })), '⌘T')}
      {c.transitionIn && item('Remove Transition', () => s.setTransition(clipId, undefined))}
      {item('Fade In/Out 0.5s', () => s.updateClips(sel, () => ({ fadeIn: 0.5, fadeOut: 0.5 })))}
      <div className="menu-sep" />
      {item('Freeze Frame at Playhead (2s)', () => freezeFrame(clipId, s.playhead))}
      {c.kind === 'media' && item('Reverse Clip', () => reverseClip(clipId))}
      {c.kind === 'media' && item('Stabilize Clip', () => stabilizeClip(clipId))}
      {canDetectScenes(s.project, c) && item('Detect Scene Cuts', () => detectSceneCuts(clipId))}
      {silenceSource(s.project, c) && item('Remove Silences', () => removeSilences(clipId))}
      {item('Speed 50%', () => changeSpeed(sel, 0.5))}
      {item('Speed 100%', () => changeSpeed(sel, 1))}
      {item('Speed 200%', () => changeSpeed(sel, 2))}
      {item('Reset Color Grade', () => s.updateClips(sel, () => ({ color: defaultGrade(), nodes: undefined, gradeBypass: undefined })))}
      <div className="menu-sep" />
      <div className="menu-colors">
        {labels.map((l) => (
          <span key={l || 'none'} className="menu-color" style={{ background: l || 'transparent' }} title={l ? 'Clip color' : 'Default color'}
            onPointerDown={(e) => { e.stopPropagation(); s.updateClips(sel, () => ({ label: l || undefined })); onClose(); }} />
        ))}
      </div>
    </div>
  );
}

/** Context menu of a track (header or empty lane area): close the gap under the cursor / every gap. */
function TrackMenu({ x, y, trackId, t, onClose }: { x: number; y: number; trackId: string; t: number | null; onClose: () => void }) {
  const s = useStore.getState();
  const track = s.project.tracks.find((q) => q.id === trackId);
  useEffect(() => {
    const h = () => onClose();
    window.addEventListener('pointerdown', h);
    return () => window.removeEventListener('pointerdown', h);
  }, [onClose]);
  if (!track) return null;
  const gap = t != null ? gapAt(s.project, trackId, t) : null;
  const item = (label: string, fn: () => void, disabled = false) => (
    <div className={`menu-item${disabled ? ' disabled' : ''}`} style={disabled ? { opacity: 0.45, pointerEvents: 'none' } : undefined}
      onPointerDown={(e) => { e.stopPropagation(); fn(); onClose(); }}>
      <span>{label}</span>
    </div>
  );
  return (
    <div className="ctx-menu" data-track-menu={trackId} style={{ left: Math.min(x, window.innerWidth - 230), top: Math.min(y, window.innerHeight - 120) }} onPointerDown={(e) => e.stopPropagation()}>
      {gap && item('Close Gap', () => s.closeGap(trackId, t!), track.locked)}
      {item(`Close All Gaps on ${track.name}`, () => s.closeAllGaps(trackId), track.locked)}
    </div>
  );
}

/** Progress of a running smart-edit analysis (scene cuts / silences). */
function JobIndicator() {
  const job = useJobs((s) => s.job);
  if (!job) return null;
  return (
    <span className="tl-job" title={job.label} style={{ fontSize: 11, opacity: 0.85, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 260, marginLeft: 8 }}>
      {job.label}… {Math.round(job.progress * 100)}%
    </span>
  );
}

/** Change clip speed keeping the same source range (so the clip gets longer/shorter). */
export function changeSpeed(ids: string[], speed: number) {
  const s = useStore.getState();
  const all = new Set(withLinked(s.project, ids));
  s.commit((p) => {
    let clips = p.clips.map((c) => {
      if (!all.has(c.id)) return c;
      const srcDur = srcDurationOf(c);
      const { speedKeys: _ramp, ...rest } = c; // a constant speed turns a ramp off
      return { ...rest, speed, duration: snapFrame(srcDur / speed, p.fps) };
    });
    // overwrite anything the longer clips now cover
    const relink = new Map<string, string>();
    for (const c of clips.filter((q) => all.has(q.id))) clips = clearRange(clips, c.trackId, c.start, clipEnd(c), all, relink);
    return { ...p, clips };
  });
}

/** Apply a speed-ramp shape (points at fractions of the clip; [] = off) to clips and their linked partners, keeping each clip's source range. */
export function changeSpeedRamp(ids: string[], points: [number, number][]) {
  const s = useStore.getState();
  const all = new Set(withLinked(s.project, ids));
  s.commit((p) => {
    let clips = p.clips.map((c) => (all.has(c.id) && c.kind === 'media' ? applySpeedRamp(c, points, p.fps) : c));
    const relink = new Map<string, string>();
    for (const c of clips.filter((q) => all.has(q.id))) clips = clearRange(clips, c.trackId, c.start, clipEnd(c), all, relink);
    return { ...p, clips };
  });
}
