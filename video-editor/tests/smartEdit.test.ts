import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import {
  baseClip, clipEnd, closeAllGaps, mergeRanges, removeTimeRanges, rippleRoom, sceneCutTimes, silenceRanges, splitClipsAt,
} from '../src/model';
import type { Clip } from '../src/types';

const require = createRequire(import.meta.url);
const { parseSceneTimes, parseSilences, statsTime } = require('../electron/media.cjs');

const clip = (trackId: string, start: number, duration: number, extra: Partial<Clip> = {}) =>
  baseClip({ trackId, kind: 'media', name: 'c', start, duration, ...extra });
const byStart = (cs: Clip[], track: string) => cs.filter((c) => c.trackId === track).sort((a, b) => a.start - b.start);
const span = (c: Clip) => [+c.start.toFixed(4), +clipEnd(c).toFixed(4)];

describe('ffmpeg analysis parsing (electron/media.cjs)', () => {
  it('reads shot changes from showinfo lines', () => {
    const log = [
      '[Parsed_showinfo_2 @ 0x1] config in time_base: 1/15360, frame_rate: 30/1',
      '[Parsed_showinfo_2 @ 0x1] n:   0 pts:  15360 pts_time:1       duration:    512 fmt:yuv420p',
      'frame=   90 fps=0.0 q=-0.0 size=N/A time=00:00:03.00 bitrate=N/A speed= 120x\r',
      '[Parsed_showinfo_2 @ 0x1] n:   1 pts:  46080 pts_time:3.5     duration:    512',
      '[Parsed_showinfo_2 @ 0x1] n:   2 pts:  46080 pts_time:3.5     duration:    512',
    ].join('\n');
    expect(parseSceneTimes(log)).toEqual([1, 3.5]);
    expect(statsTime('frame= 1 time=00:01:02.50 bitrate')).toBeCloseTo(62.5);
    expect(statsTime('nothing')).toBeNull();
  });

  it('reads silencedetect ranges, closing a silence that runs to the end', () => {
    const log = [
      '[silencedetect @ 0x1] silence_start: 0.999979',
      '[silencedetect @ 0x1] silence_end: 2.500021 | silence_duration: 1.500042',
      '[silencedetect @ 0x1] silence_start: 4.2',
    ].join('\n');
    expect(parseSilences(log, 5)).toEqual([{ start: 0.999979, end: 2.500021 }, { start: 4.2, end: 5 }]);
    expect(parseSilences('[silencedetect @ 0x1] silence_start: -0.01\n[silencedetect @ 0x1] silence_end: 1 | x', 5)).toEqual([{ start: 0, end: 1 }]);
  });
});

describe('scene cuts', () => {
  it('maps source shot changes to frame-snapped timeline cuts inside the clip', () => {
    const c = clip('v', 10, 8, { in: 5, speed: 2 }); // shows source 5..21
    // 7 -> t=11, 13 -> 14, 13.1 too close to 13, 4 / 21 / 30 outside the clip
    expect(sceneCutTimes(c, [13.1, 7, 13, 4, 21, 30], 30)).toEqual([11, 14]);
    expect(sceneCutTimes(c, [], 30)).toEqual([]);
  });

  it('splits a clip and its linked audio at every cut, keeping the pieces paired', () => {
    const v = clip('v', 0, 10, { linkId: 'L' });
    const a = clip('a', 0, 10, { linkId: 'L' });
    const other = clip('a2', 0, 10);
    const out = splitClipsAt([v, a, other], [v.id, a.id], [6, 3]);
    const vs = byStart(out, 'v'), as = byStart(out, 'a');
    expect(vs.map(span)).toEqual([[0, 3], [3, 6], [6, 10]]);
    expect(as.map(span)).toEqual([[0, 3], [3, 6], [6, 10]]);
    expect(vs.map((c) => c.in)).toEqual([0, 3, 6]);
    for (let i = 0; i < 3; i++) expect(vs[i].linkId).toBe(as[i].linkId);
    expect(new Set(vs.map((c) => c.linkId)).size).toBe(3);
    expect(vs[0].id).toBe(v.id);
    expect(byStart(out, 'a2')).toEqual([other]);
  });
});

