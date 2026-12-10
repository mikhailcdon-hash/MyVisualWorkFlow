import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { buildArgs, trackFxChain } = require('../electron/export.cjs');

const clip = (file: string, start: number, extra = {}) => ({
  file, start, in: 0, duration: 2, speed: 1, volume: 1, pan: 0, fadeIn: 0, fadeOut: 0, ...extra,
});

const base = (extra = {}) => ({
  outPath: '/tmp/out.mp4', width: 640, height: 360, fps: 30, duration: 4, codec: 'h264', quality: 'medium',
  masterVolume: 1, loudness: null,
  audioClips: [clip('/m/a.wav', 0, { trackId: 'A1' }), clip('/m/b.wav', 1, { trackId: 'A1' }), clip('/m/c.wav', 0.5, { trackId: 'A2' })],
  ...extra,
});

const graph = (args: string[]) => args[args.indexOf('-filter_complex') + 1];

describe('export filter graph (electron/export.cjs)', () => {
  it('keeps the previous graph shape when no track has fx', () => {
    const plain = graph(buildArgs(base()));
    const neutral = graph(buildArgs(base({ trackFx: { A1: { eqLow: 0, eqMid: 0, eqHigh: 0, comp: 0, hpf: false } } })));
    const noTrackIds = graph(buildArgs(base({ audioClips: base().audioClips.map(({ trackId, ...c }: any) => c) })));
    expect(plain).toBe(neutral);
    expect(plain).toBe(noTrackIds);
    expect(plain).toContain('[a0][a1][a2]amix=inputs=3:normalize=0');
    expect(plain).not.toMatch(/\[t\d\]/);
    expect(plain).not.toContain('highpass');
  });

  it('sums a track with fx first, then applies its chain before the master mix', () => {
    const g = graph(buildArgs(base({ trackFx: { A1: { eqLow: 3, eqMid: -2, eqHigh: 4, comp: 0.5, hpf: true } } })));
    const parts = g.split(';');
    const t0 = parts.find((p: string) => p.endsWith('[t0]'))!;
    expect(t0.startsWith('[a0][a1]amix=inputs=2:normalize=0:dropout_transition=0,highpass=f=80,bass=g=3.00:f=120,equalizer=f=1000:t=q:w=0.9:g=-2.00,treble=g=4.00:f=6000,acompressor=')).toBe(true);
    expect(t0).toContain('ratio=4.50');
    // A2 has no fx: its clip goes straight to the master mix
    const master = parts.find((p: string) => p.endsWith('[aout]'))!;
    expect(master.startsWith('[a2][t0]amix=inputs=2:normalize=0')).toBe(true);
    expect(master).toContain('alimiter=limit=0.98,apad=whole_len=192000,atrim=0:4.0000[aout]');
  });

  it('runs a single-clip track straight through its chain (no extra amix)', () => {
    const g = graph(buildArgs(base({ trackFx: { A2: { eqLow: 0, eqMid: 0, eqHigh: 0, comp: 0, hpf: true } } })));
    expect(g).toContain('[a2]highpass=f=80[t0]');
    expect(g).toContain('[a0][a1][t0]amix=inputs=3');
  });

  it('uses input index 1+ for video exports and 0+ for audio-only exports', () => {
    const fx = { A1: { eqLow: 2, eqMid: 0, eqHigh: 0, comp: 0 } };
    const video = buildArgs(base({ trackFx: fx }));
    expect(video.slice(0, video.indexOf('-filter_complex')).filter((a: string) => a === '-i')).toHaveLength(4);
    expect(graph(video)).toContain('[0:v]vflip');
    expect(graph(video)).toMatch(/\[1:a\][^;]*\[a0\]/);
    expect(graph(video)).toMatch(/\[3:a\][^;]*\[a2\]/);
    expect(video).toContain('[vout]');

    const audio = buildArgs(base({ codec: 'wav', outPath: '/tmp/out.wav', trackFx: fx }));
    expect(audio).not.toContain('pipe:0');
    expect(graph(audio)).not.toContain('[0:v]');
    expect(graph(audio)).toMatch(/\[0:a\][^;]*\[a0\]/);
    expect(graph(audio)).toMatch(/\[2:a\][^;]*\[a2\]/);
    expect(graph(audio)).toContain('[a0][a1]amix=inputs=2:normalize=0:dropout_transition=0,bass=g=2.00:f=120[t0]');
    expect(audio.slice(audio.indexOf('-map'))).toEqual(['-map', '[aout]', '-c:a', 'pcm_s24le', '-ar', '48000', '-t', '4.0000', '/tmp/out.wav']);
  });

  it('keeps the loudnorm master chain after the track mix', () => {
    const g = graph(buildArgs(base({ loudness: -14, masterVolume: 0.5, trackFx: { A2: { eqLow: 0, eqMid: 0, eqHigh: 0, comp: 0.2 } } })));
    expect(g).toMatch(/\[a0\]\[a1\]\[t0\]amix=inputs=3:normalize=0:dropout_transition=0,volume=0\.5000,loudnorm=I=-14:TP=-1\.5:LRA=11,aresample=48000,apad=whole_len=192000,atrim=0:4\.0000\[aout\]$/);
  });

  it('trackFxChain is empty for missing or neutral fx', () => {
    expect(trackFxChain(undefined)).toEqual([]);
    expect(trackFxChain({ eqLow: 0.01, eqMid: 0, eqHigh: -0.02, comp: 0, hpf: false })).toEqual([]);
    expect(trackFxChain({ eqLow: 0, eqMid: 0, eqHigh: 0, comp: 1 })[0]).toMatch(/^acompressor=threshold=0\.0100:ratio=8\.00:.*makeup=3\.00$/);
  });

  it('builds a segmented atempo chain for speed-ramped clips and leaves constant clips alone', () => {
    const { rampOffset } = require('../electron/export.cjs');
    const keys = [{ t: 0, v: 1 }, { t: 1, v: 3 }];
    expect(rampOffset(keys, 1)).toBeCloseTo(2);
    expect(rampOffset(keys, 2)).toBeCloseTo(5);
    const plain = graph(buildArgs(base()));
    const ramped = graph(buildArgs(base({ audioClips: [...base().audioClips, clip('/m/a.wav', 0, { in: 1, duration: 2, speedKeys: keys })] })));
    // the constant-speed clips' chains are byte-identical
    for (const part of plain.split(';').filter((p: string) => /^\[\d:a\]/.test(p))) expect(ramped.split(';')).toContain(part);
    expect(ramped).toContain('[1:a]atrim=start=1.0000:end=6.0000,asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,apad=whole_len=240000,asegment=timestamps=');
    expect(ramped).toContain('[r3t0][r3t1]');
    expect(ramped).toMatch(/concat=n=20:v=0:a=1,volume=1\.0000,adelay=0:all=1\[a3\]/);
    expect(ramped).toContain('apad=whole_len=4800,atrim=end_sample=4800[r3t0]');
  });

  describe('auto-duck (sidechaincompress)', () => {
    const finiteApads = (g: string) => (g.match(/apad[^,;\[]*/g) || []).every((a) => /^apad=whole_len=\d+$/.test(a));

    it('leaves the graph unchanged without ducking, with amount 0, or when every track is ducked', () => {
      const plain = graph(buildArgs(base()));
      expect(graph(buildArgs(base({ trackDuck: {} })))).toBe(plain);
      expect(graph(buildArgs(base({ trackDuck: { A1: { amount: 0 } } })))).toBe(plain);
      // nothing to duck against: ducking does nothing
      expect(graph(buildArgs(base({ trackDuck: { A1: { amount: 12 }, A2: { amount: 6 } } })))).toBe(plain);
      expect(plain).not.toContain('sidechaincompress');
    });

    it('compresses the ducked track sum with the other tracks as sidechain', () => {
      const g = graph(buildArgs(base({ trackDuck: { A1: { amount: 12 } } })));
      const parts = g.split(';');
      // key = the non-ducked track (A2), split into the master copy and one sidechain copy
      expect(parts).toContain('[a2]asplit=2[dkey][dks0]');
      // the ducked track's clips are summed first, both sidechain inputs padded (finite, 2 s past the end)
      expect(parts).toContain('[a0][a1]amix=inputs=2:normalize=0:dropout_transition=0,apad=whole_len=288000[dkin0]');
      expect(parts).toContain('[dks0]apad=whole_len=288000[dksc0]');
      const sc = parts.find((p: string) => p.startsWith('[dkin0][dksc0]sidechaincompress='))!;
      expect(sc).toMatch(/threshold=0\.002:ratio=20:attack=20\.00:release=400\.00:.*mix=0\.7992\[dk0\]$/);
      const master = parts.find((p: string) => p.endsWith('[aout]'))!;
      expect(master.startsWith('[dkey][dk0]amix=inputs=2:normalize=0:dropout_transition=0,')).toBe(true);
      expect(master).toContain('apad=whole_len=192000,atrim=0:4.0000[aout]');
      expect(finiteApads(g)).toBe(true);
    });

    it('ducks after the track fx bus, uses attack/release, and sums several keys', () => {
      const clips = [...base().audioClips, clip('/m/d.wav', 0, { trackId: 'A3' })];
      const g = graph(buildArgs(base({
        audioClips: clips,
        trackFx: { A1: { eqLow: 3, eqMid: 0, eqHigh: 0, comp: 0 } },
        trackDuck: { A1: { amount: 20, attack: 0.1, release: 1 } },
      })));
      const parts = g.split(';');
      expect(parts).toContain('[a0][a1]amix=inputs=2:normalize=0:dropout_transition=0,bass=g=3.00:f=120[t0]');
      expect(parts).toContain('[a2][a3]amix=inputs=2:normalize=0:dropout_transition=0,asplit=2[dkey][dks0]');
      expect(parts).toContain('[t0]apad=whole_len=288000[dkin0]');
      expect(g).toMatch(/\[dkin0\]\[dksc0\]sidechaincompress=[^;]*attack=100\.00:release=1000\.00:[^;]*mix=0\.9606\[dk0\]/);
      expect(finiteApads(g)).toBe(true);
    });

    it('gives every ducked track its own sidechain copy and amount', () => {
      const clips = [...base().audioClips, clip('/m/d.wav', 0, { trackId: 'A3' })];
      const args = buildArgs(base({ codec: 'wav', outPath: '/tmp/o.wav', audioClips: clips, trackDuck: { A1: { amount: 12 }, A3: { amount: 6 } } }));
      const g = graph(args);
      expect(g).toContain('[a2]asplit=3[dkey][dks0][dks1]');
      expect(g).toContain('[a0][a1]amix=inputs=2:normalize=0:dropout_transition=0,apad=whole_len=288000[dkin0]');
      expect(g).toContain('[a3]apad=whole_len=288000[dkin1]');
      expect(g).toMatch(/\[dkin1\]\[dksc1\]sidechaincompress=[^;]*mix=0\.5324\[dk1\]/);
      expect(g).toMatch(/\[dkey\]\[dk0\]\[dk1\]amix=inputs=3/);
      expect(finiteApads(g)).toBe(true);
      expect(args.slice(args.indexOf('-map'))).toEqual(['-map', '[aout]', '-c:a', 'pcm_s24le', '-ar', '48000', '-t', '4.0000', '/tmp/o.wav']);
    });
  });
});

