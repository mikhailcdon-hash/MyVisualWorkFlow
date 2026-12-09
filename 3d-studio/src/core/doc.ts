// The document: everything that gets saved in a project file.

import { MeshData, Vec3 } from './mesh';
import { Modifier } from './modifiers';
import { PrimitiveKind } from './primitives';

export interface Transform {
  /** position in mm */
  p: Vec3;
  /** rotation in degrees (XYZ order) */
  r: Vec3;
  /** scale factors */
  s: Vec3;
}

export type LightType = 'point' | 'spot' | 'sun' | 'area';

export interface LightData {
  type: LightType;
  color: string;
  intensity: number;
  /** spot cone angle in degrees */
  angle: number;
  /** area light size in mm */
  size: number;
  castShadow: boolean;
}

export interface CameraData {
  fov: number;
}

export type ObjectKind = 'mesh' | 'light' | 'camera' | 'group';

export interface SceneObject {
  id: string;
  name: string;
  kind: ObjectKind;
  parent: string | null;
  t: Transform;
  visible: boolean;
  locked: boolean;
  /** mesh objects */
  mesh?: MeshData;
  /** set while the object is still a parametric shape (cleared once edited as a mesh) */
  prim?: { kind: PrimitiveKind; params: Record<string, number> };
  /** set while the object is editable 3D text */
  text?: import('./text').TextParams;
  smooth?: boolean;
  smoothAngle?: number;
  modifiers?: Modifier[];
  material?: string | null;
  /** Tinkercad-style "hole": subtracted from solids when grouped */
  hole?: boolean;
  light?: LightData;
  camera?: CameraData;
  /** keyframes: frame -> transform (animation basics) */
  keys?: { frame: number; t: Transform }[];
}

export interface Material {
  id: string;
  name: string;
  color: string;
  metalness: number;
  roughness: number;
  emissive: string;
  emissiveIntensity: number;
  opacity: number;
  /** glass-like transmission, 0..1 */
  transmission: number;
  ior: number;
  clearcoat: number;
}

export interface DocSettings {
  /** grid snap step in mm (0 = off) */
  snap: number;
  rotateSnap: number;
  /** print bed size in mm */
  bed: Vec3;
  background: string;
  environment: 'studio' | 'sunset' | 'night' | 'neutral';
  frameEnd: number;
  fps: number;
}

export interface Doc {
  version: 1;
  objects: Record<string, SceneObject>;
  /** top-level order for the outliner (children are ordered by their parents' child lists) */
  order: string[];
  materials: Record<string, Material>;
  settings: DocSettings;
}

export const identity = (): Transform => ({ p: [0, 0, 0], r: [0, 0, 0], s: [1, 1, 1] });

export function defaultMaterial(id: string, name = 'Material', color = '#4f8fe8'): Material {
  return {
    id, name, color, metalness: 0, roughness: 0.45, emissive: '#000000', emissiveIntensity: 0,
    opacity: 1, transmission: 0, ior: 1.5, clearcoat: 0,
  };
}

export function emptyDoc(): Doc {
  return {
    version: 1,
    objects: {},
    order: [],
    materials: {},
    settings: {
      snap: 1, rotateSnap: 15, bed: [220, 220, 250], background: '#1d2026', environment: 'studio',
      frameEnd: 120, fps: 24,
    },
  };
}

/** Children of an object (or roots for null), in outliner order. */
export function childrenOf(doc: Doc, parent: string | null): string[] {
  if (parent === null) return doc.order.filter((id) => doc.objects[id] && doc.objects[id].parent === null);
  return doc.order.filter((id) => doc.objects[id]?.parent === parent);
}

export function descendants(doc: Doc, id: string): string[] {
  const out: string[] = [];
  const walk = (p: string) => { for (const c of childrenOf(doc, p)) { out.push(c); walk(c); } };
  walk(id);
  return out;
}

export const PALETTE = ['#4f8fe8', '#e8644f', '#f2b134', '#4fc98a', '#a36be8', '#e85fa8', '#3fc1c9', '#9aa3ae'];
