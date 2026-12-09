// 3D text: the text is drawn with any installed font into an offscreen
// canvas, its outlines are traced (marching squares), simplified, and
// extruded into a closed mesh. This works with every font on the computer
// without shipping font files.

import * as THREE from 'three';
import { MeshData, trisToQuads } from './mesh';

export interface TextParams { text: string; font: string; bold: boolean; italic: boolean; size: number; depth: number; spacing: number }

export const TEXT_FONTS = ['Helvetica', 'Arial', 'Avenir Next', 'Futura', 'Georgia', 'Times New Roman', 'Courier New', 'Menlo', 'Impact', 'Gill Sans', 'Verdana', 'Trebuchet MS', 'Rockwell', 'American Typewriter', 'Marker Felt', 'Chalkboard SE', 'sans-serif', 'serif', 'monospace'];

type Pt = [number, number];

/** Trace iso-contours of a scalar grid at `level`. Returns closed loops in grid coordinates. */
export function marchingSquares(data: Float32Array, w: number, h: number, level = 0.5): Pt[][] {
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : data[y * w + x]);
  // segments keyed by start point
  const segs = new Map<string, { a: Pt; b: Pt; ka: string; kb: string }[]>();
  const key = (p: Pt) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
  const interp = (x0: number, y0: number, v0: number, x1: number, y1: number, v1: number): Pt => {
    const t = Math.abs(v1 - v0) < 1e-9 ? 0.5 : (level - v0) / (v1 - v0);
    return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t];
  };
  const addSeg = (a: Pt, b: Pt) => {
    const s = { a, b, ka: key(a), kb: key(b) };
    if (!segs.has(s.ka)) segs.set(s.ka, []);
    segs.get(s.ka)!.push(s);
  };
  for (let y = -1; y < h; y++) {
    for (let x = -1; x < w; x++) {
      const tl = at(x, y), tr = at(x + 1, y), br = at(x + 1, y + 1), bl = at(x, y + 1);
      const c = (tl > level ? 8 : 0) | (tr > level ? 4 : 0) | (br > level ? 2 : 0) | (bl > level ? 1 : 0);
      if (c === 0 || c === 15) continue;
      const top = () => interp(x, y, tl, x + 1, y, tr);
      const right = () => interp(x + 1, y, tr, x + 1, y + 1, br);
      const bottom = () => interp(x, y + 1, bl, x + 1, y + 1, br);
      const left = () => interp(x, y, tl, x, y + 1, bl);
      // segments are oriented so the "inside" is always on the same side
      switch (c) {
        case 1: addSeg(left(), bottom()); break;
        case 2: addSeg(bottom(), right()); break;
        case 3: addSeg(left(), right()); break;
        case 4: addSeg(right(), top()); break;
        case 5: addSeg(left(), top()); addSeg(right(), bottom()); break;
        case 6: addSeg(bottom(), top()); break;
        case 7: addSeg(left(), top()); break;
        case 8: addSeg(top(), left()); break;
        case 9: addSeg(top(), bottom()); break;
        case 10: addSeg(top(), right()); addSeg(bottom(), left()); break;
        case 11: addSeg(top(), right()); break;
        case 12: addSeg(right(), left()); break;
        case 13: addSeg(right(), bottom()); break;
        case 14: addSeg(bottom(), left()); break;
      }
    }
  }
  // chain segments into loops
  const loops: Pt[][] = [];
  const used = new Set<object>();
  for (const list of segs.values()) {
    for (const start of list) {
      if (used.has(start)) continue;
      const loop: Pt[] = [];
      let cur = start;
      for (let guard = 0; guard < 1e6; guard++) {
        used.add(cur);
        loop.push(cur.a);
        const nexts = segs.get(cur.kb);
        const next = nexts?.find((s) => !used.has(s));
        if (!next) break;
        cur = next;
      }
      if (loop.length >= 3) loops.push(loop);
    }
  }
  return loops;
}

/** Ramer–Douglas–Peucker simplification of a closed loop. */
export function simplifyLoop(pts: Pt[], tol: number): Pt[] {
  if (pts.length < 8) return pts;
  const rdp = (a: number, b: number, out: Pt[]) => {
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay;
    const L = Math.hypot(dx, dy) || 1e-9;
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol && idx > 0) { rdp(a, idx, out); rdp(idx, b, out); }
    else out.push(pts[a]);
  };
  // split the loop at its farthest point from the start to avoid degenerate chords
  let far = 0, fd = 0;
  for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]); if (d > fd) { fd = d; far = i; } }
  const out: Pt[] = [];
  rdp(0, far, out);
  const second = [...pts.slice(far), pts[0]];
  const tmp = pts;
  pts = second;
  const out2: Pt[] = [];
  rdp(0, second.length - 1, out2);
  pts = tmp;
  return [...out, ...out2];
}

