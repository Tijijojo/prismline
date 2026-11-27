// PRISMLINE — effects.js  (art direction v2: "quiet stage, loud notes")
// Post-processing + all GPU hit effects.
//   * Selective bloom: hit effects / sparks live on FX_LAYER and are rendered into their own HDR target,
//     bloomed there (threshold 0.85), then screen-blended onto the (un-bloomed) stage. Stage, judge line,
//     rails and HUD never bloom. The final pass encodes sRGB and adds +-1/255 triangular dither.
//   * fx pool    : screen-vertical LIGHT COLUMNS (one quad each, no stacked geometry). The shape is built per
//                  fragment from gl_FragCoord: soft plateau profile (edges fall off over ~20% of the width)
//                  + a 2px hot core, width tapering to 70% at the top, top faded over 30% of the live height,
//                  upper half capped at ~25% so notes stay louder than the light. Spawn 1.15x wide -> 1.0x
//                  (back-out, 120ms). Height in LANE SPANS (tap 0.45, critical 0.65). Rise 70-110ms
//                  (expo-out), then the top collapses down (ease-in quad) while the alpha drops.
//                  PERFECT adds a scrolling prismatic sheen (hue +-0.06 across u, 2.5 u/s upward), rainbow edge
//                  glints and R/B chromatic fringes in the outer 15%. Flick columns lean 0.25 lane at the top.
//                  Plus GOOD ground rings, lane-surface light pickup, judge-line flashes, BAD/MISS dashes,
//                  the milestone prism band and rising horizon line.
//   * spark pool : screen-space four-point stars (1px hard core, slight glow, spin +-180deg/s, radial bursts with
//                  gravity), flick chevrons (40px, pink-red with a white rim); world-space hero glint.
//   * overlay    : hold sustain — a low beat-pulsed column (35% span, alpha 0.45), a 3px contact flare with a
//                  1.6x-wide horizontal streak on the judge line and 30-40 rising sparks / s. Drawn AFTER the
//                  notes with SCREEN blending so it sits on top of the bold hold band.
// Grade = silhouette + motion (hue = note type):
//   PERFECT  white core + prism sheen, 0.45 span, 220ms, 18-24 stars, 1-frame white judge-segment flash;
//   GREAT    kind tint only, 0.6x height, slower cubic rise, 180ms, 8 stars;
//   GOOD     0.25x height stub, 50% desaturated, + flat ground ring;
//   BAD      120ms grey dash on the judge line with a 2px downward jitter;  MISS red-violet ground tick (250ms).
// Emission writes into preallocated typed arrays (ring buffers) — no per-frame JS allocations.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import * as StageMod from './stage.js';

/** Objects on this layer are drawn into the bloomed effects buffer (other modules may opt in). */
export const FX_LAYER = 1;

const MAX_SPARKS = 320;      // global live-spark budget (ring buffer => oldest dies first)
const MAX_OSPARKS = 160;     // overlay (hold) spark budget
const MAX_FX = 384;
const MAX_HOLDS = 16;
const PILLARS_PER_LANE = 2;  // older pillars in the same lane are killed

// shapes (sparks).  STAR / RAY / CHEV move in screen space (px @900p), MOTE / STREAK / HERO in world space.
const S_MOTE = 0, S_STREAK = 1, S_STAR = 2, S_RAY = 3, S_HERO = 4, S_CHEV = 5;
// types (fx)
const F_RING = 0, F_POOL = 1, F_PILLAR = 2, F_LINE = 3, F_FOOT = 4, F_SWEEP = 5, F_LANE = 6, F_DASH = 7, F_RISE = 8;
// pillar flags (iS.z bitfield)
const P_PRISM = 1, P_GOLD = 2, P_NOCORE = 4, P_GREAT = 8, P_GOOD = 16, P_SOFT = 32;

// column peak heights in LANE SPANS (judge line -> far end of the lane)
const H_TAP = 0.85, H_CRIT = 1.1, K_GREAT = 0.65, K_GOOD = 0.25;
const LIFE_PERFECT = 0.5, LIFE_GREAT = 0.4, LIFE_GOOD = 0.18;   // body = 62% (235ms / 185ms) + afterglow beam
const HOLD_H = 0.35;         // sustained hold column (lane spans)

// Linear note-type tints (body keeps its hue; only the foot goes white-hot).
const TINT = {
  tap:      [0.16, 1.0, 1.6],     // cyan  #3ef2ff
  hold:     [0.22, 1.6, 0.85],    // mint  #5dffc4
  flick:    [1.6, 0.2, 0.42],     // pink-red #ff5a7a
  critical: [1.7, 0.95, 0.08],    // saturated gold #ffcf4a (never desaturates into the blue base)
  trace:    [0.45, 1.15, 1.6],    // pale cyan
};
const COOL = [0.55, 1.05, 1.6];   // #9fd8ff (great: 25% toward this)
const DASH_GREY = [0.62, 0.64, 0.72];
const MISS_COL = [1.5, 0.22, 0.42];   // red-violet #ff5a7a
const HOLD_COL = [0.36, 1.0, 0.77];   // display-space mint #5dffc4 (overlay)
const HOLD_CRIT = [1.0, 0.81, 0.29];  // display-space gold #ffcf4a
// milestone tiers: 100 cyan, 500 white, 1000 gold; height / sparkle multiplier 1x, 1.4x, 1.8x
const MILESTONE_COLS = [[0.2, 1.05, 1.6], [1.3, 1.35, 1.5], [1.6, 1.1, 0.25]];
const MILESTONE_K = [1, 1.4, 1.8];
// milestone sweep: prism hues across the six lane pairs (cyan -> mint -> gold -> pink-red -> magenta)
const PRISM6 = [[0.15, 1.0, 1.6], [0.25, 1.6, 0.9], [0.9, 1.5, 0.35], [1.7, 1.05, 0.1], [1.6, 0.25, 0.5], [1.3, 0.25, 1.5]];

const GLSL_COMMON = /* glsl */`
vec3 hue(float h){ return clamp(abs(fract(h + vec3(0.0, 0.6667, 0.3333)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
float rgbHue(vec3 c){
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b)), d = mx - mn + 1e-5;
  float h = mx == c.r ? (c.g - c.b) / d : (mx == c.g ? 2.0 + (c.b - c.r) / d : 4.0 + (c.r - c.g) / d);
  return fract(h / 6.0);
}
float easeOutExpo(float x){ return x >= 1.0 ? 1.0 : 1.0 - pow(2.0, -10.0 * x); }
float easeOutCubic(float x){ float y = 1.0 - x; return 1.0 - y * y * y; }
float easeOutBack(float x){ float c1 = 1.9; float c3 = c1 + 1.0; float y = x - 1.0; return 1.0 + c3 * y * y * y + c1 * y * y; }
float sq(float x){ return x * x; }
`;

// light stays inside the (perspective) playfield: fades out past the side rails.
// uRail = judge-line rail x (px), uRail2 = (far-end rail x left/right, judge y, far y) in framebuffer px
const RAIL_GLSL = /* glsl */`
uniform vec2 uRail;
uniform vec4 uRail2;
float railClipS(vec2 fc, float soft){
  float ty = clamp((fc.y - uRail2.z) / max(uRail2.w - uRail2.z, 1.0), 0.0, 1.0);
  float L = mix(uRail.x, uRail2.x, ty), R = mix(uRail.y, uRail2.y, ty);
  float o = max(L - fc.x, fc.x - R);
  return 1.0 - smoothstep(-6.0, soft, o);
}
float railClip(vec2 fc){ return railClipS(fc, 34.0); }
`;
// --------------------------------------------------------------------------------------------
const SPARK_VS = /* glsl */`
uniform float uTime;
uniform float uScale;
uniform float uDpr;        // CSS -> framebuffer px
uniform vec2  uView;       // viewport px (framebuffer)
uniform vec3  uField;      // rail left x, rail right x, lane width (world, judge line)
uniform float uColH;       // world height of a PERFECT shaft
attribute vec3 iPos;
attribute vec3 iVel;       // world u/s, or px/s (screen-space shapes, y up)
attribute vec4 iA;         // birth, life, size(px @900p), gravity (world u/s^2 or px/s^2)
attribute vec4 iB;         // rgb, shape
attribute vec4 iC;         // drag, spin (rad/s) | thickness(px), seed, rainbow
varying vec2 vUv;
varying vec3 vCol;
varying float vAlpha;
varying float vShape;
varying vec2 vDim;         // shape size in framebuffer px
${GLSL_COMMON}
vec3 posAt(float t){
  float k = iC.x;
  float f = k > 0.001 ? (1.0 - exp(-k * t)) / k : t;
  float tg = max(t - 0.1, 0.0);
  return iPos + iVel * f + vec3(0.0, -0.5 * iA.w * tg * tg, 0.0);
}
float railFade(inout vec3 p){
  float lw = uField.z;
  float out_ = max(uField.x - p.x, p.x - uField.y);
  p.x = clamp(p.x, uField.x - 0.3 * lw, uField.y + 0.3 * lw);
  return 1.0 - smoothstep(-0.05 * lw, 0.3 * lw, out_);
}
void main(){
  float t = uTime - iA.x;
  float life = iA.y;
  vShape = iB.w;
  vDim = vec2(1.0);
  if (t < 0.0 || t > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float x = t / life;
  float pxs = uView.y / 900.0;
  vec2 corner = position.xy;
  vUv = corner;
  float alpha = 1.0;
  float edge = 1.0;
  if (vShape == ${S_STAR}.0 || vShape == ${S_RAY}.0 || vShape == ${S_CHEV}.0) {
    // ---- screen-space particle: ballistic in px from the projected spawn point
    vec4 c0 = projectionMatrix * modelViewMatrix * vec4(iPos, 1.0);
    float k = iC.x;
    float e = exp(-k * t);
    float f = k > 0.001 ? (1.0 - e) / k : t;
    vec2 off = (iVel.xy * f - vec2(0.0, 0.5 * iA.w * t * t)) * pxs;
    vec2 vel = iVel.xy * (k > 0.001 ? e : 1.0) - vec2(0.0, iA.w * t);
    vec2 sp = c0.xy / c0.w * uView * 0.5 + off;
    vec2 q;
    if (vShape == ${S_STAR}.0) {
      float R = iA.z * 0.5 * pxs;                       // star radius (tip) px
      if (uDpr >= 2.0) R = max(R, 4.0 * uDpr);          // >= 8 CSS px across on phones
      float sc = t < 0.04 ? easeOutCubic(t / 0.04) : 1.0 - clamp((t - 0.04) / max(life - 0.04, 0.05), 0.0, 1.0);
      R *= sc;
      vDim = vec2(max(R, 0.01), 0.0);
      float a = iC.y * t;
      float ca = cos(a), sa = sin(a);
      vec2 r = vec2(ca * corner.x - sa * corner.y, sa * corner.x + ca * corner.y);
      q = sp + r * R * 2.0;                             // quad = 2x the star (soft glow)
    } else {
      float vl = length(vel);
      vec2 dir = vl > 1e-3 ? vel / vl : vec2(0.0, 1.0);
      vec2 perp = vec2(dir.y, -dir.x);
      float HL = iA.z * 0.5 * pxs, HT = max(iC.y * 0.5 * pxs, 1.0);
      vDim = vec2(HL, HT);
      vec2 mid = sp - dir * HL;                         // head at the particle, tail trails behind
      q = mid + dir * corner.y * HL + perp * corner.x * HT;
      alpha = smoothstep(0.0, 0.025, t) * (1.0 - smoothstep(vShape == ${S_CHEV}.0 ? 0.45 : 0.5, 1.0, x));
    }
    gl_Position = vec4(q / (uView * 0.5) * c0.w, c0.z, c0.w);
  } else {
    vec3 p = posAt(t);
    edge = railFade(p);
    vec4 c1 = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
    float px = iA.z * pxs;
    alpha = smoothstep(1.0, 0.55, x);
    if (vShape == ${S_STREAK}.0) {
      float tt = max(t - 0.06, 0.0);
      vec3 p2 = posAt(tt); railFade(p2);
      vec4 c2 = projectionMatrix * modelViewMatrix * vec4(p2, 1.0);
      vec2 s1 = c1.xy / c1.w * uView * 0.5;
      vec2 s2 = c2.xy / max(c2.w, 0.05) * uView * 0.5;
      vec2 d = s1 - s2; float len = length(d);
      vec2 dir = len > 0.001 ? d / len : vec2(0.0, 1.0);
      vec2 perp = vec2(dir.y, -dir.x);
      px = max(px * (1.0 - x * 0.5), 0.6);
      float halfLen = len * 0.5 + px;
      vec2 mid = (s1 + s2) * 0.5;
      vec2 s = mid + dir * corner.y * halfLen + perp * corner.x * px;
      gl_Position = vec4(s / (uView * 0.5) * c1.w, c1.z, c1.w);
      alpha *= smoothstep(2.0, 8.0, len);
    } else {
      float pop = easeOutBack(clamp(t / 0.06, 0.0, 1.0));
      float tail = 1.0 - smoothstep(0.45, 1.0, x) * 0.85;
      if (vShape == ${S_HERO}.0) tail *= 0.9 + 0.1 * cos(t * 40.0 + iC.z * 6.0);
      px *= pop * tail;
      alpha = smoothstep(1.0, 0.7, x);
      vec2 off = corner * px / (uView * 0.5) * c1.w;
      gl_Position = c1 + vec4(off, 0.0, 0.0);
    }
  }
  vec3 col = iB.rgb;
  if (iC.w > 0.5) {
    float m = max(col.r, max(col.g, col.b));
    col = mix(col, (hue(iC.z + t * 1.2) * 0.6 + 0.4) * m, 0.45);
  }
  vCol = col;
  vAlpha = alpha * edge;
}`;

