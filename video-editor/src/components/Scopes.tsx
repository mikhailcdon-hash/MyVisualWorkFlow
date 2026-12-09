// Video scopes computed from the live viewer image: luma waveform, RGB parade,
// vectorscope and histogram.
import React, { useEffect, useRef } from 'react';
import { useStore } from '../store';
import { getEngine } from '../engine/preview';

const SW = 256, SH = 144; // analysis resolution

export default function Scopes() {
  const mode = useStore((s) => s.scopes);
  const out = useRef<HTMLCanvasElement>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    const engine = getEngine();
    if (!engine) return;
    const small = document.createElement('canvas');
    small.width = SW;
    small.height = SH;
    const sctx = small.getContext('2d', { willReadFrequently: true })!;
    let last = 0;
    const draw = (src: HTMLCanvasElement) => {
      const now = performance.now();
      if (now - last < 66) return; // ~15 updates per second is plenty
      last = now;
      const cv = out.current;
      if (!cv) return;
      sctx.drawImage(src, 0, 0, SW, SH);
      const px = sctx.getImageData(0, 0, SW, SH).data;
      renderScope(cv, px, modeRef.current);
    };
    const off = engine.onFrame(draw);
    engine.requestDraw();
    return () => { off(); };
  }, []);

  useEffect(() => { getEngine()?.requestDraw(); }, [mode]);

  return (
    <div className="scopes">
      <div className="scopes-head">
        {(['parade', 'waveform', 'vectorscope', 'histogram'] as const).map((m) => (
          <button key={m} className={mode === m ? 'active' : ''} onClick={() => useStore.setState({ scopes: m })}>{m[0].toUpperCase() + m.slice(1)}</button>
        ))}
      </div>
      <canvas ref={out} width={512} height={288} className="scope-canvas" />
    </div>
  );
}

function renderScope(cv: HTMLCanvasElement, px: Uint8ClampedArray, mode: string) {
  const W = cv.width, H = cv.height;
  const ctx = cv.getContext('2d')!;
  const img = ctx.createImageData(W, H);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) { d[i] = 12; d[i + 1] = 13; d[i + 2] = 16; d[i + 3] = 255; }
  const add = (x: number, y: number, r: number, g: number, b: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const o = ((y | 0) * W + (x | 0)) * 4;
    d[o] = Math.min(255, d[o] + r);
    d[o + 1] = Math.min(255, d[o + 1] + g);
    d[o + 2] = Math.min(255, d[o + 2] + b);
  };
  const k = 22;
  if (mode === 'waveform') {
    for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
      const o = (y * SW + x) * 4;
      const l = 0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2];
      add((x / SW) * W, H - 4 - (l / 255) * (H - 8), k, k * 1.1, k * 0.9);
    }
  } else if (mode === 'parade') {
    const third = W / 3;
    for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) {
      const o = (y * SW + x) * 4;
      const fx = (x / SW) * (third - 6);
      add(fx + 2, H - 4 - (px[o] / 255) * (H - 8), k * 1.6, k * 0.3, k * 0.3);
      add(third + fx + 2, H - 4 - (px[o + 1] / 255) * (H - 8), k * 0.3, k * 1.6, k * 0.3);
      add(2 * third + fx + 2, H - 4 - (px[o + 2] / 255) * (H - 8), k * 0.4, k * 0.5, k * 1.8);
    }
  } else if (mode === 'vectorscope') {
    const cx = W / 2, cy = H / 2, r = H / 2 - 8;
    for (let i = 0; i < SW * SH; i++) {
      const o = i * 4;
      const R = px[o] / 255, G = px[o + 1] / 255, B = px[o + 2] / 255;
      const cb = -0.1146 * R - 0.3854 * G + 0.5 * B;
      const cr = 0.5 * R - 0.4542 * G - 0.0458 * B;
      add(cx + cb * 2 * r, cy - cr * 2 * r, k * 0.9, k, k * 0.9);
    }
  } else {
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    for (let i = 0; i < SW * SH; i++) { hist[0][px[i * 4]]++; hist[1][px[i * 4 + 1]]++; hist[2][px[i * 4 + 2]]++; }
    const max = Math.max(...hist.map((h) => Math.max(...h.slice(1, 255)))) || 1;
    const cols: [number, number, number][] = [[200, 60, 60], [60, 200, 60], [70, 90, 230]];
    hist.forEach((h, ci) => {
      for (let v = 0; v < 256; v++) {
        const x = (v / 255) * (W - 1);
        const hh = Math.min(1, h[v] / max) * (H - 8);
        for (let y = 0; y < hh; y++) add(x, H - 4 - y, cols[ci][0] * 0.5, cols[ci][1] * 0.5, cols[ci][2] * 0.5);
        if (x + 1 < W) for (let y = 0; y < hh; y++) add(x + 1, H - 4 - y, cols[ci][0] * 0.5, cols[ci][1] * 0.5, cols[ci][2] * 0.5);
      }
    });
  }
  ctx.putImageData(img, 0, 0);
  // graticule
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.font = '9px -apple-system, sans-serif';
  ctx.lineWidth = 1;
  if (mode === 'vectorscope') {
    const cx = W / 2, cy = H / 2, r = H / 2 - 8;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy); ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r); ctx.stroke();
    // skin tone line (~123 degrees)
    ctx.strokeStyle = 'rgba(255,200,150,0.35)';
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx - r * 0.55, cy - r * 0.84); ctx.stroke();
    const targets: [string, number, number, number][] = [['R', 1, 0, 0], ['G', 0, 1, 0], ['B', 0, 0, 1], ['Cy', 0, 1, 1], ['Mg', 1, 0, 1], ['Yl', 1, 1, 0]];
    for (const [n, R, G, B] of targets) {
      const cb = (-0.1146 * R - 0.3854 * G + 0.5 * B) * 0.75, cr = (0.5 * R - 0.4542 * G - 0.0458 * B) * 0.75;
      const x = cx + cb * 2 * r, y = cy - cr * 2 * r;
      ctx.strokeStyle = 'rgba(255,255,255,0.3)';
      ctx.strokeRect(x - 4, y - 4, 8, 8);
      ctx.fillText(n, x + 6, y + 3);
    }
  } else if (mode !== 'histogram') {
    for (const v of [0, 256, 512, 768, 1023]) {
      const y = H - 4 - (v / 1023) * (H - 8);
      ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
      ctx.fillText(String(v), 2, y - 2);
    }
  }
}
