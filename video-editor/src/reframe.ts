// Social versions with smart reframe (pure logic, no store / Electron access).
//
// A social version is a duplicate of the active timeline at a new frame size
// (9:16, 1:1, 4:5) in which every visual media clip is zoomed to cover the new
// frame and positioned on its subject. The subject comes from an FFmpeg analysis
// in the main process (electron/media.cjs analyzeReframe): per sample a point of
// interest in normalized source coordinates. Here that path is cleaned up
// (unreliable samples, median, moving average, dead zone), clamped so the crop
// never leaves the source, reduced to a few keyframes and turned into
// transform.x / transform.y (project pixels from the centre; scale 1 = fit).
import type { Clip, Keyframe, MediaItem, Project, Track } from './types';
import { activeTimeline, duplicateTimelineIn, srcDurationOf, timeForSrcOffset } from './model';
import type { TimelineView } from './model';

export type SocialPresetId = '9:16' | '1:1' | '4:5';
export interface SocialPreset { id: SocialPresetId; label: string; width: number; height: number }

export const SOCIAL_PRESETS: SocialPreset[] = [
  { id: '9:16', label: 'Vertical 9:16', width: 1080, height: 1920 },
  { id: '1:1', label: 'Square 1:1', width: 1080, height: 1080 },
  { id: '4:5', label: 'Portrait 4:5', width: 1080, height: 1350 },
];

export const socialPreset = (id: SocialPresetId) => SOCIAL_PRESETS.find((p) => p.id === id)!;

/** One analysed sample: t = source seconds from the analysed start, x/y = 0..1 of the source frame, w = saliency energy (0 = nothing). */
export interface ReframeSample { t: number; x: number; y: number; w: number }
export interface ReframeAnalysis { samples: ReframeSample[]; fps?: number; w?: number; h?: number }

// ---------- framing math ----------

/** Pixels per source pixel at transform.scale 1 (the renderer fits the source inside the frame). */
export const fitFactor = (srcW: number, srcH: number, W: number, H: number) => Math.min(W / srcW, H / srcH);

/** transform.scale at which the source covers a W×H frame with no bars (1 when it already does). */
export function coverZoom(srcW: number, srcH: number, W: number, H: number): number {
  if (!(srcW > 0 && srcH > 0 && W > 0 && H > 0)) return 1;
  return Math.max(W / srcW, H / srcH) / Math.min(W / srcW, H / srcH);
}

/** Fraction of the source width / height visible in the frame at `scale` (1 = all of it). */
export function visibleFraction(srcW: number, srcH: number, W: number, H: number, scale: number): { fx: number; fy: number } {
  const k = fitFactor(srcW, srcH, W, H) * scale;
  return { fx: Math.min(1, W / (srcW * k)), fy: Math.min(1, H / (srcH * k)) };
}

/** Normalized source coordinate `v` (crop centre) clamped so a crop of `vis` (fraction of the source) stays inside it. */
export const clampCentre = (v: number, vis: number) => (vis >= 1 ? 0.5 : Math.min(1 - vis / 2, Math.max(vis / 2, v)));

/**
 * transform.x / transform.y that put the normalized source point (px, py) at the
 * frame centre at `scale`, clamped so the source still covers the frame.
 */
export function offsetFor(px: number, py: number, srcW: number, srcH: number, W: number, H: number, scale: number): { x: number; y: number } {
  const k = fitFactor(srcW, srcH, W, H) * scale;
  const dw = srcW * k, dh = srcH * k;
  const { fx, fy } = visibleFraction(srcW, srcH, W, H, scale);
  const x = -(clampCentre(px, fx) - 0.5) * dw;
  const y = -(clampCentre(py, fy) - 0.5) * dh;
  return { x: Math.round(x * 10) / 10 + 0, y: Math.round(y * 10) / 10 + 0 };
}

// ---------- path smoothing and keyframe reduction ----------

export interface PathOptions {
  /** Samples with less saliency than this fraction of the median are unreliable (filled from neighbours). */
  minWeight: number;
  /** Median filter radius (samples). */
  medianRadius: number;
  /** Moving average window (seconds). */
  smoothSec: number;
  /** Dead zone (fraction of the crop width): the virtual camera ignores subject moves smaller than this. */
  deadZone: number;
  /** About one keyframe per this many seconds. */
  keyInterval: number;
  /** Keys changing less than this fraction of the crop width are dropped. */
  minStep: number;
}

