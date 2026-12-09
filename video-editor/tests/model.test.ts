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
