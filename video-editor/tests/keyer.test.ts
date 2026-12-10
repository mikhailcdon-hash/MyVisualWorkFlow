import { describe, it, expect } from 'vitest';
import {
  cleanKeyer, cleanVfx, DEFAULT_KEYER, despill, hexToRgb01, isKeyerActive, isVfxActive, keyAlpha, keyChannel, keyChroma,
  keyDistance, KEY_BLUE, KEY_GREEN, NEUTRAL_VFX, pixelBlockUV, rgb01ToHex, rgbToCbCr,
} from '../src/engine/keyer';

describe('chroma keyer helpers', () => {
  it('parses and formats hex colors', () => {
    expect(hexToRgb01('#ff0000')).toEqual([1, 0, 0]);
    expect(hexToRgb01('#0f0')).toEqual([0, 1, 0]);
    expect(hexToRgb01('nonsense')).toEqual([0, 0, 0]);
    expect(rgb01ToHex(1, 0.5, 0)).toBe('#ff8000');
    expect(rgb01ToHex(...hexToRgb01(KEY_GREEN))).toBe(KEY_GREEN);
  });

  it('greys have no chroma; green and blue land in opposite Cb directions', () => {
    const [cb, cr] = rgbToCbCr(0.5, 0.5, 0.5);
    expect(cb).toBeCloseTo(0, 6);
    expect(cr).toBeCloseTo(0, 6);
    const g = keyChroma('#00ff00');
    expect(g[0]).toBeLessThan(0);
    expect(g[1]).toBeLessThan(0);
    expect(keyChroma('#0000ff')[0]).toBeGreaterThan(0.4);
  });

  it('distance is 0 at the key, ~1 for greys, independent of key brightness', () => {
    expect(keyDistance(hexToRgb01(KEY_GREEN), KEY_GREEN)).toBeCloseTo(0, 6);
    expect(keyDistance([0.3, 0.3, 0.3], KEY_GREEN)).toBeCloseTo(1, 6);
    expect(keyDistance([0.9, 0.9, 0.9], KEY_BLUE)).toBeCloseTo(1, 6);
    // darker / brighter patches of the same screen (uneven lighting) stay close to the key
    const [r, g, b] = hexToRgb01(KEY_GREEN);
    expect(keyDistance([r * 0.7, g * 0.7, b * 0.7], KEY_GREEN)).toBeCloseTo(0, 6);
    expect(keyDistance([r * 1.3, g * 1.3, b * 1.3], KEY_GREEN)).toBeCloseTo(0, 6);
    expect(keyAlpha([r * 0.6, g * 0.6, b * 0.6], DEFAULT_KEYER)).toBe(0);
    // near-black noise is not amplified into the key
    expect(keyAlpha([0.02, 0.03, 0.02], DEFAULT_KEYER)).toBe(1);
  });

  it('keys the screen out and keeps skin tones / greys', () => {
    const k = { ...DEFAULT_KEYER };
    expect(keyAlpha(hexToRgb01(KEY_GREEN), k)).toBe(0);
    expect(keyAlpha([0.85, 0.65, 0.55], k)).toBe(1); // skin
    expect(keyAlpha([0.5, 0.5, 0.5], k)).toBe(1);
    expect(keyAlpha([0.1, 0.2, 0.8], { ...k, color: KEY_BLUE })).toBeLessThan(0.5);
  });

  it('spill suppression pulls the key channel down to the others', () => {
    expect(keyChannel(KEY_GREEN)).toBe(1);
    expect(keyChannel(KEY_BLUE)).toBe(2);
    expect(keyChannel('#ff2000')).toBe(0);
    expect(despill([0.5, 0.8, 0.4], KEY_GREEN, 1)).toEqual([0.5, 0.5, 0.4]);
    const half = despill([0.5, 0.8, 0.4], KEY_GREEN, 0.5);
    expect(half[1]).toBeCloseTo(0.65);
    // non-green pixels are untouched
    expect(despill([0.8, 0.5, 0.4], KEY_GREEN, 1)).toEqual([0.8, 0.5, 0.4]);
  });

  it('keyer is active only when enabled, and an off keyer at defaults is dropped', () => {
    expect(isKeyerActive(undefined)).toBe(false);
    expect(isKeyerActive({ ...DEFAULT_KEYER, enabled: false })).toBe(false);
    expect(isKeyerActive(DEFAULT_KEYER)).toBe(true);
    expect(cleanKeyer({ ...DEFAULT_KEYER, enabled: false })).toBeUndefined();
    expect(cleanKeyer({ ...DEFAULT_KEYER, enabled: false, tolerance: 0.5 })).toBeDefined();
    expect(cleanKeyer(DEFAULT_KEYER)).toBe(DEFAULT_KEYER);
  });
});

describe('stylize helpers', () => {
  it('neutral / empty values are inactive (no render pass, no project noise)', () => {
    expect(isVfxActive(undefined)).toBe(false);
    expect(isVfxActive({})).toBe(false);
    expect(isVfxActive(NEUTRAL_VFX)).toBe(false);
    expect(isVfxActive({ posterize: 1, pixelate: 0.5, mirror: 'none', glowThreshold: 0.2 })).toBe(false);
    expect(cleanVfx({ ...NEUTRAL_VFX })).toBeUndefined();
  });

  it('each effect alone switches the pass on', () => {
    for (const fx of [{ glow: 0.1 }, { pixelate: 4 }, { aberration: 0.2 }, { lensDistort: -0.3 }, { posterize: 4 }, { mirror: 'quad' as const }, { invert: true }]) {
      expect(isVfxActive(fx)).toBe(true);
      expect(cleanVfx(fx)).toEqual(fx);
    }
  });

  it('pixelate block size is resolution independent (px at 1080p)', () => {
    expect(pixelBlockUV(0)).toBe(0);
    expect(pixelBlockUV(10) * 1080).toBeCloseTo(10);
    expect(pixelBlockUV(10) * 2160).toBeCloseTo(20); // 4K export: same look, twice the pixels
  });
});
