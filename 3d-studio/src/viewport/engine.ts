// The 3D viewport: draws the scene with three.js, handles camera navigation,
// picking, the move/rotate/scale gizmo, edit-mode overlays, box selection,
// measuring and drag-and-drop of new shapes.

import * as THREE from 'three';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { useApp, AppState, EditSel, emptyEditSel, DocDraft as DocDraftCls } from '../core/store';
import { Doc, SceneObject, Material, descendants } from '../core/doc';
import { wallThickness, thicknessColor } from '../core/analysis';
import { proportionalTransform } from '../core/meshops';
import { MeshData, triangulate, buildEdges, edgeKey, edgeFromKey, vget, transformMesh, bounds, faceCenter } from '../core/mesh';
import { evaluated, evaluatedWorld } from '../core/evaluate';
import { localMatrix, setWorld, worldMatrix } from '../core/xform';
import * as Ops from '../core/ops';
import { CameraRig, NavMode } from './controls';
import { createGrid, gridCellFor } from './grid';
import { PrimitiveKind } from '../core/primitives';
import { SculptSession } from './sculpt';

(THREE.BufferGeometry.prototype as any).computeBoundsTree = computeBoundsTree;
(THREE.BufferGeometry.prototype as any).disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

interface Entry {
  obj: THREE.Object3D;
  mesh?: THREE.Mesh;
  outline?: THREE.LineSegments;
  cap?: THREE.Mesh;
  geoSrc?: MeshData;
  geoKey?: string;
  matKey?: string;
  light?: THREE.Light;
  helper?: THREE.Object3D;
  kind: SceneObject['kind'];
}

interface View { rig: CameraRig; x: number; y: number; w: number; h: number; name: string }

const SELECT_COLOR = new THREE.Color('#ff9a2e');
const ACTIVE_COLOR = new THREE.Color('#ffc46b');
const EDIT_SEL = new THREE.Color('#ff9a2e');

export class Engine {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  root = new THREE.Group();
  overlay = new THREE.Group();
  container: HTMLElement;
  canvas: HTMLCanvasElement;
  rigs: CameraRig[];
  views: View[] = [];
  activeView = 0;
  entries = new Map<string, Entry>();
  grid = createGrid();
  /** marks a custom workplane on the face it sits on */
  wpDecal = createGrid(true);
  bed: THREE.LineSegments;
  gizmo: TransformControls;
  pivot = new THREE.Object3D();
  envMap: THREE.Texture | null = null;
  defaultLights = new THREE.Group();
  shadowCatcher: THREE.Mesh;
  navMode: NavMode = 'auto';
  private unsub: () => void;
  private needsRender = true;
  private raf = 0;
  private lastState: AppState | null = null;
  private selBox: HTMLDivElement;
  private labels: HTMLDivElement;
  private dragStart: { x: number; y: number; button: number; nav: 'orbit' | 'pan' | 'zoom' | null; moved: boolean; shift: boolean; alt: boolean; ctrl: boolean } | null = null;
  private gizmoStart: { pivot: THREE.Matrix4; worlds: Map<string, THREE.Matrix4>; mesh?: MeshData; verts?: number[]; objWorld?: THREE.Matrix4 } | null = null;
  private editPickMesh: THREE.Mesh | null = null;
  private editOverlay = new THREE.Group();
  private editKey = '';
  private editEdges: [number, number][] = [];
  private hoverEdge: [number, number] | null = null;
  private hoverLine: THREE.Line;
  private measurePts: THREE.Vector3[] = [];
  private measureGroup = new THREE.Group();
  materials = new Map<string, THREE.Material>();
  onFrame?: () => void;

  constructor(container: HTMLElement) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.localClippingEnabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.autoClear = false;
    this.canvas = this.renderer.domElement;
    this.canvas.tabIndex = 0;
    this.canvas.className = 'viewport-canvas';
    container.appendChild(this.canvas);

    this.selBox = document.createElement('div');
    this.selBox.className = 'select-box';
    container.appendChild(this.selBox);
    this.labels = document.createElement('div');
    this.labels.className = 'vp-labels';
    container.appendChild(this.labels);

    const aspect = container.clientWidth / Math.max(1, container.clientHeight);
    this.rigs = [new CameraRig(aspect), new CameraRig(aspect), new CameraRig(aspect), new CameraRig(aspect)];
    this.rigs[1].setView(new THREE.Vector3(0, 0, 1), 'Top', true);
    this.rigs[2].setView(new THREE.Vector3(0, -1, 0), 'Front', true);
    this.rigs[3].setView(new THREE.Vector3(1, 0, 0), 'Right', true);
    for (const r of this.rigs.slice(1)) r.locked = true;

    // scene setup
    this.scene.add(this.root, this.overlay, this.grid, this.wpDecal, this.defaultLights);
    this.wpDecal.visible = false;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    const hemi = new THREE.HemisphereLight('#dfe8ff', '#3a3530', 1.4);
    hemi.position.set(0, 0, 1);
    const key = new THREE.DirectionalLight('#ffffff', 1.6);
    key.position.set(-1, -2, 3);
    const fill = new THREE.DirectionalLight('#bcd0ff', 0.5);
    fill.position.set(2, 1, 1);
    this.defaultLights.add(hemi, key, fill);
    this.defaultLights.name = '__defaultLights';

