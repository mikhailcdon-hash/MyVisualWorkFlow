// Factories and pure helpers for the project model. No React, no DOM, so these
// are easy to unit test.
import { nanoid } from 'nanoid';
import type { Clip, ColorGrade, GradeKeyProp, Keyframe, KeyProp, MediaItem, MediaKind, Project, SpeedKey, TitleData, Track, TrackKind, Transform } from './types';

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
  if (!hasSpeedRamp(c)) return c.in + (t - c.start) * c.speed;
  return c.in + srcOffsetAt(c, t - c.start);
}

// ---------- speed ramps ----------
// A ramp is a piecewise-linear speed curve over clip-local timeline time. The
// source position is the integral of speed, which is exact with trapezoids
// because speed is linear between keys (and constant outside them).

export const SPEED_MIN = 0.1;
export const SPEED_MAX = 8;

export const hasSpeedRamp = (c: Pick<Clip, 'speedKeys'>) => !!c.speedKeys && c.speedKeys.length > 0;

/** Speed of a ramp at local time lt (held before the first / after the last key). */
export function speedKeyAt(keys: SpeedKey[], lt: number): number {
  if (lt <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (lt >= last.t) return last.v;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (lt <= b.t) return a.v + (b.v - a.v) * ((lt - a.t) / Math.max(1e-9, b.t - a.t));
  }
  return last.v;
}

/** Playback speed of a clip at clip-local timeline time lt. */
export function speedAt(c: Pick<Clip, 'speed' | 'speedKeys'>, lt: number): number {
  return hasSpeedRamp(c) ? speedKeyAt(c.speedKeys!, lt) : c.speed;
}

/** ∫ speed dt from a to b (a <= b) over a ramp. */
function rampIntegral(keys: SpeedKey[], a: number, b: number): number {
  let sum = 0, x0 = a, s0 = speedKeyAt(keys, a);
  for (const k of keys) {
    if (k.t <= a) continue;
    if (k.t >= b) break;
    sum += (k.t - x0) * (s0 + k.v) / 2;
    x0 = k.t; s0 = k.v;
  }
  return sum + (b - x0) * (s0 + speedKeyAt(keys, b)) / 2;
}

/** Source seconds advanced between the clip's start and clip-local time lt (negative before the start). */
export function srcOffsetAt(c: Pick<Clip, 'speed' | 'speedKeys'>, lt: number): number {
  if (!hasSpeedRamp(c)) return lt * c.speed;
  const keys = c.speedKeys!;
  return lt >= 0 ? rampIntegral(keys, 0, lt) : -rampIntegral(keys, lt, 0);
}

/** Source seconds a clip uses (its whole timeline duration). */
export function srcDurationOf(c: Pick<Clip, 'speed' | 'speedKeys' | 'duration'>): number {
  return srcOffsetAt(c, c.duration);
}

