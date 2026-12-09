// File formats: import and export of OBJ, STL, glTF/GLB, 3MF, PLY and the
// app's own project file (.facet).
//
// Conventions: the app works in millimetres with Z up (like 3D printers).
// STL and 3MF are also millimetres and Z-up, so they go straight through.
// glTF is metres and Y-up, so it is converted on the way in and out.
// OBJ has no units; we treat it as millimetres and Y-up (what most tools write).

import * as THREE from 'three';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { Doc, SceneObject, identity, defaultMaterial, emptyDoc } from '../core/doc';
import { MeshData, fromTriangles, trisToQuads, triangulate, transformMesh, triangulateFace, vget, mergeMeshes } from '../core/mesh';
import { evaluatedWorld } from '../core/evaluate';
import { worldMatrix } from '../core/xform';
import { meshObject, uid } from '../core/ops';

export type ExportFormat = 'stl' | 'obj' | 'glb' | '3mf' | 'ply';

const Y_UP_TO_Z_UP = new THREE.Matrix4().makeRotationX(Math.PI / 2);
const Z_UP_TO_Y_UP = new THREE.Matrix4().makeRotationX(-Math.PI / 2);

/** Meshes to export: selected objects or every visible mesh, in world space, holes left out. */
export function exportables(doc: Doc, ids: string[] | null): { o: SceneObject; mesh: MeshData }[] {
  const list = (ids && ids.length ? expandGroups(doc, ids) : Object.keys(doc.objects))
    .map((id) => doc.objects[id])
    .filter((o) => o && o.kind === 'mesh' && o.mesh && !o.hole && isVisible(doc, o.id));
  return list.map((o) => ({ o, mesh: evaluatedWorld(doc, o.id) }));
}

function expandGroups(doc: Doc, ids: string[]): string[] {
  const out = new Set<string>();
  const walk = (id: string) => {
    out.add(id);
    for (const o of Object.values(doc.objects)) if (o.parent === id) walk(o.id);
  };
  ids.forEach(walk);
  return [...out];
}

function isVisible(doc: Doc, id: string): boolean {
  let o: SceneObject | undefined = doc.objects[id];
  while (o) { if (!o.visible) return false; o = o.parent ? doc.objects[o.parent] : undefined; }
  return true;
}

// ------------------------------------------------------------------ STL

export function writeSTL(meshes: MeshData[], name = 'facet'): ArrayBuffer {
  const tris: number[] = [];
  for (const m of meshes) for (const f of m.f) for (const t of triangulateFace(m, f)) tris.push(...t.flatMap((i) => vget(m, i)));
  const n = tris.length / 9;
  const buf = new ArrayBuffer(84 + n * 50);
  const dv = new DataView(buf);
  const header = `Facet Studio export: ${name}`.slice(0, 79);
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, n, true);
  let o = 84;
  for (let t = 0; t < n; t++) {
    const a = new THREE.Vector3(tris[t * 9], tris[t * 9 + 1], tris[t * 9 + 2]);
    const b = new THREE.Vector3(tris[t * 9 + 3], tris[t * 9 + 4], tris[t * 9 + 5]);
    const c = new THREE.Vector3(tris[t * 9 + 6], tris[t * 9 + 7], tris[t * 9 + 8]);
    const nn = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    for (const v of [nn, a, b, c]) { dv.setFloat32(o, v.x, true); dv.setFloat32(o + 4, v.y, true); dv.setFloat32(o + 8, v.z, true); o += 12; }
    dv.setUint16(o, 0, true); o += 2;
  }
  return buf;
}

