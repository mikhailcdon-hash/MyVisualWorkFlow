// WebGL2 compositor + color engine.
//
// Every visible clip is drawn as a textured quad into an offscreen framebuffer
// ("accumulator") at project resolution. The fragment shader applies the full
// primary grade (exposure, white balance, lift/gamma/gain, contrast, saturation,
// hue, 3D LUT, vignette) per clip, and transitions are expressed as per-layer
// masks/fades. Adjustment clips re-grade everything beneath them.
// Serial color nodes: a layer with extra node grades is first graded node by
// node into an offscreen "node target" (in the clip's own image space, no
// transform), then that result is composited like any other layer.
// Keyer + stylize: a layer with `keyer`/`vfx` is first run through the FX pre-pass
// (FX_FS) into an offscreen target in its own image space; that keyed/stylized image
// then replaces the source for the grade, nodes and composite. Layers without them skip it.
// The same engine renders preview frames and export frames, so exports match.
import type { BlendMode, ChromaKey, ColorGrade, Transform, VideoFx } from '../types';
import { getLut, type Lut3D } from './lut';
import { bakeCurves, bakeHueCurves, isIdentity, isNeutralHueCurves } from './curves';
import { hexToRgb01, isKeyerActive, isVfxActive, keyChannel, keyChroma, luma709, MIN_KEY_CHROMA, pixelBlockUV } from './keyer';

export type LayerSource =
  | { kind: 'element'; el: TexImageSource; w: number; h: number }
  | { kind: 'pixels'; data: Uint8Array; w: number; h: number };

export interface Layer {
  key: string; // texture cache key (usually clip id)
  source: LayerSource | null; // null = adjustment layer
  dirty: boolean; // re-upload texture this frame
  transform: Transform;
  grade: ColorGrade;
  nodes?: ColorGrade[]; // extra serial node grades applied after `grade` (multi-pass)
  opacity: number;
  blend: BlendMode;
  fadeColor?: [number, number, number, number]; // rgb + amount (dip to color)
  wipe?: [number, number, number, number]; // visible rect in normalized output coords (x0,y0,x1,y1), y down
  circle?: number; // radius (normalized to diagonal) of iris reveal
  offset?: [number, number]; // extra translation in project px (slides)
  scaleMul?: number; // extra scale (zoom transition)
  fill?: boolean; // stretch to fill instead of fit (titles, solids)
  keyer?: ChromaKey; // chroma key (pre-pass in image space, before the grade); only set when enabled
  vfx?: VideoFx; // stylize effects (same pre-pass); only set when something is on
}

