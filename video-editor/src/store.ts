// Global app state (zustand). The project is immutable: every edit produces a
// new Project object, which makes undo/redo a simple stack of snapshots.
import { create } from 'zustand';
import type { Clip, MediaItem, Page, Project, Tool, Track, Transition, TitleData, ColorGrade, Marker, Still } from './types';
import {
  baseClip, clearRange, clipEnd, defaultGrade, defaultTitle, newProject, newTrack, nudgeClips, projectDuration, relinkedId, rippleRemove,
  snapFrame, splitClip, trimToPlayhead, uid, gapAt, trackClips,
} from './model';
import { canDeleteOptimized, canGenerateOptimized, carryMediaState, patchNodeGrade } from './model';
import { closeAllGaps as closeAllGapsIn } from './model';
import {
  activeTimeline, addTimeline, deleteTimelineIn, duplicateTimelineIn, listTimelines, removeMediaEverywhere, renameTimelineIn,
  switchToTimeline, timelineView,
} from './model';
import type { TimelineView } from './model';
import { api } from './api';
import type { OptimizeOptions } from './api';
import { makeSocialVersionIn } from './reframe';
import type { ReframeAnalysis, SocialPresetId, SocialStats } from './reframe';

export interface Toast { id: string; text: string; kind: 'info' | 'error' | 'success' }

interface State {
  project: Project;
  filePath: string | null;
  dirty: boolean;
  past: Project[];
  future: Project[];
  dragBase: Project | null;

  page: Page;
  tool: Tool;
  snapping: boolean;
  rippleDelete: boolean;
  trackSize: 0 | 1 | 2; // timeline track height: small / medium / large
  compareSplit: number | null; // Color page before/after wipe position (0..1), null = off
  colorNode: number; // Color page: index of the node being edited (0 = node 1 = clip.color)
  playhead: number;
  playing: boolean;
  shuttle: number; // J/K/L playback rate
  loop: boolean;
  inPoint: number | null;
  outPoint: number | null;
  selection: string[];
  selectedMedia: string[];
  zoom: number; // pixels per second
  scrollX: number;
  previewScale: number; // 1 = full, 0.5 = half resolution preview
  /** Preview plays proxies / optimized media when available (off = originals, unless the codec can't play). Export always uses originals. */
  useProxies: boolean;
  waveforms: Record<string, number[]>;
  toasts: Toast[];
  showShortcuts: boolean;
  scopes: 'waveform' | 'parade' | 'vectorscope' | 'histogram';
  viewerMode: 'source' | 'timeline';
  sourceMediaId: string | null;
  sourceIn: number | null;
  sourceOut: number | null;

  // generic
  set: (p: Partial<State>) => void;
  toast: (text: string, kind?: Toast['kind']) => void;

  // history
  commit: (fn: (p: Project) => Project) => void;
  /** For continuous controls: live=true previews from a snapshot, live=false finalizes one undo step. */
  liveCommit: (fn: (p: Project) => Project, live?: boolean) => void;
  beginEdit: () => void;
  previewEdit: (fn: (base: Project) => Project) => void;
  endEdit: () => void;
  cancelEdit: () => void;
  undo: () => void;
  redo: () => void;

  // project
  loadProject: (p: Project, path: string | null) => void;
  newProject: () => void;
  updateProjectSettings: (s: Partial<Pick<Project, 'name' | 'width' | 'height' | 'fps' | 'masterVolume'>>, live?: boolean) => void;

  // media
  importPaths: (paths: string[]) => Promise<void>;
  removeMedia: (ids: string[]) => void;
  relinkCheck: () => Promise<void>;
  /** Generate Optimized Media: H.264 playback copies for the given video items (even playable codecs). */
  generateOptimized: (ids: string[]) => Promise<void>;
  /** Delete Optimized Media made on request (required proxies are kept). */
  deleteOptimized: (ids: string[]) => Promise<void>;

