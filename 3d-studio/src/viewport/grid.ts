// Infinite workplane grid drawn in a shader on the XY plane (Z is up).
// Minor lines every `cell` mm, major lines every 10 cells, red X / green Y axes.
import * as THREE from 'three';

/** decal = a small, fading patch drawn on top of coplanar faces (marks a custom workplane on a model) */
export function createGrid(decal = false): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(1, 1);
  const mat = new THREE.ShaderMaterial({
    // drawn first with the opaque pass and never writes depth, so models are always drawn over
    // it (a workplane on a face never hides the model behind it)
    transparent: decal,
    blending: decal ? THREE.NormalBlending : THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    depthWrite: false,
    polygonOffset: decal,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
    uniforms: {
      uCell: { value: 1 },
      uFade: { value: 600 },
      uColor: { value: new THREE.Color('#8a93a3') },
      uOrtho: { value: 0 },
      uScale: { value: 20000 },
      uRadius: { value: decal ? 60 : 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uScale;
      varying vec3 vWorld;
      varying vec2 vPlane;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        vPlane = position.xy * uScale;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uCell;
      uniform float uFade;
      uniform vec3 uColor;
      uniform float uRadius;
      varying vec3 vWorld;
      varying vec2 vPlane;
      float gridLine(vec2 p, float size) {
        vec2 c = p / size;
        vec2 d = fwidth(c);
        vec2 g = abs(fract(c - 0.5) - 0.5) / d;
        return 1.0 - min(min(g.x, g.y), 1.0);
      }
      void main() {
        vec2 p = vPlane;
        float minor = gridLine(p, uCell);
        float major = gridLine(p, uCell * 10.0);
        float dist = length(vWorld - cameraPosition) * 0.8;
        float fade = 1.0 - smoothstep(uFade * 0.4, uFade, dist);
        vec2 dAxis = fwidth(p);
        float ax = 1.0 - min(abs(p.y) / (dAxis.y * 1.5), 1.0);
        float ay = 1.0 - min(abs(p.x) / (dAxis.x * 1.5), 1.0);
        vec3 col = uColor;
        float a = max(minor * 0.18, major * 0.45);
        if (ax > 0.0) { col = mix(col, vec3(0.92, 0.3, 0.32), ax); a = max(a, ax * 0.9); }
        if (ay > 0.0) { col = mix(col, vec3(0.45, 0.8, 0.3), ay); a = max(a, ay * 0.9); }
        a *= fade;
        if (uRadius > 0.0) a *= (1.0 - smoothstep(uRadius * 0.5, uRadius, length(p))) * 1.4;
        if (a < 0.01) discard;
        gl_FragColor = vec4(col, a);
      }`,
    extensions: { derivatives: true } as any,
  });
  const mesh = new THREE.Mesh(geo, mat);
  // the grid is drawn in its own local XY plane, so it can be placed anywhere (custom workplane)
  mesh.matrixAutoUpdate = false;
  mesh.matrix.makeScale(20000, 20000, 1);
  mesh.renderOrder = decal ? 3 : -1;
  mesh.name = '__grid';
  mesh.raycast = () => {};
  return mesh;
}

/** Pick a grid cell size so lines stay readable at the current zoom. */
export function gridCellFor(distance: number): number {
  const steps = [0.1, 1, 10, 100, 1000];
  for (const s of steps) if (distance / s < 300) return s;
  return 1000;
}