describe('remove silences', () => {
  it('turns silences into padded, frame-snapped timeline ranges', () => {
    const c = clip('a', 2, 10, { in: 1 }); // source 1..11
    const silences = [{ start: 0, end: 1 }, { start: 3, end: 4 }, { start: 5, end: 5.15 }, { start: 8.5, end: 20 }];
    // relative to srcStart 1 (= timeline 2): [0,1] -> 2..3, padded only on its inner side; [3,4] -> 5.1..5.9;
    // the 0.15 s one is dropped; the last one runs past the clip -> to its end, no pad there
    expect(silenceRanges(c, silences, 1, 10)).toEqual([{ start: 2, end: 2.9 }, { start: 5.1, end: 5.9 }, { start: 10.6, end: 12 }]);
  });

  it('respects clip speed', () => {
    const c = clip('a', 0, 5, { in: 0, speed: 2 }); // source 0..10
    expect(silenceRanges(c, [{ start: 4, end: 6 }], 0, 25, 0)).toEqual([{ start: 2, end: 3 }]);
  });

  it('merges overlapping ranges', () => {
    expect(mergeRanges([{ start: 3, end: 4 }, { start: 1, end: 2 }, { start: 1.5, end: 3 }, { start: 5, end: 5 }])).toEqual([{ start: 1, end: 4 }]);
  });

  it('ripple-deletes ranges on every unlocked track so they stay in sync', () => {
    const v = clip('v', 0, 10, { linkId: 'L' });
    const a = clip('a', 0, 10, { linkId: 'L' });
    const music = clip('m', 0, 12);
    const later = clip('v', 12, 2);
    const locked = clip('x', 0, 20);
    const out = removeTimeRanges([v, a, music, later, locked], ['v', 'a', 'm', 'x'], [{ start: 6, end: 7 }, { start: 2, end: 4 }], new Set(['x']));
    expect(byStart(out, 'v').map(span)).toEqual([[0, 2], [2, 4], [4, 7], [9, 11]]);
    expect(byStart(out, 'a').map(span)).toEqual([[0, 2], [2, 4], [4, 7]]);
    expect(byStart(out, 'm').map(span)).toEqual([[0, 2], [2, 4], [4, 9]]);
    expect(byStart(out, 'x')).toEqual([locked]);
    // source continuity: the piece after the first cut starts at source 4
    expect(byStart(out, 'v')[1].in).toBeCloseTo(4);
    expect(byStart(out, 'v')[2].in).toBeCloseTo(7);
    // pieces stay pairwise linked, and not to each other
    const vs = byStart(out, 'v'), as = byStart(out, 'a');
    for (let i = 0; i < 3; i++) expect(vs[i].linkId).toBe(as[i].linkId);
    expect(new Set(vs.slice(0, 3).map((c) => c.linkId)).size).toBe(3);
  });
});

describe('close all gaps', () => {
  it('closes every gap on the track (leading one included), linked partners follow', () => {
    const c1 = clip('v', 1, 2, { linkId: 'A' });
    const a1 = clip('a', 1, 2, { linkId: 'A' });
    const c2 = clip('v', 5, 1);
    const c3 = clip('v', 8, 2, { linkId: 'B' });
    const a3 = clip('a', 8, 2, { linkId: 'B' });
    const r = closeAllGaps([c1, a1, c2, c3, a3], 'v');
    expect(r.closed).toBe(3);
    expect(r.removed).toBeCloseTo(1 + 2 + 2);
    expect(byStart(r.clips, 'v').map(span)).toEqual([[0, 2], [2, 3], [3, 5]]);
    expect(byStart(r.clips, 'a').map(span)).toEqual([[0, 2], [3, 5]]);
  });

  it('only closes as far as a moving partner can go without overlapping, and skips gaps tied to locked tracks', () => {
    const c1 = clip('v', 0, 2);
    const c2 = clip('v', 5, 2, { linkId: 'L' });
    const a2 = clip('a', 5, 2, { linkId: 'L' });
    const blocker = clip('a', 0, 4); // the audio partner can only move 1 s left
    const r = closeAllGaps([c1, c2, a2, blocker], 'v');
    expect(r.closed).toBe(1);
    expect(byStart(r.clips, 'v').map(span)).toEqual([[0, 2], [4, 6]]);
    expect(rippleRoom([c1, c2, a2, blocker], 'v', 5, 3)).toBeCloseTo(1);

    const r2 = closeAllGaps([c1, c2, a2], 'v', new Set(['a']));
    expect(r2.closed).toBe(0);
    expect(r2.clips).toEqual([c1, c2, a2]);
    expect(closeAllGaps([c1, c2], 'v', new Set(['v'])).closed).toBe(0);
  });

  it('does nothing on a track without gaps', () => {
    const cs = [clip('v', 0, 2), clip('v', 2, 3)];
    const r = closeAllGaps(cs, 'v');
    expect(r.closed).toBe(0);
    expect(r.clips).toBe(cs);
  });
});
