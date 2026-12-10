// Typed access to the Electron bridge defined in electron/preload.cjs.
// When the UI runs in a plain browser (e.g. `vite` alone) the bridge is missing,
// so we expose a stub that explains what's unavailable.

export interface ProbeInfo {
  kind: 'video' | 'audio' | 'image' | 'unknown';
  duration: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string | null;
  audioCodec: string | null;
  hasAudio: boolean;
  size: number;
  needsProxy: boolean;
}

/** Options for Generate Optimized Media: width = min(maxWidth, source width * scale); keyframe every `gop` frames. */
export interface OptimizeOptions {
  maxWidth: number;
  scale: number;
  gop: number;
}

export interface ExportSettings {
  outPath: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  codec: 'h264' | 'h264_hw' | 'hevc' | 'hevc_hw' | 'prores' | 'vp9' | 'wav' | 'm4a' | 'mp3';
  quality: 'high' | 'medium' | 'low';
  preset?: string;
  bitrateMbps?: number;
  audioBitrate?: number;
  loudness?: number | null; // normalize to this integrated loudness (LUFS)
  masterVolume: number;
  audioClips: { file: string; start: number; in: number; duration: number; volume: number; pan: number; fadeIn: number; fadeOut: number; speed: number; /** speed ramp (clip-local timeline seconds → multiplier); overrides speed */ speedKeys?: { t: number; v: number }[]; volumeKeys?: { t: number; v: number }[]; fx?: { low: number; mid: number; high: number; comp: number; denoise: number }; trackId?: string }[];
  /** Channel-strip effects of audio tracks, by track id (applied after a track's clips are summed). */
  trackFx?: Record<string, import('./types').TrackFx>;
  /** Auto-duck settings of audio tracks, by track id: a ducked track is lowered while the other (non-ducked) tracks have sound. */
  trackDuck?: Record<string, import('./types').TrackDuck>;
}

/** Points of interest of a clip's source range: t = seconds from the analysed start, x/y = 0..1 of the source frame, w = saliency energy (0 = nothing found). */
export interface ReframeAnalysis { w: number; h: number; fps: number; samples: { t: number; x: number; y: number; w: number }[] }

/** An entry of the recent-projects list kept by the main process (electron/recent.cjs). */
export interface RecentProject {
  path: string;
  name: string;
  lastOpened: number;
  thumb?: string; // small JPEG data URL
  exists: boolean;
}

export interface Bridge {
  /** True when launched by the automated UI test (env MYVIDEO_TEST=1). */
  testMode: boolean;
  info(): Promise<{ platform: string; ffmpegPath: string; ffprobePath: string; userData: string; version: string; testMode: boolean }>;
  openMediaDialog(): Promise<string[]>;
  openLutDialog(): Promise<{ path: string; name: string; text: string }[]>;
  saveExportDialog(suggested: string, ext: string): Promise<string | null>;
  openTextDialog(title: string, exts: string[]): Promise<{ path: string; text: string } | null>;
  saveTextDialog(title: string, suggested: string, ext: string, text: string): Promise<string | null>;
  /** `thumb` (optional small JPEG data URL) is stored with the recent-projects entry. */
  saveProject(json: string, path: string | null, thumb?: string | null): Promise<string | null>;
  openProject(): Promise<{ path: string; json: string } | null>;
  recentList(): Promise<RecentProject[]>;
  recentRemove(path: string): Promise<RecentProject[]>;
  recentClear(): Promise<void>;
  /** Reads a recent project; rejects when the file is gone. */
  recentOpen(path: string): Promise<{ path: string; json: string }>;
  autosave(json: string): Promise<boolean>;
  loadAutosave(): Promise<string | null>;
  exists(p: string): Promise<boolean>;
  probe(p: string): Promise<ProbeInfo>;
  thumbnails(p: string, duration: number, count: number): Promise<string>;
  waveform(p: string): Promise<number[]>;
  proxy(id: string, p: string, duration: number): Promise<string>;
  /** On-demand optimized media (progress arrives on 'media:proxy-progress' with `id`). Resolves to the file path. */
  optimize(id: string, p: string, duration: number, opts: OptimizeOptions): Promise<string>;
  /** Deletes an optimized-media file made by optimize(); false when it wasn't one. */
  deleteOptimized(p: string): Promise<boolean>;
  exportStart(s: ExportSettings): Promise<{ args: string[] }>;
  exportFrame(data: Uint8Array): Promise<void>;
  exportFinish(): Promise<{ ok: boolean; outPath: string }>;
  exportCancel(): Promise<void>;
  decoderOpen(id: string, file: string, start: number, speed: number, fps: number, w: number, h: number, frames: number): Promise<void>;
  decoderRead(id: string): Promise<Uint8Array | null>;
  decoderClose(id: string): Promise<void>;
  readText(p: string): Promise<string>;
  grabFrame(p: string, t: number): Promise<string>;
  writeBytes(p: string, data: Uint8Array): Promise<boolean>;
  reverseRange(p: string, start: number, dur: number, hasAudio: boolean): Promise<string>;
  stabilizeRange(p: string, start: number, dur: number, hasAudio: boolean, strength: number): Promise<string>;
  /** Shot changes inside [start, start+dur] of a file (seconds from `start`). Progress arrives on 'media:analyze-progress' with `id`. */
  detectScenes(id: string, p: string, start: number, dur: number, threshold: number): Promise<number[]>;
  /** Silent ranges inside [start, start+dur] of a file's audio (seconds from `start`), quieter than noiseDb for at least minDur s. */
  detectSilence(id: string, p: string, start: number, dur: number, noiseDb: number, minDur: number): Promise<{ start: number; end: number }[]>;
  /** Smart reframe analysis of [start, start+dur] of a file (see electron/media.cjs analyzeReframe). Progress arrives on 'media:analyze-progress' with `id`. */
  analyzeReframe(id: string, p: string, start: number, dur: number, opts: { width?: number; height?: number; image?: boolean; fps?: number }): Promise<ReframeAnalysis>;
  reveal(p: string): Promise<void>;
  confirmClose(): Promise<void>;
  pathForFile(f: File): string;
  on(channel: string, fn: (...args: any[]) => void): () => void;
}

const w = window as unknown as { api?: Bridge };

const unavailable = () => Promise.reject(new Error('This feature needs the desktop app (run `npm run dev`).'));

export const api: Bridge & { available: boolean } = w.api
  ? Object.assign(Object.create(null), w.api, {
      available: true,
    })
  : (new Proxy({ available: false, testMode: false } as any, {
      get: (t, k) => (k in t ? t[k] : k === 'on' ? () => () => {} : k === 'pathForFile' ? () => '' : unavailable),
    }) as any);

/** URL the UI can use in <video>/<img> for a file on disk. */
export function mediaUrl(path: string) {
  return `media://file/${encodeURIComponent(path)}`;
}