  // timeline
  setPlayhead: (t: number) => void;
  togglePlay: () => void;
  /** `speed` plays the source range faster/slower (fit to fill); the clip lasts (srcOut - srcIn) / speed. */
  addMediaToTimeline: (mediaId: string, opts?: { trackId?: string; time?: number; insert?: boolean; srcIn?: number; srcOut?: number; onTop?: boolean; speed?: number }) => void;
  openInSource: (mediaId: string) => void;
  addTitle: (time?: number, trackId?: string, data?: Partial<TitleData>) => void;
  addSolid: (color: string, time?: number) => void;
  addAdjustment: (time?: number) => void;
  updateClip: (id: string, patch: Partial<Clip>, live?: boolean) => void;
  updateClips: (ids: string[], fn: (c: Clip) => Partial<Clip>) => void;
  updateGrade: (id: string, patch: Partial<ColorGrade>, live?: boolean) => void;
  /** Like updateGrade, for color node `node` (0 = node 1 = clip.color). */
  updateNodeGrade: (id: string, node: number, patch: Partial<ColorGrade>, live?: boolean) => void;
  deleteClips: (ids: string[], ripple?: boolean) => void;
  splitAt: (t: number, ids?: string[]) => void;
  /** Move the selected clips (and linked partners) by `frames` frames, overwriting what they land on. */
  nudge: (frames: number) => void;
  /** Trim the start / end of the selected clips under the playhead to the playhead (ripple: close the gap). */
  trimToPlayhead: (edge: 'start' | 'end', ripple: boolean) => void;
  setTransition: (clipId: string, tr: Transition | undefined) => void;
  duplicateClips: (ids: string[]) => void;
  closeGap: (trackId: string, t: number) => void;
  /** Close every gap on a track (ripple left; linked clips follow; never collides or breaks sync with locked tracks). */
  closeAllGaps: (trackId: string) => void;
  linkToggle: (ids: string[]) => void;
  selectClip: (id: string, additive: boolean) => void;
  selectAllAfter: (t: number) => void;

  // tracks
  addTrack: (kind: 'video' | 'audio') => void;
  removeTrack: (id: string) => void;
  updateTrack: (id: string, patch: Partial<Track>, live?: boolean) => void;

  // timelines (the active one is project.tracks/clips/markers; see model.ts)
  newTimeline: (name?: string) => void;
  duplicateTimeline: (id?: string) => void;
  renameTimeline: (id: string, name: string) => void;
  deleteTimeline: (id: string) => void;
  switchTimeline: (id: string) => void;
  /**
   * Social version of the active timeline (one undo step): a copy at the preset's
   * size, made active, with visual clips zoomed to cover and placed on their
   * subject. `analyses` (clip id of the active timeline → smart reframe analysis)
   * comes from src/socialVersion.ts; without it clips are centred. Keeps the playhead.
   */
  makeSocialVersion: (preset: SocialPresetId, analyses?: Map<string, ReframeAnalysis>) => SocialStats | null;

  // markers
  addMarker: (t: number) => void;
  updateMarker: (id: string, patch: Partial<Marker>) => void;
  removeMarker: (id: string) => void;

  // luts
  addStill: (still: Still) => void;
  removeStill: (id: string) => void;
  renameStill: (id: string, name: string) => void;
  addLut: (ref: { id: string; name: string; path?: string; builtin?: boolean }) => void;
}

const HISTORY_LIMIT = 200;

/** Optimized media: half the source size, at most 1920 wide, a keyframe on every frame (smooth scrubbing). */
export const OPTIMIZE_OPTIONS: OptimizeOptions = { maxWidth: 1920, scale: 0.5, gop: 1 };

/** `p` with the current proxy / file state of its media items (see carryMediaState). */
function withMediaOf(p: Project, current: Project): Project {
  const media = carryMediaState(p.media, current.media, p.removedMedia);
  return media === p.media ? p : { ...p, media };
}

/** Every clip id that should move/delete together with `ids` (linked audio/video). */
export function withLinked(p: Project, ids: string[]): string[] {
  const set = new Set(ids);
  const links = new Set(p.clips.filter((c) => set.has(c.id) && c.linkId).map((c) => c.linkId));
  for (const c of p.clips) if (c.linkId && links.has(c.linkId)) set.add(c.id);
  return [...set];
}

/**
 * Commit a timeline swap: `fn` gets the outgoing timeline's view (playhead,
 * in/out) to remember; afterwards playback stops, the selection is cleared and
 * the incoming timeline's view (`target`, default playhead 0) is restored.
 */
function timelineCommit(fn: (p: Project, view: TimelineView) => Project, target: TimelineView) {
  const s = useStore.getState();
  const view: TimelineView = { playhead: s.playhead, inPoint: s.inPoint, outPoint: s.outPoint };
  const before = s.project;
  s.commit((p) => fn(p, view));
  if (useStore.getState().project === before) return;
  useStore.setState({
    playing: false, shuttle: 1, selection: [], colorNode: 0, scrollX: 0, viewerMode: 'timeline',
    playhead: target.playhead ?? 0, inPoint: target.inPoint ?? null, outPoint: target.outPoint ?? null,
  });
}

