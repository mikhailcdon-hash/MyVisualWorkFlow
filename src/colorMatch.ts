// Measures clip frames for the automatic color tools (math lives in colorMath.ts).
import type { Clip, Project } from './types';
import { api, mediaUrl } from './api';
import { sourceTime } from './model';
import { statsFromPixels, type FrameStats } from './colorMath';
export * from './colorMath';

/** Grab the clip's source frame at timeline time t (or its middle) and measure it. */
export async function clipStats(p: Project, c: Clip, t?: number): Promise<FrameStats | null> {
  const m = p.media.find((x) => x.id === c.mediaId);
  if (!m || (m.kind !== 'video' && m.kind !== 'image')) return null;
  let src = m.path;
  if (m.kind === 'video') {
    const tt = t != null && t >= c.start && t < c.start + c.duration ? t : c.start + c.duration / 2;
    src = await api.grabFrame(m.path, sourceTime(c, tt));
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = mediaUrl(src);
  await img.decode();
  const W = 256, H = Math.max(1, Math.round((256 * img.naturalHeight) / Math.max(1, img.naturalWidth)));
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, W, H);
  return statsFromPixels(ctx.getImageData(0, 0, W, H).data);
}
