import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'module';
import { baseClip, newProject, duplicateTimelineIn, switchToTimeline, addTimeline, deleteTimelineIn, listTimelines, sanitizeTimelines, describeChange, activeTimeline } from '../src/model';
import {
  coverZoom, offsetFor, visibleFraction, smoothAxis, reduceKeys, reframeClip, reframeJobs, makeSocialVersionIn, SOCIAL_PRESETS,
} from '../src/reframe';
import type { ReframeAnalysis } from '../src/reframe';
import type { Clip, MediaItem, Project } from '../src/types';

const require = createRequire(import.meta.url);
const { saliencyPoint, saliencyTrack, reframeSampleSize } = require('../electron/media.cjs');

const media = (id: string, kind: MediaItem['kind'], width = 1920, height = 1080): MediaItem => ({
  id, path: `/m/${id}`, name: id, kind, duration: 20, width, height, fps: 30, hasAudio: kind === 'video', videoCodec: 'h264', audioCodec: null, size: 1, needsProxy: false, status: 'ready',
});

/** w×h black frame with a white box (x0, y0, bw, bh). */
function frame(w: number, h: number, x0: number, y0: number, bw: number, bh: number): Uint8Array {
  const f = new Uint8Array(w * h);
  for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) f[y * w + x] = 255;
  return f;
}

/** Analysis of a subject moving linearly from x0 to x1 over `dur` s (3 samples/s). */
function movingAnalysis(x0: number, x1: number, dur: number): ReframeAnalysis {
  const n = Math.round(dur * 3);
  return { samples: Array.from({ length: n }, (_, i) => ({ t: i / 3, x: x0 + ((x1 - x0) * i) / (n - 1), y: 0.5, w: 50 })) };
}

describe('cover zoom / framing math', () => {
  it('zoom 1 = fit; cover zoom fills the frame with no bars', () => {
    expect(coverZoom(1920, 1080, 1920, 1080)).toBeCloseTo(1);
    expect(coverZoom(1920, 1080, 1080, 1920)).toBeCloseTo((1920 / 1080) ** 2, 4); // 3.16
    expect(coverZoom(1920, 1080, 1080, 1080)).toBeCloseTo(1920 / 1080, 4);
    expect(coverZoom(1920, 1080, 1080, 1350)).toBeCloseTo((1350 / 1080) / (1080 / 1920), 4);
    expect(coverZoom(1080, 1920, 1080, 1920)).toBeCloseTo(1);
    // at cover zoom the displayed source is at least the frame on both axes
    for (const p of SOCIAL_PRESETS) {
      const z = coverZoom(1920, 1080, p.width, p.height);
      const k = Math.min(p.width / 1920, p.height / 1080) * z;
      expect(1920 * k).toBeGreaterThanOrEqual(p.width - 1e-6);
      expect(1080 * k).toBeGreaterThanOrEqual(p.height - 1e-6);
    }
  });

  it('visible fraction and clamped offsets keep the crop inside the source', () => {
    const z = coverZoom(1920, 1080, 1080, 1920);
    const { fx, fy } = visibleFraction(1920, 1080, 1080, 1920, z);
    expect(fx).toBeCloseTo(0.3164, 3);
    expect(fy).toBeCloseTo(1);
    expect(offsetFor(0.5, 0.5, 1920, 1080, 1080, 1920, z)).toEqual({ x: 0, y: 0 });
    const dw = 1920 * (1080 / 1920) * z; // displayed source width
    // subject at the far left: the frame's left edge meets the source's left edge, no further
    expect(offsetFor(0, 0.5, 1920, 1080, 1080, 1920, z).x).toBeCloseTo((dw - 1080) / 2, 0);
    expect(offsetFor(1, 0.5, 1920, 1080, 1080, 1920, z).x).toBeCloseTo(-(dw - 1080) / 2, 0);
    // subject at 0.3: moves the image right by 0.2 of its width
    expect(offsetFor(0.3, 0.5, 1920, 1080, 1080, 1920, z).x).toBeCloseTo(0.2 * dw, 0);
  });
});