export const DEFAULT_PATH_OPTIONS: PathOptions = { minWeight: 0.15, medianRadius: 2, smoothSec: 1.5, deadZone: 0.08, keyInterval: 1, minStep: 0.04 };

function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Time-based moving average (window `win` seconds, centred). */
function movingAverage(times: number[], v: number[], win: number): number[] {
  if (win <= 0 || v.length < 3) return [...v];
  const h = win / 2;
  return v.map((_, i) => {
    let s = 0, n = 0;
    for (let j = i; j >= 0 && times[i] - times[j] <= h + 1e-9; j--) { s += v[j]; n++; }
    for (let j = i + 1; j < v.length && times[j] - times[i] <= h + 1e-9; j++) { s += v[j]; n++; }
    return s / n;
  });
}

/**
 * The virtual camera path of one axis: `values` are the raw points of interest
 * (0..1), `vis` the crop size as a fraction of the source on that axis. Returns
 * the smoothed crop centre per sample, clamped inside the source.
 */
export function smoothAxis(times: number[], values: number[], weights: number[], vis: number, opts: Partial<PathOptions> = {}): number[] {
  const o = { ...DEFAULT_PATH_OPTIONS, ...opts };
  const n = values.length;
  if (!n) return [];
  if (vis >= 1) return values.map(() => 0.5);
  // 1. unreliable samples (flat frames) take their nearest reliable neighbour (centre when there is none)
  const med = median(weights.filter((w) => w > 0));
  const ok = weights.map((w) => w > 0 && w >= med * o.minWeight);
  let v = values.map((x, i) => (ok[i] ? x : NaN));
  if (!ok.some(Boolean)) v = values.map(() => 0.5);
  else {
    for (let i = 0; i < n; i++) if (Number.isNaN(v[i])) {
      let a = i - 1, b = i + 1;
      while (a >= 0 && !ok[a]) a--;
      while (b < n && !ok[b]) b++;
      v[i] = a < 0 ? values[b] : b >= n ? values[a] : (i - a <= b - i ? values[a] : values[b]);
    }
  }
  // 2. median filter (drops single-sample outliers), 3. moving average
  const r = o.medianRadius;
  v = v.map((_, i) => median(v.slice(Math.max(0, i - r), Math.min(n, i + r + 1))));
  v = movingAverage(times, v, o.smoothSec);
  // 4. dead zone: the camera only follows once the subject leaves a band around it
  const dz = o.deadZone * vis;
  let cam = v[0];
  v = v.map((x) => {
    if (x - cam > dz) cam = x - dz;
    else if (cam - x > dz) cam = x + dz;
    return cam;
  });
  // 5. ease the dead-zone corners, then keep the crop inside the source
  v = movingAverage(times, v, o.smoothSec / 2);
  return v.map((x) => clampCentre(x, vis));
}

/**
 * A few keyframes for a smoothed path: about one per `keyInterval` seconds,
 * dropping keys that change less than `minStep` of the crop size. A path that
 * hardly moves becomes a single (static) key. When the camera holds and then
 * moves, the last held sample is kept so the move doesn't start early.
 */
export function reduceKeys(times: number[], values: number[], vis: number, opts: Partial<PathOptions> = {}): { t: number; v: number }[] {
  const o = { ...DEFAULT_PATH_OPTIONS, ...opts };
  if (!values.length) return [];
  const step = Math.max(1e-6, o.minStep * Math.min(1, vis));
  const lo = Math.min(...values), hi = Math.max(...values);
  if (hi - lo < step * 1.5) return [{ t: times[0], v: median(values) }];
  // candidates: about one sample per keyInterval, plus the last one
  const cand: number[] = [0];
  for (let i = 1; i < values.length; i++) if (times[i] - times[cand[cand.length - 1]] >= o.keyInterval - 1e-6) cand.push(i);
  if (cand[cand.length - 1] !== values.length - 1) cand.push(values.length - 1);
  const keys: { t: number; v: number }[] = [{ t: times[0], v: values[0] }];
  let skipped: number | null = null;
  for (const i of cand.slice(1)) {
    const last = keys[keys.length - 1];
    if (Math.abs(values[i] - last.v) >= step) {
      if (skipped != null) keys.push({ t: times[skipped], v: last.v }); // hold until here
      keys.push({ t: times[i], v: values[i] });
      skipped = null;
    } else skipped = i;
  }
  return keys;
}