const VS = `#version 300 es
in vec2 a_pos; in vec2 a_uv;
uniform vec2 u_res;
out vec2 v_uv; out vec2 v_out;
void main(){
  v_uv = a_uv;
  v_out = a_pos / u_res;            // 0..1, y down
  vec2 c = v_out * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 v_uv; in vec2 v_out;
out vec4 o;
uniform sampler2D u_tex;
uniform sampler3D u_lut;
uniform sampler2D u_curve;
uniform sampler2D u_orig; // ungraded source for the before/after split when u_tex is a node result
uniform float u_hasOrig;
uniform sampler2D u_hueCurve; // 256x1 float: r hue shift (turns), g sat mult, b lum stops (by hue), a sat mult (by luma)
uniform float u_hasHueCurve;
uniform float u_hasCurve, u_blur, u_sharpen, u_grain, u_seed;
uniform vec2 u_texel;
uniform float u_wOn, u_wShape, u_wAngle, u_wSoft, u_wInvert;
uniform vec4 u_wRect;
uniform float u_qOn, u_qHue, u_qWidth, u_qSat, u_qLumMin, u_qLumMax, u_qSoft, u_qAdjHue, u_qAdjSat, u_qAdjExp, u_qShow;
uniform float u_hasLut, u_lutMix, u_lutSize;
uniform vec4 u_lift, u_gamma, u_gain, u_offset;
uniform float u_exposure, u_contrast, u_pivot, u_sat, u_temp, u_tint, u_hue, u_high, u_shad, u_vig, u_bypass;
uniform float u_opacity;
uniform vec4 u_fade;
uniform vec4 u_wipe;
uniform float u_circle;
uniform vec2 u_res;
uniform float u_flipY;
uniform float u_split;

const vec3 W709 = vec3(0.2126, 0.7152, 0.0722);

vec3 hueRotate(vec3 c, float deg){
  float a = radians(deg);
  float cs = cos(a), sn = sin(a);
  mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 yiq = toYIQ * c;
  yiq.yz = mat2(cs, sn, -sn, cs) * yiq.yz;
  return toRGB * yiq;
}

vec3 rgb2hsl(vec3 c){
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float l = (mx + mn) * 0.5, d = mx - mn, h = 0.0, s = 0.0;
  if (d > 1e-5) {
    s = l > 0.5 ? d / (2.0 - mx - mn) : d / (mx + mn);
    if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h *= 60.0;
  }
  return vec3(h, s, l);
}

vec3 hsl2rgb(vec3 hsl){ // h in degrees
  vec3 k = mod(hsl.x / 30.0 + vec3(0.0, 8.0, 4.0), 12.0);
  float a = hsl.y * min(hsl.z, 1.0 - hsl.z);
  return hsl.z - a * clamp(min(k - 3.0, 9.0 - k), -1.0, 1.0);
}

// Hue vs Hue / Sat / Lum and Lum vs Sat, all keyed on the incoming color.
// The hue shift runs along the same HSL hue axis the editor's rainbow shows.
vec3 hueCurves(vec3 c){
  vec3 hsl = rgb2hsl(c);
  float chroma = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  float w = smoothstep(0.0, 0.12, chroma); // near-greys have no stable hue: leave them alone
  vec4 k = texture(u_hueCurve, vec2(hsl.x / 360.0 + 0.5 / 256.0, 0.5));
  float ls = texture(u_hueCurve, vec2(dot(c, W709) * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).a;
  if (abs(k.r) * w > 0.0005) c = hsl2rgb(vec3(hsl.x + k.r * 360.0 * w, hsl.y, hsl.z));
  float l = dot(c, W709);
  c = mix(vec3(l), c, mix(1.0, k.g, w) * ls);
  c *= exp2(k.b * w);
  return clamp(c, 0.0, 1.0);
}

float qualMask(vec3 c){
  vec3 hsl = rgb2hsl(clamp(c, 0.0, 1.0));
  float dh = abs(mod(hsl.x - u_qHue + 540.0, 360.0) - 180.0);
  float sw = max(1.0, u_qWidth * 0.5);
  float soft = 0.02 + u_qSoft * 0.3;
  float mh = 1.0 - smoothstep(sw, sw + soft * 180.0, dh);
  float ms = smoothstep(u_qSat - soft, u_qSat + soft, hsl.y);
  float ml = smoothstep(u_qLumMin - soft, u_qLumMin + soft, hsl.z) * (1.0 - smoothstep(u_qLumMax - soft, u_qLumMax + soft, hsl.z));
  return mh * ms * ml;
}

vec3 grade(vec3 c){
  if (u_bypass > 0.5) return c;
  c *= exp2(u_exposure);
  c *= vec3(1.0 + 0.25 * u_temp + 0.05 * u_tint, 1.0 - 0.15 * u_tint, 1.0 - 0.25 * u_temp + 0.05 * u_tint);
  c += u_offset.rgb + u_offset.a;
  vec3 gain = max(vec3(0.0), 1.0 + u_gain.rgb + u_gain.a);
  vec3 lift = u_lift.rgb + u_lift.a;
  c = c * gain + lift * (1.0 - c);
  vec3 gexp = exp2(-(u_gamma.rgb + u_gamma.a) * 1.2);
  c = sign(c) * pow(abs(c), gexp);
  float l = dot(c, W709);
  c += u_shad * 0.35 * pow(clamp(1.0 - l, 0.0, 1.0), 3.0);
  c += u_high * 0.35 * pow(clamp(l, 0.0, 1.0), 3.0);
  c = (c - u_pivot) * u_contrast + u_pivot;
  l = dot(c, W709);
  c = mix(vec3(l), c, u_sat);
  if (abs(u_hue) > 0.01) c = hueRotate(c, u_hue);
  c = clamp(c, 0.0, 1.0);
  if (u_hasHueCurve > 0.5) c = hueCurves(c);
  if (u_qOn > 0.5) {
    float m = qualMask(c);
    vec3 q = c * exp2(u_qAdjExp);
    float ql = dot(q, W709);
    q = mix(vec3(ql), q, u_qAdjSat);
    if (abs(u_qAdjHue) > 0.01) q = hueRotate(q, u_qAdjHue);
    c = mix(c, q, m);
    if (u_qShow > 0.5) c = mix(vec3(dot(c, W709) * 0.25), c, m);
  }
  if (u_hasCurve > 0.5) {
    c = vec3(texture(u_curve, vec2(c.r * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).r,
             texture(u_curve, vec2(c.g * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).g,
             texture(u_curve, vec2(c.b * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).b);
  }
  if (u_hasLut > 0.5) {
    vec3 uvw = c * ((u_lutSize - 1.0) / u_lutSize) + 0.5 / u_lutSize;
    c = mix(c, texture(u_lut, uvw).rgb, u_lutMix);
  }
  if (u_vig > 0.0) {
    vec2 d = (v_out - 0.5) * vec2(u_res.x / u_res.y, 1.0);
    float v = smoothstep(0.35, 1.05, length(d) * 1.25);
    c *= 1.0 - u_vig * v;
  }
  return c;
}

float windowMask(vec2 uv){
  vec2 p = uv - u_wRect.xy;
  float a = radians(u_wAngle);
  p = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;
  float soft = max(0.001, u_wSoft * 0.5);
  float m;
  if (u_wShape < 0.5) {
    vec2 q = p / max(vec2(0.001), u_wRect.zw * 0.5);
    float d = length(q);
    m = 1.0 - smoothstep(1.0 - soft * 2.0, 1.0 + soft, d);
  } else if (u_wShape < 1.5) {
    vec2 q = abs(p) - u_wRect.zw * 0.5;
    float d = max(q.x, q.y);
    m = 1.0 - smoothstep(-soft * 0.5, soft * 0.5, d);
  } else {
    m = smoothstep(-soft, soft, -p.y);
  }
  return u_wInvert > 0.5 ? 1.0 - m : m;
}

void main(){
  if (v_out.x < u_wipe.x || v_out.y < u_wipe.y || v_out.x > u_wipe.z || v_out.y > u_wipe.w) discard;
  if (u_circle >= 0.0) {
    vec2 d = (v_out - 0.5) * vec2(u_res.x / u_res.y, 1.0);
    if (length(d) > u_circle) discard;
  }
  vec2 uv = v_uv;
  if (u_flipY > 0.5) uv.y = 1.0 - uv.y;
  vec4 t = texture(u_tex, uv);
  vec4 t0 = u_hasOrig > 0.5 ? texture(u_orig, uv) : t;
  vec3 c0 = t0.a > 0.0 ? t0.rgb / t0.a : vec3(0.0);
  if (u_blur > 0.01) {
    // 16-tap golden-angle disc blur
    vec4 acc = t; float wsum = 1.0;
    for (int i = 1; i < 17; i++) {
      float fi = float(i);
      float r = sqrt(fi / 16.0) * u_blur;
      float a = fi * 2.39996;
      acc += texture(u_tex, uv + vec2(cos(a), sin(a)) * r * u_texel);
      wsum += 1.0;
    }
    t = acc / wsum;
  }
  if (u_sharpen > 0.01) {
    vec4 n = texture(u_tex, uv + vec2(u_texel.x, 0.0)) + texture(u_tex, uv - vec2(u_texel.x, 0.0))
           + texture(u_tex, uv + vec2(0.0, u_texel.y)) + texture(u_tex, uv - vec2(0.0, u_texel.y));
    t.rgb = clamp(t.rgb + u_sharpen * (t.rgb - n.rgb * 0.25), 0.0, t.a);
  }
  vec3 c = t.a > 0.0 ? t.rgb / t.a : vec3(0.0);
  if (u_wOn > 0.5) c = mix(c, grade(c), windowMask(v_uv));
  else c = grade(c);
  if (u_grain > 0.0) {
    float n = fract(sin(dot(v_out * u_res + u_seed, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
    float l = dot(c, W709);
    c += n * u_grain * 0.18 * (1.0 - abs(l - 0.5));
  }
  if (v_out.x < u_split) c = c0; // before/after compare: left side ungraded
  c = mix(c, u_fade.rgb, u_fade.a);
  float a = t.a * u_opacity;
  o = vec4(c * a, a);
}`;