describe('saliency (electron/media.cjs)', () => {
  it('finds a detailed box on a flat frame (detail only)', () => {
    const w = 160, h = 90;
    const p = saliencyPoint(frame(w, h, 110, 20, 20, 20), null, w, h);
    expect(p.x).toBeGreaterThan(0.68);
    expect(p.x).toBeLessThan(0.78); // box centre 120/160 = 0.75, centre bias pulls slightly in
    expect(p.y).toBeGreaterThan(0.3);
    expect(p.y).toBeLessThan(0.38); // 30/90
    expect(p.w).toBeGreaterThan(0);
  });

  it('flat frame: centre with zero weight', () => {
    expect(saliencyPoint(new Uint8Array(160 * 90).fill(40), null, 160, 90)).toEqual({ x: 0.5, y: 0.5, w: 0 });
  });

  it('motion beats static detail', () => {
    const w = 160, h = 90;
    // a static textured block on the left, a box moving on the right
    const still = (f: Uint8Array) => { for (let y = 30; y < 60; y++) for (let x = 10; x < 40; x += 2) f[y * w + x] = 200; return f; };
    const a = still(frame(w, h, 120, 40, 12, 12)), b = still(frame(w, h, 128, 40, 12, 12));
    const p = saliencyPoint(b, a, w, h);
    expect(p.x).toBeGreaterThan(0.6);
  });

  it('a sliding box is followed over time', () => {
    const w = 160, h = 90, n = 10;
    const buf = new Uint8Array(w * h * n);
    for (let i = 0; i < n; i++) buf.set(frame(w, h, 10 + i * 13, 35, 16, 20), i * w * h);
    const tr = saliencyTrack(buf, w, h, 2);
    expect(tr.length).toBe(n);
    expect(tr[3].t).toBeCloseTo(1.5);
    for (let i = 1; i < n; i++) expect(tr[i].x).toBeGreaterThan(tr[i - 1].x);
    expect(tr[0].x).toBeLessThan(0.2);
    expect(tr[n - 1].x).toBeGreaterThan(0.8);
  });

  it('sample size keeps the aspect (even, clamped)', () => {
    expect(reframeSampleSize(1920, 1080)).toEqual({ w: 160, h: 90 });
    expect(reframeSampleSize(1080, 1920)).toEqual({ w: 160, h: 284 });
    expect(reframeSampleSize(0, 0)).toEqual({ w: 160, h: 90 });
  });
});

describe('path smoothing and keyframe reduction', () => {
  const times = Array.from({ length: 30 }, (_, i) => i / 3);
  it('a jittery static subject gives one static key', () => {
    const v = times.map((_, i) => 0.45 + (i % 2 ? 0.01 : -0.01) + (i === 12 ? 0.3 : 0)); // jitter + one outlier
    const s = smoothAxis(times, v, times.map(() => 10), 0.3);
    expect(Math.max(...s) - Math.min(...s)).toBeLessThan(0.01);
    const k = reduceKeys(times, s, 0.3);
    expect(k.length).toBe(1);
    expect(k[0].v).toBeCloseTo(0.45, 1);
  });

  it('a moving subject gives a few keys (≈1 per second at most) that follow it', () => {
    const v = times.map((t) => 0.2 + 0.06 * t); // 0.2 → 0.78 over 10 s
    const s = smoothAxis(times, v, times.map(() => 10), 0.3);
    const k = reduceKeys(times, s, 0.3);
    expect(k.length).toBeGreaterThan(3);
    expect(k.length).toBeLessThanOrEqual(12);
    for (let i = 1; i < k.length; i++) { expect(k[i].t).toBeGreaterThan(k[i - 1].t); expect(k[i].v).toBeGreaterThanOrEqual(k[i - 1].v - 1e-9); }
    expect(k[k.length - 1].v).toBeGreaterThan(0.6);
    // clamped: the 0.3-wide crop can't be centred closer than 0.15 to an edge
    for (const q of k) { expect(q.v).toBeGreaterThanOrEqual(0.15 - 1e-9); expect(q.v).toBeLessThanOrEqual(0.85 + 1e-9); }
  });

  it('flat / low-saliency samples take their neighbours, no subject at all = centre', () => {
    const v = times.map((_, i) => (i < 15 ? 0.3 : 0.9));
    const w = times.map((_, i) => (i < 15 ? 10 : 0)); // the second half is flat
    const s = smoothAxis(times, v, w, 0.3);
    expect(s[s.length - 1]).toBeCloseTo(0.3, 1);
    expect(smoothAxis(times, v, times.map(() => 0), 0.3).every((x) => x === 0.5)).toBe(true);
    expect(smoothAxis(times, v, w, 1).every((x) => x === 0.5)).toBe(true); // nothing to pan
  });

  it('hold-then-move keeps the hold', () => {
    const v = times.map((t) => (t < 5 ? 0.3 : 0.7));
    const s = smoothAxis(times, v, times.map(() => 10), 0.3);
    const k = reduceKeys(times, s, 0.3);
    // the camera is still around 0.3 just before the move
    const before = k.filter((q) => q.t <= 3.5);
    expect(before.every((q) => Math.abs(q.v - 0.3) < 0.02)).toBe(true);
    expect(k[k.length - 1].v).toBeGreaterThan(0.65);
  });
});

