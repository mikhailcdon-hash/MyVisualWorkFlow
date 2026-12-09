// Works out what is visible at a given timeline time: which clips, at which
// source time, and with which transition/fade/animation effects. Pure logic,
// shared by the live preview and the exporter.
import type { Clip, Project, Track } from '../types';
import { clipEnd, resolveClip, sourceTime } from '../model';

export interface VisualItem {
  clip: Clip;
  track: Track;
  srcTime: number;
  opacity: number;
  fadeColor?: [number, number, number, number];
  wipe?: [number, number, number, number];
  circle?: number;
  offset?: [number, number];
  scaleMul?: number;
  typeChars?: number; // typewriter titles: characters visible
  role: 'main' | 'outgoing';
}

const ease = (x: number) => x * x * (3 - 2 * x);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

function clipFadeOpacity(c: Clip, t: number) {
  let o = 1;
  const local = t - c.start;
  if (c.fadeIn > 0) o *= clamp01(local / c.fadeIn);
  if (c.fadeOut > 0) o *= clamp01((clipEnd(c) - t) / c.fadeOut);
  return o;
}

function titleAnim(item: VisualItem, t: number, height: number) {
  const c = item.clip;
  if (c.kind !== 'title' || !c.title) return;
  const local = t - c.start;
  const remain = clipEnd(c) - t;
  const a = c.title.animation;
  const inD = Math.min(0.6, c.duration / 3);
  if (a === 'fade') item.opacity *= clamp01(local / inD) * clamp01(remain / inD);
  if (a === 'slideUp') {
    const p = ease(clamp01(local / inD));
    item.offset = [0, (1 - p) * height * 0.06];
    item.opacity *= p * clamp01(remain / inD);
  }
  if (a === 'pop') {
    const p = clamp01(local / (inD * 0.8));
    const back = 1 + 2.2 * Math.pow(p - 1, 3) + 1.2 * Math.pow(p - 1, 2); // easeOutBack
    item.scaleMul = 0.4 + 0.6 * back;
    item.opacity *= clamp01(p * 3) * clamp01(remain / inD);
  }
  if (a === 'typewriter') {
    const n = c.title.text.length;
    const perChar = Math.min(0.06, (c.duration * 0.6) / Math.max(1, n));
    item.typeChars = Math.min(n, Math.floor(local / perChar) + 1);
    item.opacity *= clamp01(remain / inD);
  }
}

/** Visual layers at time t, bottom-most first. */
export function evaluateVisual(p: Project, t: number): VisualItem[] {
  const out: VisualItem[] = [];
  const vts = p.tracks.filter((tr) => tr.kind === 'video');
  const W = p.width, H = p.height;
  const frame = 1 / p.fps;
  for (let i = vts.length - 1; i >= 0; i--) {
    const track = vts[i];
    if (track.muted) continue;
    const clips = p.clips.filter((c) => c.trackId === track.id && c.enabled).sort((a, b) => a.start - b.start);
    const idx = clips.findIndex((c) => t >= c.start - 1e-9 && t < clipEnd(c) - 1e-9);
    if (idx < 0) continue;
    const b = resolveClip(clips[idx], t);
    const main: VisualItem = { clip: b, track, srcTime: sourceTime(b, t), opacity: b.transform.opacity * clipFadeOpacity(b, t), role: 'main' };
    titleAnim(main, t, H);
    const tr = b.transitionIn;
    if (tr && tr.duration > 0 && t < b.start + tr.duration) {
      const pr = clamp01((t - b.start) / tr.duration);
      const e = ease(pr);
      const prev = idx > 0 && Math.abs(clipEnd(clips[idx - 1]) - b.start) < frame * 1.5 ? resolveClip(clips[idx - 1], Math.min(t, clipEnd(clips[idx - 1]) - 1e-3)) : null;
      const a: VisualItem | null = prev ? { clip: prev, track, srcTime: sourceTime(prev, t), opacity: prev.transform.opacity, role: 'outgoing' } : null;
      if (a) titleAnim(a, Math.min(t, clipEnd(prev!) - 1e-3), H);
      switch (tr.type) {
        case 'dissolve':
          main.opacity *= pr;
          break;
        case 'dipBlack':
        case 'dipWhite': {
          const col: [number, number, number] = tr.type === 'dipBlack' ? [0, 0, 0] : [1, 1, 1];
          if (pr < 0.5) {
            if (a) { a.fadeColor = [...col, pr * 2]; out.push(a); }
            else { main.opacity = 0; }
            if (!a) { /* fade from color over lower tracks */ out.push({ ...main, opacity: b.transform.opacity, fadeColor: [...col, 1], role: 'main' }); }
            continue;
          }
          main.fadeColor = [...col, (1 - pr) * 2];
          out.push(main);
          continue;
        }
        case 'wipeLeft': main.wipe = [0, 0, e, 1]; break;
        case 'wipeRight': main.wipe = [1 - e, 0, 1, 1]; break;
        case 'wipeUp': main.wipe = [0, 1 - e, 1, 1]; break;
        case 'slideLeft':
          main.offset = [(1 - e) * W, 0];
          if (a) a.offset = [-e * W, 0];
          break;
        case 'slideRight':
          main.offset = [-(1 - e) * W, 0];
          if (a) a.offset = [e * W, 0];
          break;
        case 'zoom':
          main.scaleMul = 0.6 + 0.4 * e;
          main.opacity *= pr;
          if (a) { a.scaleMul = 1 + 0.4 * e; }
          break;
        case 'circle':
          main.circle = e * 1.05;
          break;
      }
      if (a) out.push(a);
    }
    out.push(main);
  }
  return out;
}

/** Clips whose media should be decoding around time t (for preloading). */
export function clipsNear(p: Project, t: number, ahead = 2): Clip[] {
  return p.clips.filter((c) => c.enabled && c.start < t + ahead && clipEnd(c) > t - 0.5);
}

export interface AudioItem { clip: Clip; track: Track; srcTime: number; gain: number; pan: number }

/** Audible clips at time t with their effective gain (clip * track * fades). */
export function evaluateAudio(p: Project, t: number): AudioItem[] {
  const ats = p.tracks.filter((tr) => tr.kind === 'audio');
  const anySolo = ats.some((tr) => tr.solo);
  const out: AudioItem[] = [];
  for (const track of ats) {
    if (track.muted || (anySolo && !track.solo)) continue;
    for (const c of p.clips) {
      if (c.trackId !== track.id || !c.enabled) continue;
      if (t < c.start || t >= clipEnd(c)) continue;
      const r = resolveClip(c, t);
      out.push({ clip: r, track, srcTime: sourceTime(c, t), gain: r.volume * track.volume * clipFadeOpacity(c, t), pan: Math.max(-1, Math.min(1, c.pan + track.pan)) });
    }
  }
  return out;
}

export function audibleClips(p: Project) {
  const ats = p.tracks.filter((tr) => tr.kind === 'audio');
  const anySolo = ats.some((tr) => tr.solo);
  const ok = new Map(ats.filter((tr) => !tr.muted && (!anySolo || tr.solo)).map((tr) => [tr.id, tr]));
  return p.clips.filter((c) => c.enabled && ok.has(c.trackId)).map((c) => ({ clip: c, track: ok.get(c.trackId)! }));
}
