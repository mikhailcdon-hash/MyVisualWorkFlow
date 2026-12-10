// Turns VisualItems into GL layers. Two flavours of frame source:
//  - PreviewSources: <video>/<img> elements kept in sync with the playhead
//  - (export uses ExportSources in exporter.ts, which decodes with ffmpeg)
import type { Clip, MediaItem, Project } from '../types';
import { mediaUrl } from '../api';
import type { Layer, LayerSource } from './gl';
import type { VisualItem } from './evaluate';
import { titleCanvas, hexToRgb } from './titles';
import { choosePlayablePath, gradeChain } from '../model';
import { isKeyerActive, isVfxActive } from './keyer';

/** File the preview plays: the proxy / optimized media when allowed (see choosePlayablePath). Export always uses m.path. */
export function playablePath(m: MediaItem, useProxies: boolean) {
  return choosePlayablePath(m, useProxies);
}

const solidCache = new Map<string, Uint8Array>();
export function solidSource(color: string): LayerSource {
  let d = solidCache.get(color);
  if (!d) { const [r, g, b] = hexToRgb(color); d = new Uint8Array([r, g, b, 255]); solidCache.set(color, d); }
  return { kind: 'pixels', data: d, w: 1, h: 1 };
}

const images = new Map<string, HTMLImageElement>();
export function imageFor(m: MediaItem, onLoad: () => void): HTMLImageElement {
  let img = images.get(m.id);
  if (!img) {
    img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = onLoad;
    img.src = mediaUrl(m.path);
    images.set(m.id, img);
  }
  return img;
}

/** Build a GL layer for a non-video item (title, solid, image, adjustment). Returns undefined for video media. */
export function staticLayer(item: VisualItem, p: Project, media: MediaItem | undefined, onLoad: () => void): Layer | null | undefined {
  const c = item.clip;
  const base = baseLayer(item);
  if (c.kind === 'adjustment') return { ...base, source: null };
  if (c.kind === 'solid') return { ...base, key: 'solid:' + c.solidColor, source: solidSource(c.solidColor || '#000000'), fill: true };
  if (c.kind === 'title' && c.title) {
    const { canvas, key } = titleCanvas(c.title, p.width, p.height, item.typeChars);
    return { ...base, key: 'title:' + key, source: { kind: 'element', el: canvas, w: p.width, h: p.height }, dirty: false, fill: true };
  }
  if (media && media.kind === 'image') {
    const img = imageFor(media, onLoad);
    if (!img.complete || !img.naturalWidth) return null;
    return { ...base, key: 'img:' + media.id, source: { kind: 'element', el: img, w: img.naturalWidth, h: img.naturalHeight }, dirty: false };
  }
  return undefined;
}

export function baseLayer(item: VisualItem): Layer {
  const c = item.clip;
  // serial color nodes: the first active grade is drawn as usual, the rest as extra passes
  const chain = gradeChain(c);
  return {
    key: c.id + (item.role === 'outgoing' ? ':out' : ''),
    source: null,
    dirty: true,
    transform: c.transform,
    grade: chain[0] ?? (c.color.bypass ? c.color : { ...c.color, bypass: true }),
    nodes: chain.length > 1 ? chain.slice(1) : undefined,
    opacity: item.opacity,
    blend: c.blend,
    fadeColor: item.fadeColor,
    wipe: item.wipe,
    circle: item.circle,
    offset: item.offset,
    scaleMul: item.scaleMul,
    // keyer / stylize pre-pass (only when something is on, so other clips render exactly as before)
    keyer: isKeyerActive(c.keyer) ? c.keyer : undefined,
    vfx: isVfxActive(c.vfx) ? c.vfx : undefined,
  };
}

export type { Clip };