describe('reframeClip', () => {
  const p = newProject();
  const V = p.tracks.find((t) => t.kind === 'video')!.id;
  const from = { width: 1920, height: 1080 }, to = { width: 1080, height: 1920 };
  const vid = media('v', 'video');
  const clip = (extra: Partial<Clip> = {}) => baseClip({ trackId: V, kind: 'media', mediaId: 'v', name: 'v', start: 5, duration: 10, in: 2, ...extra });

  it('covers the frame and follows a moving subject with clamped x keys', () => {
    const r = reframeClip(clip(), vid, 'video', from, to, movingAnalysis(0.1, 0.9, 10));
    expect(r.reframed && r.tracking).toBe(true);
    expect(r.clip.transform.scale).toBeCloseTo(coverZoom(1920, 1080, 1080, 1920), 3);
    const xs = r.clip.keyframes!.x!;
    expect(xs.length).toBeGreaterThan(2);
    expect(xs.length).toBeLessThanOrEqual(11);
    expect(xs[0].t).toBe(0);
    expect(r.clip.keyframes!.y).toBeUndefined(); // vertical fits exactly: nothing to pan
    expect(r.clip.transform.y).toBe(0);
    const dw = 1920 * (1080 / 1920) * r.clip.transform.scale;
    const lim = (dw - 1080) / 2 + 0.1;
    for (const k of xs) { expect(Math.abs(k.v)).toBeLessThanOrEqual(lim); expect(k.t).toBeLessThanOrEqual(10); }
    // subject goes left → right, so the image moves right → left
    expect(xs[0].v).toBeGreaterThan(0);
    expect(xs[xs.length - 1].v).toBeLessThan(0);
    expect(r.clip.transform.x).toBe(xs[0].v);
  });

  it('a still subject gives a static position, no analysis = centred', () => {
    const still: ReframeAnalysis = { samples: Array.from({ length: 30 }, (_, i) => ({ t: i / 3, x: 0.35 + (i % 3) * 0.003, y: 0.5, w: 20 })) };
    const r = reframeClip(clip({ keyframes: { x: [{ t: 0, v: 100, ease: 'linear' }, { t: 2, v: 300, ease: 'linear' }] } }), vid, 'video', from, to, still);
    expect(r.tracking).toBe(false);
    expect(r.clip.keyframes?.x).toBeUndefined(); // old position keys replaced
    const dw = 1920 * (1080 / 1920) * r.clip.transform.scale;
    expect(r.clip.transform.x).toBeGreaterThan(0.13 * dw); // subject at ≈0.353 → image moves right by ≈0.147 of its width
    expect(r.clip.transform.x).toBeLessThan(0.16 * dw);
    const c = reframeClip(clip(), vid, 'video', from, to);
    expect(c.clip.transform).toMatchObject({ x: 0, y: 0 });
    expect(c.clip.transform.scale).toBeGreaterThan(3);
  });

  it('speed maps source times to clip time', () => {
    const r = reframeClip(clip({ speed: 2, duration: 5 }), vid, 'video', from, to, movingAnalysis(0.1, 0.9, 10));
    const xs = r.clip.keyframes!.x!;
    expect(xs[xs.length - 1].t).toBeLessThanOrEqual(5);
    expect(xs[xs.length - 1].t).toBeGreaterThan(4);
  });

  it('keeps a punch-in and scales scale keys; PiP, solids, audio and titles', () => {
    const r = reframeClip(clip({ transform: { ...clip().transform, scale: 1.2 }, keyframes: { scale: [{ t: 0, v: 1, ease: 'linear' }, { t: 4, v: 1.5, ease: 'linear' }] } }), vid, 'video', from, { width: 1080, height: 1080 });
    const z = 1920 / 1080;
    expect(r.clip.transform.scale).toBeCloseTo(1.2 * z, 3);
    expect(r.clip.keyframes!.scale!.map((k) => k.v)).toEqual([+(z).toFixed(4), +(1.5 * z).toFixed(4)]);
    // picture in picture: same relative size and place
    const pip = reframeClip(clip({ transform: { ...clip().transform, scale: 0.4, x: 600, y: 300 } }), vid, 'video', from, to);
    expect(pip.clip.transform).toMatchObject({ scale: 0.4, x: 337.5, y: 533.3 });
    // linked audio (same media, audio track) is untouched
    const audio = clip();
    expect(reframeClip(audio, vid, 'audio', from, to).clip).toBe(audio);
    const solid = baseClip({ trackId: V, kind: 'solid', name: 's', start: 0, duration: 2, solidColor: '#f00' });
    expect(reframeClip(solid, undefined, 'video', from, to).clip).toBe(solid);
    const title = baseClip({ trackId: V, kind: 'title', name: 't', start: 0, duration: 2, title: { text: 'Hi', size: 100 } as any });
    expect(reframeClip(title, undefined, 'video', from, to).clip.title!.size).toBeCloseTo(100 * (1080 / 1920) / (1920 / 1080), 0);
    expect(reframeClip(title, undefined, 'video', to, from).clip).toBe(title); // wider frame: text fits as it is
  });

  it('images: static on the detail point', () => {
    const img = media('i', 'image', 1600, 1200);
    const c = baseClip({ trackId: V, kind: 'media', mediaId: 'i', name: 'i', start: 0, duration: 5 });
    const r = reframeClip(c, img, 'video', from, to, { samples: [{ t: 0, x: 0.7, y: 0.4, w: 3 }] });
    expect(r.clip.keyframes).toBeUndefined();
    expect(r.clip.transform.x).toBeLessThan(0);
    expect(r.clip.transform.scale).toBeCloseTo(coverZoom(1600, 1200, 1080, 1920), 3);
  });
});

