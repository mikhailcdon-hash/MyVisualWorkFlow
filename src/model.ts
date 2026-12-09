// Factories and pure helpers for the project model. No React, no DOM, so these
// are easy to unit test.
import { nanoid } from 'nanoid';
import type { Clip, ColorGrade, Keyframe, KeyProp, MediaItem, Project, TitleData, Track, TrackKind, Transform } from './types';

export const uid = () => nanoid(10);

export const defaultGrade = (): ColorGrade => ({
  lift: [0, 0, 0, 0],
  gamma: [0, 0, 0, 0],
  gain: [0, 0, 0, 0],
  offset: [0, 0, 0, 0],
  exposure: 0,
  contrast: 1,
  pivot: 0.435,
  saturation: 1,
  temperature: 0,
  tint: 0,
  hue: 0,
  highlights: 0,
  shadows: 0,
  vignette: 0,
  blur: 0,
  sharpen: 0,
  grain: 0,
  lutId: null,
  lutMix: 1,
  bypass: false,
});

export const defaultTransform = (): Transform => ({
  x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, flipH: false, flipV: false, cropL: 0, cropR: 0, cropT: 0, cropB: 0,
});

export const defaultTitle = (text = 'Your Title'): TitleData => ({
  text,
  font: 'Helvetica Neue',
  size: 96,
  color: '#ffffff',
  bold: true,
  italic: false,
  align: 'center',
  outline: 0,
  outlineColor: '#000000',
  shadow: 0.5,
  background: false,
  bgColor: '#000000',
  bgOpacity: 0.6,
  posY: 0.5,
  animation: 'fade',
});

export function newTrack(kind: TrackKind, index: number): Track {
  return { id: uid(), kind, name: `${kind === 'video' ? 'V' : 'A'}${index}`, muted: false, locked: false, solo: false, volume: 1, pan: 0 };
}

export function newProject(): Project {
  return {
    version: 1,
    name: 'Untitled Project',
    width: 1920,
    height: 1080,
    fps: 30,
    tracks: [newTrack('video', 2), newTrack('video', 1), newTrack('audio', 1), newTrack('audio', 2)],
    clips: [],
    media: [],
    luts: [],
    markers: [],
    masterVolume: 1,
  };
}

export function baseClip(partial: Partial<Clip> & Pick<Clip, 'trackId' | 'kind' | 'start' | 'duration' | 'name'>): Clip {
  return {
    id: uid(),
    in: 0,
    speed: 1,
    enabled: true,
    transform: defaultTransform(),
    blend: 'normal',
    color: defaultGrade(),
    volume: 1,
    pan: 0,
    fadeIn: 0,
    fadeOut: 0,
    ...partial,
  };
}

/** Track order in project.tracks is top-to-bottom as displayed. Video tracks first (top = highest layer). */
export function videoTracks(p: Project) { return p.tracks.filter((t) => t.kind === 'video'); }
export function audioTracks(p: Project) { return p.tracks.filter((t) => t.kind === 'audio'); }

export function clipEnd(c: Clip) { return c.start + c.duration; }

export function projectDuration(p: Project) {
  let d = 0;
  for (const c of p.clips) d = Math.max(d, clipEnd(c));
  return d;
}

export const snapFrame = (t: number, fps: number) => Math.round(t * fps) / fps;

