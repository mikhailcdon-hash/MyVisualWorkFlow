// SVG import: filled shapes (and closed outlines) become an extruded solid.
// Sized to fit 60 mm by default; scale it like any other object afterwards.
import * as THREE from 'three';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';
import { MeshData } from '../core/mesh';
import { extrudeLoops, simplifyLoop } from '../core/text';

type Pt = [number, number];

export function svgLoops(text: string): Pt[][] {
  const data = new SVGLoader().parse(text);
  const loops: Pt[][] = [];
  const clean = (pts: THREE.Vector2[]): Pt[] => {
    const out: Pt[] = [];
    for (const p of pts) {
      const q: Pt = [p.x, -p.y]; // SVG y points down
      const last = out[out.length - 1];
      if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > 1e-6) out.push(q);
    }
    if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 1e-6) out.pop();
    return out;
  };
  for (const path of data.paths) {
    const style = (path.userData as any)?.style ?? {};
    const filled = style.fill !== undefined && style.fill !== 'none' && style.fill !== 'transparent';
    if (filled) {
      for (const shape of SVGLoader.createShapes(path)) {
        const outer = clean(shape.getPoints(12));
        if (outer.length >= 3) loops.push(outer);
        for (const h of shape.holes) { const hl = clean(h.getPoints(12)); if (hl.length >= 3) loops.push(hl); }
      }
    } else {
      // outline only: use its closed sub-paths as shapes
      for (const sp of path.subPaths) {
        const pts = sp.getPoints(12);
        if (pts.length > 2 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-3) { const l = clean(pts); if (l.length >= 3) loops.push(l); }
      }
    }
  }
  return loops;
}

/** Extrude an SVG into a closed mesh centred on the origin, longest side = size mm. */
export function svgMesh(text: string, size = 60, depth = 5): MeshData {
  let loops = svgLoops(text);
  if (!loops.length) throw new Error('No filled shapes or closed outlines found in this SVG');
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const l of loops) for (const [x, y] of l) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const k = size / Math.max(maxX - minX, maxY - minY, 1e-9);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  loops = loops
    .map((l) => simplifyLoop(l.map(([x, y]) => [(x - cx) * k, (y - cy) * k] as Pt), 0.02))
    .filter((l) => l.length >= 3);
  return extrudeLoops(loops, depth);
}