describe('per-timeline frame size', () => {
  const base = (): Project => {
    const p = { ...newProject(), width: 1920, height: 1080 };
    const V = p.tracks.find((t) => t.kind === 'video')!.id, A = p.tracks.find((t) => t.kind === 'audio')!.id;
    return {
      ...p,
      media: [media('v', 'video')],
      clips: [
        baseClip({ trackId: V, kind: 'media', mediaId: 'v', name: 'v', start: 0, duration: 4, linkId: 'L' }),
        baseClip({ trackId: A, kind: 'media', mediaId: 'v', name: 'v', start: 0, duration: 4, linkId: 'L' }),
        baseClip({ trackId: V, kind: 'solid', name: 's', start: 4, duration: 2, solidColor: '#000' }),
      ],
    };
  };

  it('switching stores the outgoing size and applies the incoming one', () => {
    const p = base();
    const q = duplicateTimelineIn(p, undefined, undefined, 5, { name: 'Vertical', width: 1080, height: 1920 });
    expect([q.width, q.height]).toEqual([1080, 1920]);
    expect(activeTimeline(q).name).toBe('Vertical');
    expect(q.timelines![0]).toMatchObject({ width: 1920, height: 1080 });
    const first = listTimelines(q)[0];
    expect(first).toMatchObject({ width: 1920, height: 1080, active: false });
    const r = switchToTimeline(q, first.id);
    expect([r.width, r.height]).toEqual([1920, 1080]);
    expect(r.timelines![0]).toMatchObject({ name: 'Vertical', width: 1080, height: 1920 });
    const back = switchToTimeline(r, q.activeTimelineId!);
    expect([back.width, back.height]).toEqual([1080, 1920]);
    // deleting the active timeline switches size to the neighbour's
    const d = deleteTimelineIn(q, q.activeTimelineId!);
    expect([d.width, d.height]).toEqual([1920, 1080]);
  });

  it('new / duplicate copy the size; old stored timelines without one keep the current size', () => {
    const p = base();
    const n = addTimeline({ ...p, width: 1280, height: 720 }, 'B', undefined, 3);
    expect([n.width, n.height]).toEqual([1280, 720]);
    const d = duplicateTimelineIn(p, undefined, undefined, 5);
    expect([d.width, d.height]).toEqual([1920, 1080]);
    // a stored timeline from an older project: no size
    const old: Project = { ...p, timelines: [{ id: 'tl-old', name: 'Old', created: 1, tracks: p.tracks, clips: [], markers: [] }] };
    const s = switchToTimeline({ ...old, width: 3840, height: 2160 }, 'tl-old');
    expect([s.width, s.height]).toEqual([3840, 2160]);
    // duplicating an inactive timeline copies its stored size
    const q = duplicateTimelineIn(p, undefined, undefined, 5, { width: 1080, height: 1080 });
    const r = duplicateTimelineIn(q, listTimelines(q)[0].id, undefined, 9);
    expect([r.width, r.height]).toEqual([1920, 1080]);
    // bad stored sizes are dropped when a project is read
    const t = sanitizeTimelines([{ id: 'a', name: 'A', created: 1, tracks: [], clips: [], markers: [], width: 'x', height: 5 }, { id: 'b', name: 'B', created: 2, tracks: [], clips: [], markers: [], width: 1080, height: 1920 }])!;
    expect('width' in t[0]).toBe(false);
    expect(t[1]).toMatchObject({ width: 1080, height: 1920 });
  });

  it('makeSocialVersionIn: one change that copies, resizes, reframes and keeps the original', () => {
    const p = base();
    const a = movingAnalysis(0.2, 0.8, 4);
    const { project: q, stats } = makeSocialVersionIn(p, '9:16', new Map([[p.clips[0].id, a]]), { playhead: 2 }, 10);
    expect(stats).toEqual({ name: 'Timeline 1 9:16', width: 1080, height: 1920, reframed: 1, tracking: 1 });
    expect([q.width, q.height]).toEqual([1080, 1920]);
    expect(q.clips.map((c) => c.id).some((id) => p.clips.some((c) => c.id === id))).toBe(false);
    expect(q.clips[0].keyframes!.x!.length).toBeGreaterThan(1);
    expect(q.clips[1]).toMatchObject({ transform: p.clips[1].transform }); // audio partner untouched
    expect(q.clips[2].transform).toEqual(p.clips[2].transform); // solid untouched
    const orig = q.timelines![0];
    expect(orig).toMatchObject({ name: 'Timeline 1', width: 1920, height: 1080, playhead: 2 });
    expect(orig.clips).toBe(p.clips);
    expect(describeChange(p, q)).toBe('Social version: Timeline 1 9:16 (1080×1920)');
    // a second one gets a unique name
    const again = makeSocialVersionIn(switchToTimeline(q, orig.id), '9:16', undefined, undefined, 20);
    expect(again.stats.name).toBe('Timeline 1 9:16 2');
    expect(again.project.clips[0].transform).toMatchObject({ x: 0, y: 0 });
  });

  it('reframeJobs: one per distinct source range of visual media clips', () => {
    const p = base();
    const jobs = reframeJobs({ ...p, clips: [...p.clips, { ...p.clips[0], id: 'dup', start: 10 }] });
    expect(jobs.length).toBe(1);
    expect(jobs[0]).toMatchObject({ start: 0, dur: 4, image: false });
  });
});