    // a soft shadow under objects in render mode
    this.shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.ShadowMaterial({ opacity: 0.25 }));
    this.shadowCatcher.receiveShadow = true;
    this.shadowCatcher.visible = false;
    this.shadowCatcher.raycast = () => {};
    this.scene.add(this.shadowCatcher);

    // print bed outline
    this.bed = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#5a8dd6', transparent: true, opacity: 0.8 }));
    this.bed.raycast = () => {};
    this.scene.add(this.bed);

    this.scene.add(this.editOverlay, this.measureGroup);
    this.hoverLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#ffe066', depthTest: false, linewidth: 2 }));
    this.hoverLine.renderOrder = 10;
    this.hoverLine.visible = false;
    this.scene.add(this.hoverLine);

    // gizmo
    this.gizmo = new TransformControls(this.rigs[0].camera, this.canvas);
    this.gizmo.setSize(0.9);
    (this.gizmo as any)._getPointer = (event: PointerEvent) => this.ndcFor(event, this.activeView);
    this.scene.add(this.pivot);
    this.gizmo.attach(this.pivot);
    const helper = this.gizmo.getHelper();
    helper.name = '__gizmo';
    this.scene.add(helper);
    // remove the free-move centre handle: pressing on the object itself slides it
    // along the workplane instead (more predictable than moving in screen space)
    const gz = (this.gizmo as any)._gizmo;
    for (const group of [gz.gizmo.translate, gz.picker.translate]) {
      for (const c of [...group.children]) if (c.name === 'XYZ') group.remove(c);
    }
    this.gizmo.addEventListener('mouseDown', () => this.onGizmoStart());
    this.gizmo.addEventListener('objectChange', () => this.onGizmoChange());
    this.gizmo.addEventListener('mouseUp', () => this.onGizmoEnd());

    // events
    container.addEventListener('pointermove', this.onCapturePointerMove, true);
    container.addEventListener('pointerdown', this.onCapturePointerDown, true);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.canvas.addEventListener('dblclick', this.onDblClick);
    container.addEventListener('dragover', (e) => { if ((e.dataTransfer?.types.includes('application/x-facet-shape') || e.dataTransfer?.types.includes('application/x-facet-part'))) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    container.addEventListener('drop', this.onDrop);
    new ResizeObserver(() => this.resize()).observe(container);

    this.unsub = useApp.subscribe((s) => this.onState(s));
    this.onState(useApp.getState());
    this.resize();
    this.loop();
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.unsub();
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.gizmo.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }

  invalidate() { this.needsRender = true; }

  // ------------------------------------------------------------ layout

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.layoutViews();
    this.invalidate();
  }

  layoutViews() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    const s = useApp.getState();
    if (s.layout === 'quad') {
      const hw = Math.floor(w / 2), hh = Math.floor(h / 2);
      // order: top-left Top, top-right Perspective, bottom-left Front, bottom-right Right
      this.views = [
        { rig: this.rigs[0], x: hw, y: 0, w: w - hw, h: hh, name: 'Perspective' },
        { rig: this.rigs[1], x: 0, y: 0, w: hw, h: hh, name: 'Top' },
        { rig: this.rigs[2], x: 0, y: hh, w: hw, h: h - hh, name: 'Front' },
        { rig: this.rigs[3], x: hw, y: hh, w: w - hw, h: h - hh, name: 'Right' },
      ];
    } else {
      this.views = [{ rig: this.rigs[0], x: 0, y: 0, w, h, name: this.rigs[0].viewName }];
    }
    for (const v of this.views) v.rig.setAspect(v.w / Math.max(1, v.h));
    if (this.activeView >= this.views.length) this.activeView = 0;
    this.gizmo.camera = this.views[this.activeView].rig.camera;
  }

  get mainRig() { return this.rigs[0]; }

  private viewAt(clientX: number, clientY: number): number {
    const r = this.canvas.getBoundingClientRect();
    const x = clientX - r.left, y = clientY - r.top;
    for (let i = 0; i < this.views.length; i++) {
      const v = this.views[i];
      if (x >= v.x && x < v.x + v.w && y >= v.y && y < v.y + v.h) return i;
    }
    return 0;
  }

  private ndcFor(e: { clientX: number; clientY: number; button?: number }, viewIndex: number) {
    const r = this.canvas.getBoundingClientRect();
    const v = this.views[viewIndex] ?? this.views[0];
    return {
      x: ((e.clientX - r.left - v.x) / v.w) * 2 - 1,
      y: -((e.clientY - r.top - v.y) / v.h) * 2 + 1,
      button: e.button ?? 0,
    };
  }

  private raycaster = new THREE.Raycaster();
  private rayFrom(e: { clientX: number; clientY: number }, viewIndex = this.activeView) {
    const p = this.ndcFor(e, viewIndex);
    this.raycaster.setFromCamera(new THREE.Vector2(p.x, p.y), this.views[viewIndex].rig.camera);
    this.raycaster.params.Line = { threshold: 1 };
    return this.raycaster;
  }

  private setActiveView(i: number) {
    if (this.activeView === i) return;
    this.activeView = i;
    this.gizmo.camera = this.views[i].rig.camera;
    this.invalidate();
  }

  // ------------------------------------------------------------ state sync

  private onState(s: AppState) {
    const prev = this.lastState;
    this.lastState = s;
    if (!prev || prev.layout !== s.layout) this.layoutViews();
    if (!prev || prev.doc !== s.doc || prev.shading !== s.shading || prev.selected !== s.selected || prev.active !== s.active || prev.mode !== s.mode || prev.xray !== s.xray) {
      this.syncScene(s);
    }
    if (!prev || prev.doc !== s.doc || prev.mode !== s.mode || prev.editSel !== s.editSel || prev.selMode !== s.selMode || prev.active !== s.active || prev.xray !== s.xray) {
      this.syncEditOverlay(s);
    }
    if (!prev || prev.tool !== s.tool || prev.selected !== s.selected || prev.doc !== s.doc || prev.mode !== s.mode || prev.editSel !== s.editSel || prev.snapOn !== s.snapOn) {
      this.syncGizmo(s);
    }
    if (!prev || prev.showGrid !== s.showGrid || prev.showBed !== s.showBed || prev.doc.settings !== s.doc.settings) {
      this.grid.visible = s.showGrid;
      this.wpDecal.visible = !!s.workplane && s.showGrid;
      this.syncBed(s);
    }
    if (!prev || prev.measure !== s.measure) this.syncMeasure(s);
    if (!prev || prev.section !== s.section) this.syncSection(s);
    if (!prev || prev.thickView !== s.thickView || (s.thickView && prev.doc !== s.doc)) this.syncHeat(s);
    if (!prev || prev.workplane !== s.workplane) {
      this.grid.matrix.copy(this.wpMatrix(s)).multiply(new THREE.Matrix4().makeScale(20000, 20000, 1));
      this.grid.matrixWorldNeedsUpdate = true;
      this.wpDecal.matrix.copy(this.grid.matrix);
      this.wpDecal.matrixWorldNeedsUpdate = true;
      this.wpDecal.visible = !!s.workplane && s.showGrid;
    }
    if (!prev || prev.doc !== s.doc || prev.mode !== s.mode || prev.active !== s.active || prev.shading !== s.shading) this.syncSculpt(s);
    this.invalidate();
  }

  // ------------------------------------------------------------ workplane
  /** World matrix of the current workplane (identity = the normal XY grid). */
  wpMatrix(s: AppState = useApp.getState()): THREE.Matrix4 {
    const wp = s.workplane;
    if (!wp) return new THREE.Matrix4();
    const z = new THREE.Vector3(...wp.n).normalize();
    const x = new THREE.Vector3(...wp.x).normalize();
    const y = new THREE.Vector3().crossVectors(z, x);
    return new THREE.Matrix4().makeBasis(x, y, z).setPosition(...wp.o);
  }

  /** Make a workplane on a surface point: X follows world X (or Y when the face looks along X). */
  static workplaneFrom(point: THREE.Vector3, normal: THREE.Vector3) {
    const n = normal.clone().normalize();
    let ref = new THREE.Vector3(1, 0, 0);
    if (Math.abs(n.dot(ref)) > 0.9) ref = new THREE.Vector3(0, 1, 0);
    const x = ref.sub(n.clone().multiplyScalar(ref.dot(n))).normalize();
    const r = (v: number) => Math.round(v * 1e6) / 1e6;
    return { o: point.toArray().map(r) as [number, number, number], n: n.toArray().map(r) as [number, number, number], x: x.toArray().map(r) as [number, number, number] };
  }

  /** Point on the workplane under the cursor, snapped to the workplane grid. */
  private workplanePoint(rc: THREE.Raycaster, snap: number): THREE.Vector3 | null {
    const m = this.wpMatrix();
    const n = new THREE.Vector3().setFromMatrixColumn(m, 2);
    const o = new THREE.Vector3().setFromMatrixPosition(m);
    const p = new THREE.Vector3();
    if (!rc.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, o), p)) return null;
    const local = p.applyMatrix4(m.clone().invert());
    if (snap > 0) { local.x = Math.round(local.x / snap) * snap; local.y = Math.round(local.y / snap) * snap; }
    local.z = 0;
    return local.applyMatrix4(m);
  }

  // ------------------------------------------------------------ wall-thickness heat map
  private heat = new THREE.Group();
  private heatCache = new Map<string, { src: MeshData; min: number; mesh: THREE.Mesh }>();

  private syncHeat(s: AppState) {
    if (!this.heat.parent) this.scene.add(this.heat);
    const on = s.thickView;
    const keep = new Set<string>();
    if (on) {
      for (const id of Object.keys(s.doc.objects)) {
        const o = s.doc.objects[id];
        if (o.kind !== 'mesh' || !o.mesh || o.hole || !isVisibleObj(s.doc, id)) continue;
        const src = evaluatedWorld(s.doc, id);
        keep.add(id);
        const c = this.heatCache.get(id);
        if (c && c.src === src && c.min === on) continue;
        if (c) { this.heat.remove(c.mesh); c.mesh.geometry.dispose(); }
        const th = wallThickness(src);
        if (!th) continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(th.positions, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(th.normals, 3));
        const col = new Float32Array(th.positions.length);
        const tmp = new THREE.Color();
        for (let i = 0; i < th.perTri.length; i++) {
          thicknessColor(th.perTri[i], on, tmp);
          for (let k = 0; k < 3; k++) { col[i * 9 + k * 3] = tmp.r; col[i * 9 + k * 3 + 1] = tmp.g; col[i * 9 + k * 3 + 2] = tmp.b; }
        }
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        const mesh = new THREE.Mesh(g, this.heatMat);
        mesh.raycast = () => {};
        mesh.renderOrder = 1;
        this.heat.add(mesh);
        this.heatCache.set(id, { src, min: on, mesh });
      }
    }
    for (const [id, c] of this.heatCache) if (!keep.has(id)) { this.heat.remove(c.mesh); c.mesh.geometry.dispose(); this.heatCache.delete(id); }
    this.invalidate();
  }
  private heatMat = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });

  // ------------------------------------------------------------ section view
  /** cutting plane for the section view (shared by every model material) */
  readonly clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  private clipOn = false;
  private capMats = new Map<string, THREE.Material>();

  private syncSection(s: AppState) {
    const sec = s.section;
    const on = !!sec;
    if (sec) {
      const n = new THREE.Vector3(sec.axis === 'x' ? 1 : 0, sec.axis === 'y' ? 1 : 0, sec.axis === 'z' ? 1 : 0);
      // keep the part below `pos` (or above when flipped)
      if (sec.flip) this.clipPlane.set(n, -sec.pos);
      else this.clipPlane.set(n.negate(), sec.pos);
    }
    if (on !== this.clipOn) {
      this.clipOn = on;
      const all = [...this.materials.values(), ...this.capMats.values(), this.heatMat];
      for (const m of all) { m.clippingPlanes = on ? [this.clipPlane] : null; m.needsUpdate = true; }
      if (this.lastState) this.syncScene(this.lastState);
    }
    this.invalidate();
  }

  private capFor(color: string): THREE.Material {
    let m = this.capMats.get(color);
    if (!m) {
      const c = new THREE.Color(color).multiplyScalar(0.6);
      m = new THREE.MeshBasicMaterial({ color: c, side: THREE.BackSide, clippingPlanes: [this.clipPlane] });
      this.capMats.set(color, m);
    }
    return m;
  }

  private matFor(doc: Doc, o: SceneObject, shading: AppState['shading']): THREE.Material {
    const mat = this.matForRaw(doc, o, shading);
    const want = this.clipOn ? 1 : 0;
    if ((mat.clippingPlanes?.length ?? 0) !== want) { mat.clippingPlanes = this.clipOn ? [this.clipPlane] : null; mat.needsUpdate = true; }
    return mat;
  }

  private matForRaw(doc: Doc, o: SceneObject, shading: AppState['shading']): THREE.Material {
    const m: Material | undefined = o.material ? doc.materials[o.material] : undefined;
    const color = m?.color ?? '#9aa3ae';
    if (o.hole) {
      const key = `hole|${shading}`;
      let mat = this.materials.get(key);
      if (!mat) {
        mat = new THREE.MeshStandardMaterial({ color: '#8d96a3', transparent: true, opacity: 0.35, depthWrite: false, roughness: 0.8, side: THREE.DoubleSide });
        this.materials.set(key, mat);
      }
      return mat;
    }
    if (shading === 'wire') {
      const key = `wire|${color}`;
      let mat = this.materials.get(key);
      if (!mat) { mat = new THREE.MeshBasicMaterial({ color, wireframe: true }); this.materials.set(key, mat); }
      return mat;
    }
    if (shading === 'solid') {
      const key = `solid|${color}|${m?.opacity ?? 1}`;
      let mat = this.materials.get(key);
      if (!mat) {
        mat = new THREE.MeshStandardMaterial({
          color, roughness: 0.62, metalness: 0.0, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
          transparent: (m?.opacity ?? 1) < 1, opacity: m?.opacity ?? 1,
        });
        this.materials.set(key, mat);
      }
      return mat;
    }
    const key = `pbr|${JSON.stringify(m ?? {})}`;
    let mat = this.materials.get(key);
    if (!mat) {
      const pm = new THREE.MeshPhysicalMaterial({
        color, metalness: m?.metalness ?? 0, roughness: m?.roughness ?? 0.5,
        emissive: new THREE.Color(m?.emissive ?? '#000000'), emissiveIntensity: m?.emissiveIntensity ?? 0,
        transparent: (m?.opacity ?? 1) < 1, opacity: m?.opacity ?? 1,
        transmission: m?.transmission ?? 0, ior: m?.ior ?? 1.5, thickness: (m?.transmission ?? 0) > 0 ? 10 : 0,
        clearcoat: m?.clearcoat ?? 0,
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      });
      mat = pm;
      this.materials.set(key, mat);
    }
    return mat;
  }

  private syncScene(s: AppState) {
    const doc = s.doc;
    // remove stale
    for (const [id, e] of this.entries) {
      if (!doc.objects[id] || doc.objects[id].kind !== e.kind) {
        e.obj.parent?.remove(e.obj);
        e.mesh?.geometry.dispose();
        e.outline?.geometry.dispose();
        this.entries.delete(id);
      }
    }
    const selected = new Set(s.selected);
    const userLights = s.shading === 'material' || s.shading === 'render';
    let anyUserLight = false;
    for (const id of doc.order) {
      const o = doc.objects[id];
      if (!o) continue;
      let e = this.entries.get(id);
      if (!e) {
        const obj = o.kind === 'group' ? new THREE.Group() : new THREE.Object3D();
        obj.matrixAutoUpdate = false;
        obj.userData.id = id;
        e = { obj, kind: o.kind };
        this.entries.set(id, e);
      }
      // hierarchy
      const parentObj = o.parent && this.entries.get(o.parent) ? this.entries.get(o.parent)!.obj : this.root;
      if (e.obj.parent !== parentObj) parentObj.add(e.obj);
      localMatrix(o.t, e.obj.matrix);
      e.obj.matrixWorldNeedsUpdate = true;
      e.obj.visible = o.visible;
      e.obj.userData.locked = o.locked;

      if (o.kind === 'mesh' && o.mesh) {
        const ev = evaluated(doc, id);
        const geoKey = `${o.smooth ? 1 : 0}|${o.smoothAngle ?? 40}`;
        if (!e.mesh || e.geoSrc !== ev || e.geoKey !== geoKey) {
          const geo = this.buildGeometry(ev, !!o.smooth, o.smoothAngle ?? 40);
          if (!e.mesh) {
            e.mesh = new THREE.Mesh(geo);
            e.mesh.userData.id = id;
            e.mesh.castShadow = true;
            e.mesh.receiveShadow = true;
            e.obj.add(e.mesh);
          } else {
            (e.mesh.geometry as any).disposeBoundsTree?.();
            e.mesh.geometry.dispose();
            e.mesh.geometry = geo;
          }
          e.geoSrc = ev;
          e.geoKey = geoKey;
          if (e.outline) { e.outline.geometry.dispose(); e.obj.remove(e.outline); e.outline = undefined; }
        }
        e.mesh.material = this.matFor(doc, o, s.shading);
        e.mesh.castShadow = !o.hole;
        // section view: back faces seen through the cut are drawn flat, so solids look filled
        const wantCap = this.clipOn && !o.hole && s.shading !== 'wire' && e.mesh.visible;
        if (wantCap) {
          if (!e.cap) { e.cap = new THREE.Mesh(e.mesh.geometry); e.cap.raycast = () => {}; e.obj.add(e.cap); }
          e.cap.geometry = e.mesh.geometry;
          e.cap.material = this.capFor((o.material && doc.materials[o.material]?.color) || '#9aa3ae');
          e.cap.visible = true;
        } else if (e.cap) e.cap.visible = false;
        e.mesh.visible = !(s.mode === 'sculpt' && s.active === id);
        const isSel = selected.has(id);
        const isEditing = s.mode === 'edit' && s.active === id;
        const isHover = this.hoverId === id && !isSel && s.mode === 'object';
        if ((isSel || o.hole || isHover) && !isEditing) {
          if (!e.outline) {
            const eg = new THREE.EdgesGeometry(e.mesh.geometry, 25);
            e.outline = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: SELECT_COLOR, transparent: true, depthTest: true }));
            e.outline.raycast = () => {};
            e.outline.renderOrder = 2;
            e.obj.add(e.outline);
          }
          const lm = e.outline.material as THREE.LineBasicMaterial;
          if ((lm.clippingPlanes?.length ?? 0) !== (this.clipOn ? 1 : 0)) { lm.clippingPlanes = this.clipOn ? [this.clipPlane] : null; lm.needsUpdate = true; }
          lm.color.copy(isSel ? (s.active === id ? ACTIVE_COLOR : SELECT_COLOR) : isHover ? new THREE.Color('#9cc2ff') : new THREE.Color('#aab4c2'));
          lm.opacity = isSel ? 1 : isHover ? 0.8 : 0.5;
          e.outline.visible = true;
        } else if (e.outline) e.outline.visible = false;
      }
      if (o.kind === 'light' && o.light) {
        const L = o.light;
        const want = L.type === 'sun' ? 'DirectionalLight' : L.type === 'spot' ? 'SpotLight' : L.type === 'area' ? 'RectAreaLight' : 'PointLight';
        if (!e.light || e.light.type !== want) {
          if (e.light) e.obj.remove(e.light);
          if (e.helper) e.obj.remove(e.helper);
          let light: THREE.Light;
          if (L.type === 'sun') { const d = new THREE.DirectionalLight(); d.target.position.set(0, 0, -1); d.add(d.target); light = d; }
          else if (L.type === 'spot') { const sp = new THREE.SpotLight(); sp.target.position.set(0, 0, -1); sp.add(sp.target); light = sp; }
          else if (L.type === 'area') light = new THREE.RectAreaLight();
          else light = new THREE.PointLight();
          e.light = light;
          e.obj.add(light);
          e.helper = this.lightIcon(L.type);
          e.helper.userData.id = id;
          e.obj.add(e.helper);
        }
        const light = e.light;
        light.color.set(L.color);
        // intensities: point/spot in candela-ish with physical falloff in mm units
        light.intensity = L.type === 'point' || L.type === 'spot' ? L.intensity * 50 : L.intensity;
        if (light instanceof THREE.PointLight || light instanceof THREE.SpotLight) { light.decay = 2; light.distance = 0; }
        if (light instanceof THREE.SpotLight) { light.angle = THREE.MathUtils.degToRad(L.angle); light.penumbra = 0.3; }
        if (light instanceof THREE.RectAreaLight) { light.width = L.size; light.height = L.size; light.lookAt(0, 0, -1); }
        if ('castShadow' in light && !(light instanceof THREE.RectAreaLight)) {
          light.castShadow = L.castShadow && s.shading === 'render';
          const sh = (light as any).shadow as THREE.LightShadow | undefined;
          if (sh) {
            sh.mapSize.set(2048, 2048);
            sh.bias = -0.0005;
            sh.normalBias = 0.5;
            if (light instanceof THREE.DirectionalLight) {
              const c = sh.camera as THREE.OrthographicCamera;
              c.left = -300; c.right = 300; c.top = 300; c.bottom = -300; c.near = -2000; c.far = 4000;
              c.updateProjectionMatrix();
            }
          }
        }
        light.visible = userLights && o.visible;
        if (light.visible) anyUserLight = true;
        if (e.helper) e.helper.visible = s.shading !== 'render';
        const sel = selected.has(id);
        e.helper?.traverse((c: any) => { if (c.material?.color) c.material.color.set(sel ? '#ff9a2e' : '#ffe58a'); });
      }
      if (o.kind === 'camera' && o.camera) {
        if (!e.helper) {
          e.helper = this.cameraIcon();
          e.helper.userData.id = id;
          e.obj.add(e.helper);
        }
        e.helper.visible = s.shading !== 'render';
        const sel = selected.has(id);
        e.helper.traverse((c: any) => { if (c.material?.color) c.material.color.set(sel ? '#ff9a2e' : '#c9d2de'); });
      }
    }
    // keep scene children order irrelevant; update world matrices
    this.root.updateMatrixWorld(true);
    // lighting by shading mode
    const pbr = s.shading === 'material' || s.shading === 'render';
    this.scene.environment = pbr ? this.envMap : null;
    this.scene.environmentIntensity = anyUserLight ? 0.5 : 1;
    this.defaultLights.visible = !pbr;
    this.scene.background = new THREE.Color(s.doc.settings.background);
    this.shadowCatcher.visible = s.shading === 'render';
    // a default sun for shadows in render mode if the user has no lights
    this.ensureRenderSun(s.shading === 'render' && !anyUserLight);
  }

  private renderSun: THREE.DirectionalLight | null = null;
  private ensureRenderSun(on: boolean) {
    if (on && !this.renderSun) {
      const d = new THREE.DirectionalLight('#fff6e8', 2.2);
      d.position.set(-150, -220, 400);
      d.castShadow = true;
      d.shadow.mapSize.set(2048, 2048);
      const c = d.shadow.camera as THREE.OrthographicCamera;
      c.left = -300; c.right = 300; c.top = 300; c.bottom = -300; c.near = 1; c.far = 2000;
      d.shadow.bias = -0.0005;
      d.shadow.normalBias = 0.5;
      d.shadow.radius = 4;
      d.name = '__renderSun';
      this.renderSun = d;
      this.scene.add(d);
    }
    if (this.renderSun) this.renderSun.visible = on;
  }

  private lightIcon(type: string): THREE.Object3D {
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: '#ffe58a' });
    const s = new THREE.Mesh(new THREE.SphereGeometry(2.5, 12, 8), mat);
    s.userData.pickable = true;
    g.add(s);
    if (type !== 'point') {
      const pts = [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -20)];
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#ffe58a' }));
      line.raycast = () => {};
      g.add(line);
    }
    return g;
  }

  private cameraIcon(): THREE.Object3D {
    const g = new THREE.Group();
    const w = 8, h = 6, d = 12;
    const p = [
      [0, 0, 0], [-w, -h, -d], [0, 0, 0], [w, -h, -d], [0, 0, 0], [w, h, -d], [0, 0, 0], [-w, h, -d],
      [-w, -h, -d], [w, -h, -d], [w, -h, -d], [w, h, -d], [w, h, -d], [-w, h, -d], [-w, h, -d], [-w, -h, -d],
      [-3, h + 1, -d], [3, h + 1, -d], [3, h + 1, -d], [0, h + 4, -d], [0, h + 4, -d], [-3, h + 1, -d],
    ].flat();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: '#c9d2de' }));
    lines.raycast = () => {};
    g.add(lines);
    const pick = new THREE.Mesh(new THREE.BoxGeometry(8, 8, 8), new THREE.MeshBasicMaterial({ visible: false }));
    pick.position.z = -5;
    pick.userData.pickable = true;
    g.add(pick);
    return g;
  }

  buildGeometry(m: MeshData, smooth: boolean, angle: number): THREE.BufferGeometry {
    const t = triangulate(m, smooth, angle);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(t.positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(t.normals, 3));
    g.userData.triFace = t.triFace;
    g.computeBoundingBox();
    g.computeBoundingSphere();
    if (t.positions.length > 9 * 64) (g as any).computeBoundsTree();
    return g;
  }

  private syncBed(s: AppState) {
    const [bx, by] = s.doc.settings.bed;
    const x = bx / 2, y = by / 2;
    const pts = [-x, -y, 0, x, -y, 0, x, -y, 0, x, y, 0, x, y, 0, -x, y, 0, -x, y, 0, -x, -y, 0];
    this.bed.geometry.dispose();
    this.bed.geometry = new THREE.BufferGeometry();
    this.bed.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.bed.visible = s.showBed;
  }

  // ------------------------------------------------------------ edit overlay

  private syncEditOverlay(s: AppState) {
    this.editOverlay.clear();
    this.editPickMesh = null;
    this.hoverLine.visible = false;
    if (s.mode !== 'edit' || !s.active) return;
    const o = s.doc.objects[s.active];
    const e = this.entries.get(s.active);
    if (!o?.mesh || !e) return;
    const m = o.mesh;
    this.editOverlay.matrixAutoUpdate = false;
    this.editOverlay.matrix.copy(worldMatrix(s.doc, s.active));
    this.editOverlay.matrixWorldNeedsUpdate = true;
    const depthTest = !s.xray;
    // pick mesh (the cage) – also drawn faintly so the cage is visible when modifiers change the shape
    const geo = this.buildGeometry(m, false, 40);
    const hasMods = !!o.modifiers?.some((x) => x.enabled);
    const pick = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: '#7aa2e0', transparent: true, opacity: hasMods ? 0.08 : 0, depthWrite: false, side: THREE.DoubleSide }));
    pick.userData.editPick = true;
    this.editPickMesh = pick;
    this.editOverlay.add(pick);
    // edges
    const edges = buildEdges(m);
    this.editEdges = [...edges.values()].map((x) => [x.a, x.b]);
    const selV = new Set(Ops.selVerts(m, s.editSel, s.selMode));
    const selE = new Set(s.selMode === 'edge' ? s.editSel.edges : Ops.selEdges(m, s.editSel, s.selMode).map(([a, b]) => edgeKey(a, b)));
    const pos: number[] = [], col: number[] = [];
    const base = new THREE.Color('#1b1d22'), hi = EDIT_SEL;
    const baseEdge = s.xray ? new THREE.Color('#c8d0dc') : new THREE.Color('#0d0f12');
    for (const [a, b] of this.editEdges) {
      const pa = vget(m, a), pb = vget(m, b);
      pos.push(...pa, ...pb);
      const c = selE.has(edgeKey(a, b)) ? hi : baseEdge;
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    lg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ vertexColors: true, depthTest, transparent: true, opacity: 0.9 }));
    lines.renderOrder = 3;
    lines.raycast = () => {};
    this.editOverlay.add(lines);
    // verts
    if (s.selMode === 'vert') {
      const vp: number[] = [], vc: number[] = [];
      for (let i = 0; i < m.v.length / 3; i++) {
        vp.push(m.v[i * 3], m.v[i * 3 + 1], m.v[i * 3 + 2]);
        const c = selV.has(i) ? hi : base;
        vc.push(c.r, c.g, c.b);
      }
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.Float32BufferAttribute(vp, 3));
      pg.setAttribute('color', new THREE.Float32BufferAttribute(vc, 3));
      const pts = new THREE.Points(pg, new THREE.PointsMaterial({ size: 6, sizeAttenuation: false, vertexColors: true, depthTest }));
      pts.renderOrder = 4;
      pts.raycast = () => {};
      this.editOverlay.add(pts);
    }
    // selected faces highlight
    const selF = Ops.selFaces(m, s.editSel, s.selMode);
    if (selF.length) {
      const sub: MeshData = { v: m.v, f: selF.map((i) => m.f[i]) };
      const t = triangulate(sub);
      const fg = new THREE.BufferGeometry();
      fg.setAttribute('position', new THREE.BufferAttribute(t.positions, 3));
      const fm = new THREE.Mesh(fg, new THREE.MeshBasicMaterial({ color: EDIT_SEL, transparent: true, opacity: 0.28, depthTest, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide }));
      fm.renderOrder = 2;
      fm.raycast = () => {};
      this.editOverlay.add(fm);
    }
    if (s.selMode === 'face') {
      // face dots help find small faces
      const dp: number[] = [];
      for (const f of m.f) dp.push(...faceCenter(m, f));
      const dg = new THREE.BufferGeometry();
      dg.setAttribute('position', new THREE.Float32BufferAttribute(dp, 3));
      const dots = new THREE.Points(dg, new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, color: '#20242b', depthTest }));
      dots.raycast = () => {};
      dots.renderOrder = 4;
      this.editOverlay.add(dots);
    }
  }

  // ------------------------------------------------------------ gizmo

  private syncGizmo(s: AppState) {
    const tool = s.tool;
    const show = (() => {
      if (tool === 'select' || tool === 'measure' || tool === 'workplane' || s.mode === 'sculpt') return false;
      if (s.mode === 'edit') {
        const o = s.active ? s.doc.objects[s.active] : null;
        return !!o?.mesh && Ops.selVerts(o.mesh, s.editSel, s.selMode).length > 0;
      }
      return s.selected.some((id) => s.doc.objects[id] && !s.doc.objects[id].locked);
    })();
    this.gizmo.enabled = show;
    this.gizmo.getHelper().visible = show;
    if (!show) return;
    this.gizmo.setMode(tool === 'move' ? 'translate' : tool === 'rotate' ? 'rotate' : 'scale');
    const snap = s.snapOn ? s.doc.settings.snap : 0;
    this.gizmo.setTranslationSnap(snap > 0 && s.mode === 'object' ? snap : null);
    this.gizmo.setRotationSnap(s.snapOn ? THREE.MathUtils.degToRad(s.doc.settings.rotateSnap) : null);
    this.gizmo.setScaleSnap(s.snapOn ? 0.05 : null);
    if (this.gizmoStart) return; // don't move the pivot mid-drag
    if (s.mode === 'edit') {
      const o = s.doc.objects[s.active!];
      const c = Ops.editSelCenter(o.mesh!, s.editSel, s.selMode)!;
      const wm = worldMatrix(s.doc, s.active!);
      const p = new THREE.Vector3(...c).applyMatrix4(wm);
      this.pivot.position.copy(p);
      this.pivot.quaternion.setFromRotationMatrix(new THREE.Matrix4().extractRotation(wm));
      this.pivot.scale.set(1, 1, 1);
      this.gizmo.setSpace(tool === 'move' ? 'world' : 'local');
    } else {
      const ids = s.selected.filter((id) => s.doc.objects[id]);
      const active = s.active && ids.includes(s.active) ? s.active : ids[ids.length - 1];
      const wm = worldMatrix(s.doc, active);
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
      wm.decompose(p, q, sc);
      if (ids.length > 1) {
        // pivot at the centre of all selected origins
        p.set(0, 0, 0);
        for (const id of ids) p.add(new THREE.Vector3().setFromMatrixPosition(worldMatrix(s.doc, id)));
        p.divideScalar(ids.length);
        q.identity();
      }
      this.pivot.position.copy(p);
      this.pivot.quaternion.copy(q);
      this.pivot.scale.set(1, 1, 1);
      this.gizmo.setSpace(tool === 'scale' || ids.length === 1 && tool === 'rotate' ? 'local' : 'world');
    }
    this.pivot.updateMatrixWorld(true);
  }

  private onGizmoStart() {
    const s = useApp.getState();
    this.pivot.updateMatrixWorld(true);
    const start = { pivot: this.pivot.matrixWorld.clone(), worlds: new Map<string, THREE.Matrix4>() } as NonNullable<Engine['gizmoStart']>;
    if (s.mode === 'edit' && s.active) {
      const o = s.doc.objects[s.active];
      start.mesh = o.mesh!;
      start.verts = Ops.selVerts(o.mesh!, s.editSel, s.selMode);
      start.objWorld = worldMatrix(s.doc, s.active);
    } else {
      for (const id of s.selected) if (s.doc.objects[id] && !s.doc.objects[id].locked) start.worlds.set(id, worldMatrix(s.doc, id));
      // Alt/Option-drag duplicates first (like many pro tools)
    }
    this.gizmoStart = start;
  }

  private gizmoDelta(): THREE.Matrix4 {
    this.pivot.updateMatrixWorld(true);
    return this.pivot.matrixWorld.clone().multiply(this.gizmoStart!.pivot.clone().invert());
  }

  private onGizmoChange() {
    if (!this.gizmoStart) return;
    const s = useApp.getState();
    const delta = this.gizmoDelta();
    if (this.gizmoStart.mesh && s.active) {
      const ow = this.gizmoStart.objWorld!;
      const local = ow.clone().invert().multiply(delta).multiply(ow);
      const pe = s.propEdit;
      const m = pe.on ? proportionalTransform(this.gizmoStart.mesh, local.elements, this.gizmoStart.verts ?? [], pe.radius) : transformMesh(this.gizmoStart.mesh, local.elements, this.gizmoStart.verts);
      const e = this.entries.get(s.active);
      const o = s.doc.objects[s.active];
      if (e?.mesh) {
        // live preview (modifiers are skipped during the drag for speed)
        const geo = this.buildGeometry(m, !!o.smooth, o.smoothAngle ?? 40);
        e.mesh.geometry.dispose();
        e.mesh.geometry = geo;
        e.geoSrc = undefined;
      }
      // move overlay along
      const tmpState = { ...s, doc: { ...s.doc, objects: { ...s.doc.objects, [s.active]: { ...o, mesh: m } } } } as AppState;
      this.syncEditOverlay(tmpState);
      this.showDragInfo(delta);
    } else {
      for (const [id, w] of this.gizmoStart.worlds) {
        const e = this.entries.get(id);
        if (!e) continue;
        const nw = delta.clone().multiply(w);
        const parentW = e.obj.parent ? e.obj.parent.matrixWorld : new THREE.Matrix4();
        e.obj.matrix.copy(parentW.clone().invert().multiply(nw));
        e.obj.matrixWorldNeedsUpdate = true;
      }
      this.root.updateMatrixWorld(true);
      this.showDragInfo(delta);
    }
    this.invalidate();
  }

  private dragInfo = '';
  private showDragInfo(delta: THREE.Matrix4) {
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    delta.decompose(p, q, sc);
    const mode = this.gizmo.mode;
    const f = (n: number) => (Math.abs(n) < 1e-9 ? '0' : n.toFixed(2));
    if (mode === 'translate') this.dragInfo = `Δ X ${f(p.x)}  Y ${f(p.y)}  Z ${f(p.z)} mm`;
    else if (mode === 'rotate') {
      const e = new THREE.Euler().setFromQuaternion(q);
      this.dragInfo = `Rotate X ${f(THREE.MathUtils.radToDeg(e.x))}°  Y ${f(THREE.MathUtils.radToDeg(e.y))}°  Z ${f(THREE.MathUtils.radToDeg(e.z))}°`;
    } else this.dragInfo = `Scale ${f(this.pivot.scale.x)} × ${f(this.pivot.scale.y)} × ${f(this.pivot.scale.z)}`;
    useApp.getState().set({ message: this.dragInfo, messageAt: Date.now() });
  }

  private onGizmoEnd() {
    const start = this.gizmoStart;
    if (!start) return;
    const s = useApp.getState();
    const delta = this.gizmoDelta();
    this.gizmoStart = null;
    const isIdentity = delta.elements.every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-9);
    if (isIdentity) { this.syncScene(s); this.syncGizmo(s); return; }
    if (start.mesh && s.active) {
      const ow = start.objWorld!;
      const local = ow.clone().invert().multiply(delta).multiply(ow);
      s.runOp(Ops.transformVerts, { matrix: Array.from(local.elements), radius: s.propEdit.on ? s.propEdit.radius : 0 });
    } else {
      const ids: string[] = [];
      const ts: any[] = [];
      for (const [id, w] of start.worlds) {
        const o = s.doc.objects[id];
        if (!o) continue;
        // children of moved parents move with them; skip if parent also selected
        if (o.parent && start.worlds.has(o.parent)) continue;
        ids.push(id);
        ts.push(setWorld(s.doc, o, delta.clone().multiply(w)));
      }
      s.runOp({ ...Ops.setTransform, label: this.gizmo.mode === 'translate' ? 'Move' : this.gizmo.mode === 'rotate' ? 'Rotate' : 'Scale' }, { ids, t: ts });
    }
  }

  // ------------------------------------------------------------ input

  private onCapturePointerMove = (e: PointerEvent) => {
    if (!this.gizmoStart && !this.dragStart && !(this.gizmo as any).dragging) {
      this.setActiveView(this.viewAt(e.clientX, e.clientY));
    }
  };

  private onCapturePointerDown = (e: PointerEvent) => {
    if (!(this.gizmo as any).dragging) this.setActiveView(this.viewAt(e.clientX, e.clientY));
    // Alt/Option + left drag orbits: keep the gizmo from grabbing it
    this.gizmo.enabled = this.gizmo.getHelper().visible && !(e.altKey && e.button === 0) && e.button === 0;
  };

  private onPointerDown = (e: PointerEvent) => {
    this.canvas.focus();
    if ((this.gizmo as any).dragging) return; // gizmo grabbed it
    const s = useApp.getState();
    const nav: 'orbit' | 'pan' | 'zoom' | null =
      e.button === 1 || e.button === 2 || (e.button === 0 && e.altKey)
        ? (e.shiftKey ? 'pan' : (e.ctrlKey || e.metaKey) ? 'zoom' : 'orbit')
        : null;
    this.dragStart = { x: e.clientX, y: e.clientY, button: e.button, nav, moved: false, shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey || e.metaKey };
    if (nav) this.canvas.setPointerCapture(e.pointerId);
    if (!nav && e.button === 0 && s.mode === 'sculpt') { this.strokeStart(e); return; }
    // pressing on an object (object mode) prepares a drag along the workplane
    this.planeDrag = null;
    if (!nav && e.button === 0 && s.mode === 'object' && s.tool !== 'measure' && s.tool !== 'workplane') {
      const hit = this.pickObject(this.rayFrom(e));
      if (hit) {
        let id = hit.id;
        let o = s.doc.objects[id];
        while (o?.parent && s.doc.objects[o.parent]?.kind === 'group') { id = o.parent; o = s.doc.objects[id]; }
        if (o && !o.locked) this.planeDrag = { id, z: hit.point.z, start: hit.point.clone(), worlds: new Map(), active: false };
      }
    }
  };

  private planeDrag: { id: string; z: number; start: THREE.Vector3; worlds: Map<string, THREE.Matrix4>; active: boolean; delta?: THREE.Vector3;
    minZ?: number; exclude?: Set<string>; resting?: boolean } | null = null;

  private planePoint(e: { clientX: number; clientY: number }, z: number): THREE.Vector3 | null {
    const rc = this.rayFrom(e);
    const p = new THREE.Vector3();
    return rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -z), p) ? p : null;
  }

  private updatePlaneDrag(e: PointerEvent) {
    const pd = this.planeDrag!;
    const s = useApp.getState();
    if (!pd.active) {
      // start: make sure the grabbed object is selected
      if (!s.selected.includes(pd.id)) s.select([pd.id], this.dragStart?.shift || this.dragStart?.ctrl);
      const sel = useApp.getState().selected;
      for (const id of sel) {
        const o = s.doc.objects[id];
        if (o && !o.locked && !(o.parent && sel.includes(o.parent))) pd.worlds.set(id, worldMatrix(s.doc, id));
      }
      pd.active = true;
      this.gizmo.getHelper().visible = false;
      // remember the bottom of what we drag, and whether it sits on another object,
      // so it can climb onto (or step off) other shapes like on a workplane
      const box = new THREE.Box3();
      pd.exclude = new Set();
      for (const id of pd.worlds.keys()) {
        const en = this.entries.get(id);
        if (en) box.expandByObject(en.obj);
        pd.exclude.add(id);
        for (const c of descendants(s.doc, id)) pd.exclude.add(c);
      }
      pd.minZ = box.isEmpty() ? 0 : box.min.z;
      if (pd.minZ > 0.01) {
        const c = box.getCenter(new THREE.Vector3());
        const down = new THREE.Raycaster(new THREE.Vector3(c.x, c.y, pd.minZ + 0.01), new THREE.Vector3(0, 0, -1));
        const under = this.pickObject(down, pd.exclude);
        pd.resting = !!under && Math.abs(under.point.z - pd.minZ) < 0.5;
      }
    }
    if (s.workplane) {
      // custom workplane: slide along it, snapping in its own grid
      const m = this.wpMatrix(s);
      const n = new THREE.Vector3().setFromMatrixColumn(m, 2);
      const q = new THREE.Vector3();
      if (!this.rayFrom(e).ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, pd.start), q)) return;
      const rot = new THREE.Matrix4().extractRotation(m);
      const local = q.sub(pd.start).applyMatrix4(rot.clone().invert());
      const sn = s.snapOn ? s.doc.settings.snap : 0;
      if (sn > 0) { local.x = Math.round(local.x / sn) * sn; local.y = Math.round(local.y / sn) * sn; }
      if (e.shiftKey) { if (Math.abs(local.x) > Math.abs(local.y)) local.y = 0; else local.x = 0; }
      local.z = 0;
      const dw = local.clone().applyMatrix4(rot);
      pd.delta = dw;
      const T = new THREE.Matrix4().makeTranslation(dw.x, dw.y, dw.z);
      for (const [id, w] of pd.worlds) {
        const en = this.entries.get(id);
        if (!en) continue;
        const parentW = en.obj.parent ? en.obj.parent.matrixWorld : new THREE.Matrix4();
        en.obj.matrix.copy(parentW.clone().invert().multiply(T.clone().multiply(w)));
        en.obj.matrixWorldNeedsUpdate = true;
      }
      this.root.updateMatrixWorld(true);
      useApp.getState().set({ message: `Move on workplane  ${local.x.toFixed(2)}, ${local.y.toFixed(2)} mm`, messageAt: Date.now() });
      this.invalidate();
      return;
    }
    // snap to surface: over the top of another object, sit on it; stepping off a stack lands on the workplane
    const under = e.altKey ? null : this.pickObject(this.rayFrom(e), pd.exclude);
    const climbing = !!(under && under.normal && under.normal.z > 0.7);
    const p = climbing ? under!.point.clone() : this.planePoint(e, pd.z);
    if (!p) return;
    const d = p.sub(pd.start);
    const snap = s.snapOn ? s.doc.settings.snap : 0;
    if (snap > 0) { d.x = Math.round(d.x / snap) * snap; d.y = Math.round(d.y / snap) * snap; }
    // Shift locks to the main axis of motion
    if (e.shiftKey) { if (Math.abs(d.x) > Math.abs(d.y)) d.y = 0; else d.x = 0; }
    if (climbing) d.z = under!.point.z - (pd.minZ ?? 0);
    else if (pd.resting && !e.altKey) d.z = -(pd.minZ ?? 0);
    else d.z = 0;
    pd.delta = d;
    const T = new THREE.Matrix4().makeTranslation(d.x, d.y, d.z);
    for (const [id, w] of pd.worlds) {
      const en = this.entries.get(id);
      if (!en) continue;
      const parentW = en.obj.parent ? en.obj.parent.matrixWorld : new THREE.Matrix4();
      en.obj.matrix.copy(parentW.clone().invert().multiply(T.clone().multiply(w)));
      en.obj.matrixWorldNeedsUpdate = true;
    }
    this.root.updateMatrixWorld(true);
    useApp.getState().set({ message: `Move  X ${d.x.toFixed(2)}  Y ${d.y.toFixed(2)}${d.z ? `  Z ${d.z.toFixed(2)}` : ''} mm  (Shift: lock axis, Alt: don't climb)`, messageAt: Date.now() });
    this.invalidate();
  }

  private endPlaneDrag() {
    const pd = this.planeDrag;
    this.planeDrag = null;
    if (!pd?.active) return;
    const s = useApp.getState();
    const d = pd.delta ?? new THREE.Vector3();
    if (d.lengthSq() < 1e-12) { this.syncScene(s); this.syncGizmo(s); return; }
    const T = new THREE.Matrix4().makeTranslation(d.x, d.y, d.z);
    const ids: string[] = [], ts: any[] = [];
    for (const [id, w] of pd.worlds) { ids.push(id); ts.push(setWorld(s.doc, s.doc.objects[id], T.clone().multiply(w))); }
    s.runOp({ ...Ops.setTransform, label: 'Move' }, { ids, t: ts });
  }

  private onPointerMove = (e: PointerEvent) => {
    const d = this.dragStart;
    const s = useApp.getState();
    if (s.mode === 'sculpt' && e.target === this.canvas || this.stroke) { this.sculptMove(e); if (this.stroke) return; }
    if (!d) {
      // hover feedback for the loop cut tool in edit mode
      if (s.mode === 'edit' && this.loopCutArmed && e.target === this.canvas) this.updateHoverEdge(e);
      if (s.mode === 'object' && e.target === this.canvas && !(this.gizmo as any).dragging) {
        const now = performance.now();
        if (now - this.lastHoverPick > 40) {
          this.lastHoverPick = now;
          const hit = this.pickObject(this.rayFrom(e));
          let id = hit?.id ?? null;
          let o = id ? s.doc.objects[id] : null;
          while (o?.parent && s.doc.objects[o.parent]?.kind === 'group') { id = o.parent; o = s.doc.objects[id]; }
          if (id !== this.hoverId) {
            this.hoverId = id;
            this.canvas.style.cursor = id && !o?.locked ? 'move' : '';
            this.syncScene(s);
            this.invalidate();
          }
        }
      }
      return;
    }
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) > 3) d.moved = true;
    if (!d.moved) return;
    const view = this.views[this.activeView];
    if (d.nav) {
      const mx = e.movementX, my = e.movementY;
      if (d.nav === 'orbit') {
        if (view.rig.locked) view.rig.pan(mx, my, view.h);
        else view.rig.orbit(mx, my);
      } else if (d.nav === 'pan') view.rig.pan(mx, my, view.h);
      else view.rig.zoom(Math.pow(1.01, my));
      this.invalidate();
      return;
    }
    if (d.button === 0 && this.planeDrag) { this.updatePlaneDrag(e); return; }
    if (d.button === 0) {
      // rubber-band selection
      const r = this.canvas.getBoundingClientRect();
      const x0 = Math.min(d.x, e.clientX) - r.left, y0 = Math.min(d.y, e.clientY) - r.top;
      Object.assign(this.selBox.style, { display: 'block', left: `${x0}px`, top: `${y0}px`, width: `${Math.abs(dx)}px`, height: `${Math.abs(dy)}px` });
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    const d = this.dragStart;
    this.dragStart = null;
    this.selBox.style.display = 'none';
    // re-enable the gizmo after an Alt-orbit
    const s = useApp.getState();
    this.gizmo.enabled = this.gizmo.getHelper().visible;
    if (!d) return;
    if (d.nav) return;
    if (d.button !== 0) return;
    if (this.planeDrag?.active) { this.endPlaneDrag(); return; }
    if (this.stroke) { this.strokeEnd(); return; }
    this.planeDrag = null;
    if (!d.moved) this.click(e, d.shift || d.ctrl, d.alt);
    else this.boxSelect(d.x, d.y, e.clientX, e.clientY, d.shift || d.ctrl);
    void s;
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const vi = this.viewAt(e.clientX, e.clientY);
    const view = this.views[vi];
    this.setActiveView(vi);
    const trackpadLike = this.navMode === 'trackpad' || (this.navMode === 'auto' && e.deltaMode === 0 && (Math.abs(e.deltaX) > 0.5 || !Number.isInteger(e.deltaY)));
    if (e.ctrlKey) {
      // pinch-to-zoom on a trackpad arrives as ctrl+wheel
      view.rig.zoom(Math.pow(1.01, e.deltaY), this.zoomPoint(e, vi));
    } else if (trackpadLike && !e.altKey) {
      if (e.shiftKey || view.rig.locked) view.rig.pan(-e.deltaX, -e.deltaY, view.h);
      else view.rig.orbit(-e.deltaX * 0.7, -e.deltaY * 0.7);
    } else {
      const f = Math.pow(1.0015, e.deltaY * (e.deltaMode === 1 ? 33 : 1));
      view.rig.zoom(f, this.zoomPoint(e, vi));
    }
    this.invalidate();
  };

  private zoomPoint(e: { clientX: number; clientY: number }, vi: number): THREE.Vector3 | undefined {
    const rc = this.rayFrom(e, vi);
    const hit = this.pickObject(rc);
    if (hit) return hit.point;
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const p = new THREE.Vector3();
    if (rc.ray.intersectPlane(plane, p) && p.distanceTo(this.views[vi].rig.persp.position) < 20000) return p;
    return undefined;
  }

  private onDblClick = (e: MouseEvent) => {
    const s = useApp.getState();
    // double-click a mesh: enter edit mode on it; double-click empty space in edit mode: leave
    const rc = this.rayFrom(e);
    if (s.mode === 'object') {
      const hit = this.pickObject(rc);
      if (hit && s.doc.objects[hit.id]?.mesh) {
        s.select([hit.id]);
        enterEditMode();
      }
    }
  };

  private pickObject(rc: THREE.Raycaster, exclude?: Set<string>): { id: string; point: THREE.Vector3; face?: number; normal?: THREE.Vector3 } | null {
    const targets: THREE.Object3D[] = [];
    for (const [id, e] of this.entries) {
      if (exclude?.has(id)) continue;
      if (!e.obj.visible || e.obj.userData.locked && false) continue;
      if (e.mesh && isVisible(e.obj)) targets.push(e.mesh);
      if (e.helper && isVisible(e.obj)) e.helper.traverse((c) => { if (c.userData.pickable) targets.push(c); });
    }
    const hits = rc.intersectObjects(targets, false);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o && !o.userData.id) o = o.parent;
      if (!o) continue;
      const normal = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : undefined;
      return { id: o.userData.id, point: h.point, normal };
    }
    return null;
  }

  private click(e: PointerEvent, additive: boolean, alt: boolean) {
    const s = useApp.getState();
    if (s.mode === 'sculpt') return;
    const rc = this.rayFrom(e);
    if (s.tool === 'measure') { this.measureClick(rc); return; }
    if (s.tool === 'workplane' && s.mode === 'object') {
      const hit = this.pickObject(rc);
      if (hit?.normal) {
        s.set({ workplane: Engine.workplaneFrom(hit.point, hit.normal), tool: 'select' });
        s.toast('Workplane set on that face. New shapes land here. View › Reset workplane to go back.');
      } else {
        s.set({ workplane: null, tool: 'select' });
        s.toast('Workplane reset to the grid');
      }
      return;
    }
    if (s.mode === 'edit') { this.editClick(e, rc, additive, alt); return; }
    const hit = this.pickObject(rc);
    if (!hit) { if (!additive) s.select([]); return; }
    // clicking a child of a group selects the group (Tinkercad-like) unless Alt is held
    let id = hit.id;
    if (!alt) {
      let o = s.doc.objects[id];
      while (o?.parent && s.doc.objects[o.parent]?.kind === 'group') { id = o.parent; o = s.doc.objects[id]; }
    }
    if (s.doc.objects[id]?.locked && !additive) { s.select([id]); return; }
    s.select([id], additive);
  }

  // edit-mode picking
  private projectToScreen(p: THREE.Vector3, vi = this.activeView): THREE.Vector2 {
    const v = this.views[vi];
    const q = p.clone().project(v.rig.camera);
    return new THREE.Vector2((q.x + 1) / 2 * v.w + v.x, (1 - q.y) / 2 * v.h + v.y);
  }

  private occluded(world: THREE.Vector3, vi = this.activeView): boolean {
    if (useApp.getState().xray || !this.editPickMesh) return false;
    const cam = this.views[vi].rig.camera;
    const camPos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    let origin = camPos, dir = world.clone().sub(camPos);
    if ((cam as any).isOrthographicCamera) {
      const fwd = new THREE.Vector3(0, 0, -1).transformDirection(cam.matrixWorld);
      origin = world.clone().addScaledVector(fwd, -5000);
      dir = fwd;
    }
    const dist = world.distanceTo(origin);
    const rc = new THREE.Raycaster(origin, dir.normalize(), 0, dist - Math.max(0.01, dist * 1e-4));
    this.editPickMesh.updateMatrixWorld(true);
    const hits = rc.intersectObject(this.editPickMesh, false);
    return hits.length > 0;
  }

  private canvasXY(e: { clientX: number; clientY: number }) {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(e.clientX - r.left, e.clientY - r.top);
  }

  private nearestEdge(e: { clientX: number; clientY: number }, maxPx = 10): [number, number] | null {
    const s = useApp.getState();
    const o = s.active ? s.doc.objects[s.active] : null;
    if (!o?.mesh) return null;
    const wm = worldMatrix(s.doc, s.active!);
    const mp = this.canvasXY(e);
    let best: [number, number] | null = null, bestD = maxPx;
    const sp = new Map<number, THREE.Vector2>();
    const scr = (i: number) => {
      let v = sp.get(i);
      if (!v) { v = this.projectToScreen(new THREE.Vector3(...vget(o.mesh!, i)).applyMatrix4(wm)); sp.set(i, v); }
      return v;
    };
    for (const [a, b] of this.editEdges) {
      const pa = scr(a), pb = scr(b);
      const ab = pb.clone().sub(pa);
      const t = THREE.MathUtils.clamp(mp.clone().sub(pa).dot(ab) / Math.max(1e-9, ab.lengthSq()), 0, 1);
      const d = pa.clone().addScaledVector(ab, t).distanceTo(mp);
      if (d < bestD) {
        const mid = new THREE.Vector3(...vget(o.mesh, a)).lerp(new THREE.Vector3(...vget(o.mesh, b)), t).applyMatrix4(wm);
        if (this.occluded(mid)) continue;
        bestD = d; best = [a, b];
      }
    }
    return best;
  }

  loopCutArmed = false;
  private hoverId: string | null = null;
  private lastHoverPick = 0;
  private updateHoverEdge(e: PointerEvent) {
    const s = useApp.getState();
    const edge = this.nearestEdge(e, 14);
    this.hoverEdge = edge;
    if (!edge || !s.active) { this.hoverLine.visible = false; this.invalidate(); return; }
    const o = s.doc.objects[s.active];
    // preview the ring the cut would follow
    const r = Ops.loopCutOp.apply(s.doc, { edge, cuts: 1, t: 0.5 }, { selected: s.selected, active: s.active, editSel: emptyEditSel(), selMode: 'edge' });
    const wm = worldMatrix(s.doc, s.active);
    const pts: THREE.Vector3[] = [];
    if (r && r.editSel) {
      const nm = r.doc.objects[s.active].mesh!;
      for (const k of r.editSel.edges) {
        const [a, b] = edgeFromKey(k);
        pts.push(new THREE.Vector3(...vget(nm, a)).applyMatrix4(wm), new THREE.Vector3(...vget(nm, b)).applyMatrix4(wm));
      }
    }
    void o;
    this.hoverLine.geometry.dispose();
    this.hoverLine.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    (this.hoverLine as any).isLineSegments = true;
    this.hoverLine.visible = pts.length > 0;
    this.invalidate();
  }

  private editClick(e: PointerEvent, rc: THREE.Raycaster, additive: boolean, alt: boolean) {
    const s = useApp.getState();
    const o = s.active ? s.doc.objects[s.active] : null;
    if (!o?.mesh) return;
    const m = o.mesh;
    const wm = worldMatrix(s.doc, s.active!);
    if (this.loopCutArmed) {
      const edge = this.nearestEdge(e, 14);
      if (edge) {
        s.runOp(Ops.loopCutOp, { edge, cuts: 1, t: 0.5 });
        s.set({ selMode: 'edge' });
      }
      this.loopCutArmed = false;
      this.hoverLine.visible = false;
      useApp.getState().toast('Loop cut added (adjust cuts/slide in the panel)');
      return;
    }
    let next: EditSel = additive ? { verts: s.editSel.verts.slice(), edges: s.editSel.edges.slice(), faces: s.editSel.faces.slice() } : emptyEditSel();
    const toggle = (arr: number[], x: number) => { const i = arr.indexOf(x); if (i >= 0 && additive) arr.splice(i, 1); else if (i < 0) arr.push(x); };
    if (s.selMode === 'vert') {
      const mp = this.canvasXY(e);
      let best = -1, bestD = 12;
      for (let i = 0; i < m.v.length / 3; i++) {
        const wp = new THREE.Vector3(...vget(m, i)).applyMatrix4(wm);
        const d = this.projectToScreen(wp).distanceTo(mp);
        if (d < bestD && !this.occluded(wp)) { bestD = d; best = i; }
      }
      if (best >= 0) toggle(next.verts, best);
    } else if (s.selMode === 'edge') {
      const edge = this.nearestEdge(e);
      if (edge) {
        if (alt) {
          // Alt/Option-click: select the whole edge loop
          const loop = (window as any).__edgeLoop ? [] : null; void loop;
          const { edgeLoop } = meshopsLazy();
          for (const [a, b] of edgeLoop(m, edge[0], edge[1])) { const k = edgeKey(a, b); if (!next.edges.includes(k)) next.edges.push(k); }
        } else toggle(next.edges, edgeKey(edge[0], edge[1]));
      }
    } else {
      if (this.editPickMesh) {
        this.editPickMesh.updateMatrixWorld(true);
        const hits = rc.intersectObject(this.editPickMesh, false);
        if (hits.length && hits[0].faceIndex !== undefined) {
          const tf = (this.editPickMesh.geometry.userData.triFace as Int32Array)[hits[0].faceIndex!];
          if (alt) {
            // Alt-click a face: select the loop of faces across the clicked edge direction
            toggle(next.faces, tf);
          } else toggle(next.faces, tf);
        }
      }
    }
    s.setEditSel(next);
  }

  private boxSelect(x0: number, y0: number, x1: number, y1: number, additive: boolean) {
    const s = useApp.getState();
    if (s.mode === 'sculpt') return;
    const r = this.canvas.getBoundingClientRect();
    const rect = new THREE.Box2(
      new THREE.Vector2(Math.min(x0, x1) - r.left, Math.min(y0, y1) - r.top),
      new THREE.Vector2(Math.max(x0, x1) - r.left, Math.max(y0, y1) - r.top),
    );
    if (s.mode === 'edit' && s.active) {
      const o = s.doc.objects[s.active];
      if (!o?.mesh) return;
      const m = o.mesh;
      const wm = worldMatrix(s.doc, s.active);
      const inside = (p: number[]) => {
        const wp = new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(wm);
        return rect.containsPoint(this.projectToScreen(wp)) && !this.occluded(wp);
      };
      const next: EditSel = additive ? { ...s.editSel, verts: s.editSel.verts.slice(), edges: s.editSel.edges.slice(), faces: s.editSel.faces.slice() } : emptyEditSel();
      if (s.selMode === 'vert') {
        const set = new Set(next.verts);
        for (let i = 0; i < m.v.length / 3; i++) if (inside(vget(m, i))) set.add(i);
        next.verts = [...set];
      } else if (s.selMode === 'edge') {
        const set = new Set(next.edges);
        const vin = new Map<number, boolean>();
        const vi = (i: number) => { if (!vin.has(i)) vin.set(i, inside(vget(m, i))); return vin.get(i)!; };
        for (const [a, b] of this.editEdges) if (vi(a) && vi(b)) set.add(edgeKey(a, b));
        next.edges = [...set];
      } else {
        const set = new Set(next.faces);
        m.f.forEach((f, i) => { if (inside(faceCenter(m, f))) set.add(i); });
        next.faces = [...set];
      }
      s.setEditSel(next);
      return;
    }
    // object mode: objects whose screen-space bounds overlap the box
    const ids: string[] = [];
    for (const [id, e] of this.entries) {
      const o = s.doc.objects[id];
      if (!o || !isVisible(e.obj) || o.locked) continue;
      if (o.parent && s.doc.objects[o.parent]?.kind === 'group') continue;
      const box = new THREE.Box3().setFromObject(e.obj);
      if (box.isEmpty()) continue;
      const sb = new THREE.Box2();
      for (let i = 0; i < 8; i++) {
        const c = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
        sb.expandByPoint(this.projectToScreen(c));
      }
      if (rect.intersectsBox(sb)) ids.push(id);
    }
    if (additive) s.select([...new Set([...s.selected, ...ids])]);
    else s.select(ids);
  }

  // drag & drop of library shapes
  private onDrop = (e: DragEvent) => {
    const partId = e.dataTransfer?.getData('application/x-facet-part');
    if (partId) {
      e.preventDefault();
      const at = this.dropPoint(e);
      import('../ui/actions').then((A) => A.insertSavedPart(partId, [at.x, at.y, at.z]));
      return;
    }
    const kind = e.dataTransfer?.getData('application/x-facet-shape') as PrimitiveKind | 'text';
    if (!kind) return;
    e.preventDefault();
    const at = this.dropPoint(e);
    const n = this.lastDropNormal;
    const normal = n ? [n.x, n.y, n.z] as [number, number, number] : undefined;
    if (kind === 'text') useApp.getState().runOp(Ops.addText, { at: [at.x, at.y, at.z], normal });
    else useApp.getState().runOp(Ops.addPrimitive, { kind, at: [at.x, at.y, at.z], normal });
  };

  /** surface normal of the last drop target when it is a side or slanted face (null = upright) */
  lastDropNormal: THREE.Vector3 | null = null;

  dropPoint(e: { clientX: number; clientY: number }): THREE.Vector3 {
    const s = useApp.getState();
    this.lastDropNormal = null;
    const vi = this.viewAt(e.clientX, e.clientY);
    const rc = this.rayFrom(e, vi);
    const hit = this.pickObject(rc);
    const snap = s.snapOn ? s.doc.settings.snap : 0;
    const sn = (x: number) => (snap > 0 ? Math.round(x / snap) * snap : x);
    if (hit && hit.normal && hit.normal.z > 0.999) return new THREE.Vector3(sn(hit.point.x), sn(hit.point.y), hit.point.z);
    if (hit && hit.normal) { this.lastDropNormal = hit.normal.clone().normalize(); return hit.point.clone(); }
    if (s.workplane) {
      const q = this.workplanePoint(rc, snap);
      if (q) { const n = new THREE.Vector3(...s.workplane.n); if (n.z < 0.999) this.lastDropNormal = n.normalize(); return q; }
    }
    const p = new THREE.Vector3();
    if (rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), p)) return new THREE.Vector3(sn(p.x), sn(p.y), 0);
    return new THREE.Vector3(0, 0, 0);
  }

  // ------------------------------------------------------------ measure tool

  private measureClick(rc: THREE.Raycaster) {
    const s = useApp.getState();
    const hit = this.pickObject(rc);
    let p: THREE.Vector3 | null = hit ? hit.point.clone() : null;
    if (!p) {
      const q = new THREE.Vector3();
      if (rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), q)) p = q;
    }
    if (!p) return;
    // snap to the nearest vertex within 3% of the view
    if (hit) {
      const o = s.doc.objects[hit.id];
      if (o?.mesh) {
        const w = evaluatedWorld(s.doc, hit.id);
        let best = Infinity, bp: THREE.Vector3 | null = null;
        for (let i = 0; i < w.v.length / 3; i++) {
          const v = new THREE.Vector3(w.v[i * 3], w.v[i * 3 + 1], w.v[i * 3 + 2]);
          const d = this.projectToScreen(v).distanceTo(this.projectToScreen(p));
          if (d < best) { best = d; bp = v; }
        }
        if (bp && best < 12) p = bp;
      }
    }
    this.measurePts.push(p);
    if (this.measurePts.length === 2) {
      const [a, b] = this.measurePts;
      s.set({ measure: { a: [a.x, a.y, a.z], b: [b.x, b.y, b.z] } });
      this.measurePts = [];
    } else {
      s.set({ measure: { a: [p.x, p.y, p.z], b: [p.x, p.y, p.z] } });
    }
  }

  private syncMeasure(s: AppState) {
    this.measureGroup.clear();
    if (!s.measure) return;
    const a = new THREE.Vector3(...s.measure.a), b = new THREE.Vector3(...s.measure.b);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineDashedMaterial({ color: '#ffe066', dashSize: 2, gapSize: 1, depthTest: false }));
    line.computeLineDistances();
    line.renderOrder = 20;
    const dot = (p: THREE.Vector3) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.8, 10, 8), new THREE.MeshBasicMaterial({ color: '#ffe066', depthTest: false }));
      m.position.copy(p); m.renderOrder = 21; return m;
    };
    this.measureGroup.add(line, dot(a), dot(b));
  }

  // ------------------------------------------------------------ sculpting

  private sculpt: { id: string; session: SculptSession; mesh: THREE.Mesh; src: MeshData } | null = null;
  private brushRing: THREE.LineLoop | null = null;
  private stroke: { last: THREE.Vector2; grabPlane?: THREE.Plane; grabStart?: THREE.Vector3; changed: boolean; dabs: number } | null = null;

  private syncSculpt(s: AppState) {
    const o = s.mode === 'sculpt' && s.active ? s.doc.objects[s.active] : null;
    if (!o?.mesh) {
      if (this.sculpt) { this.sculpt.mesh.parent?.remove(this.sculpt.mesh); this.sculpt.mesh.geometry.dispose(); this.sculpt = null; }
      if (this.brushRing) this.brushRing.visible = false;
      return;
    }
    if (this.sculpt && this.sculpt.id === o.id && this.sculpt.src === o.mesh) {
      this.sculpt.mesh.material = this.matFor(s.doc, o, s.shading === 'wire' ? 'solid' : s.shading);
      return;
    }
    if (this.sculpt) { this.sculpt.mesh.parent?.remove(this.sculpt.mesh); this.sculpt.mesh.geometry.dispose(); }
    const session = new SculptSession(o.mesh);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(session.v), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(session.normals, 3));
    g.setIndex(new THREE.BufferAttribute(session.tris, 1));
    (g as any).computeBoundsTree();
    const mesh = new THREE.Mesh(g, this.matFor(s.doc, o, s.shading === 'wire' ? 'solid' : s.shading));
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(worldMatrix(s.doc, o.id));
    mesh.matrixWorldNeedsUpdate = true;
    mesh.castShadow = true;
    this.scene.add(mesh);
    this.sculpt = { id: o.id, session, mesh, src: o.mesh };
    if (!this.brushRing) {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 48; i++) { const a = (i / 48) * Math.PI * 2; pts.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0)); }
      this.brushRing = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true, opacity: 0.85 }));
      this.brushRing.renderOrder = 30;
      this.brushRing.raycast = () => {};
      this.scene.add(this.brushRing);
    }
  }

  /** Hit point on the sculpt mesh (world) with its normal, or null. */
  private sculptHit(e: { clientX: number; clientY: number }) {
    if (!this.sculpt) return null;
    this.sculpt.mesh.updateMatrixWorld(true);
    const hits = this.rayFrom(e).intersectObject(this.sculpt.mesh, false);
    if (!hits.length) return null;
    const h = hits[0];
    const n = h.face ? h.face.normal.clone().transformDirection(this.sculpt.mesh.matrixWorld) : new THREE.Vector3(0, 0, 1);
    return { point: h.point, normal: n, distance: h.distance };
  }

  private worldPerPixel(point: THREE.Vector3): number {
    const v = this.views[this.activeView];
    const cam = v.rig.camera as any;
    if (cam.isOrthographicCamera) return (cam.top - cam.bottom) / cam.zoom / v.h;
    const d = point.distanceTo(cam.position);
    return (2 * d * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) / v.h;
  }

  private brushWorldRadius(point: THREE.Vector3) {
    return useApp.getState().brush.radius * this.worldPerPixel(point);
  }

  private toLocal(p: THREE.Vector3): [number, number, number] {
    const inv = this.sculpt!.mesh.matrixWorld.clone().invert();
    const q = p.clone().applyMatrix4(inv);
    return [q.x, q.y, q.z];
  }

  private localRadius(r: number) {
    // assume roughly uniform scale
    const s = new THREE.Vector3().setFromMatrixScale(this.sculpt!.mesh.matrixWorld);
    return r / ((Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3 || 1);
  }

  private strokeStart(e: PointerEvent) {
    const hit = this.sculptHit(e);
    if (!hit || !this.sculpt) return;
    this.canvas.setPointerCapture(e.pointerId);
    const b = this.effectiveBrush(e);
    const r = this.localRadius(this.brushWorldRadius(hit.point));
    this.sculpt.session.rebuildGrid(r);
    this.stroke = { last: new THREE.Vector2(e.clientX, e.clientY), changed: false, dabs: 0 };
    if (b.type === 'grab') {
      const camDir = new THREE.Vector3(); this.views[this.activeView].rig.camera.getWorldDirection(camDir);
      this.stroke.grabPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir, hit.point);
      this.stroke.grabStart = hit.point.clone();
      this.sculpt.session.grabStart(this.toLocal(hit.point), r, b.symmetryX);
    } else {
      this.sculpt.session.dab(b, this.toLocal(hit.point), r);
      this.stroke.changed = true;
      this.refreshSculptMesh();
    }
  }

  private effectiveBrush(e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    const b = { ...useApp.getState().brush };
    if (e.shiftKey) b.type = 'smooth';
    if (e.ctrlKey || e.metaKey) b.invert = !b.invert;
    return b;
  }

  private sculptMove(e: PointerEvent) {
    if (!this.sculpt) return;
    const hit = this.sculptHit(e);
    // brush cursor
    if (this.brushRing) {
      if (hit) {
        const r = this.brushWorldRadius(hit.point);
        this.brushRing.position.copy(hit.point).addScaledVector(hit.normal, 0.05);
        this.brushRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), hit.normal);
        this.brushRing.scale.setScalar(r);
        this.brushRing.visible = true;
        const b = this.effectiveBrush(e);
        (this.brushRing.material as THREE.LineBasicMaterial).color.set(b.type === 'smooth' ? '#9cc2ff' : b.invert ? '#ff8a7a' : '#ffffff');
      } else this.brushRing.visible = false;
      this.invalidate();
    }
    const st = this.stroke;
    if (!st) return;
    const b = this.effectiveBrush(e);
    if (b.type === 'grab' && st.grabPlane && st.grabStart) {
      const p = new THREE.Vector3();
      if (!this.rayFrom(e).ray.intersectPlane(st.grabPlane, p)) return;
      const inv = this.sculpt.mesh.matrixWorld.clone().invert();
      const a = st.grabStart.clone().applyMatrix4(inv), c = p.applyMatrix4(inv);
      this.sculpt.session.grabMove([c.x - a.x, c.y - a.y, c.z - a.z]);
      st.changed = true;
      this.refreshSculptMesh();
      return;
    }
    const cur = new THREE.Vector2(e.clientX, e.clientY);
    const spacing = Math.max(2, useApp.getState().brush.radius * 0.15);
    const dist = cur.distanceTo(st.last);
    if (dist < spacing || !hit) return;
    // fill the gap with evenly spaced dabs
    const steps = Math.min(8, Math.floor(dist / spacing));
    const r = this.localRadius(this.brushWorldRadius(hit.point));
    for (let i = 1; i <= steps; i++) {
      const q = st.last.clone().lerp(cur, i / steps);
      const h = i === steps ? hit : this.sculptHit({ clientX: q.x, clientY: q.y });
      if (h) this.sculpt.session.dab(b, this.toLocal(h.point), r);
    }
    st.last = cur;
    st.changed = true;
    st.dabs++;
    if (st.dabs % 6 === 0) this.sculpt.session.rebuildGrid(r);
    this.refreshSculptMesh();
  }

  private refreshSculptMesh() {
    const sc = this.sculpt!;
    sc.session.computeNormals();
    const pos = sc.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    (pos.array as Float32Array).set(sc.session.v);
    pos.needsUpdate = true;
    (sc.mesh.geometry.getAttribute('normal') as THREE.BufferAttribute).needsUpdate = true;
    sc.mesh.geometry.computeBoundingSphere();
    (sc.mesh.geometry as any).boundsTree?.refit();
    this.invalidate();
  }

  private strokeEnd() {
    const st = this.stroke;
    this.stroke = null;
    if (!st?.changed || !this.sculpt) return;
    const sc = this.sculpt;
    const mesh = sc.session.toMesh();
    sc.src = mesh; // keep the session (no rebuild) when the doc updates with this mesh
    useApp.getState().runOp({
      label: 'Sculpt stroke',
      apply: (doc) => {
        if (!doc.objects[sc.id]) return null;
        const d = new DocDraftCls(doc);
        d.setMesh(sc.id, mesh);
        return { doc: d.doc };
      },
    }, {});
  }

  // ------------------------------------------------------------ public helpers

  frameSelection() {
    const s = useApp.getState();
    const box = new THREE.Box3();
    if (s.mode === 'edit' && s.active) {
      const o = s.doc.objects[s.active];
      const vs = Ops.selVerts(o.mesh!, s.editSel, s.selMode);
      const wm = worldMatrix(s.doc, s.active);
      for (const v of vs.length ? vs : Array.from({ length: o.mesh!.v.length / 3 }, (_, i) => i)) box.expandByPoint(new THREE.Vector3(...vget(o.mesh!, v)).applyMatrix4(wm));
    } else {
      const ids = s.selected.length ? s.selected : Object.keys(s.doc.objects);
      for (const id of ids) { const e = this.entries.get(id); if (e) box.expandByObject(e.obj); }
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 50));
    const v = this.views[this.activeView] ?? this.views[0];
    v.rig.frame(box);
    this.invalidate();
  }

  setView(name: 'top' | 'bottom' | 'front' | 'back' | 'right' | 'left' | 'iso') {
    const dirs: Record<string, [number, number, number]> = {
      top: [0, 0, 1], bottom: [0, 0, -1], front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0], iso: [1, -1, 0.8],
    };
    const label = name[0].toUpperCase() + name.slice(1);
    const v = this.views[this.activeView] ?? this.views[0];
    v.rig.setView(new THREE.Vector3(...dirs[name]), name === 'iso' ? 'Perspective' : label, name !== 'iso' && v.rig.useOrtho);
    if (useApp.getState().layout === 'single') this.views[0].name = v.rig.viewName;
    this.invalidate();
  }

  toggleOrtho() {
    const v = this.views[this.activeView] ?? this.views[0];
    v.rig.useOrtho = !v.rig.useOrtho;
    v.rig.sync();
    this.gizmo.camera = v.rig.camera;
    this.invalidate();
  }

  /** PNG snapshot of the main view. */
  snapshot(): string {
    if (useApp.getState().shading === 'render' && useApp.getState().layout === 'single') this.renderQuality();
    else this.render(true);
    return this.canvas.toDataURL('image/png');
  }

  /** Small isometric picture of some meshes (world space), for the parts library. */
  thumbnail(items: { mesh: MeshData; color: string }[], size = 96): string {
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight('#ffffff', '#40444c', 2.2));
    const sun = new THREE.DirectionalLight('#ffffff', 1.6); sun.position.set(-1, -2, 3); scene.add(sun);
    const box = new THREE.Box3();
    const geos: THREE.BufferGeometry[] = [];
    for (const it of items) {
      const g = this.buildGeometry(it.mesh, true, 35);
      geos.push(g);
      g.computeBoundingBox(); box.union(g.boundingBox!);
      scene.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: it.color, roughness: 0.6 })));
    }
    if (box.isEmpty()) return '';
    const c = box.getCenter(new THREE.Vector3());
    const r = box.getSize(new THREE.Vector3()).length() / 2 || 10;
    const cam = new THREE.OrthographicCamera(-r, r, r, -r, 0.1, r * 20);
    cam.up.set(0, 0, 1);
    cam.position.copy(c).add(new THREE.Vector3(1, -1.3, 0.9).normalize().multiplyScalar(r * 5));
    cam.lookAt(c);
    const rt = new THREE.WebGLRenderTarget(size, size, { samples: 4, colorSpace: THREE.SRGBColorSpace });
    const prev = this.renderer.getRenderTarget();
    const prevClear = this.renderer.getClearColor(new THREE.Color()), prevAlpha = this.renderer.getClearAlpha();
    const prevClip = this.renderer.localClippingEnabled;
    this.renderer.localClippingEnabled = false;
    this.renderer.setRenderTarget(rt);
    this.renderer.setClearColor('#262b33', 1);
    this.renderer.clear();
    this.renderer.render(scene, cam);
    const px = new Uint8Array(size * size * 4);
    this.renderer.readRenderTargetPixels(rt, 0, 0, size, size, px);
    this.renderer.setRenderTarget(prev);
    this.renderer.setClearColor(prevClear, prevAlpha);
    this.renderer.localClippingEnabled = prevClip;
    rt.dispose(); geos.forEach((g) => g.dispose());
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    const ctx = cv.getContext('2d')!;
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) img.data.set(px.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
    ctx.putImageData(img, 0, 0);
    this.invalidate();
    return cv.toDataURL('image/png');
  }

  /** Orbit the main camera (used by the on-screen navigation widget). */
  navOrbit(dx: number, dy: number) { this.views[this.activeView]?.rig.orbit(dx, dy); this.invalidate(); }
  navPan(dx: number, dy: number) { const v = this.views[this.activeView]; v?.rig.pan(dx, dy, v.h); this.invalidate(); }
  navZoom(f: number) { this.views[this.activeView]?.rig.zoom(f); this.invalidate(); }

  // ------------------------------------------------------------ rendering

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const s = useApp.getState();
    if (!this.needsRender) return;
    this.needsRender = false;
    if (s.shading === 'render' && s.layout === 'single') this.renderQuality();
    else this.render(false);
  };

  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private aoPass: GTAOPass | null = null;
  private renderFrames = 0;

  /** "Rendered" shading: soft shadows, image-based light and ambient occlusion. */
  private renderQuality() {
    const v = this.views[0];
    const cam = v.rig.camera;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!this.composer) {
      const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
      this.composer = new EffectComposer(this.renderer, rt);
      this.renderPass = new RenderPass(this.scene, cam);
      this.aoPass = new GTAOPass(this.scene, cam, w, h);
      this.aoPass.blendIntensity = 0.9;
      this.aoPass.updateGtaoMaterial({ radius: 6, distanceExponent: 1, thickness: 2, scale: 1 });
      this.composer.addPass(this.renderPass);
      this.composer.addPass(this.aoPass);
      this.composer.addPass(new OutputPass());
    }
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.renderPass!.camera = cam;
    this.aoPass!.camera = cam;
    const hidden: THREE.Object3D[] = [];
    const hide = (o: THREE.Object3D) => { if (o.visible) { o.visible = false; hidden.push(o); } };
    hide(this.grid); hide(this.wpDecal); hide(this.bed);
    for (const [, e] of this.entries) if (e.helper) hide(e.helper);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, w, h);
    this.renderer.clear();
    this.composer.render();
    hidden.forEach((o) => (o.visible = true));
    this.renderFrames++;
    const s = useApp.getState();
    this.updateLabels(s);
    this.onFrame?.();
  }

  get renderSamples() { return this.renderFrames; }

  render(forSnapshot: boolean) {
    const s = useApp.getState();
    const r = this.renderer;
    const H = this.container.clientHeight;
    r.setScissorTest(true);
    r.clear();
    const gizmoHelper = this.gizmo.getHelper();
    const gizmoVisible = gizmoHelper.visible;
    for (let i = 0; i < this.views.length; i++) {
      const v = this.views[i];
      const cam = v.rig.camera;
      // adapt grid density and fade distance
      const mat = this.grid.material as THREE.ShaderMaterial;
      const dist = v.rig.useOrtho ? (v.rig.ortho.top - v.rig.ortho.bottom) * 0.8 : v.rig.distance;
      mat.uniforms.uCell.value = gridCellFor(dist) * (dist > 400 ? 1 : 1);
      mat.uniforms.uFade.value = Math.max(400, dist * 6);
      const dm = this.wpDecal.material as THREE.ShaderMaterial;
      dm.uniforms.uCell.value = mat.uniforms.uCell.value;
      dm.uniforms.uFade.value = mat.uniforms.uFade.value;
      dm.uniforms.uRadius.value = Math.max(20, dist * 0.2);
      // the gizmo only appears in the view being worked in
      gizmoHelper.visible = gizmoVisible && i === this.activeView && !forSnapshot;
      if (gizmoHelper.visible) { this.gizmo.camera = cam; gizmoHelper.updateMatrixWorld(true); }
      r.setViewport(v.x, H - v.y - v.h, v.w, v.h);
      r.setScissor(v.x, H - v.y - v.h, v.w, v.h);
      r.render(this.scene, cam);
    }
    gizmoHelper.visible = gizmoVisible;
    r.setScissorTest(false);
    this.updateLabels(s);
    this.onFrame?.();
  }

  /** HTML labels: view names, selection size, measurement. */
  private updateLabels(s: AppState) {
    let html = '';
    for (let i = 0; i < this.views.length; i++) {
      const v = this.views[i];
      const name = this.views.length > 1 ? v.name : v.rig.viewName + (v.rig.useOrtho && v.rig.viewName === 'Perspective' ? ' (Ortho)' : '');
      html += `<div class="vp-name${i === this.activeView && this.views.length > 1 ? ' active' : ''}" style="left:${v.x + 10}px;top:${v.y + 8}px">${name}</div>`;
      if (i > 0) html += `<div class="vp-divider" style="left:${v.x}px;top:${v.y}px;width:${v.w}px;height:${v.h}px"></div>`;
    }
    const v0 = this.views[this.activeView] ?? this.views[0];
    // size label for selection (object mode)
    if (s.mode === 'object' && s.selected.length && !this.gizmoStart) {
      const box = new THREE.Box3();
      for (const id of s.selected) { const e = this.entries.get(id); if (e && e.kind !== 'light' && e.kind !== 'camera') box.expandByObject(e.obj); }
      if (!box.isEmpty()) {
        const size = box.getSize(new THREE.Vector3());
        // put the label just under the object's on-screen outline
        let maxY = -Infinity, sumX = 0;
        for (let i = 0; i < 8; i++) {
          const c = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
          const q = this.projectToScreen(c, this.activeView);
          maxY = Math.max(maxY, q.y); sumX += q.x;
        }
        const p = new THREE.Vector2(sumX / 8, Math.min(maxY + 10, v0.y + v0.h - 30));
        if (p.x > v0.x && p.x < v0.x + v0.w && p.y > v0.y)
          html += `<div class="vp-size" style="left:${p.x}px;top:${p.y}px">${fmt(size.x)} × ${fmt(size.y)} × ${fmt(size.z)} mm</div>`;
      }
    }
    if (s.measure) {
      const a = new THREE.Vector3(...s.measure.a), b = new THREE.Vector3(...s.measure.b);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const p = this.projectToScreen(mid, this.activeView);
      const d = a.distanceTo(b);
      if (d > 0) html += `<div class="vp-measure" style="left:${p.x}px;top:${p.y}px">${fmt(d)} mm<span>ΔX ${fmt(Math.abs(b.x - a.x))} · ΔY ${fmt(Math.abs(b.y - a.y))} · ΔZ ${fmt(Math.abs(b.z - a.z))}</span></div>`;
    }
    if (this.labels.innerHTML !== html) this.labels.innerHTML = html;
  }
}