export function formatTC(t: number, fps: number) {
  const f = Math.max(0, Math.round(t * fps));
  const fr = Math.round(fps);
  const ff = f % fr;
  const s = Math.floor(f / fr);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(ff)}`;
}

/** Source time (seconds into the media file) shown by `c` at timeline time `t`. */
export function sourceTime(c: Clip, t: number) {
  return c.in + (t - c.start) * c.speed;
}

export function maxSourceDuration(c: Clip, media?: MediaItem) {
  if (c.kind !== 'media' || !media || media.kind === 'image') return Infinity;
  return media.duration;
}

/** Clips on a track sorted by start. */
export function trackClips(p: Project, trackId: string) {
  return p.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
}

/**
 * Make room on a track for the time range [start, end) by trimming, splitting or
 * removing whatever is there (an "overwrite" edit). `ignore` clips are untouched.
 */
export function clearRange(clips: Clip[], trackId: string, start: number, end: number, ignore: Set<string>): Clip[] {
  const out: Clip[] = [];
  for (const c of clips) {
    if (c.trackId !== trackId || ignore.has(c.id)) { out.push(c); continue; }
    const cs = c.start, ce = clipEnd(c);
    if (ce <= start + 1e-6 || cs >= end - 1e-6) { out.push(c); continue; }
    if (cs >= start - 1e-6 && ce <= end + 1e-6) continue; // fully covered: removed
    if (cs < start && ce > end) {
      // split around the range
      const left = { ...c, duration: start - cs };
      const right = { ...c, id: uid(), start: end, in: c.in + (end - cs) * c.speed, duration: ce - end, transitionIn: undefined, keyframes: shiftKeyframes(c, end - cs) };
      out.push(left, right);
      continue;
    }
    if (cs < start) { out.push({ ...c, duration: start - cs }); continue; }
    // starts inside the range, ends after
    out.push({ ...c, start: end, in: c.in + (end - cs) * c.speed, duration: ce - end, transitionIn: undefined, keyframes: shiftKeyframes(c, end - cs) });
  }
  return out;
}

/** Split clip at timeline time t. Returns [left, right] or null when t is not inside. */
export function splitClip(c: Clip, t: number): [Clip, Clip] | null {
  if (t <= c.start + 1e-4 || t >= clipEnd(c) - 1e-4) return null;
  const leftDur = t - c.start;
  const left: Clip = { ...c, duration: leftDur, fadeOut: 0 };
  const right: Clip = { ...c, id: uid(), start: t, in: c.in + leftDur * c.speed, duration: c.duration - leftDur, fadeIn: 0, transitionIn: undefined, keyframes: shiftKeyframes(c, leftDur) };
  return [left, right];
}

/** Keyframes re-based after the clip's start moved by `dt` seconds of timeline (value kept continuous at the new start). */
export function shiftKeyframes(c: Clip, dt: number): Clip['keyframes'] {
  if (!c.keyframes) return undefined;
  const out: NonNullable<Clip['keyframes']> = {};
  for (const [prop, kfs] of Object.entries(c.keyframes) as [KeyProp, Keyframe[]][]) {
    if (!kfs?.length) continue;
    const v0 = kfValueAt(kfs, dt);
    const moved = kfs.map((k) => ({ ...k, t: k.t - dt })).filter((k) => k.t > 1e-4);
    out[prop] = [{ t: 0, v: v0, ease: 'linear' }, ...moved];
  }
  return out;
}

/** Snap a time to nearby edit points (clip edges, playhead, markers) within `tol` seconds. */
export function snapTime(t: number, points: number[], tol: number): { t: number; snapped: boolean } {
  let best = t, bestD = tol;
  for (const p of points) {
    const d = Math.abs(p - t);
    if (d < bestD) { bestD = d; best = p; }
  }
  return { t: best, snapped: best !== t };
}

/** Close gaps after deleting: shift every clip on `trackIds` that starts at/after `from` left by `amount`. */
export function rippleShift(clips: Clip[], trackIds: Set<string>, from: number, amount: number): Clip[] {
  return clips.map((c) => (trackIds.has(c.trackId) && c.start >= from - 1e-6 ? { ...c, start: Math.max(0, c.start - amount) } : c));
}

/** Find the gap (empty space) on a track around time t, or null. */
export function gapAt(p: Project, trackId: string, t: number): { start: number; end: number } | null {
  const cs = trackClips(p, trackId);
  let prevEnd = 0;
  for (const c of cs) {
    if (t >= prevEnd && t < c.start) return { start: prevEnd, end: c.start };
    prevEnd = Math.max(prevEnd, clipEnd(c));
  }
  return null;
}

/** dB helpers for the audio UI */
export const toDb = (g: number) => (g <= 0.00001 ? -Infinity : 20 * Math.log10(g));
export const fromDb = (db: number) => Math.pow(10, db / 20);

// ---------- keyframes ----------

export function baseValue(c: Clip, prop: KeyProp): number {
  return prop === 'volume' ? c.volume : c.transform[prop];
}

/** Interpolated value of a keyframed property at local clip time `lt`. */
export function kfValueAt(kfs: Keyframe[], lt: number): number {
  if (lt <= kfs[0].t) return kfs[0].v;
  const last = kfs[kfs.length - 1];
  if (lt >= last.t) return last.v;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i], b = kfs[i + 1];
    if (lt >= a.t && lt <= b.t) {
      if (a.ease === 'hold') return a.v;
      let f = (lt - a.t) / Math.max(1e-9, b.t - a.t);
      if (a.ease === 'smooth') f = f * f * (3 - 2 * f);
      return a.v + (b.v - a.v) * f;
    }
  }
  return last.v;
}

export function propAt(c: Clip, prop: KeyProp, t: number): number {
  const kfs = c.keyframes?.[prop];
  if (!kfs || !kfs.length) return baseValue(c, prop);
  return kfValueAt(kfs, (t - c.start) * 1);
}

/** The clip with every keyframed property resolved at timeline time t. */
export function resolveClip(c: Clip, t: number): Clip {
  if (!c.keyframes) return c;
  const entries = Object.entries(c.keyframes).filter(([, k]) => k && k.length) as [KeyProp, Keyframe[]][];
  if (!entries.length) return c;
  const tr = { ...c.transform };
  let volume = c.volume;
  for (const [prop, kfs] of entries) {
    const v = kfValueAt(kfs, t - c.start);
    if (prop === 'volume') volume = v; else tr[prop] = v;
  }
  return { ...c, transform: tr, volume };
}

/** Add or update a keyframe at local time lt (snapped to frames by the caller). */
export function setKeyframe(c: Clip, prop: KeyProp, lt: number, v: number): Clip {
  const kfs = [...(c.keyframes?.[prop] || [])];
  const i = kfs.findIndex((k) => Math.abs(k.t - lt) < 1e-4);
  if (i >= 0) kfs[i] = { ...kfs[i], v };
  else { kfs.push({ t: lt, v, ease: 'linear' }); kfs.sort((a, b) => a.t - b.t); }
  return { ...c, keyframes: { ...c.keyframes, [prop]: kfs } };
}

export function removeKeyframe(c: Clip, prop: KeyProp, lt: number): Clip {
  const kfs = (c.keyframes?.[prop] || []).filter((k) => Math.abs(k.t - lt) >= 1e-4);
  const keyframes = { ...c.keyframes, [prop]: kfs };
  if (!kfs.length) delete keyframes[prop];
  return { ...c, keyframes };
}

/** Keyframe times (timeline seconds) of a clip, for navigation and display. */
export function keyframeTimes(c: Clip): number[] {
  const set = new Set<number>();
  for (const kfs of Object.values(c.keyframes || {})) for (const k of kfs || []) set.add(+(c.start + k.t).toFixed(5));
  return [...set].sort((a, b) => a - b);
}

/** Set a (possibly keyframed) property at timeline time t: updates the keyframe if animated, else the base value. */
export function setPropAt(c: Clip, prop: KeyProp, t: number, v: number, fps: number): Clip {
  if (c.keyframes?.[prop]?.length) {
    const lt = Math.min(c.duration, Math.max(0, snapFrame(t - c.start, fps)));
    return setKeyframe(c, prop, lt, v);
  }
  return prop === 'volume' ? { ...c, volume: v } : { ...c, transform: { ...c.transform, [prop]: v } };
}

/** On-screen box of a visual clip in project pixels (center, scaled size, rotation). */
export function clipBox(c: Clip, media: MediaItem | undefined, W: number, H: number) {
  let bw = W, bh = H;
  if (c.kind === 'media' && media && media.width && media.height) {
    const fit = Math.min(W / media.width, H / media.height);
    bw = media.width * fit;
    bh = media.height * fit;
  }
  const t = c.transform;
  return { cx: W / 2 + t.x, cy: H / 2 + t.y, w: bw * t.scale, h: bh * t.scale, rot: t.rotation };
}

/** A short human description of what changed between two project snapshots (for the History panel). */
export function describeChange(a: Project, b: Project): string {
  const ac = new Map(a.clips.map((c) => [c.id, c]));
  const bc = new Map(b.clips.map((c) => [c.id, c]));
  const added = b.clips.filter((c) => !ac.has(c.id));
  const removed = a.clips.filter((c) => !bc.has(c.id));
  const name = (cs: Clip[]) => (cs.length === 1 ? cs[0].name : `${cs.length} clips`);
  if (added.length && removed.length) return added.length > removed.length ? `Split / insert ${name(added)}` : `Edit ${name(removed)}`;
  if (added.length) return added.some((c) => c.kind === 'title') ? `Add title` : `Add ${name(added)}`;
  if (removed.length) return `Delete ${name(removed)}`;
  const changed = b.clips.filter((c) => ac.get(c.id) !== c);
  if (changed.length) {
    const x = ac.get(changed[0].id)!, y = changed[0];
    const what =
      JSON.stringify(x.color) !== JSON.stringify(y.color) ? 'Grade' :
      x.start !== y.start || x.trackId !== y.trackId ? 'Move' :
      x.duration !== y.duration || x.in !== y.in ? (x.duration === y.duration ? 'Slip' : 'Trim') :
      x.speed !== y.speed ? 'Speed' :
      JSON.stringify(x.transitionIn) !== JSON.stringify(y.transitionIn) ? 'Transition' :
      x.fadeIn !== y.fadeIn || x.fadeOut !== y.fadeOut ? 'Fade' :
      JSON.stringify(x.keyframes) !== JSON.stringify(y.keyframes) ? 'Keyframe' :
      JSON.stringify(x.transform) !== JSON.stringify(y.transform) ? 'Transform' :
      x.volume !== y.volume || x.pan !== y.pan || JSON.stringify(x.audioFx) !== JSON.stringify(y.audioFx) ? 'Audio' :
      JSON.stringify(x.title) !== JSON.stringify(y.title) ? 'Title' :
      x.mediaId !== y.mediaId ? (/\(reversed\)$/.test(y.name) !== /\(reversed\)$/.test(x.name) ? 'Reverse' : 'Replace') :
      'Change';
    return `${what} ${name(changed)}`;
  }
  if (a.tracks !== b.tracks) return a.tracks.length !== b.tracks.length ? (b.tracks.length > a.tracks.length ? 'Add track' : 'Delete track') : 'Track settings';
  if (a.markers !== b.markers) return 'Markers';
  if (a.media !== b.media) return 'Media pool';
  if (a.gallery !== b.gallery) return 'Gallery';
  if (a.masterVolume !== b.masterVolume) return 'Master volume';
  return 'Project settings';
}
