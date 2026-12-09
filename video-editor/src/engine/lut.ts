// 3D LUT support: a parser for the industry-standard .cube format plus a set of
// built-in "looks" generated mathematically (so we ship no third-party files).

export interface Lut3D {
  size: number;
  data: Float32Array; // size^3 * 4 (RGBA), red changes fastest
  domainMin: [number, number, number];
  domainMax: [number, number, number];
}

export function parseCube(text: string): Lut3D {
  let size = 0;
  const domainMin: [number, number, number] = [0, 0, 0];
  const domainMax: [number, number, number] = [1, 1, 1];
  const values: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === 'TITLE') continue;
    if (key === 'LUT_3D_SIZE') { size = parseInt(parts[1], 10); continue; }
    if (key === 'LUT_1D_SIZE') throw new Error('1D LUTs are not supported yet, please use a 3D .cube LUT');
    if (key === 'DOMAIN_MIN') { for (let i = 0; i < 3; i++) domainMin[i] = parseFloat(parts[i + 1]); continue; }
    if (key === 'DOMAIN_MAX') { for (let i = 0; i < 3; i++) domainMax[i] = parseFloat(parts[i + 1]); continue; }
    if (/^[-+0-9.eE]/.test(parts[0]) && parts.length >= 3) {
      values.push(parseFloat(parts[0]), parseFloat(parts[1]), parseFloat(parts[2]));
    }
  }
  if (!size) throw new Error('Missing LUT_3D_SIZE');
  if (values.length < size * size * size * 3) throw new Error(`LUT has ${values.length / 3} entries, expected ${size ** 3}`);
  const data = new Float32Array(size * size * size * 4);
  for (let i = 0; i < size ** 3; i++) {
    data[i * 4] = values[i * 3];
    data[i * 4 + 1] = values[i * 3 + 1];
    data[i * 4 + 2] = values[i * 3 + 2];
    data[i * 4 + 3] = 1;
  }
  return { size, data, domainMin, domainMax };
}

type Fn = (r: number, g: number, b: number) => [number, number, number];

export function generateLut(fn: Fn, size = 33): Lut3D {
  const data = new Float32Array(size * size * size * 4);
  let i = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const o = fn(r / (size - 1), g / (size - 1), b / (size - 1));
        data[i++] = clamp(o[0]);
        data[i++] = clamp(o[1]);
        data[i++] = clamp(o[2]);
        data[i++] = 1;
      }
  return { size, data, domainMin: [0, 0, 0], domainMax: [1, 1, 1] };
}

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const sCurve = (x: number, k = 1) => { const s = x * x * (3 - 2 * x); return mix(x, s, k); };

const BUILTIN: Record<string, { name: string; fn: Fn }> = {
  'builtin:teal-orange': {
    name: 'Teal & Orange',
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      // push shadows toward teal, highlights/skin toward orange
      const t = sCurve(l, 0.6);
      const shadow: [number, number, number] = [0.0, 0.32, 0.38];
      const high: [number, number, number] = [1.0, 0.62, 0.3];
      const w = 0.22;
      const tr = mix(shadow[0], high[0], t), tg = mix(shadow[1], high[1], t), tb = mix(shadow[2], high[2], t);
      return [sCurve(mix(r, tr * (l * 1.6), w), 0.5), sCurve(mix(g, tg * (l * 1.6), w), 0.5), sCurve(mix(b, tb * (l * 1.6), w), 0.5)];
    },
  },
  'builtin:warm-film': {
    name: 'Warm Film',
    fn: (r, g, b) => {
      const lift = 0.04;
      const f = (x: number) => lift + (1 - lift - 0.03) * sCurve(x, 0.5);
      return [f(r * 1.06), f(g * 1.0), f(b * 0.88)];
    },
  },
  'builtin:cool-night': {
    name: 'Cool Night',
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      const s = 0.6;
      const rr = mix(l, r, s) * 0.85, gg = mix(l, g, s) * 0.95, bb = mix(l, b, s) * 1.15 + 0.03;
      return [sCurve(rr, 0.4), sCurve(gg, 0.4), sCurve(bb, 0.4)];
    },
  },
  'builtin:bleach-bypass': {
    name: 'Bleach Bypass',
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      const s = 0.45;
      return [sCurve(mix(l, r, s), 1), sCurve(mix(l, g, s), 1), sCurve(mix(l, b, s), 1)];
    },
  },
  'builtin:bw': {
    name: 'Black & White (Rich)',
    fn: (r, g, b) => { const l = sCurve(0.3 * r + 0.6 * g + 0.1 * b, 0.7); return [l, l, l]; },
  },
  'builtin:vintage': {
    name: 'Vintage Fade',
    fn: (r, g, b) => {
      const fade = (x: number, lo: number, hi: number) => lo + (hi - lo) * x;
      const l = luma(r, g, b);
      const s = 0.75;
      return [fade(mix(l, r, s), 0.08, 0.95), fade(mix(l, g, s), 0.06, 0.92), fade(mix(l, b, s), 0.1, 0.82)];
    },
  },
  'builtin:punch': {
    name: 'Rec.709 Punch',
    fn: (r, g, b) => {
      const l = luma(r, g, b);
      const s = 1.2;
      return [sCurve(mix(l, r, s), 0.7), sCurve(mix(l, g, s), 0.7), sCurve(mix(l, b, s), 0.7)];
    },
  },
  'builtin:log-to-709': {
    name: 'Flat/Log to Rec.709 (generic)',
    fn: (r, g, b) => {
      // Generic expansion for flat camera profiles: expand range, add contrast + saturation
      const ex = (x: number) => clamp((x - 0.09) / (0.86 - 0.09));
      const rr = ex(r), gg = ex(g), bb = ex(b);
      const l = luma(rr, gg, bb);
      const s = 1.35;
      return [sCurve(mix(l, rr, s), 0.85), sCurve(mix(l, gg, s), 0.85), sCurve(mix(l, bb, s), 0.85)];
    },
  },
};

export const builtinLuts = Object.entries(BUILTIN).map(([id, v]) => ({ id, name: v.name, builtin: true }));

const cache = new Map<string, Lut3D>();

export function getLut(id: string): Lut3D | undefined {
  if (cache.has(id)) return cache.get(id);
  const b = BUILTIN[id];
  if (b) {
    const l = generateLut(b.fn);
    cache.set(id, l);
    return l;
  }
  return undefined;
}

export function registerLut(id: string, lut: Lut3D) {
  cache.set(id, lut);
}

export function hasLut(id: string) {
  return cache.has(id) || id in BUILTIN;
}