const SPARK_FS = /* glsl */`
uniform float uGain;
varying vec2 vUv;
varying vec3 vCol;
varying float vAlpha;
varying float vShape;
varying vec2 vDim;
float arm(float along, float across, float len, float w){
  float k = max(1.0 - along / len, 0.0);
  return (1.0 - smoothstep(0.0, w * k + 0.004, across)) * k * k;
}
void main(){
  float shape = floor(vShape + 0.5);
  vec2 uv = vUv;
  float r = length(uv);
  float a;
  vec3 col = vCol;
  if (shape == ${S_STREAK}.0 || shape == ${S_RAY}.0) {
    float along = uv.y * 0.5 + 0.5;          // 0 tail .. 1 head
    float taper = mix(0.2, 1.0, along);
    float across = abs(uv.x) / taper;
    float headCap = 1.0 - smoothstep(0.9, 1.0, along);
    a = (1.0 - smoothstep(0.45, 1.0, across)) * headCap * along * along;
    col = mix(col, vec3(1.5), (1.0 - smoothstep(0.0, 0.5, across)) * 0.45);
  } else if (shape == ${S_STAR}.0) {
    // crisp concave four-point star (astroid), 1px white core, soft glow out to 2x
    float R = vDim.x;
    vec2 p = uv * 2.0 * R;
    vec2 ap = abs(p) / R;
    float st = sqrt(ap.x) + sqrt(ap.y);
    float fw = max(fwidth(st), 1e-3);
    float body = 1.0 - smoothstep(1.0 - fw, 1.0 + fw, st);
    float rp = length(p);
    float core = 1.0 - smoothstep(0.6, 1.4, rp);
    float inner = 1.0 - smoothstep(0.15, 0.6, st);
    float rr = rp / R;
    float glow = exp(-rr * rr * 2.2) * 0.2 * (1.0 - smoothstep(1.3, 2.0, rr));
    a = body * 0.9 + glow + core;
    col = mix(col, vec3(1.5), clamp(inner * 0.5 + core, 0.0, 1.0));
  } else if (shape == ${S_CHEV}.0) {
    // 40px chevron: flick pink-red stroke with a crisp white rim, short speed tail
    float HL = vDim.x, HT = vDim.y;
    float aPx = (1.0 - uv.y) * HL;           // 0 at the head .. 2HL at the tail
    float cPx = abs(uv.x) * HT;
    float d = abs(aPx - cPx * 0.85 - 6.0);
    float ends = 1.0 - smoothstep(HT - 3.0, HT, cPx);
    float outer = (1.0 - smoothstep(5.0, 6.2, d)) * ends;
    float inner = (1.0 - smoothstep(2.6, 3.6, d)) * ends;
    float rim = max(outer - inner, 0.0);
    float tail = (1.0 - smoothstep(1.0, 2.2, cPx)) * pow(max(1.0 - aPx / (2.0 * HL), 0.0), 1.6) * smoothstep(10.0, 18.0, aPx);
    a = outer + tail * 0.5;
    col = col * inner + vec3(1.4) * rim + mix(col, vec3(1.2), 0.4) * tail * (1.0 - outer);
    col /= max(a, 1e-3);
  } else if (shape == ${S_HERO}.0) {
    float ax = abs(uv.x), ay = abs(uv.y);
    float s = max(arm(ay, ax, 1.0, 0.045), arm(ax, ay, 0.5, 0.045));
    float core = 1.0 - smoothstep(0.03, 0.08, r);
    a = s * 1.2 + core + exp(-r * r * 140.0) * 0.4;
    col = mix(col, vec3(2.0), core * 0.6 + s * 0.25);
  } else {
    a = exp(-r * r * 6.0) * (1.0 - smoothstep(0.8, 1.0, r));
  }
  gl_FragColor = vec4(col * uGain, clamp(a, 0.0, 1.8) * vAlpha);
  #include <colorspace_fragment>
}`;

// --------------------------------------------------------------------------------------------
const FX_VS = /* glsl */`
uniform float uTime;
uniform float uSpan;  // NDC height from judge line to lane far end (at field centre)
uniform float uAspect;
uniform vec2 uView;
attribute vec3 iPos;
attribute vec4 iA;    // birth, life, type, seed
attribute vec4 iS;    // sx, sy, p1, p2
attribute vec4 iCol;  // rgb, intensity
varying vec2 vUv;
varying vec3 vCol;
varying float vProg;
varying float vType;
varying float vP1;
varying float vP2;
varying float vAge;
varying float vLife;
varying float vV;
varying float vHw;
varying float vSpanV;
varying float vPy;
varying float vCx;
varying float vSk;
varying float vSeed;
${GLSL_COMMON}
void main(){
  float t = uTime - iA.x;
  float life = iA.y;
  vType = iA.z;
  if (t < 0.0 || t > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float x = clamp(t / life, 0.0, 1.0);
  vProg = x; vP1 = iS.z; vP2 = iS.w; vAge = t; vLife = life; vV = 0.0; vHw = 1.0; vSpanV = 0.0; vPy = 0.0; vCx = 0.0; vSk = 0.0; vSeed = iA.w;
  vCol = iCol.rgb * iCol.a;
  vec2 c = position.xy;
  vUv = c;
  vec3 p = iPos;
  if (vType == ${F_RING}.0 || vType == ${F_POOL}.0) {
    // flat ellipse on the lane plane (x radius iS.x, z radius iS.y), offset (p1, p2) in world x / z
    vec2 q = c * (vType == ${F_RING}.0 ? 1.75 : 1.1);
    vUv = q;
    vP2 = q.y * iS.y + iS.w;           // world z offset (+ = below the judge line)
    p += vec3(q.x * iS.x + iS.z, 0.0, q.y * iS.y + iS.w);
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  } else if (vType == ${F_LANE}.0) {
    // lane-surface light pickup: a strip on the lane plane from the judge line to iS.y units upstream
    vUv = vec2(c.x, c.y * 0.5 + 0.5);  // v = 1 at the judge line
    p += vec3(c.x * iS.x * 0.5, 0.0, -(1.0 - vUv.y) * iS.y);
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  } else {
    vec4 cb = projectionMatrix * viewMatrix * vec4(p, 1.0);
    vec4 ce = projectionMatrix * viewMatrix * vec4(p + vec3(iS.x * 0.5, 0.0, 0.0), 1.0);
    vec2 nb = cb.xy / cb.w;
    float hw = ce.x / ce.w - nb.x;
    vHw = max(abs(hw) * uView.x * 0.5, 1.0);   // half width in px
    vCx = (nb.x * 0.5 + 0.5) * uView.x;          // centre x in px
    vec2 ndc;
    float py2n = 2.0 / uView.y;
    float pxs = uView.y / 900.0;
    if (vType == ${F_LINE}.0) {
      float hpx = 9.0 * pxs;
      vUv = vec2(c.x, c.y * hpx);
      ndc = nb + vec2(c.x * hw * 1.04, c.y * hpx * py2n);
    } else if (vType == ${F_SWEEP}.0) {
      float hpx = 24.0 * pxs;
      vUv = vec2(c.x, c.y * hpx);
      ndc = nb + vec2(c.x * hw, c.y * hpx * py2n);
    } else if (vType == ${F_RISE}.0) {
      // milestone: a thin full-width line rising from the judge line to 40% of the span (expo-out)
      float hpx = 14.0 * pxs;
      float rise = easeOutExpo(clamp(t / 0.4, 0.0, 1.0)) * 0.4 * uSpan;
      vUv = vec2(c.x, c.y * hpx);
      vSpanV = rise;
      ndc = nb + vec2(c.x * hw * 1.02, rise + c.y * hpx * py2n);
    } else if (vType == ${F_DASH}.0) {
      float hpx = 10.0 * pxs;
      vUv = vec2(c.x, c.y * hpx);
      ndc = nb + vec2(c.x * hw * iS.z, c.y * hpx * py2n);
    } else if (vType == ${F_FOOT}.0) {
      float hpx = 13.0 * pxs;
      vUv = c;
      ndc = nb + vec2(c.x * hw * 1.06, (c.y * hpx + 3.0 * pxs) * py2n);
    } else {
      // ---- light column. iS.y = peak height in lane spans, p1 = flags, p2 = top skew (world x).
      // Shape (profile, taper, skew, top fade) is evaluated per fragment from gl_FragCoord; the quad only
      // has to cover it: it spans 1.3x the spawn width and leans with the skew.
      float flags = floor(iS.z + 0.5);
      float Hp = iS.y * uSpan;
      vSk = iS.w / max(abs(iS.x) * 0.5, 1e-4) * vHw;   // skew at the peak, px
      float yv = mix(-4.0 * py2n, Hp * 1.02, c.y * 0.5 + 0.5);
      vV = yv / max(Hp, 1e-5);                         // 0 at the line .. 1 at the PEAK height
      vPy = yv * uView.y * 0.5;
      float sk = vSk * clamp(vV, 0.0, 1.0) * py2n * uView.y / uView.x;
      ndc = nb + vec2(c.x * hw * 1.4 + sk, yv);
    }
    gl_Position = vec4(ndc * cb.w, cb.z, cb.w);
  }
}`;