// ---------- clips ----------

/** True for a clip that sits on a video track and shows a video or image. */
export function isReframeTarget(c: Clip, media: MediaItem | undefined, trackKind: Track['kind'] | undefined): media is MediaItem {
  return c.kind === 'media' && trackKind === 'video' && !!media && (media.kind === 'video' || media.kind === 'image') && media.width > 0 && media.height > 0;
}

/** Cache / lookup key of the source range a clip shows (analyses are shared by clips with the same range). */
export function reframeKey(c: Clip, media: MediaItem): string {
  if (media.kind === 'image') return `${media.id}|image`;
  return `${media.id}|${c.in.toFixed(3)}|${srcDurationOf(c).toFixed(3)}`;
}

/** The analysis jobs a timeline needs: one per distinct source range of its visual media clips. */
export function reframeJobs(p: Pick<Project, 'tracks' | 'clips' | 'media'>): { key: string; media: MediaItem; start: number; dur: number; image: boolean; name: string }[] {
  const kind = new Map(p.tracks.map((t) => [t.id, t.kind]));
  const out = new Map<string, { key: string; media: MediaItem; start: number; dur: number; image: boolean; name: string }>();
  for (const c of p.clips) {
    const m = p.media.find((x) => x.id === c.mediaId);
    if (!isReframeTarget(c, m, kind.get(c.trackId))) continue;
    const key = reframeKey(c, m);
    if (!out.has(key)) out.set(key, { key, media: m, start: m.kind === 'image' ? 0 : c.in, dur: m.kind === 'image' ? 0 : srcDurationOf(c), image: m.kind === 'image', name: c.name });
  }
  return [...out.values()];
}

export interface Size { width: number; height: number }

/** Below this scale (or when rotated) a clip is treated as picture-in-picture / graphic, not as the full frame. */
const PIP_SCALE = 0.95;

const roundKey = (t: number) => Math.round(t * 1e4) / 1e4;

/**
 * `c` (a visual clip of a `from`-sized timeline) reframed for a `to`-sized one:
 * - full-frame media: zoomed to cover (any extra punch-in kept, scale keys
 *   scaled), centred on the analysed subject; a moving subject gives x/y
 *   keyframes, otherwise a static position. No analysis: centred.
 * - picture-in-picture (scaled down / rotated): size kept, position moved in
 *   proportion to the frame.
 * - titles: text shrunk when the frame gets narrower, so lines that fitted still fit.
 * - solids, adjustment clips, anything else: unchanged.
 * `reframed` tells whether the clip got a new framing, `tracking` whether it follows the subject.
 */
