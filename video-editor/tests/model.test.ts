import { describe, it, expect } from 'vitest';
import { baseClip, clearRange, clipEnd, formatTC, fromDb, offsetGainDb, rippleShift, rollEdit, rollPairs, slideEdit, snapTime, splitClip, sourceTime, VOL_MAX_DB, VOL_MIN_DB } from '../src/model';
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

describe('roll / slide edits', () => {
  // two clips meeting at t=5 on t1: A shows source 0..5, B shows source 2..7 of a 10s file
  const A = () => clip(0, 5, { id: 'A', in: 0 });
  const B = () => clip(5, 5, { id: 'B', in: 2 });
  const src10 = () => 10;

  it('finds the edit point and linked partner cut', () => {
    const a = A(), b = B();
    const a2 = clip(0, 5, { id: 'a2', trackId: 't2', linkId: 'L1' });
    const b2 = clip(5, 5, { id: 'b2', trackId: 't2', in: 2, linkId: 'L2' });
    const all = [{ ...a, linkId: 'L1' }, { ...b, linkId: 'L2' }, a2, b2];
    expect(rollPairs(all, 'A', 'r')).toEqual([{ left: 'A', right: 'B' }, { left: 'a2', right: 'b2' }]);
    expect(rollPairs(all, 'B', 'l')).toEqual([{ left: 'A', right: 'B' }, { left: 'a2', right: 'b2' }]);
    expect(rollPairs([a, b], 'A', 'l')).toEqual([]); // no neighbour at the head
    expect(rollPairs([a, clip(6, 2, { id: 'C' })], 'A', 'r')).toEqual([]); // gap: not an edit point
  });

  it('rolls the cut: one clip longer, the neighbour shorter, nothing else moves', () => {
    const c = clip(10, 2, { id: 'C' });
    const { clips, delta } = rollEdit([A(), B(), c], [{ left: 'A', right: 'B' }], 1, 30, src10);
    expect(delta).toBeCloseTo(1);
    const [a, b, cc] = clips;
    expect([a.start, a.duration]).toEqual([0, 6]);
    expect(b.start).toBeCloseTo(6);
    expect(b.in).toBeCloseTo(3);
    expect(clipEnd(b)).toBeCloseTo(10);
    expect(cc).toBe(c);
  });

  it('respects source limits and the 1-frame minimum', () => {
    // right clip head can only go back by its in point (2s)
    expect(rollEdit([A(), B()], [{ left: 'A', right: 'B' }], -4.9, 30, src10).delta).toBeCloseTo(-2);
    // left clip tail limited by media length (10s, in 0) -> but right clip keeps 1 frame first
    expect(rollEdit([A(), B()], [{ left: 'A', right: 'B' }], 20, 30, src10).delta).toBeCloseTo(5 - 1 / 30);
    const shortMedia = (c: any) => (c.id === 'A' ? 6 : 10);
    expect(rollEdit([A(), B()], [{ left: 'A', right: 'B' }], 3, 30, shortMedia).delta).toBeCloseTo(1);
    // unlimited sources (titles / solids): only the 1-frame minimum applies
    const r = rollEdit([clip(0, 5, { id: 'A', in: 0 }), clip(5, 5, { id: 'B', in: 0 })], [{ left: 'A', right: 'B' }], -10, 30);
    expect(r.delta).toBeCloseTo(-(5 - 1 / 30));
  });

  it('accounts for speed and clamps all linked pairs together', () => {
    const fast = clip(5, 5, { id: 'B', in: 2, speed: 2 }); // head can go back 1s of timeline
    expect(rollEdit([A(), fast], [{ left: 'A', right: 'B' }], -3, 30, src10).delta).toBeCloseTo(-1);
    const a2 = clip(0, 5, { id: 'a2', trackId: 't2' });
    const b2 = clip(5, 5, { id: 'b2', trackId: 't2', in: 0.5 });
    const out = rollEdit([A(), B(), a2, b2], [{ left: 'A', right: 'B' }, { left: 'a2', right: 'b2' }], -3, 30, src10);
    expect(out.delta).toBeCloseTo(-0.5);
    expect(out.clips.find((c) => c.id === 'b2')!.in).toBeCloseTo(0);
    expect(out.clips.find((c) => c.id === 'B')!.in).toBeCloseTo(1.5);
  });

  it('keeps keyframes of the right clip in place on the timeline', () => {
    const b = { ...B(), keyframes: { volume: [{ t: 0, v: 1, ease: 'linear' as const }, { t: 4, v: 0, ease: 'linear' as const }] } };
    const out = rollEdit([A(), b], [{ left: 'A', right: 'B' }], 2, 30, src10).clips[1];
    // the keyframe at timeline 9 is now 2s into the clip
    expect(out.keyframes!.volume!.map((k) => k.t)).toEqual([0, 2]);
    expect(out.keyframes!.volume![0].v).toBeCloseTo(0.5);
  });

  it('slides a clip between its neighbours keeping the track length', () => {
    const p = clip(0, 4, { id: 'P' }), m = clip(4, 2, { id: 'M', in: 1 }), n = clip(6, 4, { id: 'N', in: 1 });
    const r = slideEdit([p, m, n], ['M'], 1, 30, src10);
    expect(r.delta).toBeCloseTo(1);
    const [p2, m2, n2] = r.clips;
    expect(p2.duration).toBeCloseTo(5);
    expect([m2.start, m2.in, m2.duration]).toEqual([5, 1, 2]);
    expect(n2.start).toBeCloseTo(7);
    expect(n2.in).toBeCloseTo(2);
    expect(clipEnd(n2)).toBeCloseTo(10);
    // next clip's head can only go back by its in point (1s)
    expect(slideEdit([p, m, n], ['M'], -3, 30, src10).delta).toBeCloseTo(-1);
    // with no previous neighbour the clip can only move into empty space
    expect(slideEdit([clip(0, 1, { id: 'Q' }), clip(3, 2, { id: 'M' }), clip(5, 2, { id: 'N', in: 5 })], ['M'], -5, 30, src10).delta).toBeCloseTo(-2);
  });

  it('offsets gain in dB within the rubber-band range', () => {
    expect(offsetGainDb(1, 6)).toBeCloseTo(fromDb(6));
    expect(offsetGainDb(1, 100)).toBeCloseTo(fromDb(VOL_MAX_DB));
    expect(offsetGainDb(1, -100)).toBe(0);
    expect(offsetGainDb(0, 10)).toBeCloseTo(fromDb(VOL_MIN_DB + 10));
    expect(offsetGainDb(0.5, 0)).toBe(0.5);
  });
});

