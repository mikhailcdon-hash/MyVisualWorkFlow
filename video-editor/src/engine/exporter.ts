// Renders the timeline frame-by-frame with the same WebGL engine as the viewer,
// using ffmpeg-backed decoders for frame-accurate video, and streams the frames
// to the ffmpeg encoder in the main process.
import type { Project } from '../types';
import { api, type ExportSettings } from '../api';
import { GLRenderer, type Layer } from './gl';
import { audibleClips, evaluateVisual } from './evaluate';
import { baseLayer, imageFor, staticLayer } from './sources';
import { clipEnd, hasSpeedRamp, maxDrawScale, shiftSpeedKeys, srcDurationOf, srcOffsetAt } from '../model';

export interface ExportOptions {
  outPath: string;
  height: number;
  codec: ExportSettings['codec'];
  quality: ExportSettings['quality'];
  bitrateMbps?: number;
  rangeStart: number;
  rangeEnd: number;
  loudness?: number | null;
}

export interface ExportProgress { frame: number; total: number; fps: number; eta: number }

const even = (x: number) => Math.max(2, Math.round(x / 2) * 2);

export async function exportProject(p: Project, o: ExportOptions, onProgress: (pr: ExportProgress) => void, signal: { cancelled: boolean }) {
  const fps = p.fps;
  const H = even(o.height);
  const W = even((o.height * p.width) / p.height);
  const scale = W / p.width;
  const duration = Math.max(1 / fps, o.rangeEnd - o.rangeStart);
  const total = Math.ceil(duration * fps - 1e-6);

  // preload images used on the timeline
  await Promise.all(p.media.filter((m) => m.kind === 'image').map((m) => new Promise<void>((res) => {
    const img = imageFor(m, () => res());
    if (img.complete && img.naturalWidth) res();
    setTimeout(res, 5000);
  })));


  // audio: shift/trim clips into the export range
  const audioClips: ExportSettings['audioClips'] = [];
  for (const { clip: c, track } of audibleClips(p)) {
    const m = p.media.find((x) => x.id === c.mediaId);
    if (!m) continue;
    let start = c.start - o.rangeStart, inP = c.in, dur = c.duration;
    let keyShift = 0; // how much of the clip's head was cut off by the range
    if (start < 0) { keyShift = -start; inP = c.in + srcOffsetAt(c, keyShift); dur += start; start = 0; }
    if (start + dur > duration) dur = duration - start;
    if (dur <= 0.001) continue;
    // keyframed clip volume: the keys carry the absolute clip gain (so a base volume of 0 isn't silent)
    const volKeys = c.keyframes?.volume?.length ? c.keyframes.volume : null;
    audioClips.push({
      file: m.path, start, in: inP, duration: dur, speed: c.speed,
      speedKeys: hasSpeedRamp(c) ? shiftSpeedKeys(c, keyShift) : undefined,
      volume: volKeys ? track.volume : c.volume * track.volume, pan: Math.max(-1, Math.min(1, c.pan + track.pan)),
      fadeIn: c.start >= o.rangeStart ? c.fadeIn : 0, fadeOut: clipEnd(c) <= o.rangeEnd ? c.fadeOut : 0,
      fx: c.audioFx,
      trackId: track.id,
      volumeKeys: volKeys ? volKeys.map((k) => ({ t: k.t - keyShift, v: k.v })) : undefined,
    });
  }

  await api.exportStart({
    outPath: o.outPath, width: W, height: H, fps, duration, codec: o.codec, quality: o.quality,
    bitrateMbps: o.bitrateMbps, masterVolume: p.masterVolume, audioClips, loudness: o.loudness ?? null,
    trackFx: Object.fromEntries(p.tracks.filter((t) => t.kind === 'audio' && t.fx).map((t) => [t.id, t.fx!])),
    trackDuck: Object.fromEntries(p.tracks.filter((t) => t.kind === 'audio' && t.duck && t.duck.amount > 0).map((t) => [t.id, t.duck!])),
  });

  // audio-only formats: no frames to render, ffmpeg just mixes the audio
  if (o.codec === 'wav' || o.codec === 'm4a' || o.codec === 'mp3') {
    onProgress({ frame: 0, total: 1, fps: 0, eta: 0 });
    try { return await api.exportFinish(); } catch (e) { await api.exportCancel(); throw e; }
  }


  const canvas = document.createElement('canvas');
  const r = new GLRenderer(canvas);
  r.resize(p.width, p.height, scale);

  // ramped clips decode at speed 1 and pick frames by source time (openSrc = source time of decoder frame 0)
  interface Dec { id: string; openFrame: number; next: number; w: number; h: number; lastFrame: Uint8Array | null; lastUsed: number; openSrc: number | null }
  const decs = new Map<string, Dec>();
  let started = performance.now();
  try {
    for (let n = 0; n < total; n++) {
      if (signal.cancelled) throw new Error('Export cancelled');
      const t = o.rangeStart + n / fps;
      const visual = evaluateVisual(p, t);
      const layers: Layer[] = [];
      for (const it of visual) {
        const m = it.clip.mediaId ? p.media.find((x) => x.id === it.clip.mediaId) : undefined;
        const st = staticLayer(it, p, m, () => {});
        if (st === null) continue;
        if (st) { layers.push(st); continue; }
        if (!m || m.kind !== 'video') continue;
        const id = it.clip.id;
        let d = decs.get(id);
        if (!d) {
          // decode big enough for the largest the clip gets (scale keys, zoom transition), at most source size
          const fit = Math.min(W / m.width, H / m.height) * Math.max(1, maxDrawScale(it.clip, p.clips));
          const f = Math.min(1, fit);
          const w = even(m.width * f), h = even(m.height * f);
          const ramp = hasSpeedRamp(it.clip);
          const remaining = ramp
            ? Math.ceil((it.clip.in + srcDurationOf(it.clip) - it.srcTime + 5) * fps)
            : Math.ceil((clipEnd(it.clip) + 5 - t) * fps);
          await api.decoderOpen(id, m.path, it.srcTime, ramp ? 1 : it.clip.speed, fps, w, h, remaining);
          d = { id, openFrame: n, next: 0, w, h, lastFrame: null, lastUsed: n, openSrc: ramp ? it.srcTime : null };
          decs.set(id, d);
        }
        // decoder frame to show: one per output frame, or (ramps) the frame at this source time — slow parts hold frames, fast parts skip
        const k = d.openSrc != null ? Math.max(0, Math.round((it.srcTime - d.openSrc) * fps)) : n - d.openFrame;
        while (d.next <= k) {
          const fr = await api.decoderRead(id);
          if (fr) d.lastFrame = fr instanceof Uint8Array ? fr : new Uint8Array(fr as ArrayBuffer);
          d.next++;
        }
        d.lastUsed = n;
        if (!d.lastFrame) continue;
        layers.push({ ...baseLayer(it), key: 'exp:' + id, source: { kind: 'pixels', data: d.lastFrame, w: d.w, h: d.h }, dirty: true });
      }
      r.render(layers);
      const px = r.readPixels();
      await api.exportFrame(px);
      // close decoders for clips we have moved past
      for (const [id, d] of decs) if (n - d.lastUsed > fps * 2) { api.decoderClose(id); decs.delete(id); }
      const el = (performance.now() - started) / 1000;
      const rate = (n + 1) / Math.max(0.001, el);
      if (n % 3 === 0 || n === total - 1) onProgress({ frame: n + 1, total, fps: rate, eta: (total - n - 1) / rate });
    }
    for (const id of decs.keys()) api.decoderClose(id);
    return await api.exportFinish();
  } catch (e) {
    for (const id of decs.keys()) api.decoderClose(id);
    await api.exportCancel();
    throw e;
  } finally {
    const lose = r.gl.getExtension('WEBGL_lose_context');
    lose?.loseContext();
  }
}

