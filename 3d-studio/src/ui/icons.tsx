// Small line icons drawn as inline SVG (original artwork for this app).
import React from 'react';
import { PrimitiveKind } from '../core/primitives';

const S = (p: { children: React.ReactNode; size?: number }) => (
  <svg width={p.size ?? 18} height={p.size ?? 18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
    {p.children}
  </svg>
);

export const Icon = {
  select: () => <S><path d="M5 3l14 8-6 1.5L10 19z" /></S>,
  move: () => <S><path d="M12 2v20M2 12h20M12 2l-3 3M12 2l3 3M12 22l-3-3M12 22l3-3M2 12l3-3M2 12l3 3M22 12l-3-3M22 12l-3 3" /></S>,
  rotate: () => <S><path d="M20 12a8 8 0 1 1-3-6.2" /><path d="M20 4v5h-5" /></S>,
  scale: () => <S><rect x="3" y="11" width="10" height="10" /><path d="M13 11l8-8M15 3h6v6" /></S>,
  workplane: () => <S><path d="M3 15l7-5h11l-7 5z" /><path d="M8 12.5l7 0M10 10l-3 5M14 10l-3 5M18 10l-3 5" opacity={0.5} /><path d="M12 3v5" /></S>,
  measure: () => <S><path d="M3 17L17 3l4 4L7 21z" /><path d="M7 13l2 2M10 10l2 2M13 7l2 2" /></S>,
  extrude: () => <S><path d="M4 16l8 4 8-4M4 16l8-4 8 4" /><path d="M12 12V3M9 6l3-3 3 3" /></S>,
  inset: () => <S><rect x="3" y="3" width="18" height="18" /><rect x="8" y="8" width="8" height="8" /></S>,
  bevel: () => <S><path d="M3 21V9l6-6h12" /><path d="M3 9h6V3" /></S>,
  loopcut: () => <S><rect x="3" y="5" width="18" height="14" /><path d="M12 5v14" strokeDasharray="2 2" /></S>,
  subdivide: () => <S><rect x="3" y="3" width="18" height="18" /><path d="M12 3v18M3 12h18" /></S>,
  trash: () => <S><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></S>,
  eye: () => <S><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></S>,
  eyeOff: () => <S><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3 3.6M6.5 6.6C3.8 8.4 2 12 2 12s4 7 10 7a9.6 9.6 0 0 0 4.4-1" /></S>,
  lock: () => <S><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></S>,
  unlock: () => <S><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 7.5-2" /></S>,
  cube: () => <S><path d="M12 2l9 5v10l-9 5-9-5V7z" /><path d="M12 22V12M21 7l-9 5-9-5" /></S>,
  light: () => <S><circle cx="12" cy="10" r="5" /><path d="M10 19h4M10 22h4M12 2v1" /></S>,
  camera: () => <S><rect x="2" y="7" width="14" height="12" rx="2" /><path d="M16 11l6-3v10l-6-3" /></S>,
  group: () => <S><path d="M3 7h7l2 2h9v11H3z" /></S>,
  wire: () => <S><circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" /></S>,
  solid: () => <S><circle cx="12" cy="12" r="9" fill="currentColor" opacity={0.5} /></S>,
  material: () => <S><circle cx="12" cy="12" r="9" /><circle cx="9" cy="9" r="2.5" fill="currentColor" /></S>,
  render: () => <S><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 1 0 18" fill="currentColor" opacity={0.6} /></S>,
  quad: () => <S><rect x="3" y="3" width="18" height="18" /><path d="M12 3v18M3 12h18" /></S>,
  single: () => <S><rect x="3" y="3" width="18" height="18" /></S>,
  magnet: () => <S><path d="M6 3v8a6 6 0 0 0 12 0V3" /><path d="M6 7h4M14 7h4" /></S>,
  xray: () => <S><rect x="3" y="3" width="12" height="12" /><rect x="9" y="9" width="12" height="12" strokeDasharray="2 2" /></S>,
  plus: () => <S><path d="M12 5v14M5 12h14" /></S>,
  chevron: () => <S><path d="M9 6l6 6-6 6" /></S>,
  down: () => <S><path d="M6 9l6 6 6-6" /></S>,
  vert: () => <S><path d="M4 18L12 6l8 12z" opacity={0.4} /><circle cx="12" cy="6" r="2.4" fill="currentColor" /></S>,
  edge: () => <S><path d="M4 18L12 6l8 12z" opacity={0.4} /><path d="M4 18L12 6" strokeWidth={3} /></S>,
  face: () => <S><path d="M4 18L12 6l8 12z" fill="currentColor" opacity={0.6} /></S>,
  hole: () => <S><rect x="3" y="3" width="18" height="18" strokeDasharray="3 2" /><path d="M7 7l10 10M17 7L7 17" opacity={0.5} /></S>,
  union: () => <S><circle cx="9" cy="12" r="6" /><circle cx="15" cy="12" r="6" /></S>,
  subtract: () => <S><circle cx="9" cy="12" r="6" /><circle cx="15" cy="12" r="6" strokeDasharray="2 2" /></S>,
  intersect: () => <S><circle cx="9" cy="12" r="6" opacity={0.4} /><circle cx="15" cy="12" r="6" opacity={0.4} /><path d="M12 7a6 6 0 0 1 0 10 6 6 0 0 1 0-10z" fill="currentColor" /></S>,
  undo: () => <S><path d="M9 14L4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-3" /></S>,
  redo: () => <S><path d="M15 14l5-5-5-5" /><path d="M20 9H9a5 5 0 0 0 0 10h3" /></S>,
  check: () => <S><path d="M5 12l5 5L20 7" /></S>,
  warn: () => <S><path d="M12 3l10 18H2z" /><path d="M12 10v4M12 17v.5" /></S>,
  frame: () => <S><path d="M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5" /><circle cx="12" cy="12" r="3" /></S>,
  play: () => <S><path d="M7 4l13 8-13 8z" fill="currentColor" /></S>,
  pause: () => <S><path d="M7 4v16M17 4v16" strokeWidth={3} /></S>,
  key: () => <S><path d="M12 3l9 9-9 9-9-9z" /></S>,
  printer: () => <S><path d="M6 9V3h12v6" /><rect x="3" y="9" width="18" height="8" rx="1" /><path d="M7 14h10v7H7z" /></S>,
};

/** Shape library thumbnails: simple shaded isometric drawings. */
export function ShapeIcon({ kind, size = 40 }: { kind: PrimitiveKind; size?: number }) {
  const top = '#8fb6f2', left = '#4f86d8', right = '#3567b4', st = '#1f2b3d';
  const p = { stroke: st, strokeWidth: 0.6, strokeLinejoin: 'round' as const };
  const body = (() => {
    switch (kind) {
      case 'box': return <><path d="M20 6l12 6-12 6-12-6z" fill={top} {...p} /><path d="M8 12v14l12 6V18z" fill={left} {...p} /><path d="M32 12v14l-12 6V18z" fill={right} {...p} /></>;
      case 'roundedBox': return <><path d="M20 6.5c1 0 11 5 11.5 5.8.5.8-10.5 6-11.5 6S8.5 13 8.5 12.3C9 11.5 19 6.5 20 6.5z" fill={top} {...p} /><path d="M8.5 12.5v13c0 1 11.5 6.5 11.5 6.5V18.5z" fill={left} {...p} /><path d="M31.5 12.5v13c0 1-11.5 6.5-11.5 6.5V18.5z" fill={right} {...p} /></>;
      case 'cylinder': return <><path d="M8 12v16c0 3.3 5.4 6 12 6s12-2.7 12-6V12z" fill={left} {...p} /><ellipse cx="20" cy="12" rx="12" ry="6" fill={top} {...p} /></>;
      case 'cone': return <><path d="M20 4L8 28c0 3.3 5.4 6 12 6s12-2.7 12-6z" fill={left} {...p} /><path d="M20 4l12 24c0 3.3-5.4 6-12 6z" fill={right} {...p} /></>;
      case 'sphere': return <><circle cx="20" cy="20" r="13" fill={left} {...p} /><ellipse cx="16" cy="15" rx="6" ry="4.5" fill={top} opacity={0.8} /></>;
      case 'icosphere': return <><path d="M20 6l12 7v14l-12 7-12-7V13z" fill={left} {...p} /><path d="M20 6l12 7-12 6-12-6z" fill={top} {...p} /><path d="M20 19v15M8 13l12 6 12-6" stroke={st} strokeWidth={0.6} fill="none" /></>;
      case 'torus': return <><ellipse cx="20" cy="21" rx="14" ry="9" fill={left} {...p} /><ellipse cx="20" cy="18" rx="14" ry="8" fill={top} {...p} /><ellipse cx="20" cy="18" rx="6" ry="3.2" fill="#1b1e24" {...p} /></>;
      case 'plane': return <path d="M20 12l14 7-14 7-14-7z" fill={top} {...p} />;
      case 'pyramid': return <><path d="M20 5L7 24l13 8z" fill={left} {...p} /><path d="M20 5l13 19-13 8z" fill={right} {...p} /></>;
      case 'wedge': return <><path d="M8 12v14l12 6V18z" fill={left} {...p} /><path d="M8 12l12 6 12 8-12-6z" fill={top} {...p} /><path d="M20 18v14l12-6z" fill={right} {...p} /></>;
      case 'tube': return <><path d="M8 12v16c0 3.3 5.4 6 12 6s12-2.7 12-6V12z" fill={left} {...p} /><ellipse cx="20" cy="12" rx="12" ry="6" fill={top} {...p} /><ellipse cx="20" cy="12" rx="7" ry="3.5" fill="#1b1e24" {...p} /></>;
      case 'star': return <path d="M20 5l4 9 10 1-7.5 6.5 2.5 10-9-5.5-9 5.5 2.5-10L6 15l10-1z" fill={top} {...p} />;
      case 'heart': return <path d="M20 33S6 24 6 14.5C6 10 9.5 7 13.5 7c3 0 5.2 1.8 6.5 4 1.3-2.2 3.5-4 6.5-4C30.5 7 34 10 34 14.5 34 24 20 33 20 33z" fill={left} {...p} />;
    }
  })();
  return <svg width={size} height={size} viewBox="0 0 40 40">{body}</svg>;
}
