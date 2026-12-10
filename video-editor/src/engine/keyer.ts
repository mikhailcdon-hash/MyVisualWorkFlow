// Chroma keyer + stylize effects: pure helpers shared by the renderer (gl.ts),
// the layer builder (sources.ts) and the Inspector. No DOM / GL here so they unit-test.
import type { ChromaKey, VideoFx } from '../types';

export const KEY_GREEN = '#00b140';
export const KEY_BLUE = '#0047bb';

/** Default keyer settings (a freshly enabled keyer). */
export const DEFAULT_KEYER: ChromaKey = { enabled: true, color: KEY_GREEN, tolerance: 0.38, softness: 0.2, spill: 0.5, shrink: 0, matte: false };

/** Neutral stylize values (= no effect). */
export const NEUTRAL_VFX: Required<VideoFx> = { glow: 0, glowThreshold: 0.6, pixelate: 0, aberration: 0, lensDistort: 0, posterize: 0, mirror: 'none', invert: false };

/** '#rrggbb' (or '#rgb') to 0..1 floats. Invalid input gives black. */
export function hexToRgb01(hex: string): [number, number, number] {
  let h = (hex || '').replace('#', '').trim();
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  const n = /^[0-9a-fA-F]{6}$/.test(h) ? parseInt(h, 16) : 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgb01ToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** BT.709 luma + chroma (Cb, Cr in about -0.5..0.5). Must match the shader's `chroma()`. */
export function rgbToCbCr(r: number, g: number, b: number): [number, number] {
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [(b - y) / 1.8556, (r - y) / 1.5748];
}

/** The key color in the shader's chroma plane. */
export function keyChroma(hex: string): [number, number] {
  const [r, g, b] = hexToRgb01(hex);
  return rgbToCbCr(r, g, b);
}

/** Smallest chroma length used to normalize distances (so tolerance stays meaningful for dull keys). */
export const MIN_KEY_CHROMA = 0.08;

export const luma709 = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * How much a pixel's chroma is scaled before comparing it with the key: brightness-compensated
 * (a darker or brighter patch of the same screen has proportionally less/more chroma), limited
 * to 0.5..2 so near-black noise is not blown up. Must match the shader's `keyA()`.
 */
export function chromaGain(pixelLuma: number, keyLuma: number): number {
  return Math.min(2, Math.max(0.5, keyLuma / Math.max(1e-4, pixelLuma)));
}

/**
 * Normalized chroma distance of a color from the key: 0 = exactly the key hue/saturation,
 * 1 = as far as a neutral grey. Mirrors the shader so tests pin the behaviour down.
 */
export function keyDistance(rgb: [number, number, number], keyHex: string): number {
  const [kb, kr] = keyChroma(keyHex);
  const kc = hexToRgb01(keyHex);
  const gain = chromaGain(luma709(rgb[0], rgb[1], rgb[2]), luma709(kc[0], kc[1], kc[2]));
  const [cb, cr] = rgbToCbCr(rgb[0], rgb[1], rgb[2]);
  // directional: off-hue error plus only the *shortfall* in saturation, so a screen that is
  // more saturated than the picked key color (e.g. pure #00ff00 vs chroma green) still keys fully
  const pb = cb * gain, pr = cr * gain, kn = Math.hypot(kb, kr);
  if (kn < 1e-6) return Math.hypot(pb, pr) / MIN_KEY_CHROMA;
  const along = (pb * kb + pr * kr) / kn;
  const perp = Math.hypot(pb - (along * kb) / kn, pr - (along * kr) / kn);
  return ((perp * kn) / Math.max(kn, along) + Math.max(0, kn - along)) / Math.max(MIN_KEY_CHROMA, kn);
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / Math.max(1e-6, b - a)));
  return t * t * (3 - 2 * t);
};

/** Matte value (1 = keep, 0 = keyed out) for a color, same curve as the shader (without shrink). */
export function keyAlpha(rgb: [number, number, number], k: ChromaKey): number {
  return smoothstep(k.tolerance, k.tolerance + Math.max(0.001, k.softness), keyDistance(rgb, k.color));
}

/** Which RGB channel dominates the key color (0 r, 1 g, 2 b): the one spill suppression pulls down. */
export function keyChannel(hex: string): 0 | 1 | 2 {
  const [r, g, b] = hexToRgb01(hex);
  return g >= r && g >= b ? 1 : b >= r ? 2 : 0;
}

/** Spill suppression on one straight color (same as the shader). */
export function despill(rgb: [number, number, number], hex: string, amount: number): [number, number, number] {
  const ch = keyChannel(hex);
  const out: [number, number, number] = [...rgb];
  const limit = Math.max(rgb[(ch + 1) % 3], rgb[(ch + 2) % 3]);
  out[ch] = rgb[ch] + (Math.min(rgb[ch], limit) - rgb[ch]) * amount;
  return out;
}

export function isKeyerActive(k: ChromaKey | undefined): k is ChromaKey {
  return !!k && k.enabled;
}

export function isVfxActive(fx: VideoFx | undefined): fx is VideoFx {
  if (!fx) return false;
  return (fx.glow ?? 0) > 0 || (fx.pixelate ?? 0) >= 1 || (fx.aberration ?? 0) > 0 || Math.abs(fx.lensDistort ?? 0) > 1e-4
    || (fx.posterize ?? 0) >= 2 || (fx.mirror ?? 'none') !== 'none' || !!fx.invert;
}

/** Normalize an edited VideoFx: undefined when every effect is off (keeps the project clean). */
export function cleanVfx(fx: VideoFx): VideoFx | undefined {
  return isVfxActive(fx) ? fx : undefined;
}

/** Pixelate block size as a fraction of the image height (resolution independent: N px on a 1080p frame). */
export function pixelBlockUV(pixelate: number): number {
  return Math.max(0, pixelate) / 1080;
}

/** Normalize an edited keyer: undefined when it is off and still at its defaults (keeps the project clean). */
export function cleanKeyer(k: ChromaKey): ChromaKey | undefined {
  if (k.enabled) return k;
  const d = DEFAULT_KEYER;
  const atDefaults = k.color.toLowerCase() === d.color && k.tolerance === d.tolerance && k.softness === d.softness
    && k.spill === d.spill && (k.shrink ?? 0) === 0 && !k.matte;
  return atDefaults ? undefined : k;
}
