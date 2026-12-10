// Real-time playback engine for the viewer.
//
// Keeps one <video> element per visible video clip (muted) and one <audio>
// element per audio clip routed through a Web Audio mixer (clip gain -> track
// bus with fader/pan/meter -> master). A requestAnimationFrame loop advances the
// playhead, keeps every element in sync with the timeline and redraws the frame
// through the WebGL compositor.
import { LoudnessMeter } from './loudness';
import { useStore } from '../store';
import type { Clip, MediaItem, Project } from '../types';
import { mediaUrl } from '../api';
import { GLRenderer, type Layer } from './gl';
import { clipsNear, evaluateAudio, evaluateVisual } from './evaluate';
import { baseLayer, playablePath, staticLayer } from './sources';
import { projectDuration, speedAt } from '../model';

// Track bus: fader gain -> channel-strip fx (80 Hz high-pass, 3-band EQ, compressor) -> auto-duck gain -> pan -> meter/master
interface TrackBus { gain: GainNode; pan: StereoPannerNode; analyser: AnalyserNode; hpf: BiquadFilterNode; low: BiquadFilterNode; mid: BiquadFilterNode; high: BiquadFilterNode; comp: DynamicsCompressorNode; duck: GainNode; duckTarget: number }

/** Auto-duck key threshold (peak, linear ≈ -48 dBFS) and how long the key is held after it drops below. */
const DUCK_KEY_THRESHOLD = 0.004;
const DUCK_HOLD = 0.15;
interface AudioVoice { el: HTMLAudioElement; src: MediaElementAudioSourceNode; gain: GainNode; pan: StereoPannerNode; low: BiquadFilterNode; mid: BiquadFilterNode; high: BiquadFilterNode; comp: DynamicsCompressorNode; trackId: string; mediaPath: string }

type FrameListener = (canvas: HTMLCanvasElement) => void;

export class PreviewEngine {
  renderer: GLRenderer;
  private videos = new Map<string, { el: HTMLVideoElement; path: string; uploaded: boolean; lastUse: number }>();
  private voices = new Map<string, AudioVoice>();
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private masterAnalysers: AnalyserNode[] = [];
  loudness: LoudnessMeter | null = null;
  private buses = new Map<string, TrackBus>();
  private duckKeyAt = -Infinity; // AudioContext time the duck key (non-ducked tracks) was last above the threshold
  private peakBuf: Float32Array<ArrayBuffer> | null = null;
  private raf = 0;
  private needsDraw = true;
  private clockStart = 0;
  private clockT0 = 0;
  private wasPlaying = false;
  private lastShuttle = 1;
  private listeners = new Set<FrameListener>();
  private unsub: () => void;
  private destroyed = false;
  private contextLost = false;
  fpsCounter = { frames: 0, last: performance.now(), fps: 0 };