const BLIT_FS = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o;
uniform sampler2D u_tex;
void main(){ vec4 c = texture(u_tex, vec2(v_uv.x, 1.0 - v_uv.y)); o = vec4(c.rgb + (1.0 - c.a) * 0.0, 1.0); }`;

// Per-clip pre-pass (chroma key + stylize), run in the clip's own image space before
// the grade / composite, so keyed pixels become real transparency. Input and output use
// the source layout (row 0 = image top); all sizes are fractions of the image height,
// so preview (proxies, preview scale) and export look the same.
//  u_pass 0: warp (mirror, lens) -> sample (aberration, pixelate) -> key + despill (+ shrink)
//            -> posterize / invert, premultiplied out (or the matte as opaque grey)
//  u_pass 1: glow bright-pass + horizontal blur into a quarter-size target
//  u_pass 2: vertical blur of that + add onto the pass-0 image (u_base)
const FX_FS = `#version 300 es
precision highp float;
in vec2 v_uv; in vec2 v_out;
out vec4 o;
uniform sampler2D u_tex;
uniform sampler2D u_base;
uniform int u_pass;
uniform vec2 u_texel;
uniform float u_aspect;
uniform float u_mirror, u_lens, u_pixel, u_aberr;
uniform float u_keyOn, u_tol, u_soft, u_spill, u_shrink, u_matte, u_keyCh, u_keyNorm, u_keyY;
uniform vec2 u_keyCbCr;
uniform float u_poster, u_invert;
uniform float u_glow, u_glowThr;
uniform vec2 u_dir;

const vec3 W709 = vec3(0.2126, 0.7152, 0.0722);

vec3 straight(vec4 t){ return t.a > 0.0 ? t.rgb / t.a : vec3(0.0); }
vec2 chroma(vec3 c){ float y = dot(c, W709); return vec2((c.b - y) / 1.8556, (c.r - y) / 1.5748); }
// chroma distance from the key, brightness-compensated so shadows / hot spots of the screen key too
float keyA(vec3 c){
  float g = clamp(u_keyY / max(1e-4, dot(c, W709)), 0.5, 2.0);
  vec2 p = chroma(c) * g;
  float kn = length(u_keyCbCr);
  if (kn < 1e-6) return smoothstep(u_tol, u_tol + u_soft, length(p) / u_keyNorm);
  vec2 kd = u_keyCbCr / kn;
  float along = dot(p, kd);
  float perp = length(p - along * kd);
  // off-hue error + only the saturation shortfall (a more saturated screen still keys fully)
  return smoothstep(u_tol, u_tol + u_soft, (perp * kn / max(kn, along) + max(0.0, kn - along)) / u_keyNorm);
}

vec4 keyed(vec2 uv){
  vec4 t = texture(u_tex, uv);
  if (u_keyOn < 0.5) return t;
  vec3 c = straight(t);
  float m = keyA(c);
  if (u_shrink > 0.0 && m > 0.0) {
    vec2 r = vec2(u_shrink / u_aspect, u_shrink);
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.785398;
      m = min(m, keyA(straight(texture(u_tex, uv + vec2(cos(a), sin(a)) * r))));
    }
  }
  if (u_spill > 0.0) {
    float k = u_keyCh < 0.5 ? c.r : u_keyCh < 1.5 ? c.g : c.b;
    float lim = u_keyCh < 0.5 ? max(c.g, c.b) : u_keyCh < 1.5 ? max(c.r, c.b) : max(c.r, c.g);
    k = mix(k, min(k, lim), u_spill);
    if (u_keyCh < 0.5) c.r = k; else if (u_keyCh < 1.5) c.g = k; else c.b = k;
  }
  float a = t.a * m;
  return vec4(c * a, a);
}

// pixelate: average of 4 keyed taps inside the block (steadier than one point sample)
vec4 sampleAt(vec2 uv){
  if (u_pixel <= 0.0) return keyed(uv);
  vec2 bs = vec2(u_pixel / u_aspect, u_pixel);
  vec2 c = (floor((uv - 0.5) / bs) + 0.5) * bs + 0.5;
  vec2 q = bs * 0.25;
  return 0.25 * (keyed(c + vec2(-q.x, -q.y)) + keyed(c + vec2(q.x, -q.y)) + keyed(c + vec2(-q.x, q.y)) + keyed(c + vec2(q.x, q.y)));
}

vec2 warp(vec2 uv){
  if (u_mirror > 0.5) {
    if ((u_mirror < 1.5 || u_mirror > 2.5) && uv.x > 0.5) uv.x = 1.0 - uv.x;
    if (u_mirror > 1.5 && uv.y > 0.5) uv.y = 1.0 - uv.y;
  }
  if (u_lens != 0.0) {
    // radius normalized so the corners are at 1; k > 0 barrel (corners stay put), k < 0 pincushion
    vec2 d = (uv - 0.5) * vec2(u_aspect, 1.0) / length(vec2(u_aspect, 1.0)) * 2.0;
    float r2 = dot(d, d);
    float k = u_lens > 0.0 ? u_lens * 0.6 : u_lens * 0.5;
    float f = (1.0 + k * r2) / (k > 0.0 ? 1.0 + k : 1.0);
    uv = 0.5 + (uv - 0.5) * f;
  }
  return uv;
}

