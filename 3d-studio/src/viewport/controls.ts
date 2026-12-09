// Camera navigation: orbit, pan and zoom around a target point.
// Mouse: right or middle drag = orbit, Shift + drag = pan, wheel = zoom to cursor.
// Alt/Option + left drag also orbits (handy on laptops).
// Trackpad: two-finger scroll orbits, Shift + scroll pans, pinch zooms.
import * as THREE from 'three';

export type NavMode = 'auto' | 'mouse' | 'trackpad';

export class CameraRig {
  target = new THREE.Vector3(0, 0, 0);
  persp: THREE.PerspectiveCamera;
  ortho: THREE.OrthographicCamera;
  useOrtho = false;
  /** fixed views (top/front/right) cannot orbit in quad layout */
  locked = false;
  viewName = 'Perspective';

  constructor(aspect: number) {
    this.persp = new THREE.PerspectiveCamera(40, aspect, 0.1, 100000);
    this.persp.up.set(0, 0, 1);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    this.ortho.up.set(0, 0, 1);
    this.persp.position.set(140, -180, 130);
    this.persp.lookAt(this.target);
    this.sync();
  }

  get camera(): THREE.Camera { return this.useOrtho ? this.ortho : this.persp; }

  get distance() { return this.persp.position.distanceTo(this.target); }

  setAspect(aspect: number) {
    this.persp.aspect = aspect;
    this.persp.updateProjectionMatrix();
    this.syncOrthoFrustum(aspect);
  }

  private aspect = 1;
  syncOrthoFrustum(aspect = this.aspect) {
    this.aspect = aspect;
    // match ortho view size to what the perspective camera sees at the target
    const h = 2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    this.ortho.left = (-h * aspect) / 2;
    this.ortho.right = (h * aspect) / 2;
    this.ortho.top = h / 2;
    this.ortho.bottom = -h / 2;
    this.ortho.zoom = 1;
    this.ortho.updateProjectionMatrix();
  }

  /** Copy the perspective camera pose to the ortho camera. */
  sync() {
    this.persp.lookAt(this.target);
    this.persp.updateMatrixWorld();
    const dir = new THREE.Vector3().subVectors(this.persp.position, this.target).normalize();
    this.ortho.position.copy(this.target).addScaledVector(dir, 5000);
    this.ortho.quaternion.copy(this.persp.quaternion);
    this.ortho.updateMatrixWorld();
    this.syncOrthoFrustum();
  }

  orbit(dx: number, dy: number) {
    if (this.locked) return;
    const offset = new THREE.Vector3().subVectors(this.persp.position, this.target);
    const sph = new THREE.Spherical();
    // spherical in a Z-up frame: convert to Y-up for THREE.Spherical
    const yup = new THREE.Vector3(offset.x, offset.z, -offset.y);
    sph.setFromVector3(yup);
    sph.theta -= dx * 0.008;
    sph.phi = THREE.MathUtils.clamp(sph.phi - dy * 0.008, 0.001, Math.PI - 0.001);
    yup.setFromSpherical(sph);
    offset.set(yup.x, -yup.z, yup.y);
    this.persp.position.copy(this.target).add(offset);
    this.viewName = this.useOrtho ? 'User Ortho' : 'Perspective';
    this.sync();
  }

  /** Pan by screen pixels (viewport height in px for scaling). */
  pan(dx: number, dy: number, viewportHeight: number) {
    const h = 2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    const perPx = h / viewportHeight;
    const right = new THREE.Vector3().setFromMatrixColumn(this.persp.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.persp.matrixWorld, 1);
    const move = right.multiplyScalar(-dx * perPx).add(up.multiplyScalar(dy * perPx));
    this.persp.position.add(move);
    this.target.add(move);
    this.sync();
  }

  /** Zoom by factor (<1 = closer), toward a world point under the cursor if given. */
  zoom(factor: number, toward?: THREE.Vector3) {
    const offset = new THREE.Vector3().subVectors(this.persp.position, this.target);
    const newLen = THREE.MathUtils.clamp(offset.length() * factor, 0.5, 50000);
    const actual = newLen / offset.length();
    if (toward) {
      // move target toward the point so the point stays under the cursor
      this.target.lerp(toward, 1 - actual);
    }
    offset.setLength(newLen);
    this.persp.position.copy(this.target).add(offset);
    this.sync();
  }

  /** Look from a direction (unit vector from target to camera). */
  setView(dir: THREE.Vector3, name: string, ortho: boolean) {
    const d = this.distance;
    const v = dir.clone().normalize();
    if (Math.abs(v.z) > 0.999) v.set(0, -0.0005, Math.sign(v.z)).normalize();
    this.persp.position.copy(this.target).addScaledVector(v, d);
    this.useOrtho = ortho;
    this.viewName = name;
    this.sync();
  }

  /** Frame a bounding box. */
  frame(box: THREE.Box3) {
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
    const dir = new THREE.Vector3().subVectors(this.persp.position, this.target).normalize();
    this.target.copy(c);
    const dist = r / Math.sin(THREE.MathUtils.degToRad(this.persp.fov / 2)) * 1.1;
    this.persp.position.copy(c).addScaledVector(dir, dist);
    this.sync();
  }
}
