// Renders title clips to a transparent canvas at project resolution.
import type { TitleData } from '../types';

const cache = new Map<string, HTMLCanvasElement>();

export function titleCanvas(t: TitleData, W: number, H: number, chars?: number): { canvas: HTMLCanvasElement; key: string } {
  const key = JSON.stringify([t, W, H, chars ?? -1]);
  let c = cache.get(key);
  if (c) return { canvas: c, key };
  c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d')!;
  const scale = H / 1080;
  const size = t.size * scale;
  ctx.font = `${t.italic ? 'italic ' : ''}${t.bold ? '700' : '400'} ${size}px "${t.font}", -apple-system, "Helvetica Neue", Arial, sans-serif`;
  ctx.textAlign = t.align;
  ctx.textBaseline = 'middle';
  const text = chars != null ? t.text.slice(0, chars) : t.text;
  const lines = text.split('\n');
  const lineH = size * 1.2;
  const blockH = lineH * lines.length;
  const cy = t.posY * H;
  const x = t.align === 'center' ? W / 2 : t.align === 'left' ? W * 0.08 : W * 0.92;
  if (t.background) {
    const fullLines = t.text.split('\n');
    const maxW = Math.max(...fullLines.map((l) => ctx.measureText(l).width));
    const pad = size * 0.35;
    const bx = t.align === 'center' ? x - maxW / 2 : t.align === 'left' ? x : x - maxW;
    ctx.globalAlpha = t.bgOpacity;
    ctx.fillStyle = t.bgColor;
    ctx.fillRect(bx - pad, cy - blockH / 2 - pad * 0.6, maxW + pad * 2, blockH + pad * 1.2);
    ctx.globalAlpha = 1;
  }
  lines.forEach((line, i) => {
    const y = cy - blockH / 2 + lineH * (i + 0.5);
    if (t.shadow > 0) {
      ctx.shadowColor = `rgba(0,0,0,${Math.min(1, t.shadow)})`;
      ctx.shadowBlur = size * 0.15;
      ctx.shadowOffsetY = size * 0.04;
    }
    if (t.outline > 0) {
      ctx.lineWidth = t.outline * scale;
      ctx.strokeStyle = t.outlineColor;
      ctx.lineJoin = 'round';
      ctx.strokeText(line, x, y);
    }
    ctx.fillStyle = t.color;
    ctx.fillText(line, x, y);
    ctx.shadowColor = 'transparent';
  });
  if (cache.size > 40) cache.delete(cache.keys().next().value!);
  cache.set(key, c);
  return { canvas: c, key };
}

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((x) => x + x).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