export function readSTL(data: ArrayBuffer): MeshData {
  const dv = new DataView(data);
  const isBinary = (() => {
    if (data.byteLength < 84) return false;
    const n = dv.getUint32(80, true);
    if (84 + n * 50 === data.byteLength) return true;
    const head = strFromU8(new Uint8Array(data, 0, Math.min(256, data.byteLength)));
    return !/^\s*solid[\s\S]*facet/.test(head);
  })();
  const pos: number[] = [];
  if (isBinary) {
    const n = dv.getUint32(80, true);
    let o = 84;
    for (let t = 0; t < n; t++) {
      o += 12;
      for (let k = 0; k < 9; k++) { pos.push(dv.getFloat32(o, true)); o += 4; }
      o += 2;
    }
  } else {
    const text = strFromU8(new Uint8Array(data));
    const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) pos.push(+m[1], +m[2], +m[3]);
  }
  return trisToQuads(fromTriangles(pos, null, 1e-4));
}

// ------------------------------------------------------------------ OBJ

export function writeOBJ(items: { name: string; mesh: MeshData }[]): string {
  const lines = ['# Facet Studio OBJ export (units: mm, Y up)'];
  let base = 1;
  for (const { name, mesh } of items) {
    const m = transformMesh(mesh, Z_UP_TO_Y_UP.elements);
    lines.push(`o ${name.replace(/\s+/g, '_')}`);
    for (let i = 0; i < m.v.length; i += 3) lines.push(`v ${r6(m.v[i])} ${r6(m.v[i + 1])} ${r6(m.v[i + 2])}`);
    for (const f of m.f) lines.push(`f ${f.map((i) => i + base).join(' ')}`);
    base += m.v.length / 3;
  }
  return lines.join('\n') + '\n';
}

const r6 = (x: number) => +x.toFixed(6);

/** OBJ reader that keeps polygons (quads, n-gons) and splits objects/groups. */
export function readOBJ(text: string): { name: string; mesh: MeshData }[] {
  const allV: number[] = [];
  const objects: { name: string; faces: number[][] }[] = [];
  let cur: { name: string; faces: number[][] } | null = null;
  const ensure = (name = 'Imported') => { if (!cur) { cur = { name, faces: [] }; objects.push(cur); } return cur; };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const parts = line.split(/\s+/);
    const tag = parts[0];
    if (tag === 'v') allV.push(+parts[1], +parts[2], +parts[3]);
    else if (tag === 'o' || tag === 'g') {
      const name = parts.slice(1).join(' ') || 'Object';
      if (cur && !(cur as any).faces.length) (cur as any).name = name;
      else { cur = { name, faces: [] }; objects.push(cur); }
    } else if (tag === 'f') {
      const nv = allV.length / 3;
      const idx = parts.slice(1).map((p) => {
        const i = parseInt(p.split('/')[0], 10);
        return i < 0 ? nv + i : i - 1;
      });
      if (idx.length >= 3) ensure().faces.push(idx);
    }
  }
  const out: { name: string; mesh: MeshData }[] = [];
  for (const o of objects) {
    if (!o.faces.length) continue;
    // compact vertices per object
    const map = new Map<number, number>();
    const v: number[] = [];
    const f = o.faces.map((face) => face.map((i) => {
      if (!map.has(i)) { map.set(i, v.length / 3); v.push(allV[i * 3], allV[i * 3 + 1], allV[i * 3 + 2]); }
      return map.get(i)!;
    }));
    out.push({ name: o.name, mesh: transformMesh({ v, f }, Y_UP_TO_Z_UP.elements) });
  }
  return out;
}

// ------------------------------------------------------------------ PLY (ascii export)

export function writePLY(meshes: MeshData[]): string {
  const m = mergeMeshes(meshes);
  const lines = ['ply', 'format ascii 1.0', 'comment Facet Studio (mm, Z up)', `element vertex ${m.v.length / 3}`, 'property float x', 'property float y', 'property float z', `element face ${m.f.length}`, 'property list uchar int vertex_indices', 'end_header'];
  for (let i = 0; i < m.v.length; i += 3) lines.push(`${r6(m.v[i])} ${r6(m.v[i + 1])} ${r6(m.v[i + 2])}`);
  for (const f of m.f) lines.push(`${f.length} ${f.join(' ')}`);
  return lines.join('\n') + '\n';
}