const FX_FS = /* glsl */`
uniform float uTime;
uniform float uGain;
uniform vec2 uView;
${RAIL_GLSL}
varying vec2 vUv;
varying vec3 vCol;
varying float vProg;
varying float vType;
varying float vP1;
varying float vP2;
varying float vAge;
varying float vLife;
varying float vV;
varying float vHw;
varying float vSpanV;
varying float vPy;
varying float vCx;
varying float vSk;
varying float vSeed;
${GLSL_COMMON}
float easeInOutSine(float x){ return 0.5 - 0.5 * cos(3.14159265 * x); }
// column cross-section: soft plateau (edge falls off over the outer ~38% of the half width = ~20% of the width)
float colBody(float au){ return 1.0 - smoothstep(0.62, 1.0, au); }
void main(){
  float type = floor(vType + 0.5);
  vec2 uv = vUv;
  float x = vProg;
  float a = 0.0;
  vec3 col = vCol;
  float pxs = uView.y / 900.0;
  bool clipRails = true;
  if (type == ${F_RING}.0) {
    // GOOD: flat ground ring expanding 1.0 -> 1.6x the note width over 200ms
    float r = length(uv);
    float R = mix(1.0, 1.6, easeOutExpo(clamp(vAge / 0.2, 0.0, 1.0)));
    float fw = max(fwidth(r), 1e-4);
    float line = 1.0 - smoothstep(fw * 1.0, fw * 2.4, abs(r - R));
    float fill = (1.0 - smoothstep(R - fw * 3.0, R, r)) * 0.18;
    float k = 1.0 - smoothstep(0.45, 1.0, x);
    a = (line * 1.6 + fill) * k;
    col = mix(col, vec3(1.2), 0.25 * line);
  } else if (type == ${F_POOL}.0) {
    // ground-contact light pool, clipped just below the judge line so the hit lands ON the line
    float r = length(uv);
    a = 0.4 * exp(-r * r * 3.0) * (1.0 - smoothstep(0.8, 1.05, r)) * pow(1.0 - x, 1.6)
      * easeOutExpo(clamp(vAge / 0.04, 0.0, 1.0)) * (1.0 - smoothstep(0.0, 0.15, vP2));
  } else if (type == ${F_LANE}.0) {
    // lane-surface light pickup under the hit lane (alpha 0.15), fading with distance along z
    float edge = 1.0 - smoothstep(0.7, 1.0, abs(uv.x));
    a = 0.15 * pow(uv.y, 2.2) * edge * (1.0 - x) * (1.0 - x);
    col = mix(col, vec3(1.0), 0.2);
  } else if (type == ${F_PILLAR}.0) {
    float flags = floor(vP1 + 0.5);
    float prism = mod(flags, 2.0) > 0.5 ? 1.0 : 0.0;
    float gold = mod(floor(flags / 2.0), 2.0);
    float great = mod(floor(flags / 8.0), 2.0);
    float good = mod(floor(flags / 16.0), 2.0);
    float soft = mod(floor(flags / 32.0), 2.0);
    float nocore = mod(floor(flags / 4.0), 2.0);
    float t = vAge, life = vLife;
    // PERFECT / GREAT: the body lives for the first 62% of the life; a thin white beam lingers afterwards
    float after = (prism > 0.5 || great > 0.5) && nocore < 0.5 && soft < 0.5 ? 1.0 : 0.0;
    float bl = life * mix(1.0, 0.62, after);
    // ---- grade-specific motion: PERFECT snaps (expo 70ms), GREAT swells (cubic 110ms), GOOD pops low
    float riseT = great > 0.5 ? 0.11 : (good > 0.5 ? 0.06 : 0.07);
    float rp = clamp(t / riseT, 0.0, 1.0);
    float rise = great > 0.5 ? easeOutCubic(rp) : easeOutExpo(rp);
    float cT = clamp((t - riseT) / max(bl - riseT, 0.03), 0.0, 1.0);
    float fall = great > 0.5 ? easeInOutSine(cT) : cT * cT * cT;              // top collapses (ease-in)
    float top = max(rise * (1.0 - fall), 0.0);                            // live top, in peak units
    float fade = 1.0 - smoothstep(0.25, 1.0, t / bl);
    // ---- width: spawn 1.15x -> 1.0x (back-out, 120ms); GREAT settles to 0.92x; taper to 70% at the peak
    float wb = clamp(t / 0.12, 0.0, 1.0);
    float wk = prism > 0.5 ? mix(1.15, 1.0, easeOutBack(wb)) : mix(1.05, great > 0.5 ? 0.92 : 0.85, easeOutCubic(wb));
    float v = clamp(vV, 0.0, 1.0);
    float hwp = vHw * wk * mix(1.0, 0.7, v);
    float cx = vCx + vSk * v;
    float dxp = gl_FragCoord.x - cx;
    float u = dxp / hwp, au = abs(u);
    // ---- vertical: top fade over 30% of the live height, upper half capped near 25%, hot base
    // dome-shaped, feathered top: the edges end lower than the core, so there is never a flat cut
    float s = vV / max(top, 1e-3) + 0.22 * u * u;
    float topFade = 1.0 - smoothstep(0.5, 1.0, s);
    float vert = mix(0.42, 1.0, 1.0 - smoothstep(0.2, 0.8, v)) * topFade * step(-0.02, vV);
    float base = exp(-v * 7.0);
    // ---- cross-section
    float body = colBody(au);
    float inner = pow(max(1.0 - au, 0.0), 1.6);
    float core = exp(-dxp * dxp / (1.3 * pxs * pxs)) * (1.0 - smoothstep(0.75, 1.0, s));   // 2px hot core
    float m = max(col.r, max(col.g, col.b));
    float h0 = rgbHue(col);
    vec3 tint = col;
    // PERFECT: prismatic sheen — hue +-0.06 across u, scrolling upward at 2.5 units/s
    float sh = sin(2.2 * u + 6.28318 * (v * 1.25 - t * 2.5));
    vec3 sheen = hue(h0 + 0.06 * sh);
    sheen *= dot(col, vec3(0.2126, 0.7152, 0.0722)) / max(dot(sheen, vec3(0.2126, 0.7152, 0.0722)), 0.05);   // hue only, same luminance
    tint = mix(tint, sheen, 0.5 * prism);
    // light filaments: faint vertical streaks (per-hit seed) that drift slightly as the light rises -> beam, not glass
    float fil = 0.8 + 0.2 * sin(u * 17.0 + vSeed * 40.0 + v * 1.5) * sin(u * 6.3 - vSeed * 23.0 - v * 2.5);
    vec3 rgb = tint * (body * mix(0.32, 0.66, inner) * fil) * vert;
    vec3 hotCol = mix(vec3(1.5), vec3(1.6, 1.45, 1.05), gold);
    // core: white-hot for PERFECT, tinted & weaker for GREAT/GOOD
    rgb += mix(mix(col, vec3(1.3), 0.35) * 0.55, hotCol * 1.25, prism) * core * vert * (1.0 - 0.3 * soft);
    // base glow: light pooling where the column meets the judge line
    rgb += mix(col, hotCol, 0.5 * prism + 0.2) * base * body * inner * (0.5 + 0.3 * prism);
    if (prism > 0.5) {
      // rainbow edge glints + chromatic fringes (R -1.5px, B +1.5px) in the outer 15%
      float d = 1.5 * pxs / hwp;
      float fr = smoothstep(0.7, 0.85, au);
      float bR = colBody(abs(u + d)), bB = colBody(abs(u - d));
      vec3 split = vec3(bR, body, bB) - vec3(body);
      float glint = exp(-sq((au - 0.8) * hwp / (1.6 * pxs)));
      vec3 rb = hue(h0 + sign(u) * 0.12 + v * 0.35 - t * 0.8) * 1.2;
      rgb += (rb * glint * 0.4 + split * m * 1.8 * fr) * vert;
    }
    rgb *= fade;
    if (after > 0.5) {
      // afterglow beam: 2px line + faint halo, top sinking from 0.9 to 0.4 of the peak while it fades out
      float bt = mix(0.9, 0.4, smoothstep(riseT, life, t)) * rise;
      float bw = smoothstep(bl * 0.45, bl * 0.9, t) * (1.0 - smoothstep(bl, life, t));
      float bv = (1.0 - smoothstep(0.25, 1.0, vV / max(bt, 1e-3))) * step(-0.02, vV);
      float beam = exp(-dxp * dxp / (1.3 * pxs * pxs)) + exp(-dxp * dxp / (40.0 * pxs * pxs)) * 0.16;
      rgb += mix(mix(col, vec3(1.3), 0.4), hotCol, prism * 0.6) * beam * bv * bw * (0.7 + 0.3 * prism);
    }
    col = max(rgb, 0.0);
    a = 1.0;
    // screen-vertical light: soft vertical walls at the judge-line rails (edge lanes keep their shape)
    float o = max(uRail.x - gl_FragCoord.x, gl_FragCoord.x - uRail.y);
    a *= 1.0 - smoothstep(-4.0, 16.0 * pxs, o);
    clipRails = false;
  } else if (type == ${F_LINE}.0) {
    // judge-line flash on the hit span. PERFECT: 1-frame white flash, then a tinted decay.
    // critical (p1 = 1): the line thickens by 2px for 120ms.
    float py = abs(uv.y);
    float lat = 1.0 - smoothstep(0.86, 1.0, abs(uv.x));
    float t = vAge;
    float flash = (1.0 - step(0.018, t)) * vP2;
    float k = flash * 1.6 + (1.0 - flash) * (1.0 - easeOutCubic(clamp(t / vLife, 0.0, 1.0))) * 0.8;
    float th = (0.8 + vP1 * 2.0 * (1.0 - smoothstep(0.0, 0.12, t))) * pxs;
    float line = 1.0 - smoothstep(th, th + 0.9 * pxs, py);
    float glow = exp(-py * py / (12.0 * pxs * pxs)) * 0.3;
    a = (line + glow) * lat * k;
    col = mix(col, vec3(1.7), mix(0.6, 1.0, flash));
  } else if (type == ${F_FOOT}.0) {
    // critical: 2-frame white flash on the note footprint (alpha 0.6)
    float ax = abs(uv.x), ay = abs(uv.y);
    a = (1.0 - smoothstep(0.88, 1.0, ax)) * (1.0 - smoothstep(0.6, 1.0, ay)) * 0.6;
    col = vec3(1.6, 1.55, 1.35);
  } else if (type == ${F_DASH}.0) {
    // BAD: grey dash with a 2px downward jitter (120ms); MISS: red-violet ground tick sinking 4px (250ms)
    float miss = vP2;
    float t = vAge;
    float dy = miss > 0.5 ? -4.0 * easeOutCubic(x) : -2.0 * sin(clamp(t / 0.12, 0.0, 1.0) * 3.14159);
    float py = uv.y - dy * pxs;
    float thick = (miss > 0.5 ? 2.4 : 2.0) * pxs;
    float bar = 1.0 - smoothstep(thick, thick + 1.0, abs(py));
    float ends = 1.0 - smoothstep(0.88, 1.0, abs(uv.x));
    float glow = exp(-py * py / (18.0 * pxs * pxs)) * 0.4;
    a = (bar + glow) * ends * (miss > 0.5 ? 1.0 - x : 1.0 - smoothstep(0.4, 1.0, x));
  } else if (type == ${F_RISE}.0) {
    // milestone horizon line: 1px core + soft glow, prism-tinted along x, fades out (expo-out) as it rises
    float py = abs(uv.y);
    float g = uv.x * 0.5 + 0.5;
    vec3 pc = mix(hue(0.5 + g * 0.45) * 1.3, col / max(max(col.r, max(col.g, col.b)), 1e-3) * 1.3, 0.55);
    float k = 1.0 - smoothstep(0.25, 1.0, x);
    float line = 1.0 - smoothstep(0.6 * pxs, 1.6 * pxs, py);
    float glow = exp(-py * py / (2.0 * 3.2 * 3.2 * pxs * pxs)) * 0.35;
    col = pc * (line * 0.5 + glow * 0.35) + vec3(0.18) * line;   // stays under the bloom threshold: no slab above
    a = k * smoothstep(0.0, 0.02, vAge);
  } else if (type == ${F_SWEEP}.0) {
    // milestone: a 6px prism band fills the judge line (260ms, expo-out) with a soft lead; p2 = 1 runs R -> L
    float hx = -1.02 + 2.06 * easeOutExpo(clamp(vAge / 0.26, 0.0, 1.0));
    float dir = vP2 > 0.5 ? -1.0 : 1.0;
    float ux = uv.x * dir;
    float py = abs(uv.y);
    float dxp = (ux - hx) * vHw;
    float lead = 1.0 - smoothstep(0.0, 20.0 * pxs, dxp);
    float band = 1.0 - smoothstep(2.0 * pxs, 3.0 * pxs, py);
    float glow = exp(-py * py / (2.0 * 6.0 * 6.0 * pxs * pxs)) * 0.45;
    float g = uv.x * 0.5 + 0.5;
    vec3 c0 = vec3(0.1, 1.0, 1.6), c1 = vec3(0.25, 1.6, 0.85), c2 = vec3(1.7, 1.05, 0.1), c3 = vec3(1.6, 0.2, 1.3);
    vec3 pc = g < 0.3333 ? mix(c0, c1, g * 3.0) : (g < 0.6667 ? mix(c1, c2, g * 3.0 - 1.0) : mix(c2, c3, g * 3.0 - 2.0));
    float tier = floor(vP1 + 0.5);
    vec3 tc = mix(pc, col, 0.35);
    float moving = 1.0 - smoothstep(0.24, 0.34, vAge);
    float head = exp(-dxp * dxp / (2.0 * 12.0 * 12.0 * pxs * pxs) - py * py / (2.0 * 6.0 * 6.0 * pxs * pxs)) * moving;
    float fadeT = 1.0 - smoothstep(0.28, vLife, vAge);
    float core = (1.0 - smoothstep(0.5 * pxs, 1.2 * pxs, py)) * (tier >= 1.0 ? 0.7 : 0.3);
    col = (tc * (band * 1.2 + glow) + vec3(1.6) * core) * lead * fadeT + vec3(1.8) * head * 1.2;
    a = 1.0 - smoothstep(0.98, 1.0, abs(uv.x));
  }
  if (clipRails) a *= railClip(gl_FragCoord.xy);
  gl_FragColor = vec4(col * uGain, a);
  #include <colorspace_fragment>
}`;