describe('store: social version undo/redo', () => {
  let useStore: any;
  beforeAll(async () => {
    (globalThis as any).window ??= {};
    ({ useStore } = await import('../src/store'));
  });

  it('is one undo step and undo/redo restore size, timeline and playhead consistently', () => {
    const s = useStore.getState();
    const p = { ...newProject(), width: 1920, height: 1080 };
    const V = p.tracks.find((t: any) => t.kind === 'video')!.id;
    s.loadProject({ ...p, media: [media('v', 'video')], clips: [baseClip({ trackId: V, kind: 'media', mediaId: 'v', name: 'v', start: 0, duration: 4 })] }, null);
    useStore.setState({ playhead: 1.5 });
    const stats = useStore.getState().makeSocialVersion('1:1');
    expect(stats).toMatchObject({ width: 1080, height: 1080, reframed: 1 });
    let st = useStore.getState();
    expect([st.project.width, st.project.height]).toEqual([1080, 1080]);
    expect(st.past.length).toBe(1);
    expect(st.playhead).toBe(1.5);
    st.undo();
    st = useStore.getState();
    expect([st.project.width, st.project.height]).toEqual([1920, 1080]);
    expect(activeTimeline(st.project).name).toBe('Timeline 1');
    expect(st.project.timelines ?? []).toEqual([]);
    st.redo();
    st = useStore.getState();
    expect(activeTimeline(st.project).name).toBe('Timeline 1 1:1');
    // switching back and forth swaps the size
    st.switchTimeline(st.project.timelines[0].id);
    expect([useStore.getState().project.width, useStore.getState().project.height]).toEqual([1920, 1080]);
    expect(useStore.getState().playhead).toBe(1.5); // remembered with the original timeline
    useStore.getState().undo();
    expect([useStore.getState().project.width, useStore.getState().project.height]).toEqual([1080, 1080]);
  });
});