/** Inverse of srcOffsetAt: the clip-local time at which `s` source seconds have been consumed (±Infinity passes through). */
export function timeForSrcOffset(c: Pick<Clip, 'speed' | 'speedKeys'>, s: number): number {
  if (!hasSpeedRamp(c)) return s / c.speed;
  if (!Number.isFinite(s)) return s;
  if (s === 0) return 0;
  // srcOffsetAt is strictly increasing (speed > 0): bracket, then bisect
  let lo = 0, hi = s > 0 ? 1 : -1;
  while (s > 0 ? srcOffsetAt(c, hi) < s : srcOffsetAt(c, hi) > s) { lo = hi; hi *= 2; if (Math.abs(hi) > 1e7) return hi; }
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if ((srcOffsetAt(c, mid) < s) === (s > 0)) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** A ramp re-based after the clip's start moved by `dt` timeline seconds (speed kept continuous at the new start). */
export function shiftSpeedKeys(c: Pick<Clip, 'speed' | 'speedKeys'>, dt: number): SpeedKey[] | undefined {
  if (!hasSpeedRamp(c)) return c.speedKeys;
  const keys = c.speedKeys!;
  const moved = keys.map((k) => ({ t: k.t - dt, v: k.v })).filter((k) => k.t > 1e-4);
  return [{ t: 0, v: speedKeyAt(keys, dt) }, ...moved];
}

/** Patch for a clip whose head moved by `dt` timeline seconds: new in-point and re-based ramp/keyframes (start/duration are up to the caller). */
export function headShift(c: Clip, dt: number): Pick<Clip, 'in' | 'keyframes' | 'speedKeys'> {
  const p: Pick<Clip, 'in' | 'keyframes' | 'speedKeys'> = { in: c.in + srcOffsetAt(c, dt), keyframes: shiftKeyframes(c, dt) };
  if (c.speedKeys) p.speedKeys = shiftSpeedKeys(c, dt);
  return p;
}

/** Ramp presets (speed multipliers at fractions of the clip). */
export type SpeedRampPreset = 'off' | 'slowmo-middle' | 'speed-up' | 'slow-down' | 'ramp-to-50';
export const SPEED_RAMP_PRESETS: { id: SpeedRampPreset; label: string; points: [number, number][] }[] = [
  { id: 'off', label: 'Off', points: [] },
  { id: 'slowmo-middle', label: 'Slow-mo in the middle (100→25→100%)', points: [[0, 1], [0.3, 1], [0.45, 0.25], [0.55, 0.25], [0.7, 1], [1, 1]] },
  { id: 'speed-up', label: 'Speed up (100→300%)', points: [[0, 1], [1, 3]] },
  { id: 'slow-down', label: 'Slow down (300→100%)', points: [[0, 3], [1, 1]] },
  { id: 'ramp-to-50', label: 'Ramp to 50%', points: [[0, 1], [0.5, 0.5], [1, 0.5]] },
];

/**
 * Apply a ramp shape (points at fractions of the clip length) keeping the clip's
 * current source range: solves the new duration D so that ∫0..D speed = the
 * source span used now. An empty shape turns the ramp off (constant speed, the
 * duration is recomputed from `speed` the same way).
 */
export function applySpeedRamp(c: Clip, points: [number, number][], fps: number): Clip {
  const span = srcDurationOf(c);
  if (!points.length) {
    const { speedKeys: _drop, ...rest } = c;
    return { ...rest, duration: Math.max(1 / fps, snapFrame(span / c.speed, fps)) };
  }
  const shape = (D: number): SpeedKey[] => points.map(([f, v]) => ({ t: f * D, v: Math.max(SPEED_MIN, Math.min(SPEED_MAX, v)) }));
  // srcOffset(D) with the shape scaled to D is D * (mean of the shape), so D = span / mean
  const mean = srcOffsetAt({ speed: 1, speedKeys: shape(1) }, 1);
  const D = Math.max(1 / fps, snapFrame(span / mean, fps));
  return { ...c, duration: D, speedKeys: shape(D) };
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
 * The link id for the new right-hand piece of a clip that was cut in two: one
 * fresh id per original link group, shared through `relink` across every cut of
 * the same edit, so right pieces stay linked to each other and not to the left ones.
 */
export function relinkedId(linkId: string | undefined, relink: Map<string, string>): string | undefined {
  if (!linkId) return linkId;
  let id = relink.get(linkId);
  if (!id) { id = uid(); relink.set(linkId, id); }
  return id;
}

/**
 * Make room on a track for the time range [start, end) by trimming, splitting or
 * removing whatever is there (an "overwrite" edit). `ignore` clips are untouched.
 * Pass the same `relink` map to every clearRange call of one edit so split-off
 * right pieces of linked clips get a new shared link id (see relinkedId).
 */
export function clearRange(clips: Clip[], trackId: string, start: number, end: number, ignore: Set<string>, relink: Map<string, string> = new Map()): Clip[] {
  const out: Clip[] = [];
  for (const c of clips) {
    if (c.trackId !== trackId || ignore.has(c.id)) { out.push(c); continue; }
    const cs = c.start, ce = clipEnd(c);
    if (ce <= start + 1e-6 || cs >= end - 1e-6) { out.push(c); continue; }
    if (cs >= start - 1e-6 && ce <= end + 1e-6) continue; // fully covered: removed
    if (cs < start && ce > end) {
      // split around the range
      const left = { ...c, duration: start - cs };
      const right = { ...c, id: uid(), start: end, ...headShift(c, end - cs), duration: ce - end, transitionIn: undefined, linkId: relinkedId(c.linkId, relink) };
      out.push(left, right);
      continue;
    }
    if (cs < start) { out.push({ ...c, duration: start - cs }); continue; }
    // starts inside the range, ends after
    out.push({ ...c, start: end, ...headShift(c, end - cs), duration: ce - end, transitionIn: undefined });
  }
  return out;
}

/** Split clip at timeline time t. Returns [left, right] or null when t is not inside. */
export function splitClip(c: Clip, t: number): [Clip, Clip] | null {
  if (t <= c.start + 1e-4 || t >= clipEnd(c) - 1e-4) return null;
  const leftDur = t - c.start;
  const left: Clip = { ...c, duration: leftDur, fadeOut: 0 };
  const right: Clip = { ...c, id: uid(), start: t, ...headShift(c, leftDur), duration: c.duration - leftDur, fadeIn: 0, transitionIn: undefined };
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

/** A removed range for rippleRemove: clips on `trackId` starting at/after `from` move left by `amount`. */
export interface RippleCut { trackId: string; from: number; amount: number }

/**
 * Ripple after removing ranges (ripple delete, close gap): every clip on a cut's
 * track that starts at/after the cut moves left by the cut's amount (cuts add
 * up). Linked partners of a moved clip on other tracks move by the same amount,
 * so audio/video stay in sync. Clips on `locked` tracks never move.
 */
export function rippleRemove(clips: Clip[], cuts: RippleCut[], locked: Set<string> = new Set()): Clip[] {
  const shift = new Map<string, number>();
  for (const c of clips) {
    if (locked.has(c.trackId)) continue;
    let d = 0;
    for (const k of cuts) if (k.trackId === c.trackId && c.start >= k.from - 1e-6) d += k.amount;
    if (d) shift.set(c.id, d);
  }
  const linkShift = new Map<string, number>();
  for (const c of clips) if (c.linkId && shift.has(c.id) && !linkShift.has(c.linkId)) linkShift.set(c.linkId, shift.get(c.id)!);
  for (const c of clips) {
    if (shift.has(c.id) || !c.linkId || locked.has(c.trackId)) continue;
    const d = linkShift.get(c.linkId);
    if (d) shift.set(c.id, d);
  }
  if (!shift.size) return clips;
  return clips.map((c) => (shift.has(c.id) ? { ...c, start: Math.max(0, c.start - shift.get(c.id)!) } : c));
}

/**
 * The largest scale a clip is drawn at: its transform scale and every scale
 * keyframe, ×1.4 when a zoom transition scales it up (the zoom out of this clip
 * into the next one on its track) or in. Used to pick the export decode size.
 */
export function maxDrawScale(c: Clip, clips: Clip[]): number {
  let s = c.transform.scale;
  for (const k of c.keyframes?.scale || []) s = Math.max(s, k.v);
  const zoomOut = clips.some((x) => x.id !== c.id && x.trackId === c.trackId && x.transitionIn?.type === 'zoom' && Math.abs(x.start - clipEnd(c)) < 1e-3);
  if (zoomOut || c.transitionIn?.type === 'zoom') s *= 1.4;
  return s;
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
  if (isGradeKey(prop)) return gradeKeyValue(c.color, prop);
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
  let color: ColorGrade | null = null;
  for (const [prop, kfs] of entries) {
    const v = kfValueAt(kfs, t - c.start);
    if (isGradeKey(prop)) color = withGradeKeyValue(color || c.color, prop, v);
    else if (prop === 'volume') volume = v; else tr[prop] = v;
  }
  return { ...c, transform: tr, volume, color: color || c.color };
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
  return withBaseValue(c, prop, v);
}

/** The clip with the static (un-keyframed) value of `prop` set to v. */
export function withBaseValue(c: Clip, prop: KeyProp, v: number): Clip {
  if (isGradeKey(prop)) return { ...c, color: withGradeKeyValue(c.color, prop, v) };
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
  const tl = describeTimelineChange(a, b);
  if (tl) return tl;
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
      JSON.stringify(x.speedKeys) !== JSON.stringify(y.speedKeys) ? 'Speed ramp' :
      x.duration !== y.duration || x.in !== y.in ? (x.duration === y.duration ? 'Slip' : 'Trim') :
      x.speed !== y.speed ? 'Speed' :
      JSON.stringify(x.transitionIn) !== JSON.stringify(y.transitionIn) ? 'Transition' :
      x.fadeIn !== y.fadeIn || x.fadeOut !== y.fadeOut ? 'Fade' :
      JSON.stringify(x.keyframes) !== JSON.stringify(y.keyframes) ? 'Keyframe' :
      JSON.stringify(x.transform) !== JSON.stringify(y.transform) ? 'Transform' :
      x.volume !== y.volume || x.pan !== y.pan || JSON.stringify(x.audioFx) !== JSON.stringify(y.audioFx) ? 'Audio' :
      JSON.stringify(x.title) !== JSON.stringify(y.title) ? 'Title' :
      x.mediaId !== y.mediaId ? (/\(reversed\)$/.test(y.name) !== /\(reversed\)$/.test(x.name) ? 'Reverse' : /\(stabilized\)$/.test(y.name) && !/\(stabilized\)$/.test(x.name) ? 'Stabilize' : 'Replace') :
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

// ---------- roll / slide edits (pure, used by the timeline) ----------

const EDIT_EPS = 1e-3;

/** Source-length limit callback: seconds of source available for a clip (Infinity for images, titles, solids). */
export type SrcLimit = (c: Clip) => number;

/** One edit point for a roll: `left` ends exactly where `right` starts, on the same track. */
export interface RollPair { left: string; right: string }

/**
 * The edit points a roll should move when dragging `clipId`'s `edge`: the clip
 * and its touching neighbour on the same track, plus the matching cut on linked
 * partner tracks (only where a partner cut exists at the same time).
 * Returns [] when the edge does not touch a neighbour (no edit point).
 */
export function rollPairs(clips: Clip[], clipId: string, edge: 'l' | 'r'): RollPair[] {
  const c = clips.find((x) => x.id === clipId);
  if (!c) return [];
  const cut = edge === 'r' ? clipEnd(c) : c.start;
  const endsAt = (x: Clip) => Math.abs(clipEnd(x) - cut) < EDIT_EPS;
  const startsAt = (x: Clip) => Math.abs(x.start - cut) < EDIT_EPS;
  const pairOf = (x: Clip): RollPair | null => {
    if (endsAt(x)) {
      const n = clips.find((y) => y.id !== x.id && y.trackId === x.trackId && startsAt(y));
      return n ? { left: x.id, right: n.id } : null;
    }
    if (startsAt(x)) {
      const n = clips.find((y) => y.id !== x.id && y.trackId === x.trackId && endsAt(y));
      return n ? { left: n.id, right: x.id } : null;
    }
    return null;
  };
  const main = pairOf(c);
  if (!main) return [];
  const out: RollPair[] = [main];
  const seenTracks = new Set([c.trackId]);
  const links = new Set([main.left, main.right].map((id) => clips.find((x) => x.id === id)?.linkId).filter(Boolean));
  for (const x of clips) {
    if (!x.linkId || !links.has(x.linkId) || seenTracks.has(x.trackId)) continue;
    const pr = pairOf(x);
    if (pr) { out.push(pr); seenTracks.add(x.trackId); }
  }
  return out;
}

/** How far (timeline seconds, relative to the current cut) a roll of this edit point may go: [lo <= 0, hi >= 0]. */
export function rollLimits(left: Clip, right: Clip, fps: number, srcLimit: SrcLimit = () => Infinity): { lo: number; hi: number } {
  const minDur = 1 / fps;
  const cut = right.start;
  // a head can only be extended back to source 0, unless the source is unlimited (stills, titles, solids)
  // (timeForSrcOffset is exact for ramps too: before a ramp's first key its speed is held)
  const headRoom = srcLimit(right) === Infinity ? Infinity : -timeForSrcOffset(right, -right.in);
  const lo = Math.max(left.start + minDur, right.start - headRoom) - cut;
  const hi = Math.min(left.start + timeForSrcOffset(left, srcLimit(left) - left.in), clipEnd(right) - minDur) - cut;
  return { lo: Math.min(0, lo), hi: Math.max(0, hi) };
}

/** Move the head of a clip by `d` timeline seconds (start, in point and keyframes follow; the tail stays). */
function moveHead(c: Clip, d: number): Clip {
  const duration = c.duration - d;
  const h = headShift(c, d);
  return {
    ...c,
    start: c.start + d,
    ...h,
    in: Math.max(0, h.in),
    duration,
    fadeIn: Math.min(c.fadeIn, duration),
    transitionIn: c.transitionIn ? { ...c.transitionIn, duration: Math.min(c.transitionIn.duration, duration) } : c.transitionIn,
  };
}
/** Move the tail of a clip by `d` timeline seconds. */
function moveTail(c: Clip, d: number): Clip {
  const duration = c.duration + d;
  return { ...c, duration, fadeOut: Math.min(c.fadeOut, duration) };
}

/**
 * Roll edit: move every cut in `pairs` by `delta` seconds (clamped so every
 * pair respects source limits and keeps >= 1 frame per clip). The left clip
 * gets longer/shorter and the right clip the opposite; nothing else moves.
 */
export function rollEdit(clips: Clip[], pairs: RollPair[], delta: number, fps: number, srcLimit: SrcLimit = () => Infinity): { clips: Clip[]; delta: number } {
  const byId = new Map(clips.map((c) => [c.id, c]));
  const valid = pairs.filter((pr) => byId.has(pr.left) && byId.has(pr.right));
  let lo = -Infinity, hi = Infinity;
  for (const pr of valid) {
    const r = rollLimits(byId.get(pr.left)!, byId.get(pr.right)!, fps, srcLimit);
    lo = Math.max(lo, r.lo); hi = Math.min(hi, r.hi);
  }
  const d = valid.length ? Math.max(lo, Math.min(hi, delta)) : 0;
  if (!d) return { clips, delta: 0 };
  const L = new Set(valid.map((pr) => pr.left)), R = new Set(valid.map((pr) => pr.right));
  return { clips: clips.map((c) => (L.has(c.id) ? moveTail(c, d) : R.has(c.id) ? moveHead(c, d) : c)), delta: d };
}

/**
 * Slide edit: move the clips `ids` (e.g. a clip and its linked partners) by
 * `delta` between their neighbours. A touching previous clip gets its end
 * trimmed and a touching next clip its start, so the overall timing of the
 * track is unchanged. Without a touching neighbour the clip can only move into
 * empty space on that side. Source limits and 1-frame minimums are respected.
 */
export function slideEdit(clips: Clip[], ids: string[], delta: number, fps: number, srcLimit: SrcLimit = () => Infinity): { clips: Clip[]; delta: number } {
  const minDur = 1 / fps;
  const group = new Set(ids);
  const moving = clips.filter((c) => group.has(c.id));
  if (!moving.length) return { clips, delta: 0 };
  let lo = -Infinity, hi = Infinity;
  const prevs = new Set<string>(), nexts = new Set<string>();
  for (const c of moving) {
    const others = clips.filter((x) => x.trackId === c.trackId && !group.has(x.id));
    const prev = others.find((x) => Math.abs(clipEnd(x) - c.start) < EDIT_EPS);
    const next = others.find((x) => Math.abs(x.start - clipEnd(c)) < EDIT_EPS);
    if (prev) {
      prevs.add(prev.id);
      lo = Math.max(lo, -(prev.duration - minDur));
      hi = Math.min(hi, timeForSrcOffset(prev, srcLimit(prev) - prev.in) - prev.duration);
    } else {
      const gapStart = Math.max(0, ...others.filter((x) => clipEnd(x) <= c.start + EDIT_EPS).map(clipEnd));
      lo = Math.max(lo, gapStart - c.start);
    }
    if (next) {
      nexts.add(next.id);
      hi = Math.min(hi, next.duration - minDur);
      if (srcLimit(next) !== Infinity) lo = Math.max(lo, timeForSrcOffset(next, -next.in));
    } else {
      const gapEnd = Math.min(Infinity, ...others.filter((x) => x.start >= clipEnd(c) - EDIT_EPS).map((x) => x.start));
      hi = Math.min(hi, gapEnd - clipEnd(c));
    }
  }
  const d = Math.max(Math.min(0, lo), Math.min(Math.max(0, hi), delta));
  if (!d) return { clips, delta: 0 };
  return {
    clips: clips.map((c) => {
      if (group.has(c.id)) return { ...c, start: c.start + d };
      let x = c;
      if (nexts.has(x.id)) x = moveHead(x, d);
      if (prevs.has(x.id)) x = moveTail(x, d);
      return x;
    }),
    delta: d,
  };
}

/** Volume rubber band scale (dB) used by the timeline. */
export const VOL_MIN_DB = -40;
export const VOL_MAX_DB = 12;

/** Offset a linear gain by `db` decibels, clamped to the rubber-band range (at/below the bottom = silence). */
export function offsetGainDb(g: number, db: number): number {
  if (!db) return g;
  const cur = g <= 0 ? VOL_MIN_DB : Math.max(VOL_MIN_DB, Math.min(VOL_MAX_DB, toDb(g)));
  const n = Math.min(VOL_MAX_DB, cur + db);
  return n <= VOL_MIN_DB + 1e-9 ? 0 : fromDb(n);
}

// ---------- serial color nodes ----------
// Node 1 is `clip.color` (so older projects load unchanged); `clip.nodes` holds
// nodes 2, 3, … which are applied one after another on top of node 1.
import type { GradeNode } from './types';
import { isIdentity as curvesAreIdentity, isNeutralHueCurves } from './engine/curves';

/** True when a grade leaves the image unchanged (so the renderer can skip it). */
export function isNeutralGrade(g: ColorGrade): boolean {
  const zero = (v: number[]) => v.every((x) => x === 0);
  const q = g.qualifier;
  const qualOn = !!q?.enabled && (q.adjHue !== 0 || q.adjSat !== 1 || q.adjExp !== 0 || q.showMask);
  return zero(g.lift) && zero(g.gamma) && zero(g.gain) && zero(g.offset) &&
    g.exposure === 0 && g.contrast === 1 && g.saturation === 1 && g.temperature === 0 && g.tint === 0 &&
    g.hue === 0 && g.highlights === 0 && g.shadows === 0 && g.vignette === 0 &&
    !g.blur && !g.sharpen && !g.grain && !g.lutId && curvesAreIdentity(g.curves) && isNeutralHueCurves(g.hueCurves) && !qualOn;
}

/** A fresh serial node with a neutral grade. */
export function newGradeNode(label = 'Node'): GradeNode {
  return { id: uid(), label, enabled: true, grade: defaultGrade() };
}

/** Number of nodes on a clip (node 1 always exists). */
export const nodeCount = (c: Clip) => 1 + (c.nodes?.length ?? 0);

/** Grade of node `i` (0 = node 1 = clip.color). Out-of-range indexes fall back to node 1. */
export function nodeGrade(c: Clip, i: number): ColorGrade {
  return (i > 0 && c.nodes?.[i - 1]?.grade) || c.color;
}

/** Whether node `i` is switched on (node 1 is "off" when its grade is bypassed). */
export function nodeEnabled(c: Clip, i: number): boolean {
  if (i <= 0) return !c.color.bypass;
  const n = c.nodes?.[i - 1];
  return !!n && n.enabled && !n.grade.bypass;
}

/** Clip patch that merges `patch` into node `i`'s grade. */
export function patchNodeGrade(c: Clip, i: number, patch: Partial<ColorGrade>): Partial<Clip> {
  if (i <= 0 || !c.nodes?.[i - 1]) return { color: { ...c.color, ...patch } };
  return { nodes: c.nodes.map((n, k) => (k === i - 1 ? { ...n, grade: { ...n.grade, ...patch } } : n)) };
}

/** Clip patch that appends a serial node at the end of the chain. */
export function addGradeNode(c: Clip): Partial<Clip> {
  return { nodes: [...(c.nodes || []), newGradeNode(`Node ${nodeCount(c) + 1}`)] };
}

/** Clip patch that deletes node `i` (node 1 can't be deleted: returns {}). */
export function removeGradeNode(c: Clip, i: number): Partial<Clip> {
  if (i <= 0 || !c.nodes?.[i - 1]) return {};
  const nodes = c.nodes.filter((_, k) => k !== i - 1);
  return { nodes: nodes.length ? nodes : undefined };
}

/** Clip patch that switches node `i` on or off. */
export function setGradeNodeEnabled(c: Clip, i: number, enabled: boolean): Partial<Clip> {
  if (i <= 0) return { color: { ...c.color, bypass: !enabled } };
  if (!c.nodes?.[i - 1]) return {};
  return { nodes: c.nodes.map((n, k) => (k === i - 1 ? { ...n, enabled, grade: { ...n.grade, bypass: false } } : n)) };
}

/** Copies of nodes with fresh ids (for paste / gallery / apply to all). */
export function cloneGradeNodes(nodes?: GradeNode[]): GradeNode[] | undefined {
  return nodes?.length ? nodes.map((n) => ({ ...n, id: uid(), grade: { ...n.grade } })) : undefined;
}

/**
 * The grades the renderer applies to a clip, in order. With no active extra
 * nodes this is just [clip.color] (or [] when bypassed), exactly as before nodes
 * existed. Disabled, bypassed and neutral extra nodes are skipped, and so is a
 * neutral/disabled node 1 when later nodes do the work.
 */
export function gradeChain(c: Clip): ColorGrade[] {
  if (c.gradeBypass) return [];
  const extra = (c.nodes || []).filter((n) => n.enabled && !n.grade.bypass && !isNeutralGrade(n.grade)).map((n) => n.grade);
  if (!extra.length) return c.color.bypass ? [] : [c.color];
  return c.color.bypass || isNeutralGrade(c.color) ? extra : [c.color, ...extra];
}

/** True when any node of the clip changes the image (for the "graded" dots). */
export function clipHasGrade(c: Clip): boolean {
  return !isNeutralGrade(c.color) || (c.nodes || []).some((n) => !isNeutralGrade(n.grade)) || hasGradeKeys(c);
}

// ---------- multiple timelines ----------
// The active timeline always lives in project.tracks / clips / markers, so the
// whole app keeps reading the edit from there. project.timelines holds the
// other (inactive) timelines; switching swaps one in and stashes the current
// one. Projects without these fields have a single timeline, "Timeline 1".
import type { Marker, TimelineData } from './types';

export const DEFAULT_TIMELINE_ID = 'tl-main';
export const DEFAULT_TIMELINE_NAME = 'Timeline 1';

/** Per-timeline view state remembered while a timeline is inactive. */
export interface TimelineView { playhead?: number; inPoint?: number | null; outPoint?: number | null }

export interface TimelineInfo { id: string; name: string; created: number; active: boolean; clipCount: number; trackCount: number; duration: number; width: number; height: number }

/** Id, name and creation time of the active timeline (defaults for older projects). */
export function activeTimeline(p: Project): { id: string; name: string; created: number } {
  return { id: p.activeTimelineId || DEFAULT_TIMELINE_ID, name: p.activeTimelineName || DEFAULT_TIMELINE_NAME, created: p.activeTimelineCreated ?? 0 };
}

export const timelineCount = (p: Project) => 1 + (p.timelines?.length ?? 0);

const clipsDuration = (clips: Clip[]) => clips.reduce((d, c) => Math.max(d, clipEnd(c)), 0);

/** Every timeline, the active one included, in creation order (stable across switches). */
export function listTimelines(p: Project): TimelineInfo[] {
  const a = activeTimeline(p);
  const all: TimelineInfo[] = [
    { ...a, active: true, clipCount: p.clips.length, trackCount: p.tracks.length, duration: clipsDuration(p.clips), width: p.width, height: p.height },
    ...(p.timelines || []).map((t) => ({
      id: t.id, name: t.name, created: t.created, active: false, clipCount: t.clips.length, trackCount: t.tracks.length, duration: clipsDuration(t.clips),
      ...(timelineSize(t) || { width: p.width, height: p.height }),
    })),
  ];
  return all.sort((x, y) => x.created - y.created);
}

/** The remembered playhead / in-out points of an inactive timeline. */
export function timelineView(p: Project, id: string): TimelineView {
  const t = p.timelines?.find((x) => x.id === id);
  return t ? { playhead: t.playhead, inPoint: t.inPoint, outPoint: t.outPoint } : {};
}

/** A name not used by any timeline: `base`, else `base 2`, `base 3`, … */
export function uniqueTimelineName(p: Project, base: string): string {
  const names = new Set(listTimelines(p).map((t) => t.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** Default name for a new timeline: "Timeline N" with the first free N. */
export function nextTimelineName(p: Project): string {
  const names = new Set(listTimelines(p).map((t) => t.name));
  for (let i = timelineCount(p) + 1; ; i++) if (!names.has(`Timeline ${i}`)) return `Timeline ${i}`;
}

/** Creation stamp strictly after every existing timeline, so ordering stays stable. */
function nextCreated(p: Project, now: number): number {
  return Math.max(now, ...listTimelines(p).map((t) => t.created + 1));
}

function stashActive(p: Project, view?: TimelineView): TimelineData {
  const a = activeTimeline(p);
  const t: TimelineData = { id: a.id, name: a.name, created: a.created, tracks: p.tracks, clips: p.clips, markers: p.markers, width: p.width, height: p.height };
  if (view?.playhead !== undefined) t.playhead = view.playhead;
  if (view?.inPoint !== undefined) t.inPoint = view.inPoint;
  if (view?.outPoint !== undefined) t.outPoint = view.outPoint;
  return t;
}

/** A valid stored frame size of a timeline, or null (older projects: use the current size). */
export function timelineSize(t: Pick<TimelineData, 'width' | 'height'>): { width: number; height: number } | null {
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 16;
  return ok(t.width) && ok(t.height) ? { width: Math.round(t.width), height: Math.round(t.height) } : null;
}

function activate(p: Project, rest: TimelineData[], t: TimelineData): Project {
  // the incoming timeline brings its own frame size (none stored: keep the current one)
  const size = timelineSize(t);
  return {
    ...p, tracks: t.tracks, clips: t.clips, markers: t.markers, timelines: rest,
    activeTimelineId: t.id, activeTimelineName: t.name, activeTimelineCreated: t.created,
    ...(size || {}),
  };
}

/** Make timeline `id` the active one (the current one is stored with `view`). Unknown or active id: unchanged. */
export function switchToTimeline(p: Project, id: string, view?: TimelineView): Project {
  if (id === activeTimeline(p).id) return p;
  const target = p.timelines?.find((t) => t.id === id);
  if (!target) return p;
  return activate(p, [...p.timelines!.filter((t) => t.id !== id), stashActive(p, view)], target);
}

/** Add an empty timeline (default V2/V1/A1/A2 track layout) and make it active. */
export function addTimeline(p: Project, name?: string, view?: TimelineView, now = Date.now()): Project {
  const t: TimelineData = {
    id: `tl-${uid()}`, name: uniqueTimelineName(p, name?.trim() || nextTimelineName(p)), created: nextCreated(p, now),
    tracks: newProject().tracks, clips: [], markers: [], width: p.width, height: p.height,
  };
  return activate(p, [...(p.timelines || []), stashActive(p, view)], t);
}

/** Copies of tracks / clips / markers with fresh ids (track references and links remapped). */
export function cloneTimelineContent(tracks: Track[], clips: Clip[], markers: Marker[]): { tracks: Track[]; clips: Clip[]; markers: Marker[] } {
  const tmap = new Map(tracks.map((t) => [t.id, uid()]));
  const lmap = new Map<string, string>();
  const link = (l: string) => { if (!lmap.has(l)) lmap.set(l, uid()); return lmap.get(l)!; };
  return {
    tracks: tracks.map((t) => ({ ...t, id: tmap.get(t.id)! })),
    clips: clips.map((c) => {
      const n: Clip = { ...c, id: uid(), trackId: tmap.get(c.trackId) ?? c.trackId };
      if (c.linkId) n.linkId = link(c.linkId);
      return n;
    }),
    markers: markers.map((m) => ({ ...m, id: uid() })),
  };
}

/**
 * Duplicate timeline `id` (default: the active one) as "<name> Copy" (or `opts.name`)
 * and make the copy active. The copy keeps the source's frame size unless
 * `opts.width/height` give a new one.
 */
export function duplicateTimelineIn(p: Project, id?: string, view?: TimelineView, now = Date.now(), opts: { name?: string; width?: number; height?: number } = {}): Project {
  const a = activeTimeline(p);
  const src: Pick<TimelineData, 'name' | 'tracks' | 'clips' | 'markers' | 'width' | 'height'> | undefined = !id || id === a.id
    ? { name: a.name, tracks: p.tracks, clips: p.clips, markers: p.markers, width: p.width, height: p.height }
    : p.timelines?.find((t) => t.id === id);
  if (!src) return p;
  const size = timelineSize({ width: opts.width, height: opts.height }) || timelineSize(src) || { width: p.width, height: p.height };
  const t: TimelineData = {
    id: `tl-${uid()}`, name: uniqueTimelineName(p, opts.name?.trim() || `${src.name} Copy`), created: nextCreated(p, now),
    ...cloneTimelineContent(src.tracks, src.clips, src.markers), ...size,
  };
  return activate(p, [...(p.timelines || []), stashActive(p, view)], t);
}

/** Rename a timeline (blank names are ignored). */
export function renameTimelineIn(p: Project, id: string, name: string): Project {
  const n = name.trim();
  if (!n) return p;
  if (id === activeTimeline(p).id) return n === activeTimeline(p).name ? p : { ...p, activeTimelineName: n };
  const t = p.timelines?.find((x) => x.id === id);
  if (!t || t.name === n) return p;
  return { ...p, timelines: p.timelines!.map((x) => (x.id === id ? { ...x, name: n } : x)) };
}

/** Delete a timeline. The last one can't be deleted; deleting the active one switches to its neighbour first. */
export function deleteTimelineIn(p: Project, id: string): Project {
  if (timelineCount(p) <= 1) return p;
  const list = listTimelines(p);
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return p;
  let q = p;
  if (list[i].active) q = switchToTimeline(p, (list[i + 1] || list[i - 1]).id);
  const rest = (q.timelines || []).filter((t) => t.id !== id);
  return { ...q, timelines: rest };
}

/** Ids of media used by clips on any timeline (active or not). */
export function mediaInUse(p: Project): Set<string> {
  const used = new Set<string>();
  for (const c of p.clips) if (c.mediaId) used.add(c.mediaId);
  for (const t of p.timelines || []) for (const c of t.clips) if (c.mediaId) used.add(c.mediaId);
  return used;
}

/** Remove media from the pool and every clip that uses it, on all timelines. */
export function removeMediaEverywhere(p: Project, ids: Iterable<string>): Project {
  const gone = new Set(ids);
  const keep = (c: Clip) => !c.mediaId || !gone.has(c.mediaId);
  const timelines = p.timelines?.map((t) => (t.clips.every(keep) ? t : { ...t, clips: t.clips.filter(keep) }));
  const out: Project = { ...p, media: p.media.filter((m) => !gone.has(m.id)), clips: p.clips.filter(keep) };
  if (timelines) out.timelines = timelines;
  // remembered so redo / later snapshots keep these deleted (see carryMediaState)
  const removed = p.media.filter((m) => gone.has(m.id)).map((m) => m.id);
  if (removed.length) out.removedMedia = [...(p.removedMedia || []), ...removed];
  return out;
}

/** Validate timelines read from a project file (bad entries dropped; undefined when absent). */
export function sanitizeTimelines(raw: unknown): TimelineData[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((t) => t && typeof t.id === 'string' && Array.isArray(t.tracks) && Array.isArray(t.clips))
    .map((t, i) => {
      const out: TimelineData = { ...t, name: typeof t.name === 'string' && t.name ? t.name : `Timeline ${i + 2}`, created: Number.isFinite(t.created) ? t.created : i + 1, markers: Array.isArray(t.markers) ? t.markers : [] };
      // a bad stored frame size is dropped (the timeline then uses the current size)
      if (!timelineSize(out)) { delete out.width; delete out.height; }
      return out;
    });
}

/** History label for a timeline-level change (switch, new, duplicate, rename, delete), or null. */
export function describeTimelineChange(a: Project, b: Project): string | null {
  if (a.timelines === b.timelines && a.activeTimelineId === b.activeTimelineId && a.activeTimelineName === b.activeTimelineName) return null;
  const ta = activeTimeline(a), tb = activeTimeline(b);
  const la = listTimelines(a), lb = listTimelines(b);
  if (lb.length > la.length) {
    const added = lb.find((t) => !la.some((x) => x.id === t.id));
    const nm = added?.name ?? tb.name;
    if (added?.id === tb.id && (a.width !== b.width || a.height !== b.height) && / \d+:\d+( \d+)?$/.test(nm)) return `Social version: ${nm} (${b.width}×${b.height})`;
    return (added && added.clipCount > 0) || / Copy( \d+)?$/.test(nm) ? `Duplicate timeline: ${nm}` : `New timeline: ${nm}`;
  }
  if (lb.length < la.length) {
    const gone = la.find((t) => !lb.some((x) => x.id === t.id));
    return `Delete timeline: ${gone?.name ?? ta.name}`;
  }
  if (ta.id !== tb.id) return `Switch to ${tb.name}`;
  for (const t of lb) {
    const o = la.find((x) => x.id === t.id);
    if (o && o.name !== t.name) return `Rename timeline to ${t.name}`;
  }
  return null;
}

// ---------- animated color grades (node 1 keyframes) ----------
// Grade keyframes live in clip.keyframes next to the transform/volume ones, under
// 'c.<field>' props, so split/trim/roll (shiftKeyframes), timeline diamonds
// (keyframeTimes) and resolveClip (preview + export) handle them like any other.

/** Node-1 grade params that can be keyframed, in UI order. */
export const GRADE_KEY_PROPS: GradeKeyProp[] = ['c.exposure', 'c.contrast', 'c.saturation', 'c.temperature', 'c.tint', 'c.hue', 'c.lift', 'c.gamma', 'c.gain'];

export const isGradeKey = (p: KeyProp): p is GradeKeyProp => p.startsWith('c.');

type WheelField = 'lift' | 'gamma' | 'gain';
const isWheel = (f: string): f is WheelField => f === 'lift' || f === 'gamma' || f === 'gain';

/** Current value of a keyframeable grade param (the master component for lift/gamma/gain). */
export function gradeKeyValue(g: ColorGrade, p: GradeKeyProp): number {
  const f = p.slice(2) as keyof ColorGrade;
  if (isWheel(f)) return g[f][3];
  return g[f] as number;
}

/** A copy of grade `g` with the param `p` set to v. */
export function withGradeKeyValue(g: ColorGrade, p: GradeKeyProp, v: number): ColorGrade {
  const f = p.slice(2);
  if (isWheel(f)) { const w = [...g[f]] as ColorGrade[WheelField]; w[3] = v; return { ...g, [f]: w }; }
  return { ...g, [f]: v };
}

/** True when the clip has any color (grade) keyframes. */
export function hasGradeKeys(c: Clip): boolean {
  return GRADE_KEY_PROPS.some((p) => !!c.keyframes?.[p]?.length);
}

/** Keyframes with every grade key removed (undefined when nothing is left). */
export function withoutGradeKeys(kf: Clip['keyframes']): Clip['keyframes'] {
  if (!kf) return undefined;
  const out = { ...kf };
  for (const p of GRADE_KEY_PROPS) delete out[p];
  return Object.keys(out).length ? out : undefined;
}

/** Sorted timeline times of the keyframes of only `props`. */
export function propKeyTimes(c: Clip, props: readonly KeyProp[]): number[] {
  const set = new Set<number>();
  for (const p of props) for (const k of c.keyframes?.[p] || []) set.add(+(c.start + k.t).toFixed(5));
  return [...set].sort((a, b) => a - b);
}

// ---------- optimized media / proxies ----------

/**
 * The file the preview should play for `m`. With `useProxies` off the original
 * is used, except for media whose codec the preview can't decode (needsProxy).
 */
export function choosePlayablePath(m: Pick<MediaItem, 'path' | 'proxyPath' | 'needsProxy'>, useProxies: boolean): string {
  if (m.proxyPath && (useProxies || m.needsProxy)) return m.proxyPath;
  return m.path;
}

/** "Generate Optimized Media" applies: a ready, online video without any proxy yet. */
export function canGenerateOptimized(m: MediaItem): boolean {
  return m.kind === 'video' && m.status === 'ready' && !m.proxyPath;
}

/** "Delete Optimized Media" applies: the proxy was made on request (required proxies are kept). */
export function canDeleteOptimized(m: MediaItem): boolean {
  return !!(m.proxyOptional && m.proxyPath && !m.needsProxy && m.status !== 'proxy');
}

/**
 * The media pool isn't undoable (imports, proxies, probe results happen outside
 * history): when a project snapshot comes back (undo, redo, live-edit preview)
 * it takes the *current* version of each of its media items, and media imported
 * after the snapshot was taken is appended, so undo never loses an import nor
 * revives a stale import placeholder or deleted optimized media. Ids listed in
 * `removed` (the snapshot's removedMedia: deliberately deleted by Remove Media
 * before it) stay deleted. Returns `target` itself when nothing differs.
 */
export function carryMediaState(target: MediaItem[], current: MediaItem[], removed?: readonly string[]): MediaItem[] {
  if (target === current) return target;
  const cur = new Map(current.map((m) => [m.id, m]));
  let changed = false;
  const out = target.map((m) => {
    const c = cur.get(m.id);
    if (!c || c === m || sameMediaItem(c, m)) return m;
    changed = true;
    return c;
  });
  const have = new Set(target.map((m) => m.id));
  const gone = new Set(removed || []);
  for (const c of current) if (!have.has(c.id) && !gone.has(c.id)) { out.push(c); changed = true; }
  return changed ? out : target;
}

/** Shallow equality of two media items (every field identical). */
function sameMediaItem(a: MediaItem, b: MediaItem): boolean {
  const ka = Object.keys(a) as (keyof MediaItem)[];
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => a[k] === b[k]);
}

// ---------- keyboard edits: nudge, trim to playhead, match frame, replace, fit to fill ----------

const tidy = (t: number) => Math.round(t * 1e9) / 1e9;

/**
 * Nudge: move the clips `ids` (callers include linked partners) by `frames`
 * frames. Clips on `locked` tracks stay put. The move is clamped so no clip goes
 * before 0, and whatever the moved clips land on is overwritten (like a
 * drag-move). Keyframes are clip-relative, so they travel with the clip.
 */
export function nudgeClips(clips: Clip[], ids: string[], frames: number, fps: number, locked: Set<string> = new Set()): Clip[] {
  const group = new Set(ids);
  const moving = clips.filter((c) => group.has(c.id) && !locked.has(c.trackId));
  if (!moving.length || !frames) return clips;
  const dt = Math.max(frames / fps, -Math.min(...moving.map((c) => c.start)));
  if (Math.abs(dt) < 1e-9) return clips;
  const ids2 = new Set(moving.map((c) => c.id));
  let out = clips.map((c) => (ids2.has(c.id) ? { ...c, start: Math.max(0, tidy(c.start + dt)) } : c));
  const relink = new Map<string, string>();
  for (const c of out.filter((q) => ids2.has(q.id))) out = clearRange(out, c.trackId, c.start, clipEnd(c), ids2, relink);
  return out;
}

/**
 * Trim Start / End to playhead: every clip of `ids` (callers include linked
 * partners) that has the playhead `t` inside it, at least one frame from each
 * edge, loses its head (start → t) or tail (end → t). Clips on locked tracks are
 * left alone. With `ripple` the clip keeps its start (start trim) and later clips
 * on its track move left to close the gap; linked partners of moved clips follow
 * (see rippleRemove). Returns null when no clip contains the playhead.
 */
export function trimToPlayhead(clips: Clip[], ids: string[], t: number, edge: 'start' | 'end', ripple: boolean, fps: number, locked: Set<string> = new Set()): { clips: Clip[]; trimmed: string[] } | null {
  const minDur = 1 / fps - 1e-6;
  const group = new Set(ids);
  const targets = new Set(clips.filter((c) => group.has(c.id) && !locked.has(c.trackId) && t - c.start >= minDur && clipEnd(c) - t >= minDur).map((c) => c.id));
  if (!targets.size) return null;
  const cuts: RippleCut[] = [];
  let out = clips.map((c) => {
    if (!targets.has(c.id)) return c;
    if (edge === 'start') {
      const d = t - c.start;
      if (ripple) cuts.push({ trackId: c.trackId, from: t, amount: d });
      return moveHead(c, d);
    }
    const d = clipEnd(c) - t;
    if (ripple) cuts.push({ trackId: c.trackId, from: clipEnd(c), amount: d });
    return moveTail(c, -d);
  });
  if (ripple) out = rippleRemove(out, cuts, locked);
  return { clips: out, trimmed: [...targets] };
}

/**
 * Match frame: the timeline clip whose source to show. A selected media clip
 * under the playhead wins; otherwise the topmost enabled clip on a visible track
 * (video tracks top-first, then audio), else any media clip under the playhead.
 */
export function matchFrameClip(tracks: Track[], clips: Clip[], selection: string[], t: number): Clip | null {
  const order = new Map(tracks.map((tr, i) => [tr.id, i]));
  const under = clips
    .filter((c) => c.kind === 'media' && !!c.mediaId && order.has(c.trackId) && c.start <= t + 1e-6 && clipEnd(c) > t + 1e-6)
    .sort((a, b) => order.get(a.trackId)! - order.get(b.trackId)!);
  const sel = new Set(selection);
  const visible = (c: Clip) => c.enabled && !tracks[order.get(c.trackId)!].muted;
  return under.find((c) => sel.has(c.id)) ?? under.find(visible) ?? under[0] ?? null;
}

/** The source frame shown by `c` at timeline time `t`, and the source range the clip uses (for match frame). */
export function matchFrameRange(c: Clip, t: number, mediaDuration = Infinity): { time: number; in: number; out: number } {
  const out = Math.min(mediaDuration, c.in + srcDurationOf(c));
  return { time: Math.max(c.in, Math.min(out, sourceTime(c, t))), in: c.in, out };
}

/** What a replace edit puts into the timeline. */
export interface ReplaceSource { id: string; name: string; kind: MediaKind; duration: number; hasAudio: boolean }

/**
 * Replace edit: swap the media of timeline clip `targetId` for `src`, keeping
 * the clip's position, duration and attributes (grade, transform, keyframes,
 * fades). The source frame `srcT` (source playhead) lands on timeline time `t`
 * (timeline playhead) when that is inside the clip, else on the clip's start.
 * Video with audio also replaces the clip's linked audio partners with the same
 * alignment, or adds a linked audio clip on the first unlocked audio track when
 * it has none. Fails when the source doesn't cover the clip on either side.
 */
export function replaceEdit(tracks: Track[], clips: Clip[], targetId: string, src: ReplaceSource, srcT: number, t: number): { clips: Clip[]; ids: string[] } | { error: string } {
  const locked = new Set(tracks.filter((x) => x.locked).map((x) => x.id));
  const kindOf = new Map(tracks.map((x) => [x.id, x.kind]));
  const target = clips.find((c) => c.id === targetId);
  if (!target || locked.has(target.trackId)) return { error: 'No unlocked timeline clip to replace' };
  const visual = src.kind !== 'audio';
  if ((kindOf.get(target.trackId) === 'video') !== visual) return { error: visual ? 'Pick a video clip to replace with this source' : 'Pick an audio clip to replace with this audio source' };
  const anchor = t > target.start + 1e-6 && t < clipEnd(target) - 1e-6 ? t : target.start;
  const limit = src.kind === 'image' ? Infinity : src.duration;
  let error = '';
  const inFor = (c: Clip) => {
    if (src.kind === 'image') return 0;
    const inP = tidy(srcT + (c.start - anchor));
    if (inP < -1e-4) error ||= 'Replace: not enough source media before the source playhead';
    else if (inP + c.duration > limit + 1e-4) error ||= 'Replace: not enough source media after the source playhead';
    return Math.max(0, inP);
  };
  const swap = (c: Clip, linkId: string | undefined): Clip => ({
    ...c, kind: 'media', mediaId: src.id, name: src.name, in: inFor(c), speed: 1, speedKeys: undefined, title: undefined, solidColor: undefined, linkId,
  });
  const partners = target.linkId ? clips.filter((c) => c.id !== target.id && c.linkId === target.linkId && kindOf.get(c.trackId) === 'audio') : [];
  const withAudio = visual && src.hasAudio;
  const replaced = new Map<string, Clip>();
  let added: Clip | null = null;
  if (withAudio && partners.length) {
    const free = partners.filter((c) => !locked.has(c.trackId));
    replaced.set(target.id, swap(target, free.length ? target.linkId : undefined));
    for (const c of free) replaced.set(c.id, swap(c, target.linkId));
  } else if (withAudio && tracks.some((x) => x.kind === 'audio' && !locked.has(x.id))) {
    const linkId = target.linkId ?? uid();
    const aTrack = tracks.find((x) => x.kind === 'audio' && !locked.has(x.id))!;
    replaced.set(target.id, swap(target, linkId));
    added = swap(baseClip({ trackId: aTrack.id, kind: 'media', name: src.name, start: target.start, duration: target.duration }), linkId);
  } else {
    // only this clip changes media: it no longer belongs with its old linked partners
    replaced.set(target.id, swap(target, undefined));
  }
  if (error) return { error };
  let out = clips.map((c) => replaced.get(c.id) ?? c);
  if (added) {
    out = clearRange(out, added.trackId, added.start, clipEnd(added), new Set(), new Map());
    out = [...out, added];
  }
  return { clips: out, ids: [...replaced.keys(), ...(added ? [added.id] : [])] };
}

/**
 * Fit to fill: the speed that plays the source range [srcIn, srcOut) in exactly
 * the timeline range [tIn, tOut) (snapped to whole frames). Null when either
 * range is shorter than a frame.
 */
export function fitToFill(srcIn: number, srcOut: number, tIn: number, tOut: number, fps: number): { speed: number; duration: number } | null {
  const duration = snapFrame(tOut - tIn, fps);
  const srcDur = srcOut - srcIn;
  if (duration < 1 / fps - 1e-6 || srcDur < 1 / fps - 1e-6) return null;
  return { speed: srcDur / duration, duration };
}

// ---------- smart edit tools (scene cuts, silence removal, close all gaps) ----------

/** A time range in seconds. */
export interface TimeRange { start: number; end: number }

/** Timeline time at which clip `c` shows source time `src` (seconds into its media). */
export function timelineTimeOfSource(c: Clip, src: number): number {
  return c.start + timeForSrcOffset(c, src - c.in);
}

/** Sorted ranges with overlapping / touching ones merged; empty ranges dropped. */
export function mergeRanges(ranges: TimeRange[], eps = 1e-6): TimeRange[] {
  const out: TimeRange[] = [];
  for (const r of [...ranges].filter((x) => x.end - x.start > eps).sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + eps) last.end = Math.max(last.end, r.end);
    else out.push({ start: r.start, end: r.end });
  }
  return out;
}

/**
 * Timeline times to cut clip `c` at, for shot changes at source times `srcTimes`
 * (absolute seconds in its media): mapped through the clip's speed, snapped to
 * frames, kept only inside the clip (at least `minGap` from its edges and from
 * the previous cut, so flashes don't make one-frame shots), sorted and unique.
 */
export function sceneCutTimes(c: Clip, srcTimes: number[], fps: number, minGap = 0.2): number[] {
  const gap = Math.max(minGap, 1 / fps);
  const lo = c.start + gap, hi = clipEnd(c) - gap;
  const out: number[] = [];
  for (const s of [...srcTimes].sort((a, b) => a - b)) {
    const t = snapFrame(timelineTimeOfSource(c, s), fps);
    if (t < lo - 1e-6 || t > hi + 1e-6) continue;
    if (out.length && t - out[out.length - 1] < gap - 1e-6) continue;
    out.push(t);
  }
  return out;
}

/**
 * Split the clips `ids` at every time in `times`, as one edit. Clips that don't
 * span a time are left alone. At each cut the right pieces of one link group
 * share a fresh link id (see relinkedId), so every video piece stays linked to
 * its matching audio piece.
 */
export function splitClipsAt(clips: Clip[], ids: Iterable<string>, times: number[]): Clip[] {
  const target = new Set(ids);
  let out = clips;
  for (const t of [...new Set(times)].sort((a, b) => a - b)) {
    const relink = new Map<string, string>();
    const next: Clip[] = [];
    for (const c of out) {
      const parts = target.has(c.id) ? splitClip(c, t) : null;
      if (!parts) { next.push(c); continue; }
      const right = { ...parts[1], linkId: relinkedId(c.linkId, relink) };
      target.add(right.id);
      next.push(parts[0], right);
    }
    out = next;
  }
  return out;
}

/**
 * Timeline ranges to remove for the silences found in clip `c`'s audio.
 * `silences` are relative to `srcStart` (the source time the analysis began at).
 * Each range is mapped to the timeline, clamped to the clip and shrunk by `pad`
 * seconds on every side that is inside the clip (so speech keeps a little air;
 * silence at the clip's head/tail is removed completely), snapped to frames and
 * dropped when shorter than `minLen`. Overlapping results are merged.
 */
export function silenceRanges(c: Clip, silences: TimeRange[], srcStart: number, fps: number, pad = 0.1, minLen = 0.1): TimeRange[] {
  const cs = c.start, ce = clipEnd(c), frame = 1 / fps;
  const out: TimeRange[] = [];
  for (const r of silences) {
    let a = Math.max(cs, timelineTimeOfSource(c, srcStart + r.start));
    let b = Math.min(ce, timelineTimeOfSource(c, srcStart + r.end));
    a = a <= cs + frame ? cs : a + pad;
    b = b >= ce - frame ? ce : b - pad;
    a = Math.max(cs, snapFrame(a, fps));
    b = Math.min(ce, snapFrame(b, fps));
    if (b - a >= Math.max(minLen, frame) - 1e-6) out.push({ start: a, end: b });
  }
  return mergeRanges(out);
}

/**
 * Ripple-delete time ranges on every unlocked track of `trackIds`: whatever lies
 * inside a range is cut out (clips trimmed / split, see clearRange) and everything
 * after it moves left by the range's length, so all tracks stay in sync. Clips on
 * `locked` tracks are neither cut nor moved. One edit: split-off right pieces of
 * linked clips get a shared new link id per range.
 */
export function removeTimeRanges(clips: Clip[], trackIds: string[], ranges: TimeRange[], locked: Set<string> = new Set()): Clip[] {
  const tracks = trackIds.filter((id) => !locked.has(id));
  const set = new Set(tracks);
  let out = clips;
  // last range first, so the earlier ranges keep their timeline positions
  for (const r of mergeRanges(ranges).reverse()) {
    const relink = new Map<string, string>();
    for (const id of tracks) out = clearRange(out, id, r.start, r.end, new Set(), relink);
    out = rippleShift(out, set, r.end, r.end - r.start);
  }
  return out;
}

/**
 * How far (≤ amount) the ripple of rippleRemove(clips, [{trackId, from, amount}])
 * can go without a moved clip (or a linked partner that moves along) running into
 * a clip that stays, or below 0. 0 when a moved clip is linked to a clip on a
 * locked track (moving would break their sync).
 */
export function rippleRoom(clips: Clip[], trackId: string, from: number, amount: number, locked: Set<string> = new Set()): number {
  const trial = rippleRemove(clips, [{ trackId, from, amount }], locked);
  if (trial === clips) return 0;
  const moved = new Set<string>();
  trial.forEach((c, i) => { if (c !== clips[i]) moved.add(c.id); });
  const links = new Set(clips.filter((c) => moved.has(c.id) && c.linkId).map((c) => c.linkId));
  if (clips.some((c) => locked.has(c.trackId) && c.linkId && links.has(c.linkId))) return 0;
  let room = amount;
  for (const m of clips) {
    if (!moved.has(m.id)) continue;
    room = Math.min(room, m.start);
    for (const n of clips) {
      if (moved.has(n.id) || n.trackId !== m.trackId || n.start >= m.start - 1e-6) continue;
      room = Math.min(room, m.start - clipEnd(n));
    }
  }
  return Math.max(0, room);
}

/**
 * Close every gap on a track (including empty space before its first clip),
 * left to right, with the ripple rules of rippleRemove (linked partners on
 * other tracks move along). A gap is closed only as far as it can be without
 * collisions (see rippleRoom); gaps that can't move at all are skipped.
 */
export function closeAllGaps(clips: Clip[], trackId: string, locked: Set<string> = new Set(), eps = 1e-4): { clips: Clip[]; closed: number; removed: number } {
  let out = clips, closed = 0, removed = 0;
  if (locked.has(trackId)) return { clips, closed, removed };
  let cursor = -1; // gaps ending at or before this were handled already
  for (let guard = 0; guard < 100000; guard++) {
    const cs = out.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
    let prevEnd = 0;
    let gap: TimeRange | null = null;
    for (const c of cs) {
      if (c.start > prevEnd + eps && c.start > cursor + eps) { gap = { start: prevEnd, end: c.start }; break; }
      prevEnd = Math.max(prevEnd, clipEnd(c));
    }
    if (!gap) break;
    const amount = rippleRoom(out, trackId, gap.end, gap.end - gap.start, locked);
    if (amount > eps) {
      out = rippleRemove(out, [{ trackId, from: gap.end, amount }], locked);
      closed++;
      removed += amount;
    }
    cursor = gap.end - Math.max(0, amount);
  }
  return { clips: out, closed, removed };
}