// ---------- serial color nodes ----------
import {
  addGradeNode, clipHasGrade, cloneGradeNodes, defaultGrade as dGrade, gradeChain, isNeutralGrade, nodeCount, nodeEnabled, nodeGrade,
  patchNodeGrade, removeGradeNode, setGradeNodeEnabled,
} from '../src/model';
import type { Clip as TClip } from '../src/types';

describe('color nodes', () => {
  const base = () => baseClip({ trackId: 't1', kind: 'media', name: 'c', start: 0, duration: 4 });
  const apply = (c: TClip, patch: Partial<TClip>): TClip => ({ ...c, ...patch });

  it('treats only identity grades as neutral', () => {
    expect(isNeutralGrade(dGrade())).toBe(true);
    expect(isNeutralGrade({ ...dGrade(), pivot: 0.3 })).toBe(true); // pivot alone does nothing
    expect(isNeutralGrade({ ...dGrade(), exposure: 0.5 })).toBe(false);
    expect(isNeutralGrade({ ...dGrade(), lift: [0, 0, 0.1, 0] })).toBe(false);
    expect(isNeutralGrade({ ...dGrade(), lutId: 'builtin:teal-orange' })).toBe(false);
    expect(isNeutralGrade({ ...dGrade(), curves: { y: [[0, 0], [0.5, 0.6], [1, 1]], r: [[0, 0], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] } })).toBe(false);
    // a window alone limits nothing
    expect(isNeutralGrade({ ...dGrade(), window: { enabled: true, shape: 'circle', cx: 0.5, cy: 0.5, w: 0.5, h: 0.5, angle: 0, soft: 0.3, invert: false } })).toBe(true);
  });

  it('keeps the single-grade chain for clips without nodes (backwards compatible)', () => {
    const c = base();
    expect(nodeCount(c)).toBe(1);
    expect(gradeChain(c)).toEqual([c.color]);
    expect(gradeChain(c)[0]).toBe(c.color);
    expect(gradeChain({ ...c, color: { ...c.color, bypass: true } })).toEqual([]);
  });

  it('adds, edits, disables and deletes serial nodes', () => {
    let c = base();
    c = apply(c, addGradeNode(c));
    c = apply(c, addGradeNode(c));
    expect(nodeCount(c)).toBe(3);
    expect(c.nodes!.map((n) => n.label)).toEqual(['Node 2', 'Node 3']);
    // neutral extra nodes are skipped by the renderer
    expect(gradeChain(c)).toEqual([c.color]);
    c = apply(c, patchNodeGrade(c, 2, { saturation: 0.5 }));
    c = apply(c, patchNodeGrade(c, 0, { exposure: 1 }));
    expect(nodeGrade(c, 0).exposure).toBe(1);
    expect(nodeGrade(c, 1).saturation).toBe(1);
    expect(nodeGrade(c, 2).saturation).toBe(0.5);
    expect(gradeChain(c).map((g) => [g.exposure, g.saturation])).toEqual([[1, 1], [0, 0.5]]);
    // disable node 3, then node 1
    c = apply(c, setGradeNodeEnabled(c, 2, false));
    expect(nodeEnabled(c, 2)).toBe(false);
    expect(gradeChain(c)).toEqual([c.color]);
    c = apply(c, setGradeNodeEnabled(c, 2, true));
    c = apply(c, setGradeNodeEnabled(c, 0, false));
    expect(nodeEnabled(c, 0)).toBe(false);
    expect(gradeChain(c).map((g) => g.saturation)).toEqual([0.5]);
    c = apply(c, setGradeNodeEnabled(c, 0, true));
    // whole-clip bypass
    expect(gradeChain({ ...c, gradeBypass: true })).toEqual([]);
    expect(clipHasGrade(c)).toBe(true);
    // node 1 can't be deleted; deleting the last extra node clears the list
    expect(removeGradeNode(c, 0)).toEqual({});
    c = apply(c, removeGradeNode(c, 1));
    expect(nodeCount(c)).toBe(2);
    expect(nodeGrade(c, 1).saturation).toBe(0.5);
    c = apply(c, removeGradeNode(c, 1));
    expect(c.nodes).toBeUndefined();
    // out-of-range node indexes fall back to node 1
    expect(nodeGrade(c, 5)).toBe(c.color);
    expect(patchNodeGrade(c, 5, { hue: 10 }).color!.hue).toBe(10);
  });

  it('drops a neutral node 1 when later nodes do the work', () => {
    let c = base();
    c = apply(c, addGradeNode(c));
    c = apply(c, patchNodeGrade(c, 1, { contrast: 1.3 }));
    expect(gradeChain(c).map((g) => g.contrast)).toEqual([1.3]);
    expect(clipHasGrade(c)).toBe(true);
    expect(clipHasGrade(base())).toBe(false);
  });

  it('clones nodes with fresh ids for paste / stills', () => {
    let c = base();
    c = apply(c, addGradeNode(c));
    const copy = cloneGradeNodes(c.nodes)!;
    expect(copy[0].id).not.toBe(c.nodes![0].id);
    expect(copy[0].grade).toEqual(c.nodes![0].grade);
    expect(cloneGradeNodes(undefined)).toBeUndefined();
    expect(cloneGradeNodes([])).toBeUndefined();
  });
});