// --------------------------------------------------------------------------------------------
// Hold sustain (overlay, display space, SCREEN-blended): low beat-pulsed light column + 3px contact flare.
const HOLD_VS = /* glsl */`
uniform float uTime;
uniform float uSpan;
uniform float uBeatS;  // 1.08 on the beat -> 1.0 (ease-out sine)
uniform vec2 uView;
attribute vec4 iP;    // x, release-flash height (spans), critical, alive(0/1)
attribute vec4 iD;    // width, height (spans), start, end (-1 while holding)
attribute vec3 iCol;
varying vec3 vCol;
varying float vAlpha;
varying float vFlash;
varying float vV;
varying float vTop;
varying float vPy;
varying float vHw;
varying float vCx;
varying float vSeed;
varying float vAge;
${GLSL_COMMON}
void main(){
  vCol = iCol;
  vSeed = fract(iD.z * 7.13);
  vV = 0.0; vPy = 0.0; vHw = 1.0; vAge = 0.0; vCx = 0.0; vTop = 1.0; vFlash = 0.0; vAlpha = 0.0;
  if (iP.w < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float t = uTime - iD.z;
  vAge = t;
  float grow = easeOutExpo(clamp(t / 0.09, 0.0, 1.0));
  float h = iD.y * mix(0.3, 1.0, grow) * uBeatS;
  float hMax = max(iD.y * 1.08, iP.y);
  vAlpha = smoothstep(0.0, 0.03, t);
  if (iD.w > 0.0) {
    // release: the column flashes up to a short PERFECT-like column and collapses
    float te = uTime - iD.w;
    float f = easeOutExpo(clamp(te / 0.08, 0.0, 1.0));
    float c = clamp((te - 0.08) / 0.2, 0.0, 1.0);
    h = mix(h, iP.y, f) * (1.0 - c * c);
    vFlash = 1.0 - clamp(te / 0.25, 0.0, 1.0);
    vAlpha *= 1.0 - smoothstep(0.1, 0.3, te);
    if (te > 0.32) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  }
  vTop = h / max(hMax, 1e-4);
  vec4 cb = projectionMatrix * viewMatrix * vec4(iP.x, 0.0, 0.0, 1.0);
  vec4 ce = projectionMatrix * viewMatrix * vec4(iP.x + iD.x * 0.5, 0.0, 0.0, 1.0);
  vec2 nb = cb.xy / cb.w;
  float hw = ce.x / ce.w - nb.x;
  vHw = max(abs(hw) * uView.x * 0.5, 1.0);
  vCx = (nb.x * 0.5 + 0.5) * uView.x;
  float H = hMax * uSpan;
  float lo = -12.0 * 2.0 / 900.0;                        // room below the line for the contact flare
  float yv = mix(lo, H * 1.02, position.y * 0.5 + 0.5);
  vV = yv / max(H, 1e-4);                                // 0 at the line .. 1 at the max height
  vPy = yv * uView.y * 0.5;
  vec2 ndc = nb + vec2(position.x * hw * 1.8, yv);
  gl_Position = vec4(ndc * cb.w, cb.z, cb.w);
}`;

const HOLD_FS = /* glsl */`
uniform float uTime;
uniform float uPulse;
uniform float uBeatS;
uniform vec2 uView;
${RAIL_GLSL}
varying vec3 vCol;
varying float vAlpha;
varying float vFlash;
varying float vV;
varying float vTop;
varying float vPy;
varying float vHw;
varying float vCx;
varying float vSeed;
varying float vAge;
float sq(float x){ return x * x; }
void main(){
  float pxs = uView.y / 900.0;
  float v = clamp(vV, 0.0, 1.0);
  float dx = gl_FragCoord.x - vCx;
  vec3 c = vCol;
  // ---- low column: soft plateau profile, 70% taper, top faded over 30%, alpha 0.45, beat-scaled width
  float hwp = vHw * uBeatS * mix(1.0, 0.7, v);
  float u = dx / hwp, au = abs(u);
  float body = 1.0 - smoothstep(0.6, 1.0, au);
  float inner = pow(max(1.0 - au, 0.0), 1.5);
  float s = v / max(vTop, 1e-3);
  float up = step(0.0, vV);
  float vert = (1.0 - smoothstep(0.55, 1.0, s)) * mix(0.35, 1.0, 1.0 - smoothstep(0.05, 0.7, s)) * up;
  // light rungs: shallow chevrons (pointing up) rising through the column, 3 per second
  float r1 = fract(uTime * 1.6 + vSeed), r2 = fract(uTime * 1.6 + vSeed + 0.5);
  float sc = s + 0.12 * au;
  float rip = (exp(-sq((sc - r1) / 0.05)) + exp(-sq((sc - r2) / 0.05))) * (1.0 - s) * up;
  float core = exp(-dx * dx / (1.5 * pxs * pxs)) * (1.0 - smoothstep(0.4, 0.9, s)) * up;
  // the hold band below is already bright mint: the sustain light reads as WHITE-hot mint on top of it
  vec3 hot = mix(c, vec3(1.0), 0.6);
  float shaftK = exp(-u * u / 0.09);                       // a narrower hot shaft inside the column (~35% width)
  vec3 shaft = c * body * mix(0.4, 1.0, inner) * vert * 0.45 + hot * shaftK * vert * 0.6
             + vec3(0.9) * body * inner * rip * 0.5 + vec3(1.0) * core * 0.6;
  // ---- contact flare: bright 3px line where the band meets the judge line + a 1.6x-wide horizontal streak
  float ady = abs(vPy);
  float lineW = 1.0 - smoothstep(1.0 * pxs, 1.5 * pxs + 0.75, ady);
  float lineX = 1.0 - smoothstep(0.92, 1.05, abs(dx) / vHw);
  float sx = abs(dx) / (1.6 * vHw);
  float sfall = max(1.0 - sx * sx, 0.0);
  float streak = exp(-sq(vPy / (1.8 * pxs))) * sfall * sfall + exp(-sq(vPy / (7.0 * pxs))) * sfall * 0.3;
  float hotSpot = exp(-sq(dx / (0.55 * vHw)) - sq(vPy / (9.0 * pxs)));
  float pop = 1.0 + 0.6 * exp(-vAge * 12.0);              // a brighter catch on the first frames
  vec3 flare = (vec3(1.0) * lineW * lineX * 1.2 + mix(c, vec3(1.0), 0.5) * streak * 0.9 + hot * hotSpot * 0.5) * uPulse * pop;
  vec3 rgb = shaft * (1.0 + vFlash * 1.2) + flare * (1.0 + vFlash * 0.5);
  float clip = railClip(gl_FragCoord.xy);
  rgb = min(rgb * vAlpha * clip, vec3(0.97));
  gl_FragColor = vec4(rgb, 1.0);
}`;