/** Render one program frame at full project resolution with frame-accurate
 *  ffmpeg decoding (same path as export) and return it as a PNG blob. */
export async function renderStill(p: Project, t: number): Promise<Blob> {
  await Promise.all(p.media.filter((m) => m.kind === 'image').map((m) => new Promise<void>((res) => {
    const img = imageFor(m, () => res());
    if (img.complete && img.naturalWidth) res();
    setTimeout(res, 5000);
  })));
  const canvas = document.createElement('canvas');
  const r = new GLRenderer(canvas);
  r.resize(p.width, p.height, 1);
  const opened: string[] = [];
  try {
    const layers: Layer[] = [];
    for (const it of evaluateVisual(p, t)) {
      const m = it.clip.mediaId ? p.media.find((x) => x.id === it.clip.mediaId) : undefined;
      const st = staticLayer(it, p, m, () => {});
      if (st === null) continue;
      if (st) { layers.push(st); continue; }
      if (!m || m.kind !== 'video') continue;
      const id = 'still:' + it.clip.id;
      const w = even(m.width), h = even(m.height);
      await api.decoderOpen(id, m.path, it.srcTime, hasSpeedRamp(it.clip) ? 1 : it.clip.speed, p.fps, w, h, 2);
      opened.push(id);
      const fr = await api.decoderRead(id);
      if (!fr) continue;
      const data = fr instanceof Uint8Array ? fr : new Uint8Array(fr as ArrayBuffer);
      layers.push({ ...baseLayer(it), key: id, source: { kind: 'pixels', data, w, h }, dirty: true });
    }
    r.render(layers);
    return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('could not encode PNG'))), 'image/png'));
  } finally {
    for (const id of opened) api.decoderClose(id);
    r.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