export const useStore = create<State>((set, get) => ({
  project: newProject(),
  filePath: null,
  dirty: false,
  past: [],
  future: [],
  dragBase: null,
  page: 'edit',
  tool: 'select',
  snapping: true,
  rippleDelete: false,
  trackSize: 1,
  compareSplit: null,
  colorNode: 0,
  playhead: 0,
  playing: false,
  shuttle: 1,
  loop: false,
  inPoint: null,
  outPoint: null,
  selection: [],
  selectedMedia: [],
  zoom: 60,
  scrollX: 0,
  previewScale: 1,
  useProxies: true,
  waveforms: {},
  toasts: [],
  showShortcuts: false,
  scopes: 'parade',
  viewerMode: 'timeline',
  sourceMediaId: null,
  sourceIn: null,
  sourceOut: null,

  set: (p) => set(p as State),
  toast: (text, kind = 'info') => {
    const id = uid();
    set((s) => ({ toasts: [...s.toasts, { id, text, kind }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 7000 : 3500);
  },

  commit: (fn) => {
    if (get().dragBase) get().endEdit(); // finalize any pending live edit first
    const s = get();
    const next = fn(s.project);
    if (next === s.project) return;
    set({ project: next, past: [...s.past.slice(-HISTORY_LIMIT), s.project], future: [], dirty: true });
  },
  liveCommit: (fn, live) => {
    const s = get();
    if (live) {
      if (!s.dragBase) set({ dragBase: s.project });
      get().previewEdit(fn);
      return;
    }
    if (s.dragBase) { get().previewEdit(fn); get().endEdit(); }
    else get().commit(fn);
  },
  beginEdit: () => {
    if (get().dragBase) get().endEdit(); // close a session that never finished (no empty history entry)
    set((s) => ({ dragBase: s.project }));
  },
  previewEdit: (fn) => {
    const base = get().dragBase;
    if (!base) return;
    set({ project: withMediaOf(fn(base), get().project) });
  },
  endEdit: () => {
    const s = get();
    if (!s.dragBase) return;
    if (s.dragBase !== s.project) set({ past: [...s.past.slice(-HISTORY_LIMIT), s.dragBase], future: [], dirty: true });
    set({ dragBase: null });
  },
  cancelEdit: () => {
    const s = get();
    if (s.dragBase) set({ project: withMediaOf(s.dragBase, s.project), dragBase: null });
  },
  undo: () => {
    if (get().dragBase) get().endEdit(); // a pending live edit becomes the step that is undone
    const s = get();
    if (!s.past.length) return;
    const prev = s.past[s.past.length - 1];
    set({ project: withMediaOf(prev, s.project), past: s.past.slice(0, -1), future: [s.project, ...s.future], dirty: true });
  },
  redo: () => {
    if (get().dragBase) get().endEdit();
    const s = get();
    if (!s.future.length) return;
    const [next, ...rest] = s.future;
    set({ project: withMediaOf(next, s.project), future: rest, past: [...s.past, s.project], dirty: true });
  },

  loadProject: (p, path) => {
    set({ project: p, filePath: path, dirty: false, past: [], future: [], selection: [], playhead: 0, playing: false, waveforms: {} });
    // regenerate waveforms + check files
    for (const m of p.media) {
      if ((m.kind === 'audio' || m.hasAudio) && api.available) {
        api.waveform(m.path).then((w) => set((s) => ({ waveforms: { ...s.waveforms, [m.id]: w } }))).catch(() => {});
      }
    }
    get().relinkCheck();
  },
  newProject: () => get().loadProject(newProject(), null),
  updateProjectSettings: (st, live?: boolean) => get().liveCommit((p) => ({ ...p, ...st }), live),

  importPaths: async (paths) => {
    const existing = new Set(get().project.media.map((m) => m.path));
    for (const path of paths) {
      if (existing.has(path)) continue;
      const id = uid();
      const name = path.split(/[\\/]/).pop() || path;
      const placeholder: MediaItem = {
        id, path, name, kind: 'video', duration: 0, width: 0, height: 0, fps: 0, hasAudio: false,
        videoCodec: null, audioCodec: null, size: 0, needsProxy: false, status: 'loading',
      };
      // media pool changes are not undoable (like a real NLE's media pool)
      set((s) => ({ project: { ...s.project, media: [...s.project.media, placeholder] }, dirty: true }));
      const patch = (m: Partial<MediaItem>) =>
        set((s) => ({ project: { ...s.project, media: s.project.media.map((x) => (x.id === id ? { ...x, ...m } : x)) } }));
      try {
        const info = await api.probe(path);
        if (info.kind === 'unknown') throw new Error('Unsupported file');
        patch({ ...info, kind: info.kind as MediaItem['kind'], status: info.needsProxy ? 'proxy' : 'ready' });
        if (info.kind !== 'audio') {
          const count = info.kind === 'image' ? 1 : 12;
          api.thumbnails(path, info.duration, count).then((t) => patch({ thumbs: t, thumbCount: count })).catch(() => {});
        }
        if (info.hasAudio || info.kind === 'audio') {
          api.waveform(path).then((w) => set((s) => ({ waveforms: { ...s.waveforms, [id]: w } }))).catch(() => {});
        }
        if (info.needsProxy) {
          get().toast(`${name}: creating an optimized playback copy (codec ${info.videoCodec || info.audioCodec})`);
          const proxyPath = await api.proxy(id, path, info.duration);
          patch({ proxyPath, status: 'ready', progress: undefined });
        }
      } catch (e: any) {
        patch({ status: 'error', error: String(e?.message || e) });
        get().toast(`Could not import ${name}: ${e?.message || e}`, 'error');
      }
    }
  },
  removeMedia: (ids) => {
    const set_ = new Set(ids);
    // clips using the media are removed on every timeline, not just the active one
    get().commit((p) => removeMediaEverywhere(p, set_));
    set((s) => ({ selectedMedia: [], selection: s.selection.filter((id) => s.project.clips.some((c) => c.id === id)) }));
  },
  relinkCheck: async () => {
    if (!api.available) return;
    const patch = (id: string, m: Partial<MediaItem>) =>
      set((s) => ({ project: { ...s.project, media: s.project.media.map((x) => (x.id === id ? { ...x, ...m } : x)) } }));
    // the codec can't be previewed without a proxy: (re)make the required one
    const makeProxy = (m: MediaItem) => {
      patch(m.id, { status: 'proxy', progress: 0 });
      api.proxy(m.id, m.path, m.duration)
        .then((proxyPath) => patch(m.id, { proxyPath, status: 'ready', progress: undefined }))
        .catch((e: any) => patch(m.id, { status: 'error', error: String(e?.message || e), progress: undefined }));
    };
    for (const m of get().project.media) {
      const ok = await api.exists(m.path);
      if (!ok) patch(m.id, { status: 'missing' });
      // A proxy / optimized media file that is gone (cache cleared, other machine):
      // fall back to the original instead of failing to play.
      if (m.proxyPath && !(await api.exists(m.proxyPath))) {
        patch(m.id, { proxyPath: undefined, proxyOptional: undefined });
        if (ok && m.needsProxy) makeProxy(m);
      } else if (ok && m.needsProxy && !m.proxyPath) {
        // saved while its required proxy was still being made
        makeProxy(m);
      }
    }
  },
  generateOptimized: async (ids) => {
    const todo = get().project.media.filter((m) => ids.includes(m.id) && canGenerateOptimized(m));
    if (!todo.length) { get().toast('Optimized media can be generated for video clips that have none yet'); return; }
    const patch = (id: string, m: Partial<MediaItem>) =>
      set((s) => ({ project: { ...s.project, media: s.project.media.map((x) => (x.id === id ? { ...x, ...m } : x)) } }));
    get().toast(todo.length === 1 ? `Generating optimized media for ${todo[0].name}` : `Generating optimized media for ${todo.length} clips`);
    for (const m of todo) {
      patch(m.id, { status: 'proxy', progress: 0 });
      try {
        const proxyPath = await api.optimize(m.id, m.path, m.duration, OPTIMIZE_OPTIONS);
        patch(m.id, { proxyPath, proxyOptional: true, status: 'ready', progress: undefined });
        set({ dirty: true });
      } catch (e: any) {
        // the original still plays: just report it
        patch(m.id, { status: 'ready', progress: undefined });
        get().toast(`Could not optimize ${m.name}: ${e?.message || e}`, 'error');
      }
    }
  },
  deleteOptimized: async (ids) => {
    const todo = get().project.media.filter((m) => ids.includes(m.id) && canDeleteOptimized(m));
    if (!todo.length) return;
    for (const m of todo) {
      set((s) => ({ project: { ...s.project, media: s.project.media.map((x) => (x.id === m.id ? { ...x, proxyPath: undefined, proxyOptional: undefined } : x)) }, dirty: true }));
      // the file may be shared with another item of the same source: only delete it when nothing uses it
      if (!get().project.media.some((x) => x.proxyPath === m.proxyPath)) await api.deleteOptimized(m.proxyPath!).catch(() => false);
    }
    get().toast(todo.length === 1 ? `Deleted optimized media for ${todo[0].name}` : `Deleted optimized media for ${todo.length} clips`);
  },

  setPlayhead: (t) => set({ playhead: Math.max(0, t) }),
  togglePlay: () => set((s) => ({ playing: !s.playing, shuttle: 1 })),

  addMediaToTimeline: (mediaId, opts = {}) => {
    const s = get();
    const p = s.project;
    const m = p.media.find((x) => x.id === mediaId);
    if (!m || m.status === 'loading' || m.status === 'error') return;
    const fps = p.fps;
    const isVisual = m.kind !== 'audio';
    const start = snapFrame(opts.time ?? projectDuration(p), fps);
    const srcIn = Math.max(0, opts.srcIn ?? 0);
    const srcOut = opts.srcOut ?? (m.kind === 'image' ? srcIn + 5 : m.duration);
    const speed = opts.speed && opts.speed > 0 && m.kind !== 'image' ? opts.speed : 1;
    const dur = snapFrame(Math.max(1 / fps, (srcOut - srcIn) / speed), fps) || 5;
    const freeOn = (tid: string) => !p.clips.some((c) => c.trackId === tid && c.start < start + dur - 1e-6 && clipEnd(c) > start + 1e-6);
    // a locked target track is treated like an unknown one (falls back to a free track)
    let vTrack = p.tracks.find((t) => t.id === opts.trackId && t.kind === 'video' && !t.locked) || [...p.tracks].reverse().find((t) => t.kind === 'video' && !t.locked);
    let aTrack = p.tracks.find((t) => t.id === opts.trackId && t.kind === 'audio' && !t.locked) || p.tracks.find((t) => t.kind === 'audio' && !t.locked);
    let extraTrack: Track | null = null;
    if (opts.onTop && isVisual) {
      // "Place on top": the lowest video track above which the range is free, or a new track
      const vts = p.tracks.filter((t) => t.kind === 'video');
      const free = [...vts].reverse().find((t) => !t.locked && freeOn(t.id) && t.id !== vts[vts.length - 1].id);
      if (free) vTrack = free;
      else { extraTrack = newTrack('video', vts.length + 1); vTrack = extraTrack; }
    }
    const linkId = isVisual && m.hasAudio ? uid() : undefined;
    const newClips: Clip[] = [];
    const inP = m.kind === 'image' ? 0 : srcIn;
    if (isVisual && vTrack) newClips.push(baseClip({ trackId: vTrack.id, kind: 'media', mediaId, name: m.name, start, in: inP, duration: dur, speed, linkId }));
    if ((m.kind === 'audio' || m.hasAudio) && aTrack && !(opts.onTop && isVisual)) newClips.push(baseClip({ trackId: aTrack.id, kind: 'media', mediaId, name: m.name, start, in: inP, duration: dur, speed, linkId }));
    if (newClips.length === 1) newClips[0].linkId = undefined;
    if (!newClips.length) return;
    s.commit((proj) => {
      let clips = proj.clips;
      // right pieces of linked clips cut by this edit get a new link id per group
      const relink = new Map<string, string>();
      if (opts.insert) {
        // locked tracks are neither split nor pushed
        const tracks = new Set(proj.tracks.filter((t) => !t.locked).map((t) => t.id));
        for (const c of clips) if (tracks.has(c.trackId) && c.start < start && clipEnd(c) > start + 1e-6) {
          const parts = splitClip(c, start);
          if (parts) {
            const [left, right] = parts;
            clips = clips.flatMap((x) => (x.id === c.id ? [left, { ...right, linkId: relinkedId(right.linkId, relink) }] : [x]));
          }
        }
        clips = clips.map((c) => (tracks.has(c.trackId) && c.start >= start - 1e-6 ? { ...c, start: c.start + dur } : c));
      } else {
        for (const nc of newClips) clips = clearRange(clips, nc.trackId, nc.start, nc.start + nc.duration, new Set(), relink);
      }
      return { ...proj, tracks: extraTrack ? [extraTrack, ...proj.tracks] : proj.tracks, clips: [...clips, ...newClips] };
    });
    set({ selection: newClips.map((c) => c.id) });
  },
  openInSource: (mediaId) => set({ sourceMediaId: mediaId, sourceIn: null, sourceOut: null, viewerMode: 'source', playing: false }),
  addTitle: (time, trackId, data) => {
    const p = get().project;
    const t = snapFrame(time ?? get().playhead, p.fps);
    const vts = p.tracks.filter((x) => x.kind === 'video');
    const track = vts.find((x) => x.id === trackId) || vts[0];
    if (!track) return;
    const title = { ...defaultTitle(), ...data };
    const clip = baseClip({ trackId: track.id, kind: 'title', name: title.text.split('\n')[0] || 'Title', start: t, duration: 4, title });
    get().commit((proj) => ({ ...proj, clips: [...clearRange(proj.clips, track.id, t, t + 4, new Set()), clip] }));
    set({ selection: [clip.id] });
  },
  addSolid: (color, time) => {
    const p = get().project;
    const t = snapFrame(time ?? get().playhead, p.fps);
    const vts = p.tracks.filter((x) => x.kind === 'video');
    const track = vts[vts.length - 1];
    if (!track) return;
    const clip = baseClip({ trackId: track.id, kind: 'solid', name: 'Solid Color', start: t, duration: 5, solidColor: color });
    get().commit((proj) => ({ ...proj, clips: [...clearRange(proj.clips, track.id, t, t + 5, new Set()), clip] }));
    set({ selection: [clip.id] });
  },
  addAdjustment: (time) => {
    const p = get().project;
    const t = snapFrame(time ?? get().playhead, p.fps);
    const track = p.tracks.find((x) => x.kind === 'video');
    if (!track) return;
    const clip = baseClip({ trackId: track.id, kind: 'adjustment', name: 'Adjustment Clip', start: t, duration: 5 });
    get().commit((proj) => ({ ...proj, clips: [...clearRange(proj.clips, track.id, t, t + 5, new Set()), clip] }));
    set({ selection: [clip.id] });
  },
  updateClip: (id, patch, live) => {
    get().liveCommit((p: Project) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)) }), live);
  },
  updateClips: (ids, f) => {
    const set_ = new Set(ids);
    get().commit((p) => ({ ...p, clips: p.clips.map((c) => (set_.has(c.id) ? { ...c, ...f(c) } : c)) }));
  },
  updateGrade: (id, patch, live) => {
    get().liveCommit((p: Project) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, color: { ...c.color, ...patch } } : c)) }), live);
  },
  updateNodeGrade: (id, node, patch, live) => {
    get().liveCommit((p: Project) => ({ ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...patchNodeGrade(c, node, patch) } : c)) }), live);
  },
  deleteClips: (ids, ripple) => {
    const p = get().project;
    const all = new Set(withLinked(p, ids));
    const locked = new Set(p.tracks.filter((t) => t.locked).map((t) => t.id));
    const victims = p.clips.filter((c) => all.has(c.id) && !locked.has(c.trackId));
    if (!victims.length) return;
    get().commit((proj) => {
      let clips = proj.clips.filter((c) => !victims.some((v) => v.id === c.id));
      if (ripple) {
        // ripple each affected track by the removed ranges; linked partners follow
        clips = rippleRemove(clips, victims.map((v) => ({ trackId: v.trackId, from: clipEnd(v), amount: v.duration })), locked);
      }
      return { ...proj, clips };
    });
    set({ selection: [] });
  },
  splitAt: (t, ids) => {
    const p = get().project;
    const locked = new Set(p.tracks.filter((x) => x.locked).map((x) => x.id));
    const targetIds = ids && ids.length ? new Set(withLinked(p, ids)) : null;
    let changed = false;
    const clips: Clip[] = [];
    for (const c of p.clips) {
      if (locked.has(c.trackId) || (targetIds && !targetIds.has(c.id))) { clips.push(c); continue; }
      const parts = splitClip(c, snapFrame(t, p.fps));
      if (parts) { clips.push(...parts); changed = true; } else clips.push(c);
    }
    if (!changed) return;
    // keep links: right halves of linked clips get a fresh shared linkId
    const rightLinks = new Map<string, string>();
    const final = clips.map((c) => {
      if (!c.linkId || p.clips.some((o) => o.id === c.id)) return c;
      if (!rightLinks.has(c.linkId)) rightLinks.set(c.linkId, uid());
      return { ...c, linkId: rightLinks.get(c.linkId) };
    });
    get().commit((proj) => ({ ...proj, clips: final }));
  },
  nudge: (frames) => {
    const s = get();
    if (!s.selection.length) return;
    const ids = withLinked(s.project, s.selection);
    const locked = new Set(s.project.tracks.filter((x) => x.locked).map((x) => x.id));
    s.commit((p) => {
      const clips = nudgeClips(p.clips, ids, frames, p.fps, locked);
      return clips === p.clips ? p : { ...p, clips };
    });
  },
  trimToPlayhead: (edge, ripple) => {
    const s = get();
    const p = s.project;
    const locked = new Set(p.tracks.filter((x) => x.locked).map((x) => x.id));
    const t = snapFrame(s.playhead, p.fps);
    const r = s.selection.length ? trimToPlayhead(p.clips, withLinked(p, s.selection), t, edge, ripple, p.fps, locked) : null;
    if (!r) { s.toast(`Trim ${edge === 'start' ? 'start' : 'end'}: put the playhead inside a selected clip`); return; }
    s.commit((proj) => ({ ...proj, clips: r.clips }));
    // after a ripple start trim the new first frame sits where the clip started
    if (ripple && edge === 'start') {
      const first = r.clips.find((c) => c.id === r.trimmed[0]);
      if (first) set({ playhead: first.start });
    }
  },
  setTransition: (clipId, tr) => get().commit((p) => ({ ...p, clips: p.clips.map((c) => (c.id === clipId ? { ...c, transitionIn: tr } : c)) })),
  duplicateClips: (ids) => {
    const p = get().project;
    const src = p.clips.filter((c) => withLinked(p, ids).includes(c.id));
    if (!src.length) return;
    const end = Math.max(...src.map(clipEnd));
    const first = Math.min(...src.map((c) => c.start));
    const linkMap = new Map<string, string>();
    const copies = src.map((c) => {
      let linkId = c.linkId;
      if (linkId) { if (!linkMap.has(linkId)) linkMap.set(linkId, uid()); linkId = linkMap.get(linkId); }
      return { ...c, id: uid(), start: c.start - first + end, linkId };
    });
    get().commit((proj) => {
      let clips = proj.clips;
      const relink = new Map<string, string>();
      for (const c of copies) clips = clearRange(clips, c.trackId, c.start, clipEnd(c), new Set(), relink);
      return { ...proj, clips: [...clips, ...copies] };
    });
    set({ selection: copies.map((c) => c.id) });
  },
  closeGap: (trackId, t) => {
    const p = get().project;
    const g = gapAt(p, trackId, t);
    if (!g) return;
    const locked = new Set(p.tracks.filter((x) => x.locked).map((x) => x.id));
    if (locked.has(trackId)) return;
    get().commit((proj) => ({ ...proj, clips: rippleRemove(proj.clips, [{ trackId, from: g.end, amount: g.end - g.start }], locked) }));
  },
  closeAllGaps: (trackId) => {
    const s = get();
    const p = s.project;
    const track = p.tracks.find((x) => x.id === trackId);
    if (!track) return;
    if (track.locked) { s.toast(`${track.name} is locked`); return; }
    const locked = new Set(p.tracks.filter((x) => x.locked).map((x) => x.id));
    const r = closeAllGapsIn(p.clips, trackId, locked);
    if (!r.closed) { s.toast(`No gaps to close on ${track.name}`); return; }
    s.commit((proj) => ({ ...proj, clips: closeAllGapsIn(proj.clips, trackId, locked).clips }));
    s.toast(`Closed ${r.closed} gap${r.closed === 1 ? '' : 's'} on ${track.name} (${r.removed.toFixed(2)}s)`, 'success');
  },
  linkToggle: (ids) => {
    const p = get().project;
    const sel = p.clips.filter((c) => ids.includes(c.id));
    if (!sel.length) return;
    const anyLinked = sel.some((c) => c.linkId);
    const all = anyLinked ? new Set(withLinked(p, ids)) : new Set(ids);
    const newLink = uid();
    get().commit((proj) => ({ ...proj, clips: proj.clips.map((c) => (all.has(c.id) ? { ...c, linkId: anyLinked ? undefined : newLink } : c)) }));
  },
  selectClip: (id, additive) => {
    const s = get();
    const ids = withLinked(s.project, [id]);
    if (additive) {
      const has = s.selection.includes(id);
      set({ selection: has ? s.selection.filter((x) => !ids.includes(x)) : [...new Set([...s.selection, ...ids])] });
    } else set({ selection: ids });
  },
  selectAllAfter: (t) => set((s) => ({ selection: s.project.clips.filter((c) => c.start >= t - 1e-6).map((c) => c.id) })),

  addTrack: (kind) => get().commit((p) => {
    const n = p.tracks.filter((t) => t.kind === kind).length + 1;
    const tr = newTrack(kind, n);
    // video tracks are listed top (highest) first; audio tracks append below
    const tracks = kind === 'video' ? [tr, ...p.tracks] : [...p.tracks, tr];
    return { ...p, tracks };
  }),
  removeTrack: (id) => get().commit((p) => {
    const t = p.tracks.find((x) => x.id === id);
    if (!t || p.tracks.filter((x) => x.kind === t.kind).length <= 1) return p;
    return { ...p, tracks: p.tracks.filter((x) => x.id !== id), clips: p.clips.filter((c) => c.trackId !== id) };
  }),
  updateTrack: (id, patch, live) => {
    get().liveCommit((p: Project) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }), live);
  },

  newTimeline: (name) => timelineCommit((p, view) => addTimeline(p, name, view), {}),
  duplicateTimeline: (id) => timelineCommit((p, view) => duplicateTimelineIn(p, id, view), {}),
  renameTimeline: (id, name) => get().commit((p) => renameTimelineIn(p, id, name)),
  deleteTimeline: (id) => {
    const p = get().project;
    if (listTimelines(p).length <= 1) { get().toast('A project needs at least one timeline', 'info'); return; }
    if (id !== activeTimeline(p).id) { get().commit((q) => deleteTimelineIn(q, id)); return; }
    const list = listTimelines(p);
    const i = list.findIndex((t) => t.id === id);
    const neighbour = list[i + 1] || list[i - 1];
    timelineCommit((q) => deleteTimelineIn(q, id), timelineView(p, neighbour.id));
  },
  switchTimeline: (id) => {
    const p = get().project;
    if (id === activeTimeline(p).id || !p.timelines?.some((t) => t.id === id)) return;
    timelineCommit((q, view) => switchToTimeline(q, id, view), timelineView(p, id));
  },
  makeSocialVersion: (preset, analyses) => {
    const s = get();
    let stats: SocialStats | null = null;
    timelineCommit((p, view) => {
      const r = makeSocialVersionIn(p, preset, analyses, view);
      stats = r.stats;
      return r.project;
    }, { playhead: s.playhead, inPoint: s.inPoint, outPoint: s.outPoint });
    return stats;
  },

  addMarker: (t) => get().commit((p) => ({ ...p, markers: [...p.markers, { id: uid(), time: snapFrame(t, p.fps), color: '#4aa8ff', note: '' }] })),
  updateMarker: (id, patch) => get().commit((p) => ({ ...p, markers: p.markers.map((m) => (m.id === id ? { ...m, ...patch } : m)) })),
  removeMarker: (id) => get().commit((p) => ({ ...p, markers: p.markers.filter((m) => m.id !== id) })),

  addStill: (still) => get().commit((p) => ({ ...p, gallery: [...(p.gallery || []), still] })),
  removeStill: (id) => get().commit((p) => ({ ...p, gallery: (p.gallery || []).filter((x) => x.id !== id) })),
  renameStill: (id, name) => get().commit((p) => ({ ...p, gallery: (p.gallery || []).map((x) => (x.id === id ? { ...x, name } : x)) })),
  addLut: (ref) => set((s) => (s.project.luts.some((l) => l.id === ref.id) ? s : { project: { ...s.project, luts: [...s.project.luts, ref] }, dirty: true })),
}));

export { defaultGrade, trackClips };

/**
 * Auto-duck settings for an export, by track id, for the tracks its audio clips
 * use (the active timeline's tracks win over stored timelines with the same id).
 */