const signedArea = (p: Pt[]) => { let a = 0; for (let i = 0; i < p.length; i++) { const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length]; a += x1 * y2 - x2 * y1; } return a / 2; };

function pointInPoly(pt: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Extrude 2D loops (outer shapes + holes, any orientation) into a closed mesh. */
export function extrudeLoops(loops: Pt[][], depth: number): MeshData {
  // nesting depth decides outer (even) vs hole (odd)
  const info = loops.map((l, i) => {
    let d = 0;
    for (let j = 0; j < loops.length; j++) if (j !== i && pointInPoly(l[0], loops[j])) d++;
    return { loop: l, depth: d };
  });
  const v: number[] = [];
  const f: number[][] = [];
  const z0 = -depth / 2, z1 = depth / 2;
  for (const outer of info.filter((x) => x.depth % 2 === 0)) {
    let contour = outer.loop.slice();
    if (signedArea(contour) < 0) contour.reverse(); // CCW
    const holes = info
      .filter((x) => x.depth === outer.depth + 1 && pointInPoly(x.loop[0], outer.loop))
      .map((x) => { const h = x.loop.slice(); if (signedArea(h) > 0) h.reverse(); return h; }); // CW
    const tris = THREE.ShapeUtils.triangulateShape(contour.map(([x, y]) => new THREE.Vector2(x, y)), holes.map((h) => h.map(([x, y]) => new THREE.Vector2(x, y))));
    const all = [contour, ...holes];
    const flat = all.flat();
    const base = v.length / 3;
    for (const [x, y] of flat) v.push(x, y, z0);
    for (const [x, y] of flat) v.push(x, y, z1);
    const n = flat.length;
    for (const [a, b, c] of tris) {
      f.push([base + n + a, base + n + b, base + n + c]); // top
      f.push([base + c, base + b, base + a]); // bottom
    }
    // side walls
    let off = 0;
    for (const loop of all) {
      for (let i = 0; i < loop.length; i++) {
        const a = base + off + i, b = base + off + ((i + 1) % loop.length);
        f.push([a, b, b + n, a + n]);
      }
      off += loop.length;
    }
  }
  return { v, f };
}

/** Build a 3D text mesh, centred on the origin, sized in millimetres. */
export function textMesh(p: TextParams): MeshData {
  const text = (p.text || ' ').slice(0, 200);
  const px = 160; // rasterisation size of one em
  const lines = text.split('\n');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const font = `${p.italic ? 'italic ' : ''}${p.bold ? '700 ' : '400 '}${px}px "${p.font}", ${p.font}, sans-serif`;
  ctx.font = font;
  const spacing = p.spacing ?? 0;
  const widthOf = (s: string) => {
    if (!spacing) return ctx.measureText(s).width;
    let w = 0; for (const ch of s) w += ctx.measureText(ch).width + spacing * px; return w;
  };
  const lineH = px * 1.2;
  const pad = 8;
  const W = Math.ceil(Math.max(1, ...lines.map(widthOf))) + pad * 2;
  const H = Math.ceil(lineH * lines.length) + pad * 2;
  canvas.width = W; canvas.height = H;
  ctx.font = font;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'alphabetic';
  lines.forEach((line, i) => {
    const y = pad + px * 0.95 + i * lineH;
    const lw = widthOf(line);
    let x = pad + (W - pad * 2 - lw) / 2; // centred lines
    if (!spacing) ctx.fillText(line, x, y);
    else for (const ch of line) { ctx.fillText(ch, x, y); x += ctx.measureText(ch).width + spacing * px; }
  });
  const img = ctx.getImageData(0, 0, W, H).data;
  const grid = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) grid[i] = img[i * 4] / 255;
  const raw = marchingSquares(grid, W, H, 0.5);
  const scale = p.size / px;
  const loops = raw
    .map((l) => simplifyLoop(l, 0.35))
    .filter((l) => l.length >= 3 && Math.abs(signedArea(l)) > 2)
    .map((l) => l.map(([x, y]) => [(x - W / 2) * scale, -(y - H / 2) * scale] as Pt));
  return trisToQuads(extrudeLoops(loops, p.depth), 0.5);
}
