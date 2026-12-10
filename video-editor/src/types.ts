// Core data model of a MyVideo project. Everything here is plain JSON so a
// project can be saved to disk and undo/redo can snapshot it cheaply.

export type TrackKind = 'video' | 'audio';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean; // video: hidden from output, audio: silent
  locked: boolean;
  solo: boolean;
  volume: number; // audio track fader, linear gain (1 = 0 dB)
  pan: number; // -1 left .. 1 right
  /** Audio track channel-strip effects (Audio page). Undefined = no effect. */
  fx?: TrackFx;
  /** Auto-duck: lower this track (e.g. music) while other, non-ducked audio tracks have sound. Undefined = off. */
  duck?: TrackDuck;
}

/** Auto-ducking settings: how far to lower (dB, positive), and how fast it reacts. */
export interface TrackDuck { amount: number; attack?: number; release?: number }

/** Per-track audio effects: EQ bands in dB (-12..+12), compressor amount 0..1, 80 Hz high-pass. */
export interface TrackFx { eqLow: number; eqMid: number; eqHigh: number; comp: number; gate?: number; hpf?: boolean }

export type MediaKind = 'video' | 'audio' | 'image';

export interface MediaItem {
  id: string;
  path: string;
  name: string;
  kind: MediaKind;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  size: number;
  needsProxy: boolean;
  proxyPath?: string;
  /** proxyPath was made on request (Generate Optimized Media), not because the codec needs it; it can be deleted. */
  proxyOptional?: boolean;
  thumbs?: string; // path of a horizontal JPEG strip
  thumbCount?: number;
  status: 'loading' | 'ready' | 'proxy' | 'missing' | 'error';
  progress?: number;
  error?: string;
}

/** HSL qualifier: isolate a color range (e.g. skin, sky) and adjust only that. */
export interface Qualifier {
  enabled: boolean;
  hue: number; // center, degrees 0..360
  hueWidth: number; // degrees
  satMin: number; // 0..1
  lumMin: number;
  lumMax: number;
  soft: number; // 0..1 edge softness
  adjHue: number; // degrees
  adjSat: number; // multiplier
  adjExp: number; // stops
  showMask: boolean;
}

/** Power window: limits the whole grade to a soft-edged shape (follows the clip). */
export interface PowerWindow {
  enabled: boolean;
  shape: 'circle' | 'rect' | 'linear';
  cx: number; // 0..1 (clip image space)
  cy: number;
  w: number; // 0..1.5
  h: number;
  angle: number; // degrees
  soft: number; // 0..1
  invert: boolean;
}

export type CurvePoint = [number, number];
export interface Curves { y: CurvePoint[]; r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] }
/** Resolve-style hue curves. x = input hue 0..1 (wraps), y = adjustment, 0.5 = neutral (see engine/curves.ts). */
export interface HueCurves { hueHue: CurvePoint[]; hueSat: CurvePoint[]; hueLum: CurvePoint[]; lumSat?: CurvePoint[] }

/** Primary color corrector, modelled on the lift/gamma/gain wheels found in grading suites. */
export interface ColorGrade {
  lift: [number, number, number, number]; // r,g,b offsets + master (−1..1, 0 neutral)
  gamma: [number, number, number, number]; // (−1..1, 0 neutral)
  gain: [number, number, number, number]; // (−1..1, 0 neutral) -> multiplier 1+x
  offset: [number, number, number, number];
  exposure: number; // stops, −4..4
  contrast: number; // 0..2, 1 neutral
  pivot: number; // 0..1, 0.435 default
  saturation: number; // 0..2, 1 neutral
  temperature: number; // −1..1
  tint: number; // −1..1
  hue: number; // degrees −180..180
  highlights: number; // −1..1
  shadows: number; // −1..1
  vignette: number; // 0..1
  blur?: number; // pixels (source), 0..30
  sharpen?: number; // 0..2
  grain?: number; // 0..1
  curves?: Curves;
  hueCurves?: HueCurves; // undefined = no effect
  qualifier?: Qualifier;
  window?: PowerWindow;
  lutId: string | null;
  lutMix: number; // 0..1
  bypass: boolean;
}

export interface Transform {
  x: number; // offset in project pixels from center
  y: number;
  scale: number; // 1 = fit
  rotation: number; // degrees
  opacity: number; // 0..1
  flipH: boolean;
  flipV: boolean;
  cropL: number; // fraction 0..0.5
  cropR: number;
  cropT: number;
  cropB: number;
}

export type TransitionType = 'dissolve' | 'dipBlack' | 'dipWhite' | 'wipeLeft' | 'wipeRight' | 'wipeUp' | 'slideLeft' | 'slideRight' | 'zoom' | 'circle';

export interface Transition {
  type: TransitionType;
  duration: number; // seconds
}

export type TitleAnimation = 'none' | 'fade' | 'slideUp' | 'typewriter' | 'pop';

export interface TitleData {
  text: string;
  font: string;
  size: number; // px at project height 1080
  color: string;
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  outline: number;
  outlineColor: string;
  shadow: number;
  background: boolean;
  bgColor: string;
  bgOpacity: number;
  posY: number; // 0 top .. 1 bottom (center of text block)
  animation: TitleAnimation;
}