import {
  activeTimeline, addTimeline, deleteTimelineIn, duplicateTimelineIn, listTimelines, mediaInUse,
  removeMediaEverywhere, renameTimelineIn, sanitizeTimelines, switchToTimeline, timelineView,
} from '../src/model';

describe('multiple timelines', () => {
  const withEdit = () => {
    const p = newProject();
    const v = p.tracks[1].id, a = p.tracks[2].id;
    const c1 = baseClip({ trackId: v, kind: 'media', mediaId: 'm1', name: 'A', start: 0, duration: 3, linkId: 'L1' });
    const c2 = baseClip({ trackId: a, kind: 'media', mediaId: 'm1', name: 'A', start: 0, duration: 3, linkId: 'L1' });
    return { ...p, clips: [c1, c2], markers: [{ id: 'mk', time: 1, color: '#fff', note: '' }] };
  };

  it('old projects read as one timeline named "Timeline 1"', () => {
    const p = newProject();
    expect(activeTimeline(p).name).toBe('Timeline 1');
    expect(listTimelines(p).map((t) => t.name)).toEqual(['Timeline 1']);
    expect(switchToTimeline(p, 'nope')).toBe(p);
    expect(deleteTimelineIn(p, activeTimeline(p).id)).toBe(p); // never the last one
  });

  it('new timeline is empty with the default tracks and becomes active; switching swaps back', () => {
    const p = withEdit();
    const q = addTimeline(p, undefined, { playhead: 2.5, inPoint: 1, outPoint: null }, 1000);
    expect(activeTimeline(q).name).toBe('Timeline 2');
    expect(q.clips).toEqual([]);
    expect(q.markers).toEqual([]);
    expect(q.tracks.map((t) => t.name)).toEqual(['V2', 'V1', 'A1', 'A2']);
    expect(q.timelines!.length).toBe(1);
    expect(listTimelines(q).map((t) => [t.name, t.active])).toEqual([['Timeline 1', false], ['Timeline 2', true]]);
    const firstId = listTimelines(q)[0].id;
    expect(timelineView(q, firstId)).toEqual({ playhead: 2.5, inPoint: 1, outPoint: null });
    const r = switchToTimeline(q, firstId);
    expect(r.clips).toBe(p.clips);
    expect(r.tracks).toBe(p.tracks);
    expect(r.markers).toBe(p.markers);
    expect(activeTimeline(r).name).toBe('Timeline 1');
    // order is stable across switches
    expect(listTimelines(r).map((t) => t.name)).toEqual(['Timeline 1', 'Timeline 2']);
    expect(describeChange(q, r)).toBe('Switch to Timeline 1');
    expect(describeChange(p, q)).toBe('New timeline: Timeline 2');
  });

  it('duplicate copies the edit with fresh ids and remapped tracks/links', () => {
    const p = withEdit();
    const q = duplicateTimelineIn(p, undefined, undefined, 5);
    expect(activeTimeline(q).name).toBe('Timeline 1 Copy');
    expect(q.clips.length).toBe(2);
    const trackIds = new Set(q.tracks.map((t) => t.id));
    for (const c of q.clips) {
      expect(trackIds.has(c.trackId)).toBe(true);
      expect(p.clips.some((o) => o.id === c.id)).toBe(false);
    }
    expect(q.clips[0].linkId).toBe(q.clips[1].linkId);
    expect(q.clips[0].linkId).not.toBe('L1');
    expect(q.markers[0].id).not.toBe('mk');
    expect(describeChange(p, q)).toBe('Duplicate timeline: Timeline 1 Copy');
    // the original is untouched in the list
    expect(q.timelines![0].clips).toBe(p.clips);
  });

  it('renames active and inactive timelines', () => {
    const q = addTimeline(withEdit(), 'Rough cut', undefined, 10);
    const first = listTimelines(q)[0].id;
    const r = renameTimelineIn(q, first, '  Assembly ');
    expect(listTimelines(r).map((t) => t.name)).toEqual(['Assembly', 'Rough cut']);
    const s = renameTimelineIn(r, activeTimeline(r).id, 'Final');
    expect(activeTimeline(s).name).toBe('Final');
    expect(renameTimelineIn(s, first, '   ')).toBe(s);
    expect(describeChange(r, s)).toBe('Rename timeline to Final');
  });

  it('deleting the active timeline switches to its neighbour', () => {
    const p = withEdit();
    const q = addTimeline(addTimeline(p, undefined, undefined, 10), undefined, undefined, 20); // T1, T2, T3 (active)
    expect(listTimelines(q).map((t) => t.name)).toEqual(['Timeline 1', 'Timeline 2', 'Timeline 3']);
    const r = deleteTimelineIn(q, activeTimeline(q).id);
    expect(listTimelines(r).map((t) => t.name)).toEqual(['Timeline 1', 'Timeline 2']);
    expect(activeTimeline(r).name).toBe('Timeline 2');
    expect(describeChange(q, r)).toBe('Delete timeline: Timeline 3');
    const t1 = listTimelines(r)[0].id;
    const s = deleteTimelineIn(r, t1); // inactive
    expect(listTimelines(s).map((t) => t.name)).toEqual(['Timeline 2']);
    expect(deleteTimelineIn(s, activeTimeline(s).id)).toBe(s);
  });

  it('media used on an inactive timeline counts as used and is removed everywhere', () => {
    const p = withEdit();
    const q = addTimeline(p, undefined, undefined, 10);
    expect(q.clips.length).toBe(0);
    expect(mediaInUse(q).has('m1')).toBe(true);
    const r = removeMediaEverywhere(q, ['m1']);
    expect(mediaInUse(r).has('m1')).toBe(false);
    expect(r.timelines![0].clips.length).toBe(0);
    expect(removeMediaEverywhere(p, ['m1']).timelines).toBeUndefined();
  });

  it('sanitizes timelines read from a file', () => {
    expect(sanitizeTimelines(undefined)).toBeUndefined();
    const t = sanitizeTimelines([{ id: 'a', name: 'X', tracks: [], clips: [] }, { bad: true }])!;
    expect(t.length).toBe(1);
    expect(t[0].markers).toEqual([]);
  });
});