// --------------------------------------------------------------------------------------------
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
    uCA: { value: 0.0006 },
    uVignette: { value: 0.25 },
    uGrain: { value: 0.008 },
    uContrast: { value: 1.04 },
    uSat: { value: 0.94 },
    uExposure: { value: 1.03 },
    uShadowTint: { value: new THREE.Vector3(0.35, 0.38, 0.75) },   // neutral deep indigo
    uSplit: { value: 0.04 },
    // fx layer (composited AFTER the stage is tone-mapped, with its own hue-preserving curve)
    tFx: { value: null },
    tGlow: { value: null },
    uGlow: { value: 0.6 },
    uFxGain: { value: 1.0 },
    uFxSat: { value: 1.25 },
    uToneExp: { value: 1.0 },
    uFlash: { value: new THREE.Vector3() },   // milestone full-field additive flash (display space)
    uJudgeY: { value: 0.15 },                 // judge line, screen uv y
    uMouth: { value: new THREE.Vector3(0.67, 0.42, 0.58) },   // far-end y, lane-mouth x0, x1 (screen uv)
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse, tFx, tGlow;
    uniform float uTime, uCA, uVignette, uGrain, uContrast, uSat, uExposure, uSplit, uGlow, uFxGain, uFxSat, uToneExp, uJudgeY;
    uniform vec3 uFlash, uMouth;
    uniform vec2 uRes;
    uniform vec3 uShadowTint;
    varying vec2 vUv;
    float hash(vec2 p){ p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
    float scurve(float x){
      float toe = 0.04, sh = 0.9;
      if (x < toe) return x * x / toe * 0.85 + x * 0.15 * (x / toe);
      if (x > sh) return sh + (1.0 - exp(-(x - sh) * 2.5)) / 2.5;
      float k = (x - toe) / (sh - toe);
      return toe + (sh - toe) * mix(k, k * k * (3.0 - 2.0 * k), 0.18);
    }
    vec3 acesFit(vec3 color){
      const mat3 IM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 OM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      color *= uToneExp / 0.6;
      color = IM * color;
      vec3 a = color * (color + 0.0245786) - 0.000090537;
      vec3 b = color * (0.983729 * color + 0.4329510) + 0.238081;
      return clamp(OM * (a / b), 0.0, 1.0);
    }
    vec3 fxTone(vec3 fx){
      float lf = dot(fx, vec3(0.2126, 0.7152, 0.0722));
      fx = max(mix(vec3(lf), fx, uFxSat), 0.0);
      float mx = max(fx.r, max(fx.g, fx.b));
      float mt = mx < 0.55 ? mx : 0.55 + 0.45 * (1.0 - exp(-(mx - 0.55) / 0.45));
      vec3 o = fx * (mt / max(mx, 1e-5));
      return mix(o, vec3(mt), clamp((mx - 1.0) * 0.4, 0.0, 0.9));
    }
    void main(){
      vec2 c = vUv - 0.5;
      float aspect = uRes.x / uRes.y;
      vec2 ca = c * vec2(aspect, 1.0);
      float r2 = dot(ca, ca);
      vec2 dir = c * uCA * smoothstep(0.1, 0.6, r2) * 2.0;
      vec3 col;
      col.r = texture2D(tDiffuse, vUv - dir).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv + dir).b;
      // horizon haze: halve it outside the lane mouth (the band where notes spawn stays clean & dark)
      float bd = (vUv.y - (uMouth.x + 0.04)) / 0.065; float band = exp(-bd * bd);
      float mw = (uMouth.z - uMouth.y) * 0.5, mc = (uMouth.y + uMouth.z) * 0.5;
      float outside = smoothstep(mw * 0.9, mw * 1.6 + 0.02, abs(vUv.x - mc));
      float lum0 = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col *= 1.0 - band * mix(0.25, 0.55, outside) * (1.0 - smoothstep(0.2, 0.6, lum0));
      col *= uExposure;
      col = max(col, 0.0);
      col = 0.18 * pow(col / 0.18 + 1e-5, vec3(uContrast));
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float sh = 1.0 - smoothstep(0.0, 0.3, l);
      vec3 tint = uShadowTint / dot(uShadowTint, vec3(0.2126, 0.7152, 0.0722));
      col *= mix(vec3(1.0), tint, sh * uSplit);
      l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, uSat);
      // vignette centred on the judge line: frames the play area, darkens the top corners most
      vec2 vc = (vUv - vec2(0.5, uJudgeY)) * vec2(aspect / 1.78, 1.0);
      vec2 ve = vc * vec2(1.0, 1.35);
      float rv = length(ve);
      float vig = 1.0 - uVignette * smoothstep(0.45, 1.25, rv) * 1.6;
      col *= clamp(vig, 0.0, 1.0);
      vec3 pc = sqrt(max(col, 0.0));
      float lp = dot(pc, vec3(0.2126, 0.7152, 0.0722));
      float target = lp < 0.06 ? mix(lp * 0.58, lp, smoothstep(0.0, 0.06, lp) * smoothstep(0.0, 0.06, lp)) : lp;
      pc *= lp > 1e-4 ? target / lp : 1.0;
      lp = target;
      pc *= lp > 1e-4 ? scurve(lp) / lp : 1.0;
      float below = 1.0 - smoothstep(uJudgeY - 0.03, uJudgeY + 0.005, vUv.y);
      pc += vec3(0.0, 0.03, 0.027) * below * (1.0 - smoothstep(0.0, 0.2, lp)) * smoothstep(0.0, uJudgeY, vUv.y + 0.05);
      float g = hash(gl_FragCoord.xy + fract(uTime * 7.31) * 513.0) - 0.5;
      pc += g * uGrain * (1.0 - clamp(dot(pc, vec3(0.333)), 0.0, 1.0) * 0.7);
      col = acesFit(max(pc * pc, 0.0));
      vec3 fx = (max(texture2D(tFx, vUv).rgb, 0.0) + max(texture2D(tGlow, vUv).rgb, 0.0) * uGlow) * uFxGain;
      fx = fxTone(fx);
      col = 1.0 - (1.0 - col) * (1.0 - fx);
      col = 1.0 - (1.0 - col) * (1.0 - uFlash);
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }`,
};

// Final pass: display-linear -> sRGB + triangular-PDF dither (+-1/255) against banding on 8-bit panels.
const FinalShader = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 } },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uTime;
    varying vec2 vUv;
    float hash(vec2 p){ p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
    vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
    void main(){
      vec3 c = toSRGB(clamp(texture2D(tDiffuse, vUv).rgb, 0.0, 1.0));
      float o = fract(uTime * 0.618) * 97.0;
      float n = hash(gl_FragCoord.xy + o) + hash(gl_FragCoord.xy + o + 31.7) - 1.0;   // triangular -1..1
      gl_FragColor = vec4(c + n / 255.0, 1.0);
    }`,
};