// ------------------------------------------------------------------ 3MF

export function write3MF(items: { name: string; mesh: MeshData; color?: string }[]): Uint8Array {
  const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]!));
  const colors = [...new Set(items.map((i) => (i.color ?? '#cccccc').toUpperCase()))];
  let objs = '';
  let build = '';
  items.forEach((it, k) => {
    const id = k + 2;
    const verts: string[] = [];
    for (let i = 0; i < it.mesh.v.length; i += 3) verts.push(`<vertex x="${r6(it.mesh.v[i])}" y="${r6(it.mesh.v[i + 1])}" z="${r6(it.mesh.v[i + 2])}"/>`);
    const tris: string[] = [];
    for (const f of it.mesh.f) for (const [a, b, c] of triangulateFace(it.mesh, f)) tris.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
    const ci = colors.indexOf((it.color ?? '#cccccc').toUpperCase());
    objs += `<object id="${id}" name="${esc(it.name)}" type="model" pid="1" pindex="${ci}"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object>`;
    build += `<item objectid="${id}"/>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Application">Facet Studio</metadata>
<resources><basematerials id="1">${colors.map((c, i) => `<base name="Color ${i + 1}" displaycolor="${c}FF"/>`).join('')}</basematerials>${objs}</resources>
<build>${build}</build>
</model>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  return zipSync({
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rels),
    '3D/3dmodel.model': strToU8(model),
  });
}

export function read3MF(data: ArrayBuffer): { name: string; mesh: MeshData; color?: string }[] {
  const files = unzipSync(new Uint8Array(data));
  const modelPath = Object.keys(files).find((p) => p.toLowerCase().endsWith('.model'));
  if (!modelPath) throw new Error('No 3D model inside this 3MF file');
  const xml = strFromU8(files[modelPath]);
  const docx = new DOMParser().parseFromString(xml, 'application/xml');
  const unit = docx.documentElement.getAttribute('unit') || 'millimeter';
  const scale = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 }[unit] ?? 1;
  const colorsById = new Map<string, string[]>();
  docx.querySelectorAll('basematerials').forEach((bm) => {
    colorsById.set(bm.getAttribute('id')!, [...bm.querySelectorAll('base')].map((b) => (b.getAttribute('displaycolor') || '#cccccc').slice(0, 7)));
  });
  const meshes = new Map<string, { name: string; mesh: MeshData; color?: string }>();
  docx.querySelectorAll('object').forEach((ob) => {
    const meshEl = ob.querySelector('mesh');
    if (!meshEl) return;
    const v: number[] = [];
    meshEl.querySelectorAll('vertex').forEach((x) => v.push(+x.getAttribute('x')! * scale, +x.getAttribute('y')! * scale, +x.getAttribute('z')! * scale));
    const f: number[][] = [];
    meshEl.querySelectorAll('triangle').forEach((t) => f.push([+t.getAttribute('v1')!, +t.getAttribute('v2')!, +t.getAttribute('v3')!]));
    const pid = ob.getAttribute('pid'), pindex = +(ob.getAttribute('pindex') || 0);
    const color = pid && colorsById.get(pid)?.[pindex];
    meshes.set(ob.getAttribute('id')!, { name: ob.getAttribute('name') || `Object ${ob.getAttribute('id')}`, mesh: trisToQuads({ v, f }), color: color || undefined });
  });
  // apply build item transforms
  const out: { name: string; mesh: MeshData; color?: string }[] = [];
  const items = [...docx.querySelectorAll('build > item')];
  if (!items.length) return [...meshes.values()];
  for (const it of items) {
    const m = meshes.get(it.getAttribute('objectid')!);
    if (!m) continue;
    const tr = it.getAttribute('transform');
    if (tr) {
      const n = tr.trim().split(/\s+/).map(Number);
      if (n.length === 12) {
        const e = [n[0], n[1], n[2], 0, n[3], n[4], n[5], 0, n[6], n[7], n[8], 0, n[9] * scale, n[10] * scale, n[11] * scale, 1];
        out.push({ ...m, mesh: transformMesh(m.mesh, e) });
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

// ------------------------------------------------------------------ glTF / GLB

export async function writeGLB(doc: Doc, ids: string[] | null): Promise<ArrayBuffer> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const root = new THREE.Group();
  root.name = 'Facet';
  // Z-up mm -> Y-up metres
  root.applyMatrix4(new THREE.Matrix4().makeScale(0.001, 0.001, 0.001).multiply(Z_UP_TO_Y_UP));
  for (const { o, mesh } of exportables(doc, ids)) {
    const t = triangulate(mesh, !!o.smooth, o.smoothAngle ?? 40);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(t.positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(t.normals, 3));
    const mat = o.material ? doc.materials[o.material] : undefined;
    const m = new THREE.MeshPhysicalMaterial({
      name: mat?.name ?? 'Default', color: mat?.color ?? '#cccccc', metalness: mat?.metalness ?? 0, roughness: mat?.roughness ?? 0.5,
      emissive: new THREE.Color(mat?.emissive ?? '#000000'), emissiveIntensity: mat?.emissiveIntensity ?? 0,
      transmission: mat?.transmission ?? 0, ior: mat?.ior ?? 1.5, clearcoat: mat?.clearcoat ?? 0,
      transparent: (mat?.opacity ?? 1) < 1, opacity: mat?.opacity ?? 1,
    });
    const mesh3 = new THREE.Mesh(g, m);
    mesh3.name = o.name;
    root.add(mesh3);
  }
  const exporter = new GLTFExporter();
  const res = await exporter.parseAsync(root, { binary: true });
  return res as ArrayBuffer;
}

export async function readGLTF(data: ArrayBuffer): Promise<{ name: string; mesh: MeshData; color?: string; metalness?: number; roughness?: number }[]> {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(data, '');
  const out: { name: string; mesh: MeshData; color?: string; metalness?: number; roughness?: number }[] = [];
  gltf.scene.updateMatrixWorld(true);
  // metres Y-up -> mm Z-up
  const conv = new THREE.Matrix4().makeScale(1000, 1000, 1000).premultiply(Y_UP_TO_Z_UP);
  gltf.scene.traverse((c: any) => {
    if (!c.isMesh) return;
    const geo = c.geometry as THREE.BufferGeometry;
    const pos = geo.getAttribute('position');
    if (!pos) return;
    const arr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { arr[i * 3] = pos.getX(i); arr[i * 3 + 1] = pos.getY(i); arr[i * 3 + 2] = pos.getZ(i); }
    const idx = geo.getIndex();
    let m = fromTriangles(arr, idx ? Array.from(idx.array) : null, 1e-7);
    m = transformMesh(m, conv.clone().multiply(c.matrixWorld).elements);
    m = trisToQuads(m);
    const mat = Array.isArray(c.material) ? c.material[0] : c.material;
    out.push({ name: c.name || 'Mesh', mesh: m, color: mat?.color ? '#' + mat.color.getHexString() : undefined, metalness: mat?.metalness, roughness: mat?.roughness });
  });
  return out;
}

// ------------------------------------------------------------------ PLY import

export async function readPLY(data: ArrayBuffer): Promise<MeshData> {
  const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js');
  const geo = new PLYLoader().parse(data);
  const pos = geo.getAttribute('position');
  const idx = geo.getIndex();
  return trisToQuads(fromTriangles(pos.array as Float32Array, idx ? Array.from(idx.array) : null, 1e-5));
}

// ------------------------------------------------------------------ project files

export const PROJECT_EXT = 'facet';

export function serializeProject(doc: Doc): string {
  // round vertex positions a little to keep files small and stable
  const objects: Record<string, SceneObject> = {};
  for (const [id, o] of Object.entries(doc.objects)) {
    objects[id] = o.mesh ? { ...o, mesh: { v: o.mesh.v.map((x) => Math.round(x * 1e5) / 1e5), f: o.mesh.f } } : o;
  }
  return JSON.stringify({ app: 'Facet Studio', format: 1, savedAt: new Date().toISOString(), doc: { ...doc, objects } });
}

export function parseProject(text: string): Doc {
  const data = JSON.parse(text);
  if (!data || !data.doc || !data.doc.objects) throw new Error('This is not a Facet Studio project file');
  const base = emptyDoc();
  const doc: Doc = { ...base, ...data.doc, settings: { ...base.settings, ...(data.doc.settings || {}) } };
  // make sure every object has the expected fields
  for (const o of Object.values(doc.objects)) {
    o.t = o.t ?? identity();
    o.visible = o.visible ?? true;
    o.locked = o.locked ?? false;
    if (o.kind === 'mesh') o.modifiers = o.modifiers ?? [];
  }
  doc.order = (doc.order ?? Object.keys(doc.objects)).filter((id) => doc.objects[id]);
  for (const id of Object.keys(doc.objects)) if (!doc.order.includes(id)) doc.order.push(id);
  return doc;
}

// ------------------------------------------------------------------ high level

export interface ImportResult { objects: SceneObject[]; materials: ReturnType<typeof defaultMaterial>[] }

export async function importFile(name: string, data: ArrayBuffer): Promise<ImportResult> {
  const ext = name.toLowerCase().split('.').pop() || '';
  const base = name.replace(/\.[^.]+$/, '');
  const objects: SceneObject[] = [];
  const materials: ReturnType<typeof defaultMaterial>[] = [];
  const addColored = (n: string, mesh: MeshData, color?: string, metalness?: number, roughness?: number) => {
    const o = meshObject(n, mesh, identity());
    if (color) {
      const mat = defaultMaterial(uid('mat'), `${n} material`, color);
      if (metalness !== undefined) mat.metalness = metalness;
      if (roughness !== undefined) mat.roughness = roughness;
      materials.push(mat);
      o.material = mat.id;
    }
    objects.push(o);
  };
  if (ext === 'stl') addColored(base, readSTL(data));
  else if (ext === 'obj') for (const it of readOBJ(strFromU8(new Uint8Array(data)))) addColored(it.name === 'Imported' ? base : it.name, it.mesh);
  else if (ext === 'glb' || ext === 'gltf') for (const it of await readGLTF(data)) addColored(it.name, it.mesh, it.color, it.metalness, it.roughness);
  else if (ext === '3mf') for (const it of read3MF(data)) addColored(it.name, it.mesh, it.color);
  else if (ext === 'ply') addColored(base, await readPLY(data));
  else if (ext === 'svg') {
    const { svgMesh } = await import('./svg');
    addColored(base, svgMesh(strFromU8(new Uint8Array(data))), '#e8eaef');
  }
  else throw new Error(`Unsupported file type: .${ext}`);
  return { objects, materials };
}

export async function exportScene(doc: Doc, ids: string[] | null, format: ExportFormat): Promise<{ data: ArrayBuffer | Uint8Array | string; mime: string }> {
  const items = exportables(doc, ids);
  if (!items.length) throw new Error('Nothing to export: no visible solid meshes');
  switch (format) {
    case 'stl': return { data: writeSTL(items.map((i) => i.mesh)), mime: 'model/stl' };
    case 'obj': return { data: writeOBJ(items.map((i) => ({ name: i.o.name, mesh: i.mesh }))), mime: 'text/plain' };
    case 'ply': return { data: writePLY(items.map((i) => i.mesh)), mime: 'text/plain' };
    case '3mf': return { data: write3MF(items.map((i) => ({ name: i.o.name, mesh: i.mesh, color: i.o.material ? doc.materials[i.o.material]?.color : undefined }))), mime: 'model/3mf' };
    case 'glb': return { data: await writeGLB(doc, ids), mime: 'model/gltf-binary' };
  }
}

export { worldMatrix };