describe('smart reframe with real FFmpeg (electron/media.cjs analyzeReframe)', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { ffmpegPath } = require('../electron/ffmpeg-paths.cjs');
  const { analyzeReframe, run } = require('../electron/media.cjs');
  const has = fs.existsSync(ffmpegPath);

  it.skipIf(!has)('follows a white box sliding left to right and maps it to x keyframes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reframe-'));
    const file = path.join(dir, 'box.mp4');
    await run(ffmpegPath, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=6:r=30', '-f', 'lavfi', '-i', 'color=c=white:s=60x80:d=6:r=30',
      '-filter_complex', "[0][1]overlay=x='20+t*90':y=140", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
    const prog: number[] = [];
    const a = await analyzeReframe(file, 1, 4, { width: 640, height: 360 }, (f: number) => prog.push(f));
    expect([a.w, a.h]).toEqual([160, 90]);
    expect(a.samples.length).toBeGreaterThanOrEqual(11);
    expect(prog[prog.length - 1]).toBe(1);
    // box centre x = (50 + 90 t) / 640 at source time t (analysis starts at 1 s)
    for (const s of a.samples.slice(1)) expect(Math.abs(s.x - (50 + 90 * (1 + s.t)) / 640)).toBeLessThan(0.04);
    for (const s of a.samples) expect(Math.abs(s.y - 0.5)).toBeLessThan(0.03);
    const V = newProject().tracks.find((t) => t.kind === 'video')!.id;
    const c = baseClip({ trackId: V, kind: 'media', mediaId: 'b', name: 'box', start: 0, in: 1, duration: 4 });
    const r = reframeClip(c, media('b', 'video', 640, 360), 'video', { width: 1920, height: 1080 }, { width: 1080, height: 1920 }, a);
    const xs = r.clip.keyframes!.x!;
    expect(xs.length).toBeGreaterThan(2);
    for (let i = 1; i < xs.length; i++) expect(xs[i].v).toBeLessThanOrEqual(xs[i - 1].v + 1e-6); // camera pans right
    fs.rmSync(dir, { recursive: true, force: true });
  }, 30000);
});
