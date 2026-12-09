// Factories and pure helpers for the project model. No React, no DOM, so these
// are easy to unit test.
import { nanoid } from 'nanoid';
import type { Clip, ColorGrade, MediaItem, Project, TitleData, Track, TrackKind, Transform } from './types';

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
      const right = { ...c, id: uid(), start: end, in: c.in + (end - cs) * c.speed, duration: ce - end, transitionIn: undefined };
      out.push(left, right);
      continue;
    }
    if (cs < start) { out.push({ ...c, duration: start - cs }); continue; }
    // starts inside the range, ends after
    out.push({ ...c, start: end, in: c.in + (end - cs) * c.speed, duration: ce - end, transitionIn: undefined });
  }
  return out;
}

/** Split clip at timeline time t. Returns [left, right] or null when t is not inside. */
export function splitClip(c: Clip, t: number): [Clip, Clip] | null {
  if (t <= c.start + 1e-4 || t >= clipEnd(c) - 1e-4) return null;
  const leftDur = t - c.start;
  const left: Clip = { ...c, duration: leftDur, fadeOut: 0 };
  const right: Clip = { ...c, id: uid(), start: t, in: c.in + leftDur * c.speed, duration: c.duration - leftDur, fadeIn: 0, transitionIn: undefined };
  return [left, right];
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