// Glow for the fx layer: bright-pass (0.85) + separable blur at half resolution, mostly along screen-y.
const GlowBlurShader = {
  uniforms: { tSrc: { value: null }, uStep: { value: new THREE.Vector2(0, 0) }, uThresh: { value: 0 }, uUp: { value: 0 } },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tSrc;
    uniform vec2 uStep;
    uniform float uThresh;
    varying vec2 vUv;
    vec3 tap(vec2 uv){
      vec3 c = max(texture2D(tSrc, uv).rgb, 0.0);
      if (uThresh > 0.0) { float m = max(c.r, max(c.g, c.b)); c *= smoothstep(uThresh * 0.75, uThresh * 1.25, m); }
      return c;
    }
    uniform float uUp;
    void main(){
      if (uUp > 0.5) {
        vec3 s = tap(vUv) * 1.0;
        s += tap(vUv - uStep) * 0.94 + tap(vUv - uStep * 2.0) * 0.8 + tap(vUv - uStep * 3.0) * 0.62;
        s += tap(vUv - uStep * 4.0) * 0.44 + tap(vUv - uStep * 5.0) * 0.28 + tap(vUv - uStep * 6.0) * 0.16;
        s += tap(vUv - uStep * 7.0) * 0.08 + tap(vUv + uStep) * 0.5;
        gl_FragColor = vec4(s / 4.82, 1.0);
        return;
      }
      vec3 s = tap(vUv);
      s += (tap(vUv + uStep) + tap(vUv - uStep)) * 0.8825;
      s += (tap(vUv + uStep * 2.0) + tap(vUv - uStep * 2.0)) * 0.6065;
      s += (tap(vUv + uStep * 3.0) + tap(vUv - uStep * 3.0)) * 0.3247;
      s += (tap(vUv + uStep * 4.0) + tap(vUv - uStep * 4.0)) * 0.1353;
      gl_FragColor = vec4(s / 4.898, 1.0);
    }`,
};

/** Renders FX_LAYER into its own HDR target and builds its glow; the grade pass composites both
 *  after tone-mapping the stage. `bloom` = { enabled, strength, threshold, radius }. */
class SelectiveFxPass extends Pass {
  constructor(scene, camera, bloom, grade) {
    super();
    this.scene = scene; this.camera = camera; this.bloom = bloom; this.grade = grade;
    const opt = { type: THREE.HalfFloatType, depthBuffer: false };
    this.fxRT = new THREE.WebGLRenderTarget(1, 1, opt);
    this.fxRT.texture.name = 'PRISMLINE.fx';
    this.gA = new THREE.WebGLRenderTarget(1, 1, opt);
    this.gB = new THREE.WebGLRenderTarget(1, 1, opt);
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(GlowBlurShader.uniforms),
      vertexShader: GlowBlurShader.vertexShader, fragmentShader: GlowBlurShader.fragmentShader,
      depthTest: false, depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.blurMat);
    this._cc = new THREE.Color();
    this._gh = 1; this._gw = 1; this._h = 900;
    this.needsSwap = false;
  }
  setSize(w, h) {
    this.fxRT.setSize(w, h);
    this._gw = Math.max(1, Math.ceil(w / 2)); this._gh = Math.max(1, Math.ceil(h / 2)); this._h = h;
    this.gA.setSize(this._gw, this._gh); this.gB.setSize(this._gw, this._gh);
  }
  _blur(renderer, src, dst, sx, sy, thresh, up = 0) {
    const u = this.blurMat.uniforms;
    u.tSrc.value = src.texture; u.uStep.value.set(sx / this._gw, sy / this._gh); u.uThresh.value = thresh; u.uUp.value = up;
    renderer.setRenderTarget(dst); this.quad.render(renderer);
  }
  render(renderer /*, writeBuffer, readBuffer */) {
    const cam = this.camera, scene = this.scene;
    const mask = cam.layers.mask, bg = scene.background;
    renderer.getClearColor(this._cc); const ca = renderer.getClearAlpha(), ac = renderer.autoClear;
    cam.layers.set(FX_LAYER); scene.background = null;
    renderer.setRenderTarget(this.fxRT);
    renderer.setClearColor(0x000000, 0); renderer.clear(true, false, false);
    renderer.autoClear = false;
    renderer.render(scene, cam);
    cam.layers.mask = mask; scene.background = bg;
    renderer.autoClear = ac;
    const gu = this.grade.uniforms;
    const on = this.bloom.enabled && this.bloom.strength > 0;
    if (on) {
      const k = this._h / 900 * 0.5 * ((this.bloom.radius ?? 0.4) / 0.4);
      this._blur(renderer, this.fxRT, this.gA, 0, 2 * k, this.bloom.threshold ?? 0.85);
      this._blur(renderer, this.gA, this.gB, 0, 4 * k, 0, 1);       // one-sided upward
      this._blur(renderer, this.gB, this.gA, 0, 2.5 * k, 0);
      this._blur(renderer, this.gA, this.gB, 1.6 * k, 0, 0);
    } else {
      renderer.setRenderTarget(this.gA); renderer.setClearColor(0x000000, 0); renderer.clear(true, false, false);
    }
    renderer.setClearColor(this._cc, ca);
    gu.tFx.value = this.fxRT.texture;
    gu.tGlow.value = on ? this.gB.texture : this.gA.texture;
    gu.uGlow.value = on ? this.bloom.strength : 0;
  }
  dispose() { this.fxRT.dispose(); this.gA.dispose(); this.gB.dispose(); this.blurMat.dispose(); this.quad.dispose(); }
}

// --------------------------------------------------------------------------------------------
function quadGeometry(maxInstances, attrs) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const out = {};
  for (const [name, size] of attrs) {
    const arr = new Float32Array(maxInstances * size);
    const at = new THREE.InstancedBufferAttribute(arr, size);
    at.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute(name, at);
    out[name] = at;
  }
  g.instanceCount = maxInstances;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return { geometry: g, attrs: out };
}

const rand = (a, b) => a + Math.random() * (b - a);
const DEG = Math.PI / 180;
const fxMaterial = (uniforms, vs, fs) => new THREE.ShaderMaterial({
  uniforms, vertexShader: vs, fragmentShader: fs,
  transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});
const easeOutExpo = (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x));
const easeOutBack = (x) => { const c1 = 1.70158, c3 = c1 + 1, y = x - 1; return 1 + c3 * y * y * y + c1 * y * y; };

function sparkPool(max) {
  const sp = quadGeometry(max, [['iPos', 3], ['iVel', 3], ['iA', 4], ['iB', 4], ['iC', 4]]);
  for (let i = 0; i < max; i++) sp.attrs.iA.array[i * 4] = -1e6;
  return { geometry: sp.geometry, A: sp.attrs, max, head: 0, lo: Infinity, hi: -1 };
}

export class Effects {
  constructor(renderer, scene, camera, stage) {
    this.renderer = renderer; this.scene = scene; this.camera = camera; this.stage = stage;
    this.time = 0;
    this.intensity = 1;           // global multiplier for particle counts (0..1+), e.g. low-quality setting
    this.fxMask = 0xffff;         // debug: bitmask of enabled fx quad types (9 types: must cover F_RISE = 8)
    this.sparkMask = 0xff;        // debug: bitmask of enabled spark shapes
    this.enabled = true;          // post-processing on/off (false => plain renderer.render)
    this.deferOverlay = false;    // true: the caller draws the overlay itself (renderOverlay) after the notes

    let lw = 0.5, cx = 0;
    try {
      const L = stage && typeof stage.laneToX === 'function' ? stage.laneToX.bind(stage) : null;
      if (L) { const d = L(1) - L(0); if (isFinite(d) && Math.abs(d) > 1e-4) lw = Math.abs(d); cx = (L(0) + L(12)) * 0.5; }
    } catch (e) { /* fall back */ }
    this.laneWidth = lw;
    this.fieldCenter = cx;
    this.fieldHalf = lw * 6;
    this.laneLength = StageMod.LANE_LENGTH || (stage && stage.laneLength) || 32;
    this.k = lw / 0.5;
    this.span = 0.9;
    this.colH = 2.4 * this.k;       // world height (at z=0) of a PERFECT tap column (hero glint ballistics)
    this.spanH = this.colH / H_TAP; // world height (at z=0) whose screen height equals one lane span
    this._v = new THREE.Vector3();
    this._colFrame = 0;
    const field = new THREE.Vector3(cx - lw * 6, cx + lw * 6, lw);

    // --- spark pool (bloomed fx layer)
    this._spk = sparkPool(MAX_SPARKS);
    this.sparkUniforms = { uTime: { value: 0 }, uScale: { value: 400 }, uDpr: { value: 1 }, uView: { value: new THREE.Vector2(1, 1) }, uGain: { value: 0.85 }, uField: { value: field }, uColH: { value: 2.4 * this.k } };
    this.sparkMat = fxMaterial(this.sparkUniforms, SPARK_VS, SPARK_FS);
    this.sparks = new THREE.Mesh(this._spk.geometry, this.sparkMat);
    this.sparks.frustumCulled = false; this.sparks.renderOrder = 20;
    this.sparks.layers.set(FX_LAYER);
    scene.add(this.sparks);

    // --- fx pool
    const fx = quadGeometry(MAX_FX, [['iPos', 3], ['iA', 4], ['iS', 4], ['iCol', 4]]);
    for (let i = 0; i < MAX_FX; i++) fx.attrs.iA.array[i * 4] = -1e6;
    this._fx = fx.attrs; this._fxHead = 0; this._fxDirtyLo = Infinity; this._fxDirtyHi = -1;
    this.fxUniforms = { uTime: { value: 0 }, uGain: { value: 1.0 }, uSpan: { value: this.span }, uAspect: { value: 16 / 9 }, uView: this.sparkUniforms.uView, uRail: { value: new THREE.Vector2(-1e5, 1e5) }, uRail2: { value: new THREE.Vector4(-1e5, 1e5, 0, 1) } };
    this.fxMat = fxMaterial(this.fxUniforms, FX_VS, FX_FS);
    this.fx = new THREE.Mesh(fx.geometry, this.fxMat);
    this.fx.frustumCulled = false; this.fx.renderOrder = 19;
    this.fx.layers.set(FX_LAYER);
    scene.add(this.fx);
    this._laneIdx = new Int32Array(12 * PILLARS_PER_LANE).fill(-1);
    this._laneBirth = new Float32Array(12 * PILLARS_PER_LANE);

    // --- overlay (drawn after the notes): hold shafts + contact flares + hold rays
    this.overlay = new THREE.Scene();
    const hg = quadGeometry(MAX_HOLDS, [['iP', 4], ['iD', 4], ['iCol', 3]]);
    this._hold = hg.attrs;
    this._holdKey = new Array(MAX_HOLDS).fill(null);
    this._holdSeen = new Int32Array(MAX_HOLDS);
    this._holdEnd = new Float32Array(MAX_HOLDS).fill(-1);
    this._holdSparkT = new Float32Array(MAX_HOLDS).fill(-1);
    this._frame = 0;
    this.holdUniforms = { uTime: { value: 0 }, uPulse: { value: 1 }, uBeatS: { value: 1 }, uSpan: this.fxUniforms.uSpan, uView: this.sparkUniforms.uView, uRail: this.fxUniforms.uRail, uRail2: this.fxUniforms.uRail2 };
    this.holdMat = new THREE.ShaderMaterial({
      uniforms: this.holdUniforms, vertexShader: HOLD_VS, fragmentShader: HOLD_FS,
      transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcColorFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.holds = new THREE.Mesh(hg.geometry, this.holdMat);
    this.holds.frustumCulled = false; this.holds.renderOrder = 1;
    this.overlay.add(this.holds);
    this._osp = sparkPool(MAX_OSPARKS);
    this.osparkUniforms = { uTime: this.sparkUniforms.uTime, uScale: this.sparkUniforms.uScale, uDpr: this.sparkUniforms.uDpr, uView: this.sparkUniforms.uView, uGain: { value: 0.8 }, uField: this.sparkUniforms.uField, uColH: this.sparkUniforms.uColH };
    this.osparkMat = fxMaterial(this.osparkUniforms, SPARK_VS, SPARK_FS);
    this.osparks = new THREE.Mesh(this._osp.geometry, this.osparkMat);
    this.osparks.frustumCulled = false; this.osparks.renderOrder = 2;
    this.overlay.add(this.osparks);

    this._ca = 0;
    this._liftT = -1e6;
    this._liftAmp = 0;
    this._flashT = -1e6;
    this._punchT = -1e6; this._fovBase = null; this._fovSet = 0;
    this._flashC = [0, 0, 0];

    // --- post: base scene (no bloom) -> selective fx glow + composite/grade -> sRGB + dither
    if (renderer.toneMapping === THREE.NoToneMapping) renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const size = renderer.getSize(new THREE.Vector2());
    this.composer = new EffectComposer(renderer);
    this.renderPass = new RenderPass(scene, camera);
    this.bloom = { enabled: true, strength: 0.6, threshold: 0.85, radius: 0.4 };   // fx layer only
    this.grade = new ShaderPass(GradeShader);
    this.fxPass = new SelectiveFxPass(scene, camera, this.bloom, this.grade);
    this.output = new ShaderPass(FinalShader);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.fxPass);
    this.composer.addPass(this.grade);
    this.composer.addPass(this.output);
    this._dt = 1 / 60;
    this.resize(size.x || window.innerWidth, size.y || window.innerHeight);
  }

  // ---------------------------------------------------------------- low-level emitters
  _emit(P, x, y, z, vx, vy, vz, life, size, grav, r, g, b, shape, drag, spin, rainbow, delay = 0) {
    if (!(this.sparkMask & (1 << shape))) return;
    const i = P.head; P.head = (i + 1) % P.max;
    const A = P.A;
    let o = i * 3;
    A.iPos.array[o] = x; A.iPos.array[o + 1] = y; A.iPos.array[o + 2] = z;
    A.iVel.array[o] = vx; A.iVel.array[o + 1] = vy; A.iVel.array[o + 2] = vz;
    o = i * 4;
    const a = A.iA.array; a[o] = this.time + delay; a[o + 1] = life; a[o + 2] = size; a[o + 3] = grav;
    const bb = A.iB.array; bb[o] = r; bb[o + 1] = g; bb[o + 2] = b; bb[o + 3] = shape;
    const c = A.iC.array; c[o] = drag; c[o + 1] = spin; c[o + 2] = Math.random(); c[o + 3] = rainbow;
    if (i < P.lo) P.lo = i;
    if (i > P.hi) P.hi = i;
  }
  _spark(x, y, z, vx, vy, vz, life, size, grav, r, g, b, shape, drag, spin, rainbow, delay = 0) {
    this._emit(this._spk, x, y, z, vx, vy, vz, life, size, grav, r, g, b, shape, drag, spin, rainbow, delay);
  }

  /** Radial burst of crisp screen-space four-point stars (1px hard core, slight glow, spin +-120..180 deg/s,
   *  gravity 400 px/s^2 pulling them down). ~60% near-white, the rest take the note colour (or a prism hue). */
  _stars(n, x, half, cr, cg, cb, lean = 0, delay0 = 0, sizeK = 1, speedK = 1, y = 0.03, rainbow = 0, spread = 1) {
    const m = Math.max(cr, cg, cb, 1e-3);
    for (let i = 0; i < n; i++) {
      const px = x + rand(-0.75, 0.75) * half;
      // radial fan biased upward: a wide hemisphere, a few go almost sideways
      const ang = (((i + Math.random()) / n) * 2 - 1) * 82 * spread * DEG + lean * 0.4;
      const sp = rand(420, 860) * speedK * (0.75 + 0.25 * Math.cos(ang));
      const tinted = Math.random() < 0.4;
      const r = tinted ? cr / m * 1.1 : 0.95 + cr * 0.1, g = tinted ? cg / m * 1.1 : 0.95 + cg * 0.1, b = tinted ? cb / m * 1.1 : 0.95 + cb * 0.1;
      const size = rand(8, 13) * sizeK;
      const spin = rand(120, 180) * DEG * (Math.random() < 0.5 ? -1 : 1);
      this._spark(px, y, 0.02, Math.sin(ang) * sp, Math.cos(ang) * sp, 0, rand(0.34, 0.52), size, 400, r, g, b, S_STAR, 3.6, spin,
        rainbow && Math.random() < 0.5 ? 1 : 0, delay0 + Math.random() * 0.03);
    }
  }

  _fxq(type, x, y, z, life, sx, sy, p1, p2, r, g, b, inten, delay = 0) {
    if (!(this.fxMask & (1 << type))) return -1;
    const i = this._fxHead; this._fxHead = (i + 1) % MAX_FX;
    const A = this._fx;
    let o = i * 3;
    A.iPos.array[o] = x; A.iPos.array[o + 1] = y; A.iPos.array[o + 2] = z;
    o = i * 4;
    const a = A.iA.array; a[o] = this.time + delay; a[o + 1] = life; a[o + 2] = type; a[o + 3] = Math.random();
    const s = A.iS.array; s[o] = sx; s[o + 1] = sy; s[o + 2] = p1; s[o + 3] = p2;
    const c = A.iCol.array; c[o] = r; c[o + 1] = g; c[o + 2] = b; c[o + 3] = inten;
    this._dirtyFx(i);
    return i;
  }

  _dirtyFx(i) {
    if (i < this._fxDirtyLo) this._fxDirtyLo = i;
    if (i > this._fxDirtyHi) this._fxDirtyHi = i;
  }

  /** Light column with a per-lane cap: when a lane already has PILLARS_PER_LANE live columns, the oldest dies.
   *  hSpan = peak height in lane spans, skew = top offset in world x. */
  _pillar(x, life, w, hSpan, flags, r, g, b, inten, delay = 0, skew = 0) {
    const i = this._fxq(F_PILLAR, x, 0, 0, life, w, hSpan, flags, skew, r, g, b, inten, delay);
    if (i < 0) return;
    const lane = Math.max(0, Math.min(11, Math.floor((x - (this.fieldCenter - this.fieldHalf)) / this.laneWidth)));
    const base = lane * PILLARS_PER_LANE, now = this.time, birthA = this._fx.iA.array;
    let slot = -1, oldest = Infinity;
    for (let s = 0; s < PILLARS_PER_LANE; s++) {
      const j = this._laneIdx[base + s];
      const alive = j >= 0 && birthA[j * 4] === this._laneBirth[base + s] && now - birthA[j * 4] < birthA[j * 4 + 1];
      if (!alive) { slot = s; oldest = -Infinity; break; }
      if (this._laneBirth[base + s] < oldest) { oldest = this._laneBirth[base + s]; slot = s; }
    }
    if (oldest !== -Infinity && oldest !== Infinity) {
      const j = this._laneIdx[base + slot];
      birthA[j * 4] = -1e6; this._dirtyFx(j);
    }
    this._laneIdx[base + slot] = i;
    this._laneBirth[base + slot] = birthA[i * 4];
  }

  _flush(attrs, lo, hi, sizes) {
    if (hi < lo) return;
    for (const name in attrs) {
      const at = attrs[name]; const n = sizes[name];
      at.clearUpdateRanges();
      at.addUpdateRange(lo * n, (hi - lo + 1) * n);
      at.needsUpdate = true;
    }
  }
  _flushPool(P) {
    if (P.hi < 0) return;
    this._flush(P.A, P.lo, P.hi, SP_SIZES);
    P.lo = Infinity; P.hi = -1;
  }

  _ndcY(x, y, z) {
    const v = this._v.set(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
    if (v.z > -0.05) return NaN;
    v.applyMatrix4(this.camera.projectionMatrix);
    return v.y;
  }
  _ndcX(x, z = 0) {
    const v = this._v.set(x, 0, z).applyMatrix4(this.camera.matrixWorldInverse);
    if (v.z > -0.05) return NaN;
    v.applyMatrix4(this.camera.projectionMatrix);
    return v.x;
  }
  _worldHeight(ndcH) {
    const x = this.fieldCenter;
    const y0 = this._ndcY(x, 0, 0);
    if (!isFinite(y0)) return 2 * this.k;
    let lo = 0, hi = 80 * this.k;
    for (let i = 0; i < 18; i++) {
      const m = (lo + hi) * 0.5;
      const y = this._ndcY(x, m, 0);
      if (isFinite(y) && y - y0 < ndcH) lo = m; else hi = m;
    }
    return lo;
  }

  // ---------------------------------------------------------------- public API
  /**
   * Hit burst at the judgment line. Hue = note type (tap cyan, hold mint, flick pink-red, critical gold);
   * grade = silhouette + motion:
   *   perfect = white-core prism column (0.45 lane span, critical 0.65), 220ms, 18-24 stars, 1-frame white
   *             judge-segment flash, lane-surface light pickup
   *   great   = kind tint only, 0.6x height, cubic swell, 180ms, 8 stars
   *   good    = 0.25x stub, 50% desaturated + flat ground ring
   *   bad     = 120ms grey dash on the judge line (2px downward jitter)
   *   miss    = red-violet ground tick (250ms)
   * @param {number} x      world x of the note centre
   * @param {string} grade  'perfect'|'great'|'good'|'bad'|'miss'
   * @param {string} kind   note type 'tap'|'hold'|'trace'|'flick'|'critical'
   * @param {number} width  note width in sub-lanes (1..12)
   * @param {boolean} [critical] critical flag for non-tap kinds (e.g. critical flick)
   * @param {string} [dir]  flick direction 'up'|'left'|'right'
   */
  burst(x, grade = 'perfect', kind = 'tap', width = 2, critical = false, dir = 'up') {
    const lw = this.laneWidth;
    const wl = Math.max(1, Math.min(12, width || 1));
    const w = wl * lw;
    if (grade === 'miss') {
      this._fxq(F_DASH, x, 0, 0, 0.25, w, 0, 0.5, 1, MISS_COL[0], MISS_COL[1], MISS_COL[2], 1.0);
      return;
    }
    if (grade === 'bad') {
      this._fxq(F_DASH, x, 0, 0, 0.12, w, 0, 0.92, 0, DASH_GREY[0], DASH_GREY[1], DASH_GREY[2], 1.0);
      return;
    }
    const g = grade === 'perfect' || grade === 'great' ? grade : 'good';
    const isCrit = critical || kind === 'critical';
    const isFlick = kind === 'flick';
    const isTrace = kind === 'trace';
    const perfect = g === 'perfect', great = g === 'great', good = g === 'good';
    const n = this.intensity;
    const base = isCrit && !isFlick ? TINT.critical : (TINT[kind] || TINT.tap);
    let cr = base[0], cg = base[1], cb = base[2];
    if (good) {
      const l = cr * 0.2126 + cg * 0.7152 + cb * 0.0722;
      cr = cr * 0.5 + l * 0.5; cg = cg * 0.5 + l * 0.5; cb = cb * 0.5 + l * 0.5;
    }
    const half = w * 0.5;

    // ---- trace (also hold ticks): a small quick soft column + 1-2 stars
    if (isTrace) {
      this._pillar(x, 0.16, Math.min(w * 0.8, 2 * lw), 0.14, P_NOCORE | P_SOFT, cr, cg, cb, 0.6);
      const ns = Math.random() < 0.5 * n + 0.3 ? 2 : 1;
      this._stars(ns, x, half * 0.5, cr, cg, cb, 0, 0, 0.75, 0.7);
      return;
    }

    // ---- GOOD: a low desaturated stub + flat ground ring
    if (good) {
      this._pillar(x, LIFE_GOOD, w, H_TAP * K_GOOD, P_GOOD | P_NOCORE, cr, cg, cb, 0.6);
      this._fxq(F_RING, x, 0.004, 0, 0.26, half, lw * 0.3, 0, 0, cr, cg, cb, 0.5);
      return;
    }

    const lean = isFlick ? (dir === 'left' ? -1 : dir === 'right' ? 1 : 0) : 0;
    const hPeak = (isCrit && !isFlick ? H_CRIT : H_TAP) * (great ? K_GREAT : 1);
    const life = perfect ? LIFE_PERFECT + (isCrit ? 0.03 : 0) : LIFE_GREAT;
    const flags = perfect ? (P_PRISM | (isCrit ? P_GOLD : 0)) : P_GREAT;
    const inten = (perfect ? 1 : 0.78) * (isFlick ? 0.85 : 1);
    const skew = lean * 0.25 * lw;
    // very wide notes: one column per ~4 lanes, staggered 15ms from the centre outward
    const nCol = wl > 6 ? Math.ceil(wl / 4) : 1;
    const sub = w / nCol;
    for (let c = 0; c < nCol; c++) {
      const off = (c + 0.5 - nCol * 0.5);
      const cx = x + off * sub;
      const delay = Math.abs(off) < 0.6 ? 0 : (Math.ceil(Math.abs(off) - 0.5)) * 0.015;
      this._pillar(cx, life, sub * (nCol > 1 ? 0.92 : 1), hPeak * (nCol > 1 ? 0.85 : 1), flags, cr, cg, cb, inten * (nCol > 1 ? 0.85 : 1), delay, skew);
    }
    // ground-contact pool, judge-line segment flash (PERFECT: 1 white frame; critical: +2px thickness pulse)
    const pw = w * 0.5 * (lean ? 1.2 : 1);
    this._fxq(F_POOL, x, 0.005, 0, perfect ? 0.24 : 0.2, pw, pw * 0.25, lean * w * 0.2, -pw * 0.08, cr, cg, cb, perfect ? 0.8 : 0.55);
    this._fxq(F_LINE, x, 0, 0, perfect ? 0.18 : 0.14, w, 0, isCrit && perfect ? 1 : 0, perfect ? 1 : 0, cr, cg, cb, perfect ? 1 : 0.6);
    if (perfect) this._fxq(F_LANE, x, 0.003, 0, 0.12, w, this.laneLength * 0.25, 0, 0, cr, cg, cb, 1);
    if (isCrit && perfect) this._fxq(F_FOOT, x, 0, 0, 0.034, w, 0, 0, 0, 1, 1, 1, 1);

    // ---- stars: PERFECT 18-24 (prism-tinted), GREAT 8 (a few more on wide notes)
    const wideK = wl > 4 ? Math.min(1.4, wl / 4) : 1;
    const nPt = Math.max(2, Math.round((perfect ? 18 + Math.random() * 6 : 8) * Math.min(1, n + 0.2) * wideK));
    this._stars(nPt, x, half, cr, cg, cb, lean, 0.004, perfect ? 1 : 0.85, perfect ? 1 : 0.8, 0.03, perfect ? 1 : 0, perfect ? 1 : 0.7);
    if (perfect && isCrit && !isFlick) {
      this._spark(x + rand(-0.15, 0.15) * half, this.colH * 0.12, 0.02, 0, this.colH * 0.6, 0, 0.3,
        rand(18, 21), 0, 1.7, 1.5, 1.1, S_HERO, 3, 0, 0, 0.01);
      this._ca = Math.max(this._ca, 0.25);
    }
    // ---- flick: 3 chevrons (40px, pink-red + white rim) sliding 120px over 200ms (expo-out) along the flick,
    //      launched above the bloom core (>= 30% of the column height)
    if (isFlick) {
      const hW = this.spanH * hPeak;                    // world height of this column at the judge line
      // v / k = 120 px travel (~95% done at 200ms), shortened near a side rail so the chevrons stay on the field
      let travel = 120;
      if (lean) {
        const ru = this.fxUniforms.uRail.value, vh = this.sparkUniforms.uView.value.y || 900;
        const pxPerU = (ru.y - ru.x) / (2 * this.fieldHalf) * (900 / vh);   // px@900 per world unit (judge line)
        const room = (lean > 0 ? this.fieldCenter + this.fieldHalf - x : x - (this.fieldCenter - this.fieldHalf)) * pxPerU * 0.8;
        if (isFinite(room) && room > 0) travel = Math.max(45, Math.min(120, room));
      }
      const sp = travel * 15, drag = 15;
      for (let i = 0; i < 3; i++) {
        if (lean) {
          this._spark(x - lean * half * 0.2, hW * 0.3, 0.02, lean * sp * 0.71, sp * 0.71, 0, 0.26, 52, 0, 1.6, 0.22, 0.42, S_CHEV, drag, 40, 0, i * 0.035);   // diagonal (up-left / up-right)
        } else {
          this._spark(x, hW * (0.3 + i * 0.001), 0.02, 0, sp, 0, 0.26, 52, 0, 1.6, 0.22, 0.42, S_CHEV, drag, 40, 0, i * 0.035);
        }
      }
    }
  }

  /**
   * Sustained hold effect — call every frame per active hold. Keeps one low hold-wide light column
   * (35% span, alpha 0.45, beat-pulsed 1.0 -> 1.08), a 3px contact flare with a 1.6x horizontal streak on
   * the judge line and 30-40 rising sparks / s; when calls stop the column flashes up and collapses.
   */
  holdSpark(x, color, width = 2, critical = false, key) {
    if (key === undefined || key === null) key = Math.round(x * 4);
    let s = -1, free = -1;
    for (let i = 0; i < MAX_HOLDS; i++) {
      if (this._holdKey[i] === key) { s = i; break; }
      if (free < 0 && this._holdKey[i] === null) free = i;
    }
    const lw = this.laneWidth;
    const c = color || (critical ? HOLD_CRIT : HOLD_COL);
    const H = this._hold;
    const w = Math.max(1, Math.min(12, width || 2)) * lw;
    if (s < 0) {
      if (free < 0) return;
      s = free; this._holdKey[s] = key;
      H.iD.array[s * 4 + 2] = this.time; this._holdSparkT[s] = -1;
    }
    const revive = this._holdEnd[s] >= 0;
    if (revive) { this._holdEnd[s] = -1; H.iD.array[s * 4 + 2] = this.time; }
    this._holdSeen[s] = this._frame;
    let o = s * 4;
    H.iP.array[o] = x; H.iP.array[o + 1] = H_TAP * (critical ? 1.2 : 1); H.iP.array[o + 2] = critical ? 1 : 0; H.iP.array[o + 3] = 1;
    H.iD.array[o] = w; H.iD.array[o + 1] = HOLD_H; H.iD.array[o + 3] = -1;
    o = s * 3;
    H.iCol.array[o] = c[0]; H.iCol.array[o + 1] = c[1]; H.iCol.array[o + 2] = c[2];
    // 30-40 sparks / s rising from the contact line (x jitter +-0.3 of the hold width, 350ms, shrinking)
    const rate = Math.max(0.4, Math.min(1, this.intensity + 0.2));
    let guard = 0;
    if (this._holdSparkT[s] < 0) this._holdSparkT[s] = this.time;
    while (this.time >= this._holdSparkT[s] && guard++ < 4) {
      this._holdSparkT[s] += rand(0.025, 0.033) / rate;
      if (this.time - this._holdSparkT[s] > 0.1) this._holdSparkT[s] = this.time;
      const sr = c[0] * 0.45 + 0.65, sg = c[1] * 0.45 + 0.65, sb = c[2] * 0.45 + 0.65;
      const px = x + rand(-0.3, 0.3) * w;
      if (Math.random() < 0.65) {
        this._emit(this._osp, px, 0.02, 0, rand(-30, 30), rand(220, 430), 0, 0.35,
          rand(9, 14), -60, sr, sg, sb, S_STAR, 1.2, rand(-3, 3), 0);
      } else {
        this._emit(this._osp, px, 0.02, 0, rand(-20, 20), rand(420, 700), 0, 0.3,
          rand(16, 26), 0, sr, sg, sb, S_RAY, 2.0, rand(2, 3), 0);
      }
    }
  }

  /** Combo milestone — a staggered light sweep, not a wall:
   *   a) a thin prism band fills the judge line, and a thin full-width light line rises from the judge line to
   *      40% of the lane (expo-out, 400ms);
   *   b) one column per lane pair (6) fires 25ms apart along the sweep, random height 0.5-0.9 span, alpha 0.5,
   *      260ms life, + a few stars; a 1.5% FOV punch-in (back-out, 180ms) and a <= 0.06 field flash.
   *  Tiers differ in colour and sweep count: 100 cyan x1, 500 white x2 (L->R, R->L), 1000 gold x3 (last prism). */
  milestone(n = 100) {
    const tier = n >= 1000 ? 2 : n >= 500 ? 1 : 0;
    const c = MILESTONE_COLS[tier];
    const lw = this.laneWidth, cx = this.fieldCenter;
    const x0 = cx - this.fieldHalf;
    const sweeps = tier + 1;
    for (let k = 0; k < sweeps; k++) {
      const rev = k % 2 === 1;
      const d0 = k * 0.17;
      this._fxq(F_SWEEP, cx, 0, 0, 0.6, lw * 12, 0, tier, rev ? 1 : 0, c[0], c[1], c[2], 1.0, d0);
      const flags = (tier === 2 && k === sweeps - 1 ? P_PRISM : P_NOCORE | P_SOFT);
      for (let p = 0; p < 6; p++) {
        const lp = rev ? 5 - p : p;
        const px = x0 + (lp * 2 + 1) * lw;
        const q = PRISM6[lp], mk = tier === 1 ? 0.55 : 0.35;       // prism hue, pulled toward the tier colour
        const r = q[0] * (1 - mk) + c[0] * mk, g = q[1] * (1 - mk) + c[1] * mk, b = q[2] * (1 - mk) + c[2] * mk;
        const i = this._fxq(F_PILLAR, px, 0, 0, 0.26, lw * 1.1, rand(0.5, 0.9), flags, 0, r, g, b, 0.5, d0 + p * 0.025);
        if (i >= 0 && Math.random() < 0.6) this._stars(2, px, lw * 0.5, r, g, b, 0, d0 + p * 0.025, 0.9, 0.7);
      }
    }
    this._fxq(F_RISE, cx, 0, 0, 0.4, lw * 12, 0, 0, 0, c[0], c[1], c[2], 1.0);
    this._liftT = this.time; this._liftAmp = tier === 2 ? 1 : 0.6;
    this._flashT = this.time; this._flashC[0] = c[0] / 1.7; this._flashC[1] = c[1] / 1.7; this._flashC[2] = c[2] / 1.7;
    this._punchT = this.time;
  }

  update(dt) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    this._dt = dt;
    this.time += dt;
    const t = this.time;
    this.sparkUniforms.uTime.value = t;
    this.fxUniforms.uTime.value = t;
    this.holdUniforms.uTime.value = t;
    this.output.uniforms.uTime.value = t;
    // beat pulse for the hold contact flare: +-12%
    const beat = this.stage && typeof this.stage.beat === 'number' ? this.stage.beat : t * 2;
    const fb = beat - Math.floor(beat);
    this.holdUniforms.uPulse.value = 0.88 + 0.24 * Math.exp(-fb * 5);
    this.holdUniforms.uBeatS.value = 1.08 - 0.08 * Math.sin(Math.min(1, fb / 0.6) * Math.PI * 0.5);   // ease-out sine
    this._ca = Math.max(0, this._ca - dt * 2.2);
    const gu = this.grade.uniforms;
    gu.uTime.value = t;
    gu.uCA.value = 0.0006 + 0.0012 * this._ca * this._ca;
    const lt = t - this._liftT;
    const lift = lt < 0 ? 0 : (lt < 0.15 ? easeOutExpo(lt / 0.15) : Math.exp(-(lt - 0.15) * 4)) * this._liftAmp;
    gu.uExposure.value = 1.03 + 0.035 * lift;
    gu.uSat.value = 0.94 + 0.03 * lift;
    gu.uFxSat.value = 1.15 + 0.08 * lift;
    gu.uToneExp.value = this.renderer.toneMappingExposure;
    const ft = t - this._flashT;
    const fk = ft < 0 ? 0 : 0.06 * Math.exp(-ft / 0.03);
    gu.uFlash.value.set(this._flashC[0] * fk, this._flashC[1] * fk, this._flashC[2] * fk);
    const cam = this.camera;
    // milestone FOV punch-in: 1.5% over 180ms (back-out), then eases back over 320ms
    if (cam.isPerspectiveCamera) {
      const pt = t - this._punchT;
      if (pt >= 0 && pt < 0.5) {
        if (this._fovBase === null || Math.abs(cam.fov - this._fovSet) > 1e-6) this._fovBase = cam.fov;
        const x = pt < 0.18 ? easeOutBack(pt / 0.18) : 0.5 + 0.5 * Math.cos(Math.PI * (pt - 0.18) / 0.32);
        this._fovSet = this._fovBase * (1 - 0.015 * x);
        cam.fov = this._fovSet; cam.updateProjectionMatrix();
      } else if (this._fovBase !== null) {
        if (Math.abs(cam.fov - this._fovSet) < 1e-6) { cam.fov = this._fovBase; cam.updateProjectionMatrix(); }
        this._fovBase = null;
      }
    }
    if (cam.isPerspectiveCamera) {
      this.sparkUniforms.uScale.value = cam.projectionMatrix.elements[5] * this._viewH * 0.5;
      if ((this._colFrame++ & 15) === 0) {
        cam.updateMatrixWorld();
        const y0 = this._ndcY(this.fieldCenter, 0, 0), y1 = this._ndcY(this.fieldCenter, 0, -this.laneLength);
        if (isFinite(y0) && isFinite(y1) && y1 > y0) {
          this.span = Math.min(Math.max(y1 - y0, 0.3), 1.8);
          const h = this._worldHeight(this.span);
          if (isFinite(h) && h > 0) { this.spanH = Math.min(Math.max(h, 1.5 * this.k), 20 * this.k); this.colH = this.spanH * H_TAP; }
          this.sparkUniforms.uColH.value = this.colH;
          gu.uJudgeY.value = y0 * 0.5 + 0.5;
        }
        this.fxUniforms.uSpan.value = this.span;
        const xl = this._ndcX(this.fieldCenter - this.fieldHalf), xr = this._ndcX(this.fieldCenter + this.fieldHalf);
        const L = this.laneLength;
        const fl = this._ndcX(this.fieldCenter - this.fieldHalf, -L), fr = this._ndcX(this.fieldCenter + this.fieldHalf, -L);
        if (isFinite(xl) && isFinite(xr)) {
          const vw = this.sparkUniforms.uView.value.x, vh = this.sparkUniforms.uView.value.y;
          const pl = (xl * 0.5 + 0.5) * vw - 2, pr = (xr * 0.5 + 0.5) * vw + 2;
          this.fxUniforms.uRail.value.set(pl, pr);
          if (isFinite(fl) && isFinite(fr) && isFinite(y0) && isFinite(y1) && y1 > y0) {
            this.fxUniforms.uRail2.value.set((fl * 0.5 + 0.5) * vw - 2, (fr * 0.5 + 0.5) * vw + 2, (y0 * 0.5 + 0.5) * vh, (y1 * 0.5 + 0.5) * vh);
            gu.uMouth.value.set(y1 * 0.5 + 0.5, fl * 0.5 + 0.5, fr * 0.5 + 0.5);
          } else this.fxUniforms.uRail2.value.set(pl, pr, 0, 1);
        }
      }
    }
    // hold shafts: a hold not refreshed during the last advancing frame ends (flash + fade)
    if (dt > 0) {
      this._frame++;
      const H = this._hold;
      for (let i = 0; i < MAX_HOLDS; i++) {
        if (this._holdKey[i] === null) continue;
        if (this._holdEnd[i] < 0) {
          if (this._holdSeen[i] < this._frame - 1) { this._holdEnd[i] = t; H.iD.array[i * 4 + 3] = t; }
        } else if (t - this._holdEnd[i] > 0.42) {
          this._holdKey[i] = null; this._holdEnd[i] = -1; H.iP.array[i * 4 + 3] = 0;
        }
      }
    }
    this._hold.iP.needsUpdate = true; this._hold.iD.needsUpdate = true; this._hold.iCol.needsUpdate = true;
    this._flushPool(this._spk);
    this._flushPool(this._osp);
    if (this._fxDirtyHi >= 0) {
      this._flush(this._fx, this._fxDirtyLo, this._fxDirtyHi, FX_SIZES);
      this._fxDirtyLo = Infinity; this._fxDirtyHi = -1;
    }
  }

  render() {
    const cam = this.camera;
    if (this.enabled) {
      const mask = cam.layers.mask;
      cam.layers.disable(FX_LAYER);          // base pass: stage/notes only (no bloom)
      this.composer.render(this._dt);
      cam.layers.mask = mask;
    } else {
      cam.layers.enable(FX_LAYER);
      this.renderer.render(this.scene, cam);
    }
    if (!this.deferOverlay) this.renderOverlay();
  }

  /** Hold shafts / contact flares / hold rays, drawn on top of everything else (call after the notes). */
  renderOverlay() {
    const r = this.renderer, ac = r.autoClear;
    r.autoClear = false;
    r.setRenderTarget(null);
    r.render(this.overlay, this.camera);
    r.autoClear = ac;
  }

  resize(w, h) {
    const pr = Math.min(window.devicePixelRatio || 1, this.maxPixelRatio || 2);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    if (this.camera.isPerspectiveCamera) { this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); }
    this._viewH = h * pr;
    this._colFrame = 0;
    this.sparkUniforms.uView.value.set(w * pr, h * pr);
    this.sparkUniforms.uDpr.value = pr;
    this.grade.uniforms.uRes.value.set(w * pr, h * pr);
    this.fxUniforms.uAspect.value = w / Math.max(1, h);
  }

  dispose() {
    this.scene.remove(this.sparks); this.scene.remove(this.fx);
    this.sparks.geometry.dispose(); this.fx.geometry.dispose(); this.holds.geometry.dispose(); this.osparks.geometry.dispose();
    this.sparkMat.dispose(); this.fxMat.dispose(); this.holdMat.dispose(); this.osparkMat.dispose();
    this.fxPass.dispose();
    this.composer.dispose?.();
  }
}

const SP_SIZES = { iPos: 3, iVel: 3, iA: 4, iB: 4, iC: 4 };
const FX_SIZES = { iPos: 3, iA: 4, iS: 4, iCol: 4 };