const fmt = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(1) : n.toFixed(2)).replace(/\.?0+$/, '');

function isVisible(o: THREE.Object3D): boolean {
  let c: THREE.Object3D | null = o;
  while (c) { if (!c.visible) return false; c = c.parent; }
  return true;
}

import * as MeshOps from '../core/meshops';
function meshopsLazy() { return MeshOps; }

/** Switch to edit mode on the active mesh. */
export function enterEditMode() {
  const s = useApp.getState();
  const id = s.active ?? s.selected[s.selected.length - 1];
  if (!id) return;
  const o = s.doc.objects[id];
  if (!o?.mesh) { s.toast('Only mesh objects can be edited'); return; }
  s.set({ mode: 'edit', active: id, selected: [id], editSel: emptyEditSel(), lastOp: null });
  if (o.prim) s.toast('Editing the mesh: the shape stops being parametric once you change it');
}

export function enterSculptMode() {
  const s = useApp.getState();
  const id = s.active ?? s.selected[s.selected.length - 1];
  if (!id) { s.toast('Select a mesh to sculpt'); return; }
  const o = s.doc.objects[id];
  if (!o?.mesh) { s.toast('Only mesh objects can be sculpted'); return; }
  s.set({ mode: 'sculpt', active: id, selected: [id], editSel: emptyEditSel(), lastOp: null });
  const n = o.mesh.v.length / 3;
  if (n < 2000) s.toast(`This mesh has only ${n} vertices: use "Add detail" in the sculpt bar for smoother sculpting`);
}

export function exitEditMode() {
  useApp.getState().set({ mode: 'object', editSel: emptyEditSel() });
}

export { bounds };

/** visible in the document: the object and all its parents are shown */
function isVisibleObj(doc: Doc, id: string): boolean {
  let o = doc.objects[id];
  while (o) { if (!o.visible) return false; o = o.parent ? doc.objects[o.parent] : (undefined as any); }
  return true;
}
