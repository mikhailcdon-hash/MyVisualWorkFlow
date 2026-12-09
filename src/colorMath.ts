// Automatic color tools for the Color page:
//  - autoBalance: per-channel levels (black/white points) plus a midtone
//    gamma tweak so neutral greys come out neutral ("auto color").
//  - shotMatch: makes one clip look like another by matching each channel's
//    mean and contrast (standard deviation) of the ungraded frames, then
//    folding that mapping into the reference clip's own grade.
import type { ColorGrade } from './types';

export interface ChannelStats { mean: number; std: number; lo: number; hi: number }
export type FrameStats = [ChannelStats, ChannelStats, ChannelStats] & { lumaMean?: number };

/** Statistics of RGBA pixels (0..255). lo/hi are the 0.5% and 99.5% percentiles. */
export function statsFromPixels(data: Uint8ClampedArray | Uint8Array): FrameStats {
  const out = [0, 1, 2].map((ch) => {
    const hist = new Uint32Array(256);
    let sum = 0, sum2 = 0, n = 0;
    for (let i = ch; i < data.length; i += 4) { const v = data[i]; hist[v]++; sum += v; sum2 += v * v; n++; }
    const mean = sum / n / 255;
    const std = Math.sqrt(Math.max(0, sum2 / n / 65025 - mean * mean));
    const pct = (p: number) => { let acc = 0; const target = p * n; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) return v / 255; } return 1; };
    return { mean, std, lo: pct(0.005), hi: pct(0.995) };
  }) as FrameStats;
  return out;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Lift/gamma/gain that stretch each channel to full range and neutralize the midtones. */
export function autoBalanceGrade(st: FrameStats, g: ColorGrade): ColorGrade {
  const lift: [number, number, number, number] = [0, 0, 0, 0];
  const gain: [number, number, number, number] = [0, 0, 0, 0];
  const gamma: [number, number, number, number] = [0, 0, 0, 0];
  const mapped: number[] = [];
  for (let c = 0; c < 3; c++) {
    const b = clamp(st[c].lo, 0, 0.4), w = clamp(st[c].hi, b + 0.2, 1);
    const k = (1 - b) / (w - b); // multiplier in c*k + L*(1-c)
    const L = -b / (w - b);
    lift[c] = clamp(L, -0.3, 0.3);
    gain[c] = clamp(k - 1 + 0, -0.5, 1.5);
    // mean after levels, used for the midtone balance below
    const gg = 1 + gain[c], ll = lift[c];
    mapped.push(clamp(st[c].mean * gg + ll * (1 - st[c].mean), 0.02, 0.98));
  }
  const target = 0.2126 * mapped[0] + 0.7152 * mapped[1] + 0.0722 * mapped[2];
  for (let c = 0; c < 3; c++) {
    const e = Math.log(target) / Math.log(mapped[c]); // exponent that moves this channel's mean to the luma mean
    gamma[c] = clamp(-Math.log2(e) / 1.2, -0.25, 0.25);
  }
  return { ...g, lift, gain, gamma, bypass: false };
}

/** Grade for `target` so it matches `ref` (whose grade is refGrade). */
export function matchGrade(target: FrameStats, ref: FrameStats, refGrade: ColorGrade): ColorGrade {
  const g = refGrade;
  const k = [1 + 0.25 * g.temperature + 0.05 * g.tint, 1 - 0.15 * g.tint, 1 - 0.25 * g.temperature + 0.05 * g.tint].map((x) => x * Math.pow(2, g.exposure));
  const lift: [number, number, number, number] = [0, 0, 0, 0];
  const gain: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const a1 = clamp(ref[c].std / Math.max(1e-3, target[c].std), 0.5, 2);
    const b1 = ref[c].mean - a1 * target[c].mean;
    const o = g.offset[c] + g.offset[3];
    const gp = Math.max(0, 1 + g.gain[c] + g.gain[3]);
    const L = g.lift[c] + g.lift[3];
    const G = gp - L; // the gain stage is c*G + L
    const G2 = a1 * G;
    const L2 = (k[c] * b1 + o) * G + L - o * G2;
    lift[c] = clamp(L2, -0.5, 0.5);
    gain[c] = clamp(G2 + lift[c] - 1, -0.9, 2);
  }
  return { ...g, lift, gain, bypass: false };
}

