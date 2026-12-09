import { describe, it, expect } from 'vitest';
import { baseClip, clearRange, clipEnd, formatTC, rippleShift, snapTime, splitClip, sourceTime } from '../src/model';
import { evaluateVisual, evaluateAudio } from '../src/engine/evaluate';
import { newProject } from '../src/model';
import { parseCube } from '../src/engine/lut';

const clip = (start: number, duration: number, extra = {}) => baseClip({ trackId: 't1', kind: 'media', name: 'c', start, duration, ...extra });

describe('timeline model', () => {
  it('splits a clip into two continuous halves', () => {
    const c = clip(2, 6, { in: 1 });
    const [l, r] = splitClip(c, 5)!;
    expect(l.duration).toBeCloseTo(3);
    expect(r.start).toBeCloseTo(5);
    expect(r.in).toBeCloseTo(4);
    expect(clipEnd(r)).toBeCloseTo(8);
    expect(splitClip(c, 2)).toBeNull();
  });

  it('split respects clip speed', () => {
    const c = clip(0, 4, { in: 0, speed: 2 });
    const [, r] = splitClip(c, 1)!;
    expect(r.in).toBeCloseTo(2);
  });

  it('overwrite clears a range: trims, splits and removes', () => {
    const a = clip(0, 4), b = clip(5, 2), c = clip(8, 4);
    const out = clearRange([a, b, c], 't1', 3, 9, new Set());
    expect(out.length).toBe(2);
    expect(out[0].duration).toBeCloseTo(3);
    expect(out[1].start).toBeCloseTo(9);
    expect(out[1].in).toBeCloseTo(1);
    const mid = clearRange([clip(0, 10)], 't1', 4, 6, new Set());
    expect(mid.map((x) => [x.start, x.duration])).toEqual([[0, 4], [6, 4]]);
  });

  it('ripple shifts only later clips on given tracks', () => {
    const out = rippleShift([clip(0, 2), clip(5, 2), clip(5, 2, { trackId: 't2' })], new Set(['t1']), 4, 3);
    expect(out.map((c) => c.start)).toEqual([0, 2, 5]);
  });

  it('snaps to nearest point within tolerance', () => {
    expect(snapTime(4.96, [0, 5, 10], 0.1)).toEqual({ t: 5, snapped: true });
    expect(snapTime(4.5, [0, 5, 10], 0.1).snapped).toBe(false);
  });

  it('formats timecode', () => {
    expect(formatTC(61.5, 30)).toBe('00:01:01:15');
    expect(formatTC(3600, 25)).toBe('01:00:00:00');
  });

  it('maps timeline time to source time', () => {
    expect(sourceTime(clip(10, 5, { in: 2, speed: 0.5 }), 12)).toBeCloseTo(3);
  });
});

describe('evaluate', () => {
  it('stacks layers bottom-up and handles a dissolve', () => {
    const p = newProject();
    const [v2, v1, a1] = p.tracks;
    const A = baseClip({ trackId: v1.id, kind: 'solid', name: 'A', start: 0, duration: 5, solidColor: '#ff0000' });
    const B = baseClip({ trackId: v1.id, kind: 'solid', name: 'B', start: 5, duration: 5, solidColor: '#00ff00', transitionIn: { type: 'dissolve', duration: 2 } });
    const T = baseClip({ trackId: v2.id, kind: 'title', name: 'T', start: 0, duration: 10 });
    const S = baseClip({ trackId: a1.id, kind: 'media', name: 'S', start: 0, duration: 10, fadeIn: 2 });
    p.clips = [A, B, T, S];
    const at6 = evaluateVisual(p, 6);
    expect(at6.map((i) => i.clip.name)).toEqual(['A', 'B', 'T']);
    expect(at6[1].opacity).toBeCloseTo(0.5);
    expect(evaluateVisual(p, 8).map((i) => i.clip.name)).toEqual(['B', 'T']);
    expect(evaluateAudio(p, 1)[0].gain).toBeCloseTo(0.5);
  });
});

describe('LUT parser', () => {
  it('parses a 2x2x2 identity cube', () => {
    const txt = ['TITLE "id"', 'LUT_3D_SIZE 2', '0 0 0', '1 0 0', '0 1 0', '1 1 0', '0 0 1', '1 0 1', '0 1 1', '1 1 1'].join('\n');
    const l = parseCube(txt);
    expect(l.size).toBe(2);
    expect([...l.data.slice(4, 8)]).toEqual([1, 0, 0, 1]);
  });
});

import { kfValueAt, setKeyframe, resolveClip, removeKeyframe } from '../src/model';
describe('keyframes', () => {
  it('interpolates and resolves clip properties', () => {
    let c = clip(10, 4);
    c = setKeyframe(c, 'opacity', 0, 0);
    c = setKeyframe(c, 'opacity', 2, 1);
    expect(resolveClip(c, 11).transform.opacity).toBeGreaterThan(0.4);
    expect(resolveClip(c, 11).transform.opacity).toBeLessThan(0.6);
    expect(resolveClip(c, 13).transform.opacity).toBe(1);
    expect(kfValueAt([{ t: 0, v: 0, ease: 'linear' }, { t: 1, v: 10, ease: 'linear' }], 0.25)).toBeCloseTo(2.5);
    c = removeKeyframe(c, 'opacity', 0);
    expect(c.keyframes!.opacity!.length).toBe(1);
  });
  it('keeps animation continuous across a split', () => {
    let c = clip(0, 4);
    c = setKeyframe(c, 'x', 0, 0);
    c = setKeyframe(c, 'x', 4, 400);
    const before = resolveClip(c, 3).transform.x;
    const [, r] = splitClip(c, 2)!;
    expect(resolveClip(r, 3).transform.x).toBeCloseTo(before, 0);
  });
});