export function reframeClip(c: Clip, media: MediaItem | undefined, trackKind: Track['kind'] | undefined, from: Size, to: Size, analysis?: ReframeAnalysis, opts: Partial<PathOptions> = {}): { clip: Clip; reframed: boolean; tracking: boolean } {
  const W = to.width, H = to.height;
  if (c.kind === 'title' && c.title) {
    const f = Math.min(1, (W / H) / (from.width / from.height));
    if (f >= 0.999) return { clip: c, reframed: false, tracking: false };
    return { clip: { ...c, title: { ...c.title, size: Math.max(8, Math.round(c.title.size * f * 10) / 10) } }, reframed: false, tracking: false };
  }
  if (!isReframeTarget(c, media, trackKind)) return { clip: c, reframed: false, tracking: false };
  const tr = c.transform;
  const kf = { ...(c.keyframes || {}) };
  if (Math.abs(tr.scale) < PIP_SCALE || Math.abs(tr.rotation) > 0.01) {
    // picture-in-picture: same relative size (scale is relative to fit) and relative position
    const sx = W / from.width, sy = H / from.height;
    for (const [prop, s] of [['x', sx], ['y', sy]] as const) if (kf[prop]) kf[prop] = kf[prop]!.map((k) => ({ ...k, v: Math.round(k.v * s * 10) / 10 }));
    return { clip: { ...c, transform: { ...tr, x: Math.round(tr.x * sx * 10) / 10, y: Math.round(tr.y * sy * 10) / 10 }, keyframes: c.keyframes ? kf : undefined }, reframed: true, tracking: false };
  }
  const sw = media.width, sh = media.height;
  const zoom = coverZoom(sw, sh, W, H);
  const scale = Math.round(zoom * Math.max(1, tr.scale) * 1e4) / 1e4;
  if (kf.scale) kf.scale = kf.scale.map((k) => ({ ...k, v: Math.round(k.v * zoom * 1e4) / 1e4 }));
  // clamp with the smallest scale the clip reaches (largest visible area)
  const minScale = Math.min(scale, ...(kf.scale || []).map((k) => k.v));
  const { fx, fy } = visibleFraction(sw, sh, W, H, minScale);
  const k = fitFactor(sw, sh, W, H) * scale;
  const toX = (v: number) => Math.round(-(v - 0.5) * sw * k * 10) / 10 + 0;
  const toY = (v: number) => Math.round(-(v - 0.5) * sh * k * 10) / 10 + 0;
  delete kf.x; delete kf.y;
  const samples = (analysis?.samples || []).filter((s) => Number.isFinite(s.x) && Number.isFinite(s.y));
  let x = 0, y = 0, tracking = false;
  if (samples.length) {
    const times = samples.map((s) => s.t), weights = samples.map((s) => s.w);
    const keysX = reduceKeys(times, smoothAxis(times, samples.map((s) => s.x), weights, fx, opts), fx, opts);
    const keysY = reduceKeys(times, smoothAxis(times, samples.map((s) => s.y), weights, fy, opts), fy, opts);
    // source seconds (from the clip's in point) → clip-local timeline seconds (handles speed and ramps)
    const local = (t: number) => roundKey(Math.min(c.duration, Math.max(0, timeForSrcOffset(c, t))));
    const toKeys = (keys: { t: number; v: number }[], px: (v: number) => number): Keyframe[] => {
      const out: Keyframe[] = [];
      for (const kk of keys) {
        const t = local(kk.t);
        const v = px(kk.v);
        if (out.length && Math.abs(out[out.length - 1].t - t) < 1e-3) out[out.length - 1] = { t, v, ease: 'linear' };
        else out.push({ t: out.length ? t : 0, v, ease: 'linear' });
      }
      return out;
    };
    const kx = media.kind === 'image' ? [] : toKeys(keysX, toX), ky = media.kind === 'image' ? [] : toKeys(keysY, toY);
    if (kx.length > 1) { kf.x = kx; tracking = true; } else x = toX(keysX.length ? median(keysX.map((q) => q.v)) : clampCentre(0.5, fx));
    if (ky.length > 1) { kf.y = ky; tracking = true; } else y = toY(keysY.length ? median(keysY.map((q) => q.v)) : clampCentre(0.5, fy));
    if (kf.x) x = kf.x[0].v;
    if (kf.y) y = kf.y[0].v;
  }
  const keyframes = Object.keys(kf).length ? kf : undefined;
  return { clip: { ...c, transform: { ...tr, scale, x, y }, keyframes }, reframed: true, tracking };
}

export interface SocialStats { name: string; width: number; height: number; reframed: number; tracking: number }

/**
 * The project with a social version of the active timeline: a copy named
 * "<name> <preset>" at the preset's size, made active, with its clips reframed.
 * `analyses` maps clip ids of the *active* timeline to their analysis (missing:
 * centred). One project change, so one undo step.
 */
export function makeSocialVersionIn(p: Project, presetId: SocialPresetId, analyses: Map<string, ReframeAnalysis> = new Map(), view?: TimelineView, now = Date.now(), opts: Partial<PathOptions> = {}): { project: Project; stats: SocialStats } {
  const preset = socialPreset(presetId);
  const from = { width: p.width, height: p.height }, to = { width: preset.width, height: preset.height };
  const q = duplicateTimelineIn(p, undefined, view, now, { name: `${activeTimeline(p).name} ${preset.id}`, ...to });
  const kind = new Map(p.tracks.map((t) => [t.id, t.kind]));
  let reframed = 0, tracking = 0;
  // the copy's clips are in the same order as the originals (cloneTimelineContent)
  const clips = q.clips.map((c, i) => {
    const orig = p.clips[i];
    const r = reframeClip(c, p.media.find((m) => m.id === c.mediaId), kind.get(orig.trackId), from, to, analyses.get(orig.id), opts);
    if (r.reframed) reframed++;
    if (r.tracking) tracking++;
    return r.clip;
  });
  return { project: { ...q, clips }, stats: { name: activeTimeline(q).name, width: to.width, height: to.height, reframed, tracking } };
}