void main(){
  if (u_pass == 1) {
    // bright pass + horizontal gaussian; two rows per tap so thin highlights are not skipped
    vec3 acc = vec3(0.0); float ws = 0.0;
    for (int i = -6; i <= 6; i++) {
      float fi = float(i);
      float w = exp(-fi * fi / 18.0);
      vec2 p = v_uv + u_dir * fi;
      vec4 s = 0.5 * (texture(u_tex, p + vec2(0.0, u_texel.y)) + texture(u_tex, p - vec2(0.0, u_texel.y)));
      float l = dot(straight(s), W709);
      acc += s.rgb * smoothstep(u_glowThr, u_glowThr + 0.2, l) * w;
      ws += w;
    }
    o = vec4(acc / ws, 1.0);
    return;
  }
  if (u_pass == 2) {
    vec3 acc = vec3(0.0); float ws = 0.0;
    for (int i = -6; i <= 6; i++) {
      float fi = float(i);
      float w = exp(-fi * fi / 18.0);
      acc += texture(u_tex, v_uv + u_dir * fi).rgb * w;
      ws += w;
    }
    vec4 b = texture(u_base, v_uv);
    vec3 rgb = min(b.rgb + acc / ws * u_glow * 2.5, vec3(1.0));
    float a = clamp(max(b.a, max(rgb.r, max(rgb.g, rgb.b))), 0.0, 1.0);
    o = vec4(rgb, a);
    return;
  }
  vec2 uv = warp(v_uv);
  vec4 t;
  if (u_aberr > 0.0) {
    // color fringe: red pushed outward, blue inward (premultiplied channels stay <= alpha)
    vec4 cg = sampleAt(uv);
    vec4 cr = sampleAt(0.5 + (uv - 0.5) * (1.0 + u_aberr));
    vec4 cb = sampleAt(0.5 + (uv - 0.5) * (1.0 - u_aberr));
    t = vec4(cr.r, cg.g, cb.b, max(cg.a, max(cr.a, cb.a)));
  } else t = sampleAt(uv);
  if (u_matte > 0.5) { o = vec4(vec3(t.a), 1.0); return; }
  if (u_poster >= 2.0 || u_invert > 0.5) {
    vec3 c = straight(t);
    if (u_poster >= 2.0) c = floor(clamp(c, 0.0, 1.0) * (u_poster - 1.0) + 0.5) / (u_poster - 1.0);
    if (u_invert > 0.5) c = 1.0 - clamp(c, 0.0, 1.0);
    t = vec4(c * t.a, t.a);
  }
  o = t;
}`;

function compile(gl: WebGL2RenderingContext, vs: string, fs: string) {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader error');
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'a_pos');
  gl.bindAttribLocation(p, 1, 'a_uv');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link error');
  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i)!;
    uniforms[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u: uniforms };
}

interface Target { fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number }

export class GLRenderer {
  gl: WebGL2RenderingContext;
  private prog: ReturnType<typeof compile>;
  private blit: ReturnType<typeof compile>;
  private fx: ReturnType<typeof compile>;
  private vbo: WebGLBuffer;
  private textures = new Map<string, { tex: WebGLTexture; w: number; h: number; used: number }>();
  private lutTex = new Map<string, WebGLTexture>();
  private curveTex = new Map<string, { tex: WebGLTexture; used: number }>();
  private hueCurveTex = new Map<string, WebGLTexture>(); // baked hue curves by JSON key (unit 4)
  private dummyLut: WebGLTexture;
  private dummy2D: WebGLTexture;
  private targets: Target[] = [];
  private nodeTargets = new Map<string, { pair: Target[]; used: number }>(); // ping-pong pairs for color nodes, by size
  private nodeFormat: 'f16' | 'u8';
  private maxTex: number;
  private frameNo = 0;
  /** Before/after wipe position in output space (0..1); -1 = off. Preview only. */
  compareSplit = -1;
  width = 0; // project resolution
  height = 0;
  pixelW = 0; // actual render resolution
  pixelH = 0;

  constructor(public canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: false, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.prog = compile(gl, VS, FS);
    this.blit = compile(gl, VS, BLIT_FS);
    this.fx = compile(gl, VS, FX_FS);
    this.vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    this.dummy2D = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.dummy2D);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.dummyLut = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, this.dummyLut);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    // node passes keep half-float precision between nodes when the GPU can render to it
    this.nodeFormat = gl.getExtension('EXT_color_buffer_float') ? 'f16' : 'u8';
    this.maxTex = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096);
  }

  resize(projectW: number, projectH: number, scale: number) {
    const pw = Math.max(2, Math.round(projectW * scale));
    const ph = Math.max(2, Math.round(projectH * scale));
    this.width = projectW;
    this.height = projectH;
    if (pw === this.pixelW && ph === this.pixelH) return;
    this.pixelW = pw;
    this.pixelH = ph;
    this.canvas.width = pw;
    this.canvas.height = ph;
    const gl = this.gl;
    for (const t of this.targets) { gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex); }
    this.targets = [0, 1].map(() => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, pw, ph, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { fb, tex, w: pw, h: ph };
    });
  }

  private getTexture(key: string, src: LayerSource, upload: boolean) {
    const gl = this.gl;
    let entry = this.textures.get(key);
    if (!entry) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      entry = { tex, w: 0, h: 0, used: 0 };
      this.textures.set(key, entry);
      upload = true;
    }
    entry.used = this.frameNo;
    gl.bindTexture(gl.TEXTURE_2D, entry.tex);
    if (upload) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      if (src.kind === 'element') {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src.el);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, src.w, src.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, src.data);
      }
      entry.w = src.w;
      entry.h = src.h;
    }
    return entry;
  }

  private getLutTexture(id: string | null): { tex: WebGLTexture; lut?: Lut3D } {
    if (!id) return { tex: this.dummyLut };
    const lut = getLut(id);
    if (!lut) return { tex: this.dummyLut };
    let tex = this.lutTex.get(id);
    const gl = this.gl;
    if (!tex) {
      tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, tex);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, lut.size, lut.size, lut.size, 0, gl.RGBA, gl.FLOAT, lut.data);
      this.lutTex.set(id, tex);
    }
    return { tex, lut };
  }

  /** Quad corners in project pixel space for a layer, plus UVs (with crop). */
  private quad(layer: Layer, srcW: number, srcH: number): Float32Array {
    const W = this.width, H = this.height;
    const t = layer.transform;
    let bw: number, bh: number;
    if (layer.fill) { bw = W; bh = H; } else {
      const fit = Math.min(W / srcW, H / srcH);
      bw = srcW * fit; bh = srcH * fit;
    }
    const s = t.scale * (layer.scaleMul ?? 1);
    const hw = (bw * s) / 2, hh = (bh * s) / 2;
    // crop shrinks the quad and the uv range together
    const x0 = -hw + 2 * hw * t.cropL, x1 = hw - 2 * hw * t.cropR;
    const y0 = -hh + 2 * hh * t.cropT, y1 = hh - 2 * hh * t.cropB;
    let u0 = t.cropL, u1 = 1 - t.cropR, v0 = t.cropT, v1 = 1 - t.cropB;
    if (t.flipH) [u0, u1] = [u1, u0];
    if (t.flipV) [v0, v1] = [v1, v0];
    const rad = (t.rotation * Math.PI) / 180;
    const cs = Math.cos(rad), sn = Math.sin(rad);
    const cx = W / 2 + t.x + (layer.offset?.[0] ?? 0);
    const cy = H / 2 + t.y + (layer.offset?.[1] ?? 0);
    const pt = (x: number, y: number) => [cx + x * cs - y * sn, cy + x * sn + y * cs];
    const [ax, ay] = pt(x0, y0), [bx, by] = pt(x1, y0), [cx2, cy2] = pt(x0, y1), [dx, dy] = pt(x1, y1);
    return new Float32Array([ax, ay, u0, v0, bx, by, u1, v0, cx2, cy2, u0, v1, dx, dy, u1, v1]);
  }

  private setGradeUniforms(g: ColorGrade, layer: Layer, flipY: boolean, texW = 1, texH = 1, split = this.compareSplit) {
    const gl = this.gl;
    const u = this.prog.u;
    const on = !g.bypass;
    gl.uniform1f(u.u_blur, on ? g.blur ?? 0 : 0);
    gl.uniform1f(u.u_sharpen, on ? g.sharpen ?? 0 : 0);
    gl.uniform1f(u.u_grain, on ? g.grain ?? 0 : 0);
    gl.uniform1f(u.u_seed, (this.frameNo % 97) * 1.37);
    gl.uniform2f(u.u_texel, 1 / Math.max(1, texW), 1 / Math.max(1, texH));
    const w = on && g.window?.enabled ? g.window : null;
    gl.uniform1f(u.u_wOn, w ? 1 : 0);
    if (w) {
      gl.uniform1f(u.u_wShape, w.shape === 'circle' ? 0 : w.shape === 'rect' ? 1 : 2);
      gl.uniform4f(u.u_wRect, w.cx, w.cy, w.w, w.h);
      gl.uniform1f(u.u_wAngle, w.angle);
      gl.uniform1f(u.u_wSoft, w.soft);
      gl.uniform1f(u.u_wInvert, w.invert ? 1 : 0);
    }
    const q = on && g.qualifier?.enabled ? g.qualifier : null;
    gl.uniform1f(u.u_qOn, q ? 1 : 0);
    if (q) {
      gl.uniform1f(u.u_qHue, q.hue); gl.uniform1f(u.u_qWidth, q.hueWidth); gl.uniform1f(u.u_qSat, q.satMin);
      gl.uniform1f(u.u_qLumMin, q.lumMin); gl.uniform1f(u.u_qLumMax, q.lumMax); gl.uniform1f(u.u_qSoft, q.soft);
      gl.uniform1f(u.u_qAdjHue, q.adjHue); gl.uniform1f(u.u_qAdjSat, q.adjSat); gl.uniform1f(u.u_qAdjExp, q.adjExp);
      gl.uniform1f(u.u_qShow, q.showMask ? 1 : 0);
    }
    const curves = on && !isIdentity(g.curves) ? g.curves! : null;
    gl.activeTexture(gl.TEXTURE2);
    if (curves) {
      const key = JSON.stringify(curves);
      let e = this.curveTex.get(key);
      if (!e) {
        const tex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, bakeCurves(curves));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        e = { tex, used: 0 };
        this.curveTex.set(key, e);
        if (this.curveTex.size > 64) { const [k0, v0] = this.curveTex.entries().next().value!; gl.deleteTexture(v0.tex); this.curveTex.delete(k0); }
      }
      gl.bindTexture(gl.TEXTURE_2D, e.tex);
    } else gl.bindTexture(gl.TEXTURE_2D, this.dummy2D);
    gl.uniform1i(u.u_curve, 2);
    gl.uniform1f(u.u_hasCurve, curves ? 1 : 0);
    // unit 4: hue curves (skipped entirely when undefined/neutral)
    const hc = on && !isNeutralHueCurves(g.hueCurves) ? g.hueCurves! : null;
    gl.activeTexture(gl.TEXTURE4);
    if (hc) {
      const key = JSON.stringify(hc);
      let tex = this.hueCurveTex.get(key);
      if (!tex) {
        tex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, 1, 0, gl.RGBA, gl.FLOAT, bakeHueCurves(hc));
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); // hue wraps around
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        this.hueCurveTex.set(key, tex);
        if (this.hueCurveTex.size > 64) { const [k0, v0] = this.hueCurveTex.entries().next().value!; gl.deleteTexture(v0); this.hueCurveTex.delete(k0); }
      }
      gl.bindTexture(gl.TEXTURE_2D, tex);
    } else gl.bindTexture(gl.TEXTURE_2D, this.dummy2D);
    gl.uniform1i(u.u_hueCurve, 4);
    gl.uniform1f(u.u_hasHueCurve, hc ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform4fv(u.u_lift, g.lift);
    gl.uniform4fv(u.u_gamma, g.gamma);
    gl.uniform4fv(u.u_gain, g.gain);
    gl.uniform4fv(u.u_offset, g.offset);
    gl.uniform1f(u.u_exposure, g.exposure);
    gl.uniform1f(u.u_contrast, g.contrast);
    gl.uniform1f(u.u_pivot, g.pivot);
    gl.uniform1f(u.u_sat, g.saturation);
    gl.uniform1f(u.u_temp, g.temperature);
    gl.uniform1f(u.u_tint, g.tint);
    gl.uniform1f(u.u_hue, g.hue);
    gl.uniform1f(u.u_high, g.highlights);
    gl.uniform1f(u.u_shad, g.shadows);
    gl.uniform1f(u.u_vig, g.vignette);
    gl.uniform1f(u.u_bypass, g.bypass ? 1 : 0);
    gl.uniform1f(u.u_split, split);
    gl.uniform1f(u.u_opacity, layer.opacity);
    gl.uniform4fv(u.u_fade, layer.fadeColor ?? [0, 0, 0, 0]);
    gl.uniform4fv(u.u_wipe, layer.wipe ?? [-1, -1, 2, 2]);
    gl.uniform1f(u.u_circle, layer.circle ?? -1);
    gl.uniform2f(u.u_res, this.width, this.height);
    gl.uniform1f(u.u_flipY, flipY ? 1 : 0);
    const { tex, lut } = this.getLutTexture(g.bypass ? null : g.lutId);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.uniform1i(u.u_lut, 1);
    gl.uniform1f(u.u_hasLut, lut ? 1 : 0);
    gl.uniform1f(u.u_lutSize, lut ? lut.size : 1);
    gl.uniform1f(u.u_lutMix, g.lutMix);
    // unit 3: original source for the split compare (only bound for node composites)
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.dummy2D);
    gl.uniform1i(u.u_orig, 3);
    gl.uniform1f(u.u_hasOrig, 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.u_tex, 0);
  }

  /** Use `tex` as the ungraded image for the before/after split (call after setGradeUniforms). */
  private setOrig(tex: WebGLTexture) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1f(this.prog.u.u_hasOrig, 1);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** A pair of offscreen targets of the given size for node passes (cached, reused across frames). */
  private nodePair(w: number, h: number, tag = ''): Target[] {
    const key = `${tag}${w}x${h}`;
    let e = this.nodeTargets.get(key);
    if (!e) {
      const gl = this.gl;
      const pair = [0, 1].map(() => {
        const tex = gl.createTexture()!;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        if (this.nodeFormat === 'f16') gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
        else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const fb = gl.createFramebuffer()!;
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        return { fb, tex, w, h };
      });
      if (this.nodeFormat === 'f16' && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        // half-float targets not renderable after all: fall back to 8-bit
        for (const t of pair) { gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex); }
        this.nodeFormat = 'u8';
        return this.nodePair(w, h, tag);
      }
      e = { pair, used: 0 };
      this.nodeTargets.set(key, e);
    }
    e.used = this.frameNo;
    return e.pair;
  }

  /**
   * Run `grades` one after another over `input` into a w×h node target and return it.
   * acc=false: input is a clip source (row 0 = image top), the result uses the same layout,
   *            so it can be composited exactly like the source.
   * acc=true:  input is the accumulator (stored upside down, like drawFullscreen expects).
   * v_uv is the clip's image uv in both cases, so power windows of every node line up.
   * texW/texH: source size used for blur/sharpen texel steps (same as the single-pass path).
   */
  private runNodes(input: WebGLTexture, grades: ColorGrade[], layer: Layer, acc: boolean, w: number, h: number, texW: number, texH: number): Target {
    const gl = this.gl;
    const pair = this.nodePair(w, h);
    const neutral: Layer = { ...layer, opacity: 1, wipe: undefined, circle: undefined, fadeColor: undefined };
    // full-target quad: (a_pos, a_uv) with v flipped for the source layout
    const quad = acc
      ? new Float32Array([0, 0, 0, 0, w, 0, 1, 0, 0, h, 0, 1, w, h, 1, 1])
      : new Float32Array([0, h, 0, 0, w, h, 1, 0, 0, 0, 0, 1, w, 0, 1, 1]);
    gl.useProgram(this.prog.p);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, w, h);
    let read = input;
    let k = 0;
    for (const g of grades) {
      const dst = pair[k];
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
      this.setGradeUniforms(g, neutral, acc, texW, texH, -1);
      gl.uniform2f(this.prog.u.u_res, w, h); // positions are in node-target pixels
      gl.bindTexture(gl.TEXTURE_2D, read);
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      read = dst.tex;
      k = 1 - k;
    }
    gl.viewport(0, 0, this.pixelW, this.pixelH);
    return pair[1 - k];
  }

  /**
   * Node-target size for a layer: the source size (so node 1 reads it texel for texel and
   * the result is resampled only once, like the single-pass path). Tiny sources such as
   * 1×1 solids use the layer's on-screen footprint instead so windows stay smooth.
   */
  private nodeSize(layer: Layer, srcW: number, srcH: number): [number, number] {
    const clamp = (v: number) => Math.max(2, Math.min(this.maxTex, Math.round(v)));
    if (srcW >= 16 && srcH >= 16) return [clamp(srcW), clamp(srcH)];
    const W = this.width, H = this.height;
    let bw = W, bh = H;
    if (!layer.fill) { const fit = Math.min(W / srcW, H / srcH); bw = srcW * fit; bh = srcH * fit; }
    const k = (this.pixelW / Math.max(1, W)) * Math.abs(layer.transform.scale * (layer.scaleMul ?? 1));
    return [clamp(bw * k), clamp(bh * k)];
  }

  /** True when the layer needs the keyer / stylize pre-pass. */
  private hasFx(layer: Layer) {
    return isKeyerActive(layer.keyer) || isVfxActive(layer.vfx);
  }

  /**
   * Keyer + stylize pre-pass: render `input` (a clip source, row 0 = image top) through FX_FS
   * into a node-sized target with the same layout, so it can replace the source everywhere.
   */
  private runFx(input: WebGLTexture, layer: Layer, srcW: number, srcH: number): Target {
    const gl = this.gl;
    const P = this.fx;
    const u = P.u;
    const [w, h] = this.nodeSize(layer, srcW, srcH);
    const pair = this.nodePair(w, h, 'fx:');
    const quadFor = (qw: number, qh: number) => new Float32Array([0, qh, 0, 0, qw, qh, 1, 0, 0, 0, 0, 1, qw, 0, 1, 1]);
    const k = isKeyerActive(layer.keyer) ? layer.keyer : null;
    const fx = layer.vfx ?? {};
    const aspect = w / h;
    gl.useProgram(P.p);
    gl.disable(gl.BLEND);
    // pass 0: key + stylize
    gl.bindFramebuffer(gl.FRAMEBUFFER, pair[0].fb);
    gl.viewport(0, 0, w, h);
    gl.uniform2f(u.u_res, w, h);
    gl.uniform1i(u.u_pass, 0);
    gl.uniform1f(u.u_aspect, aspect);
    gl.uniform2f(u.u_texel, 1 / Math.max(1, srcW), 1 / Math.max(1, srcH));
    const mirror = fx.mirror ?? 'none';
    gl.uniform1f(u.u_mirror, mirror === 'h' ? 1 : mirror === 'v' ? 2 : mirror === 'quad' ? 3 : 0);
    gl.uniform1f(u.u_lens, Math.max(-1, Math.min(1, fx.lensDistort ?? 0)));
    gl.uniform1f(u.u_pixel, (fx.pixelate ?? 0) >= 1 ? pixelBlockUV(fx.pixelate!) : 0);
    gl.uniform1f(u.u_aberr, Math.max(0, fx.aberration ?? 0) * 0.02);
    gl.uniform1f(u.u_keyOn, k ? 1 : 0);
    if (k) {
      const [cb, cr] = keyChroma(k.color);
      gl.uniform2f(u.u_keyCbCr, cb, cr);
      gl.uniform1f(u.u_keyNorm, Math.max(MIN_KEY_CHROMA, Math.hypot(cb, cr)));
      gl.uniform1f(u.u_keyY, luma709(...hexToRgb01(k.color)));
      gl.uniform1f(u.u_tol, k.tolerance);
      gl.uniform1f(u.u_soft, Math.max(0.001, k.softness));
      gl.uniform1f(u.u_spill, Math.max(0, Math.min(1, k.spill)));
      gl.uniform1f(u.u_keyCh, keyChannel(k.color));
      gl.uniform1f(u.u_shrink, Math.max(0, k.shrink ?? 0) * 6 / 1080);
    } else {
      gl.uniform1f(u.u_spill, 0);
      gl.uniform1f(u.u_shrink, 0);
    }
    gl.uniform1f(u.u_matte, k?.matte ? 1 : 0);
    gl.uniform1f(u.u_poster, (fx.posterize ?? 0) >= 2 ? Math.round(fx.posterize!) : 0);
    gl.uniform1f(u.u_invert, fx.invert ? 1 : 0);
    gl.activeTexture(gl.TEXTURE5);
    gl.bindTexture(gl.TEXTURE_2D, this.dummy2D);
    gl.uniform1i(u.u_base, 5);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.u_tex, 0);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.bufferData(gl.ARRAY_BUFFER, quadFor(w, h), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    let out = pair[0];
    const glow = k?.matte ? 0 : Math.max(0, fx.glow ?? 0);
    if (glow > 0) {
      // glow: bright pass + separable blur at quarter size, added back on top
      const qw = Math.max(2, Math.round(w / 4)), qh = Math.max(2, Math.round(h / 4));
      const q = this.nodePair(qw, qh, 'fxq:')[0];
      const step = 0.05 / 6; // blur radius ~5% of the image height
      gl.uniform1f(u.u_glow, glow);
      gl.uniform1f(u.u_glowThr, Math.max(0, Math.min(1, fx.glowThreshold ?? 0.6)));
      gl.bindFramebuffer(gl.FRAMEBUFFER, q.fb);
      gl.viewport(0, 0, qw, qh);
      gl.uniform2f(u.u_res, qw, qh);
      gl.uniform1i(u.u_pass, 1);
      gl.uniform2f(u.u_texel, 1 / w, 1 / h);
      gl.uniform2f(u.u_dir, step / aspect, 0);
      gl.bindTexture(gl.TEXTURE_2D, pair[0].tex);
      gl.bufferData(gl.ARRAY_BUFFER, quadFor(qw, qh), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, pair[1].fb);
      gl.viewport(0, 0, w, h);
      gl.uniform2f(u.u_res, w, h);
      gl.uniform1i(u.u_pass, 2);
      gl.uniform2f(u.u_dir, 0, step);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, pair[0].tex);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, q.tex);
      gl.bufferData(gl.ARRAY_BUFFER, quadFor(w, h), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.activeTexture(gl.TEXTURE5);
      gl.bindTexture(gl.TEXTURE_2D, this.dummy2D);
      gl.activeTexture(gl.TEXTURE0);
      out = pair[1];
    }
    gl.viewport(0, 0, this.pixelW, this.pixelH);
    gl.useProgram(this.prog.p);
    return out;
  }

  private setBlend(mode: BlendMode) {
    const gl = this.gl;
    gl.enable(gl.BLEND);
    switch (mode) {
      case 'add': gl.blendFunc(gl.ONE, gl.ONE); break;
      case 'screen': gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR); break;
      case 'multiply': gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA); break;
      default: gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
  }

  /** Render the layers (bottom first) and present to the canvas. */
  render(layers: Layer[], bg: [number, number, number] = [0, 0, 0]) {
    const gl = this.gl;
    this.frameNo++;
    let cur = 0;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[cur].fb);
    gl.viewport(0, 0, this.pixelW, this.pixelH);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);

    for (const layer of layers) {
      if (layer.opacity <= 0.0001) continue;
      if (!layer.source) {
        // Adjustment layer: grade the accumulated image into the other target
        const src = this.targets[cur];
        const dst = this.targets[1 - cur];
        // color nodes: grade the accumulator node by node first
        const nodesOut = layer.nodes?.length
          ? this.runNodes(src.tex, [layer.grade, ...layer.nodes], layer, true, this.pixelW, this.pixelH, this.pixelW, this.pixelH)
          : null;
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
        gl.disable(gl.BLEND);
        // copy the un-graded image first so opacity < 1 / masks blend correctly
        this.drawFullscreen(src.tex, layer, false);
        gl.enable(gl.BLEND);
        this.setBlend('normal');
        if (nodesOut) this.drawFullscreen(nodesOut.tex, { ...layer, grade: { ...layer.grade, bypass: true } }, true, src.tex);
        else this.drawFullscreen(src.tex, layer, true);
        cur = 1 - cur;
        continue;
      }
      const tex = this.getTexture(layer.key, layer.source, layer.dirty);
      // keyer / stylize pre-pass: its result stands in for the source from here on
      let srcTex = tex.tex;
      let grade = layer.grade;
      let nodes = layer.nodes;
      if (this.hasFx(layer)) {
        srcTex = this.runFx(tex.tex, layer, layer.source.w, layer.source.h).tex;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[cur].fb);
        // "Show matte": the raw black/white matte, ungraded
        if (isKeyerActive(layer.keyer) && layer.keyer.matte) { grade = grade.bypass ? grade : { ...grade, bypass: true }; nodes = undefined; }
      }
      if (nodes?.length) {
        // color nodes: grade the source node by node into a node target, then
        // composite that like the source (transform, opacity, blend, transition, split)
        const [nw, nh] = this.nodeSize(layer, layer.source.w, layer.source.h);
        const out = this.runNodes(srcTex, [grade, ...nodes], layer, false, nw, nh, layer.source.w, layer.source.h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.targets[cur].fb);
        this.setGradeUniforms({ ...grade, bypass: true }, layer, false, layer.source.w, layer.source.h);
        this.setOrig(srcTex);
        this.setBlend(layer.blend);
        gl.bindTexture(gl.TEXTURE_2D, out.tex);
        gl.bufferData(gl.ARRAY_BUFFER, this.quad(layer, layer.source.w, layer.source.h), gl.DYNAMIC_DRAW);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        continue;
      }
      this.setGradeUniforms(grade, layer, false, layer.source.w, layer.source.h);
      this.setBlend(layer.blend);
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.bufferData(gl.ARRAY_BUFFER, this.quad(layer, layer.source.w, layer.source.h), gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // present: draw accumulator to the canvas (flipped back to screen orientation)
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.pixelW, this.pixelH);
    gl.useProgram(this.blit.p);
    gl.uniform2f(this.blit.u.u_res, this.width, this.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.targets[cur].tex);
    gl.uniform1i(this.blit.u.u_tex, 0);
    gl.bufferData(gl.ARRAY_BUFFER, this.fullQuad(), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // garbage-collect textures that were not used for a while
    if (this.frameNo % 120 === 0) {
      for (const [k, v] of this.textures) if (this.frameNo - v.used > 240) { gl.deleteTexture(v.tex); this.textures.delete(k); }
      for (const [k, v] of this.nodeTargets) if (this.frameNo - v.used > 240) {
        for (const t of v.pair) { gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex); }
        this.nodeTargets.delete(k);
      }
    }
  }

  private fullQuad() {
    const W = this.width, H = this.height;
    return new Float32Array([0, 0, 0, 0, W, 0, 1, 0, 0, H, 0, 1, W, H, 1, 1]);
  }

  /** Draw `tex` (accumulator layout) over the whole frame. `orig` = ungraded image for the split compare. */
  private drawFullscreen(tex: WebGLTexture, layer: Layer, graded: boolean, orig?: WebGLTexture) {
    const gl = this.gl;
    gl.useProgram(this.prog.p);
    const neutral: Layer = { ...layer, opacity: 1, wipe: undefined, circle: undefined, fadeColor: undefined };
    this.setGradeUniforms(graded ? layer.grade : { ...layer.grade, bypass: true }, graded ? layer : neutral, true, this.pixelW, this.pixelH);
    if (orig) this.setOrig(orig);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.bufferData(gl.ARRAY_BUFFER, this.fullQuad(), gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Read the presented frame (bottom-up rows, RGBA). */
  readPixels(out?: Uint8Array) {
    const gl = this.gl;
    const buf = out ?? new Uint8Array(this.pixelW * this.pixelH * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, this.pixelW, this.pixelH, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  }

  forget(key: string) {
    const e = this.textures.get(key);
    if (e) { this.gl.deleteTexture(e.tex); this.textures.delete(key); }
  }

  dropLut(id: string) {
    const t = this.lutTex.get(id);
    if (t) { this.gl.deleteTexture(t); this.lutTex.delete(id); }
  }
}