import { parseSrt } from '../src/srt';
describe('srt', () => {
  it('parses blocks', () => {
    const s = parseSrt('1\n00:00:01,000 --> 00:00:02,500\nHello <i>there</i>\n\n2\n00:01:00,000 --> 00:01:01,000\nLine A\nLine B\n');
    expect(s).toEqual([{ start: 1, end: 2.5, text: 'Hello there' }, { start: 60, end: 61, text: 'Line A\nLine B' }]);
  });
});

import { integratedLoudness, lufs, windowPower } from '../src/engine/loudness';
describe('loudness', () => {
  it('a full-scale 997 Hz-ish sine in both channels reads about -0.7 + 10log10(1) LUFS', () => {
    // mean square of a unit sine is 0.5 per channel -> summed 1.0 -> -0.691 LUFS
    expect(lufs(1)).toBeCloseTo(-0.691, 3);
  });
  it('gates out silence when integrating', () => {
    const loud = Array(50).fill(0.01); // -20.69 LUFS
    const silent = Array(50).fill(1e-12);
    expect(Math.abs(integratedLoudness([...loud, ...silent]) - lufs(0.01))).toBeLessThan(0.5);
    expect(integratedLoudness(silent)).toBe(-Infinity);
    expect(windowPower([1, 1, 3, 3], 2)).toBe(3);
  });
});

import { describeChange } from '../src/model';
describe('describeChange', () => {
  it('names common edits', () => {
    const p = newProject();
    const c = baseClip({ trackId: p.tracks[0].id, kind: 'media', start: 0, duration: 5, name: 'A' });
    const p1 = { ...p, clips: [c] };
    expect(describeChange(p, p1)).toBe('Add A');
    expect(describeChange(p1, { ...p1, clips: [{ ...c, start: 2 }] })).toBe('Move A');
    expect(describeChange(p1, { ...p1, clips: [{ ...c, duration: 3 }] })).toBe('Trim A');
    expect(describeChange(p1, { ...p1, clips: [{ ...c, in: 1 }] })).toBe('Slip A');
    expect(describeChange(p1, p)).toBe('Delete A');
  });
});

import { autoBalanceGrade, matchGrade, statsFromPixels } from '../src/colorMath';
import { defaultGrade } from '../src/model';
// CPU copy of the shader's first stages (exposure/temp/tint/offset, lift/gain, gamma)
function applyGrade(g: any, rgb: number[]) {
  const k = [1 + 0.25 * g.temperature + 0.05 * g.tint, 1 - 0.15 * g.tint, 1 - 0.25 * g.temperature + 0.05 * g.tint];
  return rgb.map((v, c) => {
    let x = v * Math.pow(2, g.exposure) * k[c] + g.offset[c] + g.offset[3];
    const gain = Math.max(0, 1 + g.gain[c] + g.gain[3]), lift = g.lift[c] + g.lift[3];
    x = x * gain + lift * (1 - x);
    return Math.sign(x) * Math.pow(Math.abs(x), Math.pow(2, -(g.gamma[c] + g.gamma[3]) * 1.2));
  });
}
function pixels(fn: (i: number) => number[]) {
  const n = 4000, d = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) { const [r, g, b] = fn(i / (n - 1)); d[i * 4] = r * 255; d[i * 4 + 1] = g * 255; d[i * 4 + 2] = b * 255; d[i * 4 + 3] = 255; }
  return d;
}
describe('auto color', () => {
  it('removes a color cast from a grey ramp', () => {
    const st = statsFromPixels(pixels((x) => [0.1 + x * 0.7, 0.05 + x * 0.8, 0.15 + x * 0.5])); // warm-ish, low contrast
    const g = autoBalanceGrade(st, defaultGrade());
    const mid = applyGrade(g, [0.1 + 0.5 * 0.7, 0.05 + 0.5 * 0.8, 0.15 + 0.5 * 0.5]);
    expect(Math.max(...mid) - Math.min(...mid)).toBeLessThan(0.06);
    const white = applyGrade(g, [0.8, 0.85, 0.65]);
    white.forEach((v) => expect(v).toBeGreaterThan(0.93));
  });
  it('shot match maps target statistics onto the reference', () => {
    const ref = (x: number) => [0.1 + 0.8 * x, 0.1 + 0.8 * x, 0.1 + 0.8 * x];
    const tgt = (x: number) => [0.3 + 0.4 * x, 0.25 + 0.4 * x, 0.2 + 0.4 * x];
    const g = matchGrade(statsFromPixels(pixels(tgt)), statsFromPixels(pixels(ref)), defaultGrade());
    for (const x of [0.2, 0.5, 0.8]) {
      const out = applyGrade(g, tgt(x));
      ref(x).forEach((v, c) => expect(Math.abs(out[c] - v)).toBeLessThan(0.03));
    }
  });
});