  constructor(public canvas: HTMLCanvasElement) {
    this.renderer = new GLRenderer(canvas);
    // Survive GPU resets (driver updates, sleep/wake, GPU process crashes)
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); console.warn('[MyVideo] WebGL context lost, waiting for restore'); this.contextLost = true; });
    canvas.addEventListener('webglcontextrestored', () => {
      console.warn('[MyVideo] WebGL context restored');
      this.renderer = new GLRenderer(canvas);
      for (const v of this.videos.values()) v.uploaded = false;
      this.contextLost = false;
      this.needsDraw = true;
    });
    this.unsub = useStore.subscribe((s, prev) => {
      if (s.project !== prev.project || s.playhead !== prev.playhead || s.previewScale !== prev.previewScale || s.compareSplit !== prev.compareSplit || s.page !== prev.page || s.useProxies !== prev.useProxies) this.needsDraw = true;
    });
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    this.unsub();
    for (const v of this.videos.values()) { v.el.pause(); v.el.removeAttribute('src'); v.el.load(); }
    for (const v of this.voices.values()) { v.el.pause(); v.el.removeAttribute('src'); }
    this.ctx?.close();
  }

  onFrame(fn: FrameListener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  requestDraw() { this.needsDraw = true; }

  // ---------- audio graph ----------
  private ensureAudio() {
    if (this.ctx) return this.ctx;
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    this.master = ctx.createGain();
    const split = ctx.createChannelSplitter(2);
    this.master.connect(split);
    this.masterAnalysers = [0, 1].map((i) => {
      const a = ctx.createAnalyser();
      a.fftSize = 1024;
      split.connect(a, i);
      return a;
    });
    this.master.connect(ctx.destination);
    try { this.loudness = new LoudnessMeter(ctx, this.master); } catch (e) { console.warn('[MyVideo] no loudness meter', e); }
    return ctx;
  }

  private bus(trackId: string): TrackBus {
    let b = this.buses.get(trackId);
    if (b) return b;
    const ctx = this.ensureAudio();
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    // High-pass is bypassed by turning it into a 0 dB peaking filter (exact identity)
    const hpf = ctx.createBiquadFilter(); hpf.type = 'peaking'; hpf.frequency.value = 80; hpf.gain.value = 0;
    const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 120;
    const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.9;
    const high = ctx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 6000;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = 0; comp.ratio.value = 1; comp.knee.value = 0;
    const duck = ctx.createGain();
    gain.connect(hpf).connect(low).connect(mid).connect(high).connect(comp).connect(duck).connect(pan).connect(analyser);
    pan.connect(this.master!);
    b = { gain, pan, analyser, hpf, low, mid, high, comp, duck, duckTarget: 1 };
    this.buses.set(trackId, b);
    return b;
  }

  private dropBus(trackId: string, b: TrackBus) {
    for (const v of [...this.voices.entries()]) if (v[1].trackId === trackId) this.dropVoice(v[0]);
    for (const n of [b.gain, b.hpf, b.low, b.mid, b.high, b.comp, b.duck, b.pan, b.analyser]) n.disconnect();
    this.buses.delete(trackId);
  }

  private voice(c: Clip, m: MediaItem): AudioVoice {
    const path = playablePath(m, useStore.getState().useProxies);
    let v = this.voices.get(c.id);
    if (v && (v.mediaPath !== path || v.trackId !== c.trackId)) { this.dropVoice(c.id); v = undefined; }
    if (v) return v;
    const ctx = this.ensureAudio();
    const el = new Audio();
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    el.src = mediaUrl(path);
    (el as any).preservesPitch = true;
    const src = ctx.createMediaElementSource(el);
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 120;
    const mid = ctx.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = 1000; mid.Q.value = 0.9;
    const high = ctx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 6000;
    const comp = ctx.createDynamicsCompressor();
    src.connect(low).connect(mid).connect(high).connect(comp).connect(gain).connect(pan).connect(this.bus(c.trackId).gain);
    v = { el, src, gain, pan, low, mid, high, comp, trackId: c.trackId, mediaPath: path };
    this.voices.set(c.id, v);
    return v;
  }

  private dropVoice(id: string) {
    const v = this.voices.get(id);
    if (!v) return;
    v.el.pause();
    v.src.disconnect();
    v.gain.disconnect();
    v.pan.disconnect();
    v.low.disconnect(); v.mid.disconnect(); v.high.disconnect(); v.comp.disconnect();
    v.el.removeAttribute('src');
    this.voices.delete(id);
  }

  /** Peak (linear) of the last block an analyser holds. */
  private peakOf(a: AnalyserNode): number {
    if (!this.peakBuf || this.peakBuf.length !== a.fftSize) this.peakBuf = new Float32Array(a.fftSize);
    const buf = this.peakBuf;
    a.getFloatTimeDomainData(buf);
    let m = 0;
    for (let i = 0; i < buf.length; i++) { const x = Math.abs(buf[i]); if (x > m) m = x; }
    return m;
  }

  /**
   * Auto-duck (preview approximation of the export's sidechain compressor):
   * while any non-ducked audio track is above the key threshold, every ducked
   * track's duck gain glides to -amount dB (attack), and back to 0 dB (release)
   * once the key has been quiet for DUCK_HOLD seconds.
   */
  private updateDucking(p: Project) {
    const ctx = this.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    const audio = p.tracks.filter((tr) => tr.kind === 'audio');
    const anyDuck = audio.some((tr) => tr.duck && tr.duck.amount > 0);
    if (anyDuck) {
      let key = 0;
      for (const tr of audio) {
        if (tr.duck && tr.duck.amount > 0) continue;
        const b = this.buses.get(tr.id);
        if (b) key = Math.max(key, this.peakOf(b.analyser));
      }
      if (key > DUCK_KEY_THRESHOLD) this.duckKeyAt = now;
    }
    const keyOn = anyDuck && now - this.duckKeyAt < DUCK_HOLD;
    for (const tr of audio) {
      const b = this.buses.get(tr.id);
      if (!b) continue;
      const d = tr.duck && tr.duck.amount > 0 ? tr.duck : null;
      const target = d && keyOn ? Math.pow(10, -Math.min(60, d.amount) / 20) : 1;
      if (Math.abs(target - b.duckTarget) < 1e-4) continue;
      const tc = target < b.duckTarget ? (d?.attack ?? 0.02) : (d?.release ?? 0.4);
      b.duck.gain.cancelScheduledValues(now);
      b.duck.gain.setValueAtTime(b.duck.gain.value, now);
      b.duck.gain.setTargetAtTime(target, now, Math.max(0.005, tc / 3));
      b.duckTarget = target;
    }
  }

  /** Peak level (linear 0..1) per channel of master, and per track. */
  levels(): { master: [number, number]; tracks: Record<string, number> } {
    const peak = (a: AnalyserNode) => {
      const buf = new Float32Array(a.fftSize);
      a.getFloatTimeDomainData(buf);
      let m = 0;
      for (let i = 0; i < buf.length; i++) { const x = Math.abs(buf[i]); if (x > m) m = x; }
      return m;
    };
    const tracks: Record<string, number> = {};
    for (const [id, b] of this.buses) tracks[id] = peak(b.analyser);
    return { master: this.masterAnalysers.length ? [peak(this.masterAnalysers[0]), peak(this.masterAnalysers[1])] : [0, 0], tracks };
  }

  // ---------- video elements ----------
  private video(c: Clip, m: MediaItem) {
    const path = playablePath(m, useStore.getState().useProxies);
    let v = this.videos.get(c.id);
    // Source swapped (proxy toggle, optimized media made/deleted): start the new
    // element at the same source time and keep showing the last uploaded frame
    // (the GL texture is kept) until it has decoded, so the viewer doesn't flash.
    let carry: { time: number; uploaded: boolean } | null = null;
    if (v && v.path !== path) { carry = { time: v.el.currentTime, uploaded: v.uploaded }; this.dropVideo(c.id, true); v = undefined; }
    if (!v) {
      const el = document.createElement('video');
      el.crossOrigin = 'anonymous';
      el.muted = true;
      el.preload = 'auto';
      el.playsInline = true;
      el.src = mediaUrl(path);
      if (carry) el.currentTime = carry.time;
      el.addEventListener('seeked', () => { this.needsDraw = true; });
      el.addEventListener('loadeddata', () => { this.needsDraw = true; });
      v = { el, path, uploaded: carry?.uploaded ?? false, lastUse: performance.now() };
      this.videos.set(c.id, v);
    }
    v.lastUse = performance.now();
    return v;
  }

  private dropVideo(id: string, keepTexture = false) {
    const v = this.videos.get(id);
    if (!v) return;
    v.el.pause();
    v.el.removeAttribute('src');
    v.el.load();
    this.videos.delete(id);
    if (keepTexture) return;
    this.renderer.forget(id);
    this.renderer.forget(id + ':out');
  }

  // ---------- main loop ----------
  private loop(now: number) {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame(this.loop);
    const s = useStore.getState();
    const p = s.project;
    const playing = s.playing;
    const fps = p.fps;

    if (playing && (!this.wasPlaying || s.shuttle !== this.lastShuttle)) {
      this.clockStart = now;
      this.clockT0 = s.playhead;
      this.lastShuttle = s.shuttle;
      this.ensureAudio().resume();
    }
    if (!playing && this.wasPlaying) {
      for (const v of this.videos.values()) v.el.pause();
      for (const v of this.voices.values()) v.el.pause();
    }
    this.wasPlaying = playing;

    let t = s.playhead;
    if (playing) {
      t = this.clockT0 + ((now - this.clockStart) / 1000) * s.shuttle;
      const end = s.outPoint ?? projectDuration(p);
      const start = s.inPoint ?? 0;
      if (t >= end && s.shuttle > 0) {
        if (s.loop) { t = start; this.clockStart = now; this.clockT0 = start; this.pauseAll(); }
        else { t = end; useStore.setState({ playing: false }); }
      }
      if (t <= 0 && s.shuttle < 0) { t = 0; useStore.setState({ playing: false }); }
      if (Math.abs(t - s.playhead) > 1e-6) useStore.setState({ playhead: t });
      this.needsDraw = true;
    }

    const scrubMode = !playing || s.shuttle < 0 || Math.abs(s.shuttle) > 4;
    if (this.loudness) this.loudness.active = playing && !scrubMode;
    if (this.master) this.master.gain.value = p.masterVolume;

    // audio
    const audible = new Set<string>();
    if (playing && !scrubMode) {
      for (const it of evaluateAudio(p, t)) {
        const m = p.media.find((x) => x.id === it.clip.mediaId);
        if (!m || m.status === 'missing' || m.status === 'error' || m.status === 'loading' || (m.needsProxy && !m.proxyPath)) continue;
        const v = this.voice(it.clip, m);
        audible.add(it.clip.id);
        const rate = mediaRate(speedAt(it.clip, t - it.clip.start) * s.shuttle);
        if (Math.abs(v.el.playbackRate - rate) > 1e-3) v.el.playbackRate = rate;
        const want = it.srcTime;
        v.gain.gain.value = it.clip.volume * fadeGain(it.clip, t);
        const fx = it.clip.audioFx;
        v.low.gain.value = fx?.low ?? 0;
        v.mid.gain.value = fx?.mid ?? 0;
        v.high.gain.value = fx?.high ?? 0;
        const amt = fx?.comp ?? 0;
        v.comp.threshold.value = amt > 0 ? -10 - 30 * amt : 0;
        v.comp.ratio.value = amt > 0 ? 1 + 7 * amt : 1;
        v.comp.knee.value = amt > 0 ? 10 : 0;
        v.pan.pan.value = it.clip.pan;
        if (v.el.paused) { v.el.currentTime = want; v.el.play().catch(() => {}); }
        else if (Math.abs(v.el.currentTime - want) > 0.12) v.el.currentTime = want;
      }
      for (const tr of p.tracks) if (tr.kind === 'audio') {
        const b = this.bus(tr.id);
        const anySolo = p.tracks.some((x) => x.kind === 'audio' && x.solo);
        b.gain.gain.value = tr.muted || (anySolo && !tr.solo) ? 0 : tr.volume;
        b.pan.pan.value = tr.pan;
        const fx = tr.fx;
        const hpType: BiquadFilterType = fx?.hpf ? 'highpass' : 'peaking';
        if (b.hpf.type !== hpType) { b.hpf.type = hpType; b.hpf.Q.value = fx?.hpf ? Math.SQRT1_2 : 1; }
        b.low.gain.value = fx?.eqLow ?? 0;
        b.mid.gain.value = fx?.eqMid ?? 0;
        b.high.gain.value = fx?.eqHigh ?? 0;
        const amt = fx?.comp ?? 0;
        b.comp.threshold.value = amt > 0 ? -10 - 30 * amt : 0;
        b.comp.ratio.value = amt > 0 ? 1 + 7 * amt : 1;
        b.comp.knee.value = amt > 0 ? 10 : 0;
      }
      this.updateDucking(p);
    }
    for (const [id, v] of this.voices) if (!audible.has(id) && !v.el.paused) v.el.pause();
    // release the buses of tracks that no longer exist (deleted, other timeline)
    if (this.buses.size) for (const [id, b] of this.buses) if (!p.tracks.some((tr) => tr.id === id)) this.dropBus(id, b);

    // video
    const visual = evaluateVisual(p, t);
    const activeVideo = new Set<string>();
    for (const it of visual) {
      const m = it.clip.mediaId ? p.media.find((x) => x.id === it.clip.mediaId) : undefined;
      if (m && m.kind === 'video') {
        activeVideo.add(it.clip.id);
        if (m.needsProxy && !m.proxyPath) continue;
        const v = this.video(it.clip, m);
        const want = Math.max(0, Math.min(it.srcTime, (m.duration || 1e9) - 0.04));
        if (!scrubMode) {
          const rate = mediaRate(speedAt(it.clip, t - it.clip.start) * s.shuttle);
          if (Math.abs(v.el.playbackRate - rate) > 1e-3) v.el.playbackRate = rate;
          if (v.el.paused) { v.el.currentTime = want; v.el.play().catch(() => {}); }
          else if (Math.abs(v.el.currentTime - want) > 0.25) v.el.currentTime = want;
        } else {
          if (!v.el.paused) v.el.pause();
          if (Math.abs(v.el.currentTime - want) > 0.5 / fps && !v.el.seeking) v.el.currentTime = want;
        }
      }
    }
    // preload upcoming clips, pause inactive ones, release far-away ones
    const near = new Set(clipsNear(p, t, 3).map((c) => c.id));
    for (const c of clipsNear(p, t, 2)) {
      if (activeVideo.has(c.id) || c.kind !== 'media') continue;
      const m = p.media.find((x) => x.id === c.mediaId);
      if (!m || m.kind !== 'video' || (m.needsProxy && !m.proxyPath)) continue;
      const tr = p.tracks.find((x) => x.id === c.trackId);
      if (!tr || tr.kind !== 'video') continue;
      const v = this.video(c, m);
      if (!v.el.paused) v.el.pause();
      if (Math.abs(v.el.currentTime - c.in) > 0.05 && !v.el.seeking && c.start > t) v.el.currentTime = c.in;
    }
    for (const [id, v] of this.videos) {
      if (!activeVideo.has(id) && !v.el.paused) v.el.pause();
      if (!near.has(id) && !activeVideo.has(id) && performance.now() - v.lastUse > 4000) this.dropVideo(id);
    }
    for (const id of [...this.voices.keys()]) if (!near.has(id)) this.dropVoice(id);

    if ((!this.needsDraw && !playing) || this.contextLost) return;
    this.needsDraw = false;
    this.draw(p, visual, s.previewScale);
  }

  private pauseAll() {
    for (const v of this.videos.values()) v.el.pause();
    for (const v of this.voices.values()) v.el.pause();
  }

  private draw(p: Project, visual: ReturnType<typeof evaluateVisual>, scale: number) {
    this.renderer.resize(p.width, p.height, scale);
    const st = useStore.getState();
    this.renderer.compareSplit = st.page === 'color' && st.compareSplit != null ? st.compareSplit : -1;
    const layers: Layer[] = [];
    for (const it of visual) {
      const m = it.clip.mediaId ? p.media.find((x) => x.id === it.clip.mediaId) : undefined;
      const st = staticLayer(it, p, m, () => { this.needsDraw = true; });
      if (st === null) continue;
      if (st) { layers.push(st); continue; }
      if (!m || m.kind !== 'video') continue;
      const v = this.videos.get(it.clip.id);
      if (!v) continue;
      const ready = v.el.readyState >= 2 && v.el.videoWidth > 0;
      if (!ready && !v.uploaded) continue;
      const base = baseLayer(it);
      layers.push({
        ...base,
        key: it.clip.id,
        source: { kind: 'element', el: v.el, w: v.el.videoWidth || m.width, h: v.el.videoHeight || m.height },
        dirty: ready,
      });
      if (ready) v.uploaded = true;
    }
    try { this.renderer.render(layers); } catch (e) { console.error(e); }
    this.fpsCounter.frames++;
    const now = performance.now();
    if (now - this.fpsCounter.last > 1000) {
      this.fpsCounter.fps = (this.fpsCounter.frames * 1000) / (now - this.fpsCounter.last);
      this.fpsCounter.frames = 0;
      this.fpsCounter.last = now;
    }
    for (const fn of this.listeners) fn(this.canvas);
  }
}

function fadeGain(c: Clip, t: number) {
  let g = 1;
  const local = t - c.start;
  if (c.fadeIn > 0) g *= Math.min(1, Math.max(0, local / c.fadeIn));
  if (c.fadeOut > 0) g *= Math.min(1, Math.max(0, (c.start + c.duration - t) / c.fadeOut));
  return g;
}

let engine: PreviewEngine | null = null;
export const getEngine = () => engine;
export const setEngine = (e: PreviewEngine | null) => { engine = e; };

/** Clamp a playback rate to what HTMLMediaElement supports. */
const mediaRate = (r: number) => Math.max(0.0625, Math.min(16, r));