/** Animatable node-1 grade params ('c.lift' / 'c.gamma' / 'c.gain' = the wheel's master component). */
export type GradeKeyProp = 'c.exposure' | 'c.contrast' | 'c.saturation' | 'c.temperature' | 'c.tint' | 'c.hue' | 'c.lift' | 'c.gamma' | 'c.gain';
export type KeyProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'volume' | GradeKeyProp;

export interface Keyframe {
  t: number; // seconds from the clip's start
  v: number;
  ease: 'linear' | 'smooth' | 'hold';
}

export interface AudioFx {
  low: number; // dB, low shelf @ 120 Hz
  mid: number; // dB, peak @ 1 kHz
  high: number; // dB, high shelf @ 6 kHz
  comp: number; // 0..1 compressor amount
  denoise: number; // 0..1 noise reduction (applied on export)
}

export type ClipKind = 'media' | 'title' | 'solid' | 'adjustment';

export type BlendMode = 'normal' | 'add' | 'screen' | 'multiply';

/** One point of a speed ramp (see Clip.speedKeys). */
export interface SpeedKey { t: number; v: number }

export interface Clip {
  id: string;
  trackId: string;
  kind: ClipKind;
  mediaId?: string;
  name: string;
  start: number; // timeline position (seconds)
  in: number; // source in point (seconds)
  duration: number; // length on timeline (seconds)
  speed: number; // 1 = normal; source advances by speed per timeline second
  /** Speed ramp: speed over time (t = clip-local timeline seconds, v = multiplier),
   *  linear between keys, held before the first / after the last. Overrides `speed`. */
  speedKeys?: SpeedKey[];
  enabled: boolean;
  linkId?: string; // clips sharing a linkId move together (video + its audio)
  transform: Transform;
  blend: BlendMode;
  color: ColorGrade;
  volume: number; // clip gain, linear
  pan: number;
  fadeIn: number; // seconds (audio fade + video fade from transparent)
  fadeOut: number;
  transitionIn?: Transition;
  title?: TitleData;
  solidColor?: string;
  label?: string; // clip color label
  keyframes?: Partial<Record<KeyProp, Keyframe[]>>;
  audioFx?: AudioFx;
  /** Extra serial color nodes applied after node 1 (= `color`), like a grading suite's node graph. */
  nodes?: GradeNode[];
  /** Bypass every color node of this clip (before/after compare). */
  gradeBypass?: boolean;
  /** Green/blue screen keyer (makes the key color transparent). Undefined = off. */
  keyer?: ChromaKey;
  /** Stylize effects applied to the clip before compositing. Undefined = none. */
  vfx?: VideoFx;
}

/** Chroma keyer. color = key color as #rrggbb; tolerance/softness 0..1; spill 0..1 (despill strength); matte = show the alpha matte (black/white) for checking. */
export interface ChromaKey { enabled: boolean; color: string; tolerance: number; softness: number; spill: number; shrink?: number; matte?: boolean }

/** Stylize effects, all 0 = off. glow 0..1, pixelate = block size in px at 1080p (0..80), aberration 0..1 (color fringe), lensDistort -1..1, posterize 0 or 2..16 levels, mirror 'none' | 'h' | 'v' | 'quad'. */
export interface VideoFx { glow?: number; glowThreshold?: number; pixelate?: number; aberration?: number; lensDistort?: number; posterize?: number; mirror?: 'none' | 'h' | 'v' | 'quad'; invert?: boolean }


/**
 * One serial color node. Each node is a complete grade (wheels, curves, qualifier,
 * window, LUT, effects), so a qualifier or window only limits that node's correction.
 */
export interface GradeNode {
  id: string;
  label: string;
  enabled: boolean;
  grade: ColorGrade;
}

export interface Marker {
  id: string;
  time: number;
  color: string;
  note: string;
}

export interface LutRef {
  id: string;
  name: string;
  path?: string; // .cube on disk
  builtin?: boolean;
}

export interface Project {
  version: number;
  name: string;
  width: number;
  height: number;
  fps: number;
  tracks: Track[];
  clips: Clip[];
  media: MediaItem[];
  luts: LutRef[];
  gallery?: Still[];
  markers: Marker[];
  masterVolume: number;
  /**
   * Multiple timelines: the active edit always lives in `tracks` / `clips` /
   * `markers`; this list holds the other (inactive) timelines. Absent in older
   * projects, which then have one timeline ("Timeline 1").
   */
  timelines?: TimelineData[];
  activeTimelineId?: string;
  activeTimelineName?: string;
  activeTimelineCreated?: number;
  /** Media ids deleted with Remove Media (history bookkeeping only, see carryMediaState; not saved). */
  removedMedia?: string[];
}

/** A stored (inactive) timeline. `playhead` / in-out points are remembered per timeline. */
export interface TimelineData {
  id: string;
  name: string;
  created: number;
  tracks: Track[];
  clips: Clip[];
  markers: Marker[];
  playhead?: number;
  inPoint?: number | null;
  outPoint?: number | null;
  /** Frame size of this timeline (stored while inactive; the active one's is project.width/height). Absent = the project's size. */
  width?: number;
  height?: number;
}

export type Page = 'edit' | 'color' | 'audio' | 'deliver';

export type Tool = 'select' | 'blade' | 'trim' | 'slip';

/** A saved grade ("still") in the Color page gallery, with a small preview image. */
export interface Still { id: string; name: string; grade: ColorGrade; nodes?: GradeNode[]; thumb: string; created: number }