import { hasGradeKeys, keyframeTimes, propKeyTimes, setPropAt, shiftKeyframes, withoutGradeKeys } from '../src/model';

describe('color grade keyframes', () => {
  const graded = () => {
    let c = clip(10, 4);
    c = setKeyframe(c, 'c.exposure', 0, 0);
    c = setKeyframe(c, 'c.exposure', 2, 2);
    c = setKeyframe(c, 'c.gain', 2, 0.5);
    return c;
  };

  it('resolves an animated exposure between two keys (and the gain master)', () => {
    const c = graded();
    expect(resolveClip(c, 10).color.exposure).toBeCloseTo(0);
    expect(resolveClip(c, 11).color.exposure).toBeCloseTo(1);
    expect(resolveClip(c, 13).color.exposure).toBeCloseTo(2);
    const r = resolveClip(c, 11);
    expect(r.color.gain).toEqual([0, 0, 0, 0.5]);
    expect(c.color.exposure).toBe(0); // static grade untouched
    expect(gradeChain(r)[0].exposure).toBeCloseTo(1); // what the renderer gets
    expect(hasGradeKeys(c)).toBe(true);
    expect(keyframeTimes(c)).toEqual([10, 12]);
    expect(propKeyTimes(c, ['c.gain'])).toEqual([12]);
  });

  it('preview/export evaluation sees the animated grade', () => {
    const p = newProject();
    const tr = p.tracks.find((t) => t.kind === 'video')!;
    const c = { ...graded(), trackId: tr.id };
    const items = evaluateVisual({ ...p, clips: [c] }, 11);
    expect(items[0].clip.color.exposure).toBeCloseTo(1);
  });

  it('splitting a clip keeps the color animation continuous', () => {
    const c = graded();
    const [l, r] = splitClip(c, 11)!;
    for (const t of [10.5, 11, 11.5, 12, 13]) {
      const src = t < 11 ? l : r;
      expect(resolveClip(src, t).color.exposure).toBeCloseTo(resolveClip(c, t).color.exposure);
    }
    expect(r.keyframes!['c.exposure']![0]).toMatchObject({ t: 0, v: 1 });
    // trimming the head (shiftKeyframes) keeps values too
    const trimmed = { ...c, start: 11.5, duration: 2.5, keyframes: shiftKeyframes(c, 1.5) };
    expect(resolveClip(trimmed, 11.5).color.exposure).toBeCloseTo(1.5);
  });

  it('setPropAt edits the key when animated, else the static grade; keys can be cleared', () => {
    const c = graded();
    expect(setPropAt(c, 'c.exposure', 12, 3, 25).keyframes!['c.exposure']![1].v).toBe(3);
    const s = setPropAt(c, 'c.contrast', 12, 1.4, 25);
    expect(s.color.contrast).toBe(1.4);
    expect(s.keyframes!['c.contrast']).toBeUndefined();
    expect(setPropAt(c, 'c.lift', 12, -0.2, 25).color.lift[3]).toBe(-0.2);
    const k = withoutGradeKeys({ ...c.keyframes, x: [{ t: 0, v: 5, ease: 'linear' }] });
    expect(Object.keys(k!)).toEqual(['x']);
    expect(withoutGradeKeys(c.keyframes)).toBeUndefined();
  });
});

import { canDeleteOptimized, canGenerateOptimized, carryMediaState, choosePlayablePath } from '../src/model';
import type { MediaItem } from '../src/types';
describe('optimized media / proxies', () => {
  const vid = (p: Partial<MediaItem> = {}): MediaItem => ({
    id: 'm1', path: '/a.mp4', name: 'a.mp4', kind: 'video', duration: 10, width: 3840, height: 2160, fps: 25, hasAudio: true,
    videoCodec: 'hevc', audioCodec: 'aac', size: 1, needsProxy: false, status: 'ready', ...p,
  });
  it('chooses the file the preview plays', () => {
    expect(choosePlayablePath(vid(), true)).toBe('/a.mp4');
    expect(choosePlayablePath(vid(), false)).toBe('/a.mp4');
    const opt = vid({ proxyPath: '/c/optimized-1.mp4', proxyOptional: true });
    expect(choosePlayablePath(opt, true)).toBe('/c/optimized-1.mp4');
    expect(choosePlayablePath(opt, false)).toBe('/a.mp4');
    // a codec the preview can't decode keeps its proxy even with proxies off
    const req = vid({ needsProxy: true, videoCodec: 'prores', proxyPath: '/c/proxy-1.mp4' });
    expect(choosePlayablePath(req, true)).toBe('/c/proxy-1.mp4');
    expect(choosePlayablePath(req, false)).toBe('/c/proxy-1.mp4');
  });
  it('knows when optimized media can be generated or deleted', () => {
    expect(canGenerateOptimized(vid())).toBe(true);
    expect(canGenerateOptimized(vid({ kind: 'audio' }))).toBe(false);
    expect(canGenerateOptimized(vid({ kind: 'image' }))).toBe(false);
    expect(canGenerateOptimized(vid({ status: 'missing' }))).toBe(false);
    expect(canGenerateOptimized(vid({ status: 'proxy' }))).toBe(false);
    expect(canGenerateOptimized(vid({ proxyPath: '/p.mp4' }))).toBe(false);
    expect(canDeleteOptimized(vid())).toBe(false);
    expect(canDeleteOptimized(vid({ proxyPath: '/p.mp4', proxyOptional: true }))).toBe(true);
    expect(canDeleteOptimized(vid({ proxyPath: '/p.mp4' }))).toBe(false); // required proxy
    expect(canDeleteOptimized(vid({ proxyPath: '/p.mp4', proxyOptional: true, needsProxy: true }))).toBe(false);
    expect(canDeleteOptimized(vid({ proxyPath: '/p.mp4', proxyOptional: true, status: 'proxy' }))).toBe(false);
  });
  it('keeps the current proxy state when an older snapshot comes back', () => {
    const old = [vid({ proxyPath: '/c/optimized-1.mp4', proxyOptional: true }), vid({ id: 'm2' })];
    const now = [vid(), vid({ id: 'm2', status: 'proxy', progress: 0.5 }), vid({ id: 'm3' })];
    const r = carryMediaState(old, now);
    expect(r.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']); // media imported later is kept too
    expect(r[0].proxyPath).toBeUndefined();
    expect(r[0].proxyOptional).toBeUndefined();
    expect(r[1].status).toBe('proxy');
    expect(r[1].progress).toBe(0.5);
    const same = [vid()];
    expect(carryMediaState(same, [vid()])).toBe(same);
  });
});

import { maxDrawScale, relinkedId, rippleRemove } from '../src/model';
describe('linked clips across edits', () => {
  const lk = (trackId: string, start: number, duration: number, linkId?: string, extra = {}) =>
    baseClip({ trackId, kind: 'media', name: trackId, start, duration, linkId, ...extra });

  it('overwrite into the middle of a linked A/V pair keeps left and right pieces linked separately', () => {
    const v = lk('V1', 0, 10, 'L'), a = lk('A1', 0, 10, 'L');
    const relink = new Map<string, string>();
    let clips = clearRange([v, a], 'V1', 4, 6, new Set(), relink);
    clips = clearRange(clips, 'A1', 4, 6, new Set(), relink);
    const left = clips.filter((c) => c.start === 0), right = clips.filter((c) => c.start === 6);
    expect(left.length).toBe(2);
    expect(right.length).toBe(2);
    expect(left[0].linkId).toBe('L');
    expect(left[1].linkId).toBe('L');
    expect(right[0].linkId).toBeTruthy();
    expect(right[0].linkId).not.toBe('L');
    expect(right[1].linkId).toBe(right[0].linkId);
  });

  it('relinkedId gives one new id per original group', () => {
    const m = new Map<string, string>();
    const x = relinkedId('A', m), y = relinkedId('A', m), z = relinkedId('B', m);
    expect(x).toBe(y);
    expect(z).not.toBe(x);
    expect(relinkedId(undefined, m)).toBeUndefined();
  });

  it('ripple delete / close gap moves linked partners on other tracks by the same amount', () => {
    const later = lk('V1', 5, 3, 'L2'), partner = lk('A1', 5, 3, 'L2'), other = lk('A1', 0, 2);
    const out = rippleRemove([later, partner, other], [{ trackId: 'V1', from: 5, amount: 5 }]);
    expect(out.map((c) => c.start)).toEqual([0, 0, 0]);
    // cuts on the same track add up; a partner already shifted is not shifted twice
    const v2 = lk('V1', 10, 2, 'L3'), a2 = lk('A1', 10, 2, 'L3');
    const out2 = rippleRemove([v2, a2], [{ trackId: 'V1', from: 4, amount: 2 }, { trackId: 'V1', from: 8, amount: 1 }, { trackId: 'A1', from: 4, amount: 3 }]);
    expect(out2.map((c) => c.start)).toEqual([7, 7]);
    // locked tracks never move
    const out3 = rippleRemove([later, partner], [{ trackId: 'V1', from: 5, amount: 5 }], new Set(['A1']));
    expect(out3.map((c) => c.start)).toEqual([0, 5]);
  });

  it('decode scale covers scale keyframes and zoom transitions', () => {
    const c = lk('V1', 0, 4, undefined, { keyframes: { scale: [{ t: 0, v: 1, ease: 'linear' }, { t: 2, v: 2.5, ease: 'linear' }] } });
    expect(maxDrawScale(c, [c])).toBeCloseTo(2.5);
    const next = lk('V1', 4, 4, undefined, { transitionIn: { type: 'zoom', duration: 1 } });
    expect(maxDrawScale(c, [c, next])).toBeCloseTo(3.5);
    expect(maxDrawScale(next, [c, next])).toBeCloseTo(1.4);
  });
});

describe('media pool across undo / redo', () => {
  const item = (id: string, p: Partial<MediaItem> = {}): MediaItem => ({
    id, path: `/${id}.mp4`, name: id, kind: 'video', duration: 10, width: 1920, height: 1080, fps: 25, hasAudio: true,
    videoCodec: 'h264', audioCodec: 'aac', size: 1, needsProxy: false, status: 'ready', ...p,
  });

  it('undo keeps media imported later and takes the current version of each item', () => {
    const snapshot = [item('m1', { status: 'loading', duration: 0 })]; // placeholder at snapshot time
    const now = [item('m1', { thumbs: ['t'] }), item('m2')];
    const r = carryMediaState(snapshot, now);
    expect(r.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(r[0].status).toBe('ready');
    expect(r[0].duration).toBe(10);
    expect(r[0].thumbs).toEqual(['t']);
  });

  it('removed media stays removed on redo but comes back on undo', () => {
    const p0 = { ...newProject(), media: [item('m1'), item('m2')] };
    const p1 = removeMediaEverywhere(p0, ['m2']);
    expect(p1.removedMedia).toEqual(['m2']);
    // undo of the removal: the snapshot has m2 again
    expect(carryMediaState(p0.media, p1.media, p0.removedMedia).map((m) => m.id)).toEqual(['m1', 'm2']);
    // redo of the removal: m2 (present now) is not appended back
    expect(carryMediaState(p1.media, p0.media, p1.removedMedia).map((m) => m.id)).toEqual(['m1']);
  });
});

import { fitToFill, matchFrameClip, matchFrameRange, nudgeClips, replaceEdit, trimToPlayhead } from '../src/model';
import type { Track as TTrack } from '../src/types';
import { groupShortcuts } from '../src/shortcutGroups';
describe('keyboard edits', () => {
  const FPS = 25, F = 1 / FPS;
  const lk = (trackId: string, start: number, duration: number, linkId?: string, extra = {}) =>
    baseClip({ trackId, kind: 'media', name: trackId, mediaId: 'm', start, duration, linkId, ...extra });
  const tr = (id: string, kind: 'video' | 'audio', extra: Partial<TTrack> = {}): TTrack =>
    ({ id, kind, name: id, muted: false, locked: false, solo: false, volume: 1, pan: 0, ...extra });
  const tracks = [tr('V2', 'video'), tr('V1', 'video'), tr('A1', 'audio'), tr('A2', 'audio')];
  const byId = (clips: TClip[], id: string) => clips.find((c) => c.id === id)!;

  it('nudge moves clips and linked partners by frames, overwrites what they land on and clamps at 0', () => {
    const v = lk('V1', 1, 2, 'L', { keyframes: { opacity: [{ t: 0.5, v: 0, ease: 'linear' }] } }), a = lk('A1', 1, 2, 'L');
    const next = lk('V1', 3, 2);
    const out = nudgeClips([v, a, next], [v.id, a.id], 5, FPS);
    expect(byId(out, v.id).start).toBeCloseTo(1 + 5 * F);
    expect(byId(out, a.id).start).toBeCloseTo(1 + 5 * F);
    expect(byId(out, v.id).keyframes).toEqual(v.keyframes); // clip-relative: unchanged
    // the next clip lost its first 5 frames (overwritten), not overlapped
    const n = byId(out, next.id);
    expect(n.start).toBeCloseTo(3 + 5 * F);
    expect(n.in).toBeCloseTo(5 * F);
    expect(nudgeClips(out, [v.id], -1000, FPS).find((c) => c.id === v.id)!.start).toBe(0);
    const zero = lk('V1', 0, 1);
    expect(nudgeClips([zero], [zero.id], -1, FPS)).toEqual([zero]);
    // locked tracks never move
    const locked = nudgeClips([v, a], [v.id, a.id], 1, FPS, new Set(['A1']));
    expect(byId(locked, a.id).start).toBe(1);
    expect(byId(locked, v.id).start).toBeCloseTo(1 + F);
  });

  it('trim start / end to playhead trims linked partners and keeps keyframes in place', () => {
    const v = lk('V1', 2, 4, 'L', { in: 1, keyframes: { opacity: [{ t: 0, v: 0, ease: 'linear' }, { t: 2, v: 1, ease: 'linear' }] } });
    const a = lk('A1', 2, 4, 'L', { in: 1 });
    const r = trimToPlayhead([v, a], [v.id, a.id], 3, 'start', false, FPS)!;
    const nv = byId(r.clips, v.id), na = byId(r.clips, a.id);
    expect(nv.start).toBe(3); expect(nv.duration).toBe(3); expect(nv.in).toBe(2);
    expect(na.start).toBe(3); expect(na.in).toBe(2);
    // the keyframe at timeline 4 (t=2 before) is still at timeline 4 (t=1 now), value at the new start continuous
    expect(nv.keyframes!.opacity!.find((k) => Math.abs(k.t - 1) < 1e-9)!.v).toBe(1);
    expect(nv.keyframes!.opacity![0]).toMatchObject({ t: 0, v: 0.5 });
    const e = trimToPlayhead([v, a], [v.id, a.id], 5, 'end', false, FPS)!;
    expect(byId(e.clips, v.id).duration).toBe(3);
    expect(byId(e.clips, a.id).duration).toBe(3);
    // playhead not inside (or within a frame of an edge): nothing to do
    expect(trimToPlayhead([v], [v.id], 7, 'start', false, FPS)).toBeNull();
    expect(trimToPlayhead([v], [v.id], 2 + F / 2, 'end', false, FPS)).toBeNull();
    expect(trimToPlayhead([v], [], 3, 'start', false, FPS)).toBeNull();
    expect(trimToPlayhead([v], [v.id], 3, 'start', false, FPS, new Set(['V1']))).toBeNull();
  });

  it('ripple trim to playhead closes the gap on the track and on linked partners', () => {
    const v = lk('V1', 2, 4, 'L'), a = lk('A1', 2, 4, 'L');
    const v2 = lk('V1', 6, 2, 'M'), a2 = lk('A1', 6, 2, 'M');
    const other = lk('V2', 7, 1); // another track, not linked: stays
    const r = trimToPlayhead([v, a, v2, a2, other], [v.id, a.id], 3, 'start', true, FPS)!;
    expect(byId(r.clips, v.id)).toMatchObject({ start: 2, duration: 3, in: 1 });
    expect(byId(r.clips, a.id)).toMatchObject({ start: 2, duration: 3, in: 1 });
    expect(byId(r.clips, v2.id).start).toBe(5);
    expect(byId(r.clips, a2.id).start).toBe(5);
    expect(byId(r.clips, other.id).start).toBe(7);
    const e = trimToPlayhead([v, a, v2, a2, other], [v.id, a.id], 4.5, 'end', true, FPS)!;
    expect(byId(e.clips, v.id)).toMatchObject({ start: 2, duration: 2.5 });
    expect(byId(e.clips, v2.id).start).toBe(4.5);
    expect(byId(e.clips, a2.id).start).toBe(4.5);
    // only the video selected (unlinked edit): its later linked clip drags its audio partner along
    const solo = trimToPlayhead([v, a, v2, a2], [v.id], 4, 'end', true, FPS)!;
    expect(byId(solo.clips, a.id).duration).toBe(4);
    expect(byId(solo.clips, v2.id).start).toBe(4);
    expect(byId(solo.clips, a2.id).start).toBe(4);
  });

  it('match frame picks the selected clip, else the topmost visible one, and maps the source frame', () => {
    const low = lk('V1', 0, 10, undefined, { in: 3 }), top = lk('V2', 2, 4, undefined, { in: 10, speed: 2 }), aud = lk('A1', 0, 10);
    expect(matchFrameClip(tracks, [low, top, aud], [], 3)!.id).toBe(top.id);
    expect(matchFrameClip(tracks, [low, top, aud], [low.id], 3)!.id).toBe(low.id);
    expect(matchFrameClip(tracks, [low, top, aud], [], 8)!.id).toBe(low.id);
    expect(matchFrameClip(tracks, [{ ...top, enabled: false }, low], [], 3)!.id).toBe(low.id);
    expect(matchFrameClip(tracks, [aud], [], 3)!.id).toBe(aud.id);
    expect(matchFrameClip(tracks, [low], [], 11)).toBeNull();
    expect(matchFrameRange(top, 3, 100)).toEqual({ time: 12, in: 10, out: 18 });
    expect(matchFrameRange(top, 3, 15).out).toBe(15);
  });

  it('replace aligns the source playhead with the timeline playhead and keeps position, length and grade', () => {
    const v = lk('V1', 10, 4, 'L', { mediaId: 'old', in: 50, speed: 2, transform: { ...baseClip({ trackId: 'x', kind: 'media', name: '', start: 0, duration: 1 }).transform, scale: 1.5 } });
    const a = lk('A1', 9, 5, 'L', { mediaId: 'old' });
    const src = { id: 'new', name: 'New', kind: 'video' as const, duration: 20, hasAudio: true };
    const r = replaceEdit(tracks, [v, a], v.id, src, 5, 12);
    if ('error' in r) throw new Error(r.error);
    const nv = byId(r.clips, v.id), na = byId(r.clips, a.id);
    // source frame 5 at timeline 12: the clip (starting at 10) starts at source 3
    expect(nv).toMatchObject({ start: 10, duration: 4, in: 3, speed: 1, mediaId: 'new', name: 'New', linkId: 'L' });
    expect(nv.transform.scale).toBe(1.5);
    expect(na).toMatchObject({ start: 9, duration: 5, in: 2, mediaId: 'new', linkId: 'L' });
    // not enough media before / after
    expect(replaceEdit(tracks, [v, a], v.id, src, 1, 12)).toEqual({ error: expect.stringMatching(/before/) });
    expect(replaceEdit(tracks, [v, a], v.id, src, 19, 12)).toEqual({ error: expect.stringMatching(/after/) });
    // playhead outside the clip: the source playhead lands on the clip start
    const r2 = replaceEdit(tracks, [v, a], v.id, src, 5, 0);
    expect('error' in r2 ? null : byId(r2.clips, v.id).in).toBe(5);
    // locked target / wrong track kind
    expect('error' in replaceEdit([tr('V1', 'video', { locked: true }), ...tracks.slice(2)], [v, a], v.id, src, 5, 12)).toBe(true);
    expect('error' in replaceEdit(tracks, [v, a], a.id, src, 5, 12)).toBe(true);
  });

  it('replace adds a linked audio clip when the target has none, and unlinks when the source has no audio', () => {
    const v = lk('V1', 10, 4, undefined, { mediaId: 'old' });
    const under = lk('A1', 8, 10, undefined, { mediaId: 'music' });
    const src = { id: 'new', name: 'New', kind: 'video' as const, duration: 20, hasAudio: true };
    const r = replaceEdit(tracks, [v, under], v.id, src, 5, 12);
    if ('error' in r) throw new Error(r.error);
    expect(r.ids.length).toBe(2);
    const added = byId(r.clips, r.ids[1]);
    const nv = byId(r.clips, v.id);
    expect(added).toMatchObject({ trackId: 'A1', start: 10, duration: 4, in: 3, mediaId: 'new' });
    expect(nv.linkId).toBeTruthy();
    expect(added.linkId).toBe(nv.linkId);
    // what was on A1 there got overwritten (split around the new audio)
    expect(r.clips.filter((c) => c.mediaId === 'music').map((c) => [c.start, clipEnd(c)])).toEqual([[8, 10], [14, 18]]);
    const lv = lk('V1', 10, 4, 'L'), la = lk('A1', 10, 4, 'L');
    const r2 = replaceEdit(tracks, [lv, la], lv.id, { ...src, hasAudio: false }, 5, 12);
    if ('error' in r2) throw new Error(r2.error);
    expect(byId(r2.clips, lv.id).linkId).toBeUndefined();
    expect(byId(r2.clips, la.id)).toEqual(la);
    // stills have no media limit
    const r3 = replaceEdit(tracks, [lv], lv.id, { ...src, kind: 'image', duration: 0, hasAudio: false }, 0, 12);
    expect('error' in r3 ? r3.error : byId(r3.clips, lv.id).in).toBe(0);
  });

  it('fit to fill: speed = source duration / timeline duration', () => {
    expect(fitToFill(2, 6, 10, 12, FPS)).toEqual({ speed: 2, duration: 2 });
    const f = fitToFill(0, 1, 0, 4, FPS)!;
    expect(f.speed).toBeCloseTo(0.25);
    expect(f.duration * f.speed).toBeCloseTo(1);
    expect(fitToFill(0, 1, 5, 5, FPS)).toBeNull();
    expect(fitToFill(3, 3, 0, 1, FPS)).toBeNull();
  });

  it('the new keys show up in sensible shortcut groups', () => {
    const g = groupShortcuts([
      [', / .', 'Nudge selected clips one frame left / right (Shift: five frames)'],
      ['[ / ]', 'Trim start / end of selected clips to the playhead (Alt: ripple trim)'],
      ['F11', 'Replace edit: replace the selected / playhead clip with the Source clip (source and timeline playheads line up)'],
      ['Shift+F11', 'Fit to fill: Source In–Out fills the timeline In–Out (changes speed)'],
      ['F', 'Match frame: open the clip under the playhead in the Source viewer on the same frame'],
    ]);
    expect(g.map((x) => [x.title, x.items.length])).toEqual([['Editing', 2], ['Source Viewer', 3]]);
  });
});

import { applySpeedRamp, headShift, speedAt, srcDurationOf, srcOffsetAt, timeForSrcOffset, SPEED_RAMP_PRESETS } from '../src/model';

describe('speed ramps', () => {
  const ramp = (extra = {}) => clip(10, 4, { in: 2, speedKeys: [{ t: 0, v: 1 }, { t: 2, v: 3 }], ...extra });

  it('speedAt interpolates linearly and holds outside the keys', () => {
    const c = ramp();
    expect(speedAt(c, -1)).toBe(1);
    expect(speedAt(c, 1)).toBeCloseTo(2);
    expect(speedAt(c, 3)).toBe(3);
    expect(speedAt(clip(0, 2, { speed: 1.5 }), 1)).toBe(1.5);
  });

  it('srcOffsetAt is the exact integral of speed', () => {
    const c = ramp();
    expect(srcOffsetAt(c, 1)).toBeCloseTo(1.5); // trapezoid 1..2
    expect(srcOffsetAt(c, 2)).toBeCloseTo(4); // 1..3 over 2s
    expect(srcOffsetAt(c, 4)).toBeCloseTo(10); // + 3 * 2
    expect(srcOffsetAt(c, -1)).toBeCloseTo(-1); // held speed 1 before the start
    expect(srcDurationOf(c)).toBeCloseTo(10);
    // numeric check against a fine Riemann sum
    let sum = 0; const n = 4000;
    for (let i = 0; i < n; i++) sum += speedAt(c, ((i + 0.5) / n) * 3.3) * (3.3 / n);
    expect(srcOffsetAt(c, 3.3)).toBeCloseTo(sum, 6);
    expect(sourceTime(c, 12)).toBeCloseTo(6);
    // constant-speed clips are unchanged
    expect(sourceTime(clip(10, 5, { in: 2, speed: 0.5 }), 12)).toBe(3);
  });

  it('sourceTime is monotonic and timeForSrcOffset inverts it', () => {
    const c = ramp({ speedKeys: [{ t: 0, v: 1 }, { t: 1, v: 0.1 }, { t: 2, v: 8 }, { t: 3, v: 0.25 }] });
    let prev = -Infinity;
    for (let t = 9; t <= 15; t += 0.01) { const s = sourceTime(c, t); expect(s).toBeGreaterThan(prev); prev = s; }
    for (const lt of [-0.5, 0.3, 1.5, 2.7, 3.9]) expect(timeForSrcOffset(c, srcOffsetAt(c, lt))).toBeCloseTo(lt, 6);
    expect(timeForSrcOffset(c, Infinity)).toBe(Infinity);
  });

  it('splitting keeps the ramp continuous', () => {
    const c = ramp();
    const [l, r] = splitClip(c, 11)!;
    expect(l.speedKeys).toEqual(c.speedKeys);
    expect(r.in).toBeCloseTo(sourceTime(c, 11));
    expect(r.speedKeys![0]).toEqual({ t: 0, v: 2 });
    for (const t of [11, 11.5, 12.5, 13.9]) expect(sourceTime(r, t)).toBeCloseTo(sourceTime(c, t));
    expect(srcDurationOf(l) + srcDurationOf(r)).toBeCloseTo(srcDurationOf(c));
    // clearRange right pieces too
    const out = clearRange([c], 't1', 10.5, 11.5, new Set());
    const right = out.find((x) => x.start === 11.5)!;
    expect(sourceTime(right, 13)).toBeCloseTo(sourceTime(c, 13));
    // headShift without a ramp adds no speedKeys
    expect('speedKeys' in headShift(clip(0, 2), 1)).toBe(false);
  });

  it('roll limits respect the source end of a ramped clip', () => {
    const a = ramp({ id: 'A', start: 0, in: 0 }), b = clip(4, 4, { id: 'B', in: 0 });
    // A uses 10s of source; with 12s available it can grow until ∫ = 12 → 4 + 2/3s
    const r = rollEdit([a, b], [{ left: 'A', right: 'B' }], 5, 30, () => 12);
    expect(r.delta).toBeCloseTo(2 / 3, 4);
    expect(srcDurationOf(r.clips.find((x) => x.id === 'A')!)).toBeCloseTo(12, 4);
  });

  it('applying a preset keeps the source range and solves the duration', () => {
    const c = clip(0, 4, { in: 1, speed: 1 });
    for (const p of SPEED_RAMP_PRESETS.filter((x) => x.points.length)) {
      const r = applySpeedRamp(c, p.points, 30);
      expect(srcDurationOf(r)).toBeCloseTo(4, 1); // within a frame of snapping
      expect(r.in).toBe(1);
      expect(r.speedKeys![r.speedKeys!.length - 1].t).toBeCloseTo(r.duration);
    }
    const up = applySpeedRamp(c, [[0, 1], [1, 3]], 30); // mean speed 2 → half as long
    expect(up.duration).toBeCloseTo(2);
    const off = applySpeedRamp(up, [], 30);
    expect(off.speedKeys).toBeUndefined();
    expect(off.duration).toBeCloseTo(4);
  });
});
