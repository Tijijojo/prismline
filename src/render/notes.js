// PRISMLINE — note renderer
// Instanced SDF note bodies (tap / hold heads+tails / flick / critical / trace / hold ticks),
// solid flick arrowheads, simultaneous-note connectors and per-hold ribbon strips.
// Art direction v2: flat matte tiles with crisp screen-space rims, bold translucent hold bands.
// Notes render in an overlay pass after post-processing (render()) so bloom / grading / ACES
// never wash them out. Everything is pooled and preallocated; update() does no per-frame allocation.
import * as THREE from 'three';
import { laneToX, LANE_WIDTH, LANE_LENGTH } from './stage.js';

// ---------------------------------------------------------------------------------------------
// palette (sRGB hex; THREE.Color converts to linear working space)
export const NOTE_COLORS = {
  // taps: one value step down from the accent cyan and pushed bluer, so the hold bands carry the
  // saturation and mint heads separate from taps by hue AND value. deep = slab underside.
  tap:      { col: '#2cc6f0', deep: '#0a5a86' },
  hold:     { col: '#5dffc4', deep: '#0a3a2c' },
  flick:    { col: '#ff5a7a', deep: '#9c1240' },
  critical: { col: '#ffcf4a', deep: '#b8560c' },
  trace:    { col: '#3ef2ff', deep: '#0a5a86' },   // cyan gem, white rim + inner highlight
};
const C_TAP = 0, C_HOLD = 1, C_FLICK = 2, C_CRIT = 3, C_TRACE = 4;
const PAL_KEYS = ['tap', 'hold', 'flick', 'critical', 'trace'];
const SH_PILL = 0, SH_DIAMOND = 1, SH_TICK = 2;
const K_TAP = 0, K_HEAD = 1, K_TAIL = 2, K_FLICK_UP = 3, K_FLICK_L = 4, K_FLICK_R = 5;
const flickKind = (dir) => (dir === 'left' ? K_FLICK_L : dir === 'right' ? K_FLICK_R : K_FLICK_UP);

const MAX_BODIES = 1024, MAX_ARROWS = 160, MAX_LINKS = 192, MAX_SEG = 160, MAX_GLOWS = 16;
const NOTE_Y = 0.006;       // lift above the lane plane
const RIBBON_Y = 0.003;
const HIT_FADE = 0.42;      // seconds a missed note keeps sliding / fading
const LATE_WINDOW = 0.125;  // unjudged notes start dimming after this (bad window)

const ST_PENDING = 0, ST_HIT = 1, ST_MISS = 2, ST_HOLDING = 3, ST_DONE = 4;

function easeSeg(kind, u) {
  switch (kind) {
    case 'in': return u * u;
    case 'out': return 1 - (1 - u) * (1 - u);
    case 'inout': case 'inOut': return u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
    default: return u;
  }
}

// ---------------------------------------------------------------------------------------------
// shaders — Art direction v2: flat matte slabs, crisp screen-space rims, no glow.
// Notes are drawn in an overlay pass AFTER post-processing (see render()), so they skip bloom,
// grading and ACES: every shader converts its linear colour to sRGB itself and outputs
// premultiplied sRGB, so #3ef2ff lands on screen as #3ef2ff.
const COMMON = /* glsl */`
uniform vec4 uHud;     // combo label rect in drawing-buffer px (gl y-up); z <= x disables
uniform vec3 uView;    // drawing-buffer w, h, pixel ratio
float sdRB(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + vec2(r); return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
vec3 toSRGB(vec3 c){ c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
// 1 inside the pixel band [a, b] (pixel units), AA'd
float pband(float x, float a, float b){ return smoothstep(a - 0.5, a + 0.5, x) * (1.0 - smoothstep(b - 0.5, b + 0.5, x)); }
// far notes fade out within 24 CSS px of the combo label so the spawn zone never collides with the HUD
float hudFade(float far){
  if (uHud.z <= uHud.x) return 1.0;
  vec2 q = max(max(uHud.xy - gl_FragCoord.xy, gl_FragCoord.xy - uHud.zw), 0.0);
  float f = smoothstep(0.0, 24.0 * uView.z, length(q));
  return mix(1.0, f, smoothstep(0.55, 0.75, far));
}
// keyline colour #05101e (already sRGB)
const vec3 KEY = vec3(0.0196, 0.0627, 0.1176);
`;

// Note kinds (iC.y). Every family shares one flat "slab" language and differs by silhouette + value:
//   0 tap        rounded tile: white 1.5px top rim, 1px light side rim, darker underside band (slab
//                thickness), 2px lighter centre stripe at every distance
//   1 hold head  brighter mint tile with pointed chevron end-caps (>= 4px on screen) + white inset bar
//   2 hold tail  same family, shallower, thinner bar
//   3/4/5 flick  the tap tile in flick pink-red; the separate bold screen-space chevron carries the identity
// critical is a modifier on any kind: gold fill, 1.15x depth, 1.5px light-gold rim, inset diamonds, shimmer.
// Every body gets a 1px dark outer keyline (#05101e 70%) so it separates from lane dividers and light columns.
const BODY_VS = /* glsl */`
uniform vec3 uCol[5];
uniform vec3 uDeep[5];
uniform float uLW, uY, uL;
uniform vec3 uView;    // drawing-buffer w, h, pixel ratio
attribute vec2 aCorner;
attribute vec4 iA;     // x, z, hw, hd
attribute vec4 iB;     // colorIdx, shape, critical, seed
attribute vec4 iC;     // alpha, kind, dim, highlight
varying vec2 vP;
varying vec4 vI;       // hw, hd, shape param, kind
varying vec4 vB;
varying vec4 vC;
varying vec3 vCol;
varying vec3 vDeep;
varying float vFar;
void main(){
  int ci = int(iB.x + 0.5);
  vCol = uCol[ci]; vDeep = uDeep[ci];
  vB = iB; vC = iC;
  float hd = iA.w, hw = iA.z;
  float shape = iB.y, kind = iC.y;
  // minimum projected depth + far-distance boost: far notes stay solid tiles, never hairlines
  mat4 pmv = projectionMatrix * modelViewMatrix;
  vec4 cN = pmv * vec4(iA.x, uY, iA.y + hd, 1.0);
  vec4 cF = pmv * vec4(iA.x, uY, iA.y - hd, 1.0);
  vec4 cL = pmv * vec4(iA.x - 1.0, uY, iA.y, 1.0);
  vec4 cR = pmv * vec4(iA.x + 1.0, uY, iA.y, 1.0);
  float px = abs(cN.y / cN.w - cF.y / cF.w) * 0.5 * uView.y;    // full depth in buffer px
  float ppx = abs(cR.x / cR.w - cL.x / cL.w) * 0.25 * uView.x;   // buffer px per world unit (x)
  float vh = uView.y / max(uView.z, 1.0);                         // CSS px height
  float far = clamp(-iA.y / uL, 0.0, 1.0);
  vFar = far;
  // minimum on-screen depth: taps never collapse into horizon slivers (>= 10 CSS px on desktop)
  float minCss = shape < 0.5 ? clamp(vh * 0.0165, 10.0, 14.0) : shape < 1.5 ? clamp(vh * 0.019, 12.0, 17.0) : 6.0;
  if (iB.z > 0.5 && shape < 1.5) minCss *= 1.15;
  if (shape < 0.5 && kind > 0.5 && kind < 1.5) minCss *= 1.1;   // hold heads slightly heavier
  if (shape < 0.5 && kind > 1.5 && kind < 2.5) minCss *= 0.6;   // tails: 60% of a head
  if (shape < 0.5 && kind > 2.5) minCss *= 1.1;                  // flicks carry more mass than taps
  float boost = max(minCss * uView.z / max(px, 1e-3), 1.0 + 0.6 * far * far);
  // ...and a soft ceiling near the judgment line so near tiles stay crisp plates, not blocks
  float maxCss = minCss * (shape > 1.5 ? 1.0 : 2.6);
  float shrink = min(1.0, maxCss * uView.z / max(px, 1e-3));
  hd *= boost > 1.0 ? clamp(boost, 1.0, 12.0) : mix(1.0, shrink, shape > 1.5 ? 1.0 : 0.75);
  float pz = px / max(2.0 * iA.w, 1e-4);                          // buffer px per world unit (z)
  float r = 0.0;
  if (shape < 0.5) {
    if (kind > 0.5 && kind < 2.5) {
      // hold chevron end-cap run: never narrower than 4 CSS px on screen
      r = min(hd * 0.8, hw * 0.3);
      r = max(r, min(4.0 * uView.z / max(ppx, 1e-3), hw * 0.45));
    } else r = min(hd * 0.42, hw * 0.5);                  // tap / flick corner radius
  } else if (shape < 1.5) {
    // trace diamond core half-width: 1.4x the v1 diamond, at least 12 CSS px
    r = clamp(hw * 0.45, 0.5 * uLW, 1.1 * uLW) * 1.33;
    r = max(r, 12.0 * uView.z / max(ppx, 1e-3));
  } else {
    // hold rhythm tick: full band width
    r = hw;
  }
  vI = vec4(hw, hd, r, kind);
  // pad the quad by ~3 px on screen so the outer keyline is never clipped (crit wings: +12%)
  float padX = 3.0 * uView.z / max(ppx, 1e-3), padZ = 3.0 * uView.z / max(pz, 1e-3);
  float ex = (shape > 1.5 ? r : shape > 0.5 ? max(hw, r) : hw * (iB.z > 0.5 ? 1.14 : 1.0)) + padX;
  float ey = hd + padZ;
  vec2 p = aCorner * vec2(ex, ey);
  vP = p;
  gl_Position = pmv * vec4(iA.x + p.x, uY, iA.y + p.y, 1.0);
}`;

const BODY_FS = /* glsl */`
uniform float uTime, uLW, uL;
uniform vec3 uCol[5];
varying vec2 vP;
varying vec4 vI;
varying vec4 vB;
varying vec4 vC;
varying vec3 vCol;
varying vec3 vDeep;
varying float vFar;
${COMMON}
float sdBox(vec2 p, vec2 b){ vec2 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }
float sdRhombus(vec2 p, vec2 b){ vec2 q = abs(p) / b; return (q.x + q.y - 1.0) * (b.x * b.y) / length(b); }
// AA'd 1 inside a signed distance measured in pixels
float cov(float dpx){ return 1.0 - smoothstep(-0.5, 0.5, dpx); }
void main(){
  float hw = vI.x, hd = vI.y, r = vI.z, kind = vI.w;
  vec3 col = vCol, deep = vDeep, white = vec3(1.0);
  float alpha = vC.x, dim = vC.z, hl = vC.w;
  float shape = vB.y, crit = vB.z, seed = vB.w;
  float pr = uView.z;
  // ---- everything below is evaluated in SCREEN PIXELS (fwidth-based), so rims / AA are stable at
  // any resolution: P = buffer-px position inside the note, B = buffer-px half extents.
  float pxx = fwidth(vP.x) + 1e-6, pyx = fwidth(vP.y) + 1e-6;   // world units per pixel
  vec2 P = vec2(vP.x / pxx, vP.y / pyx);
  vec2 B = vec2(hw / pxx, hd / pyx);
  float keyOn = smoothstep(2.5, 5.0, B.y);
  // approach: the FILL fades in over the first 6% of the lane (alpha only, hue untouched); the rim
  // and keyline are at full strength from the first ~1.5% so silhouette + type colour read at once.
  float prog = 1.0 - vFar;
  float fillIn = smoothstep(0.0, 0.006, prog) * mix(0.45, 1.0, smoothstep(0.006, 0.04, prog));
  vec3 c; float inside, kl, rimK = 0.0;
  float fillA = 1.0;

  if (shape > 1.5) {
    // hold rhythm tick: full band-width shallow chevron (points at the player), 0.5 alpha with a
    // 1px brighter core; thickness scales with perspective (3px near -> 2px far).
    float Bx = r / pxx;
    float k = clamp(B.y * 0.9, 2.0 * pr, 7.0 * pr);
    float yl = k * (1.0 - abs(P.x) / Bx) - 0.5 * k;
    float th = mix(1.5, 1.0, smoothstep(0.1, 0.8, vFar)) * pr;
    float dl = abs(P.y - yl) / length(vec2(1.0, k / Bx));
    float ends = 1.0 - smoothstep(Bx - 3.0 * pr, Bx - 0.5 * pr, abs(P.x));
    float band = cov(dl - th) * ends;
    float core = cov(dl - 0.5 * pr) * ends;
    vec3 cT = mix(col, white, 0.35);
    float lumT = dot(cT, vec3(0.3, 0.59, 0.11));
    cT = mix(cT, vec3(lumT) * vec3(0.55, 0.58, 0.75) * 0.6, dim);
    vec3 pT = toSRGB(cT) * band * 0.5 + toSRGB(mix(cT, white, 0.6)) * core * 0.45;
    float aT = band * 0.5 + core * 0.45 * (1.0 - band * 0.5);
    float f = alpha * fillIn * (1.0 - dim * 0.35) * hudFade(vFar);
    gl_FragColor = vec4(pT * f, aT * f);
    return;
  }

  if (shape < 0.5) {
    bool isHead = kind > 0.5 && kind < 1.5;
    bool isTail = kind > 1.5 && kind < 2.5;
    bool isHold = isHead || isTail;
    float held = step(0.5, hl);
    float pulse = clamp(hl - 1.0, 0.0, 1.0);
    float Hpx = 2.0 * B.y;
    // angular slab: square corners with only a hairline AA cut (no rounded / large chamfer)
    float ch = 0.75 * pr;
    float d = max(sdBox(P, B), (abs(P.x) + abs(P.y) - (B.x + B.y - ch)) * 0.70710678);
    if (isTail) {
      // tail: single centred V-notch cut into the far edge = "the band ends here"
      float nW = max(6.0 * pr, Hpx * 0.9), nD = Hpx * 0.45;
      float g = (-B.y + nD * (1.0 - abs(P.x) / nW)) - P.y;
      d = max(d, g / length(vec2(1.0, nD / nW)));
    }
    float wing = 0.0;
    if (crit > 0.5 && !isHold) {
      // critical silhouette: chamfered side wings reaching 8%+ beyond the note width
      vec2 wb = vec2(max(B.x * 0.13, 7.0 * pr), B.y * 0.66);
      float dw = sdRhombus(vec2(abs(P.x) - B.x * 0.995, P.y + B.y * 0.08), wb);
      wing = cov(dw) * (1.0 - cov(d));
      d = min(d, dw);
    }
    inside = cov(d);
    float ip = -d;                              // pixels inside the outline
    float topPx = P.y + B.y;                    // px below the far (top) edge
    float botPx = B.y - P.y;                    // px above the near (bottom) edge
    // two-tone slab: top face + darker near lip = visible thickness
    float lipPx = max(Hpx * (isTail ? 0.3 : 0.24), 1.5 * pr);
    float lip = 1.0 - smoothstep(lipPx - 0.5, lipPx + 0.5, botPx);
    vec3 face = col;
    if (isTail) face = mix(col, deep, 0.38);                      // lower-contrast end cap
    if (held > 0.5) face = mix(col, white, 0.18 + 0.2 * pulse);
    float faceH = max(Hpx - lipPx, 1.0);
    float fy = clamp(topPx / faceH, 0.0, 1.0);  // 0 far edge .. 1 bevel seam
    c = face * (1.08 - 0.14 * fy);
    c *= 1.0 + 0.1 * vFar;
    // prism end facets: an angled seam near each end cap, lighter outer facet
    float f = max(B.y * 1.2, 7.0 * pr);
    float sx = abs(P.x) - (B.x - f);              // straight vertical end-cap seams
    float facetOn = isTail ? 0.0 : keyOn;
    float facet = smoothstep(-0.5, 0.5, sx) * (1.0 - lip) * facetOn;
    c = mix(c, mix(face, white, 0.24), facet * 0.85);
    float seamF = (1.0 - smoothstep(0.0, 1.0 * pr, abs(sx))) * (1.0 - lip) * facetOn;
    c = mix(c, mix(face, white, 0.55), seamF * 0.6);
    // prism inset highlight: 1px line at 30% of the face height, between the facets
    float hy = faceH * 0.3;
    float hspan = B.x - f - 2.0 * pr;
    float hline = (1.0 - smoothstep(0.0, 0.9 * pr, abs(topPx - hy))) * (1.0 - smoothstep(hspan - 0.5, hspan + 0.5, abs(P.x)));
    c = mix(c, white, hline * (isTail ? 0.0 : 0.5 + 0.3 * held) * smoothstep(4.0, 7.0, B.y));
    float sh = 0.0;
    if (crit > 0.5) {
      // inset diamonds just inside the facets + 0.8 s shimmer sweep
      float dd = min(B.y * 0.42, B.x * 0.1);
      vec2 dc = vec2(B.x - f - dd * 1.6, -B.y * 0.12);
      float dia = sdRhombus(vec2(abs(P.x) - dc.x, P.y - dc.y), vec2(dd, B.y * 0.36));
      c = mix(c, vec3(1.0, 0.97, 0.86), cov(dia) * keyOn * (isTail ? 0.0 : 1.0));
      float sw = fract(vP.x / (hw * 3.0 + uLW * 3.0) - vP.y / (uLW * 3.0) - uTime / 0.8 + seed) - 0.5;
      sh = exp(-(sw * sw) / (0.07 * 0.07));
      c = mix(c, white, sh * 0.35 * (1.0 - lip));
      c = mix(c, mix(col, white, 0.25), wing * 0.5);
    }
    // near lip: a value step down (deep-tinted), keeps the hue
    vec3 lipC = mix(face * 0.66, deep, 0.25);
    if (held > 0.5) lipC = mix(lipC, col, 0.35 + 0.3 * pulse);
    c = mix(c, lipC, lip);
    float seam = pband(botPx, lipPx, lipPx + 1.0 * pr) * keyOn;
    c = mix(c, mix(face, white, 0.5), seam * 0.7);
    // rim: >= 1.25px (taps / flicks white 80%), heads 2px white, crit 2px light gold, tails 1.25px soft
    float rimPx = 1.25 * pr, rimA = 0.8;
    vec3 rimC = white;
    if (isHead) { rimPx = 2.0 * pr; rimA = 1.0; }
    if (isTail) { rimPx = 1.25 * pr; rimA = 0.75; rimC = mix(col, white, 0.45); }
    if (crit > 0.5) { rimPx = 2.0 * pr; rimA = 0.95; rimC = mix(white, col, 0.12 - 0.12 * sh); }
    if (held > 0.5) { rimPx = (2.0 + 1.0 * pulse) * pr; rimA = 1.0; rimC = white; }
    float rim = 1.0 - smoothstep(rimPx - 0.5, rimPx + 0.5, ip);
    rimA = mix(rimA, 1.0, 1.0 - fillIn);          // arriving notes: full-strength silhouette
    c = mix(c, rimC, rim * rimA * (1.0 - lip * 0.5));
    rimK = rim * inside;
    kl = (1.0 - smoothstep(0.6, 1.6, d)) * (1.0 - inside);
  } else {
    // trace: type-coloured diamond (tap cyan / crit gold), 1.5px white rim, white only on the
    // inner 30% highlight; over a translucent width bar.
    vec2 dm = vec2(r / pxx, B.y);
    float d = sdRhombus(P, dm);
    inside = cov(d);
    float ip = -d;
    float rim = 1.0 - smoothstep(1.5 * pr - 0.5, 1.5 * pr + 0.5, ip);
    c = col * (1.06 - 0.16 * smoothstep(-1.0, 1.0, P.y / dm.y));
    // darker near facet (lower half) for a cut-gem read
    c = mix(c, mix(col, deep, 0.45), step(0.0, P.y) * 0.55 * (1.0 - rim));
    float dh = sdRhombus(P + vec2(0.0, dm.y * 0.1), dm * 0.3);
    c = mix(c, white, cov(dh) * 0.9);
    c = mix(c, white, rim);
    rimK = rim * inside;
    kl = (1.0 - smoothstep(0.6, 1.6, d)) * (1.0 - inside);
  }

  // miss / late: desaturate and darken
  float lum = dot(c, vec3(0.3, 0.59, 0.11));
  c = mix(c, vec3(lum) * vec3(0.55, 0.58, 0.75) * 0.6, dim);
  float vis = mix(fillIn, 1.0, rimK) * inside;
  float klA = kl * 0.7 * smoothstep(0.004, 0.02, prog);
  vec3 pre = toSRGB(c) * vis + KEY * klA;
  float A = vis + klA;
  if (shape > 0.5) {
    // trace width bar: half a tap's height, trace colour @45%, crisp brighter top/bottom edge
    float bx = abs(P.x), by = abs(P.y);
    float bh = max(0.5 * B.y, 3.0 * pr);
    float rr = min(bh, 3.0 * pr);
    float bd = length(vec2(max(bx - (B.x - rr), 0.0), max(by - (bh - rr), 0.0))) - rr;
    float bin = cov(bd);
    float edgeB = (1.0 - smoothstep(0.5, 1.5, -bd)) * bin;
    float la = bin * (0.42 + 0.45 * edgeB) * (1.0 - dim * 0.6) * fillIn;
    vec3 lc = toSRGB(mix(col, vec3(1.0), 0.3 * edgeB));
    pre += lc * la * (1.0 - A);
    A += la * (1.0 - A);
  }
  float a = alpha * (1.0 - dim * 0.35) * hudFade(vFar);
  gl_FragColor = vec4(pre * a, A * a);
}`;

// Flick arrow: ONE bold chevron built in screen space, anchored on the body's projected centre.
// White fill with a 2px type-coloured outline (full alpha, never desaturated) and a 1px dark keyline.
// Size is bounded by the note: chevron width <= 1.1x the note width; side flicks also keep their
// whole travel (arrow + trail) inside the note. Flick directions: up, up-left, up-right (diagonal).
// A type-tinted trail chevron (35%) slides 0 -> 0.3H in the flick direction and fades as it goes.
const ARROW_VS = /* glsl */`
uniform vec3 uCol[5];
uniform float uY, uL;
uniform vec3 uView;
attribute vec2 aCorner;
attribute vec4 iA;  // x, z, body hd (world, unboosted), dir (0 up, 1 left, 2 right)
attribute vec4 iB;  // colorIdx, alpha, min-size multiplier, body hw (world)
varying vec2 vQ;    // (across, along) in buffer px
varying vec4 vM;    // H, W, th, alpha
varying vec3 vCol;
varying float vFar;
void main(){
  vCol = uCol[int(iB.x + 0.5)];
  mat4 pmv = projectionMatrix * modelViewMatrix;
  vec4 c = pmv * vec4(iA.x, uY, iA.y, 1.0);
  vec4 cN = pmv * vec4(iA.x, uY, iA.y + iA.z, 1.0);
  vec4 cF = pmv * vec4(iA.x, uY, iA.y - iA.z, 1.0);
  vec4 cL = pmv * vec4(iA.x - iB.w, uY, iA.y, 1.0);
  vec4 cR = pmv * vec4(iA.x + iB.w, uY, iA.y, 1.0);
  float pr = uView.z;
  float vh = uView.y / max(pr, 1.0);
  float vw = uView.x / max(pr, 1.0);
  float halfW = abs(cR.x / cR.w - cL.x / cL.w) * 0.25 * uView.x / pr;   // note half width, CSS px
  float raw = abs(cN.y / cN.w - cF.y / cF.w) * 0.5 * uView.y / pr;
  float minCss = clamp(vh * 0.0165, 10.0, 14.0) * iB.z;
  float body = raw < minCss ? minCss : mix(raw, min(raw, minCss * 2.6), 0.75);
  float far = clamp(-iA.y / uL, 0.0, 1.0);
  float H = min(1.3 * body + 12.0, clamp(vh * 0.07, 24.0, 56.0)) * mix(1.0, 0.75, smoothstep(0.25, 0.85, far));
  float narrow = smoothstep(560.0, 440.0, vh) * smoothstep(1.6, 1.9, vw / vh);
  H = mix(H, min(H, max(1.1 * body, 15.0)), narrow);
  // bounded by the note: up flicks W <= 1.1x note width; side flicks (0.5H + 0.3H trail) <= 1.1 halfW
  // diagonal flicks are rotated 45deg, so they need a little more room than straight-up ones
  H = min(H, (iA.w < 0.5 ? 2.2 : 1.9) * halfW / 1.55);
  H = max(H, 8.0) * pr;
  float W = H * 1.55, th = H * 0.44;
  float pad = 4.0 * pr;
  vec2 q = vec2(aCorner.x * (0.5 * W + pad), aCorner.y < 0.0 ? -(0.5 * H + pad) : 0.8 * H + pad);
  vQ = q;
  vM = vec4(H, W, th, iB.y * (1.0 - smoothstep(0.9, 0.95, far)) * smoothstep(0.004, 0.02, 1.0 - far));
  vFar = far;
  // dir 1 = up-left, dir 2 = up-right: the up chevron rotated +-45deg (screen space, y up)
  const float S = 0.70710678;
  vec2 sq = iA.w < 0.5 ? q : iA.w < 1.5 ? vec2(S * (q.x - q.y), S * (q.x + q.y)) : vec2(S * (q.x + q.y), S * (q.y - q.x));
  vec2 hv = 0.5 * uView.xy;
  vec2 sp = c.xy / c.w * hv + sq;
  gl_Position = vec4(sp / hv * c.w, c.z, c.w);
}`;

const ARROW_FS = /* glsl */`
uniform float uTime;
varying vec2 vQ;
varying vec4 vM;
varying vec3 vCol;
varying float vFar;
${COMMON}
float sdTri(vec2 p, vec2 q){
  p.x = abs(p.x);
  vec2 a = p - q * clamp(dot(p, q) / dot(q, q), 0.0, 1.0);
  vec2 b = p - q * vec2(clamp(p.x / q.x, 0.0, 1.0), 1.0);
  float s = -sign(q.y);
  vec2 d = min(vec2(dot(a, a), s * (p.x * q.y - p.y * q.x)), vec2(dot(b, b), s * (p.y - q.y)));
  return -sqrt(d.x) * sign(d.y);
}
// chevron of height H / width W / arm thickness th with its tip at +0.5H
float chev(vec2 q, float H, float W, float th){
  float tip = 0.5 * H;
  float o = sdTri(vec2(q.x, tip - q.y), vec2(0.5 * W, H));
  float i = sdTri(vec2(q.x, tip - th - q.y), vec2(0.5 * W, H));
  return max(o, -i);
}
void main(){
  float pr = uView.z;
  float H = vM.x, W = vM.y, th = vM.z, alpha = vM.w;
  vec3 colS = toSRGB(vCol);
  // trail chevron: note colour @35%, slides 0 -> 0.3H ahead (expo-out, 500 ms loop), fading along the way
  float t = fract(uTime / 0.5);
  float e = 1.0 - pow(2.0, -7.0 * t);
  float dE = chev(vQ - vec2(0.0, 0.3 * e * H), H * 0.8, W * 0.8, th * 0.7);
  float ea = (1.0 - smoothstep(-0.5, 0.5, dE)) * 0.35 * (1.0 - e) * smoothstep(0.0, 0.06, t);
  vec3 pre = colS * ea; float A = ea;
  float d = chev(vQ, H, W, th);
  float inside = 1.0 - smoothstep(-0.5, 0.5, d);
  float oc = 1.0 - smoothstep(2.0 * pr - 0.5, 2.0 * pr + 0.5, d);     // fill + 2px coloured outline
  float ok = 1.0 - smoothstep(3.0 * pr - 0.5, 3.0 * pr + 0.5, d);     // + 1px dark keyline
  vec3 c = mix(colS, vec3(1.0), inside);
  float ring = oc;
  vec3 mPre = c * ring + vec3(0.02, 0.05, 0.1) * (ok - ring) * 0.8;
  float mA = ring + (ok - ring) * 0.8;
  pre = mPre + pre * (1.0 - mA); A = mA + A * (1.0 - mA);
  float a = alpha * hudFade(vFar);
  gl_FragColor = vec4(pre * a, A * a);
}`;

// Connectors, drawn BENEATH the note bodies:
//  mode 0  simultaneous pair: 3px (near) -> 2px (far) white @85% bar (gold when either note is
//          critical) with a 1px dark outline that separates it from the lane dividers, and a small
//          diamond cap where it meets each note. Sits on the notes' vertical centre.
//  mode 1  trace guide: 2px dashed line (6px dash / 4px gap) in trace cyan @60%
const LINK_VS = /* glsl */`
uniform float uY, uL;
uniform vec3 uView;       // drawing-buffer w, h, pixel ratio
attribute vec2 aCorner;   // x in 0..1 along, y in -1..1 across
attribute vec4 iA;        // x0, x1, z0, alpha
attribute vec4 iB;        // gold, mode, z1, 0
varying vec2 vPx;         // (along px from start, across px)
varying float vLen;
varying float vA;
varying float vGold;
varying float vMode;
varying float vFar;
varying float vBh;
void main(){
  mat4 pmv = projectionMatrix * modelViewMatrix;
  float z1 = iB.y > 0.5 ? iB.z : iA.z;
  vec4 c0 = pmv * vec4(iA.x, uY, iA.z, 1.0);
  vec4 c1 = pmv * vec4(iA.y, uY, z1, 1.0);
  vec2 hv = 0.5 * uView.xy;
  vec2 s0 = c0.xy / c0.w * hv, s1 = c1.xy / c1.w * hv;
  float pr = uView.z;
  vFar = clamp(-min(iA.z, z1) / uL, 0.0, 1.0);
  float f0 = clamp(-iA.z / uL, 0.0, 1.0);
  vBh = (iB.y > 0.5 ? 1.0 : mix(1.5, 1.0, smoothstep(0.0, 0.7, f0))) * pr;   // half thickness
  float len = length(s1 - s0);
  vec2 dir = (s1 - s0) / max(len, 1e-3);
  vec2 nrm = vec2(-dir.y, dir.x);
  float half_ = max(vBh + 1.5 * pr, 5.0 * pr);
  float ext = iB.y > 0.5 ? 0.0 : 4.5 * pr;      // room for the end diamonds
  float ax = aCorner.x * (len + 2.0 * ext) - ext;
  vec2 sp = s0 + dir * ax + nrm * (aCorner.y * half_);
  gl_Position = vec4(sp / hv, 0.0, 1.0);
  vPx = vec2(ax, aCorner.y * half_);
  vLen = len; vA = iA.w; vGold = iB.x; vMode = iB.y;
}`;

const LINK_FS = /* glsl */`
varying vec2 vPx;
varying float vLen;
varying float vA;
varying float vGold;
varying float vMode;
varying float vFar;
varying float vBh;
${COMMON}
void main(){
  float pr = uView.z;
  vec3 pre; float A;
  if (vMode > 0.5) {
    float P = 10.0 * pr;
    float m = mod(vPx.x, P);
    float dash = 1.0 - smoothstep(6.0 * pr - 0.5, 6.0 * pr + 0.5, m);
    float line = 1.0 - smoothstep(vBh - 0.5, vBh + 0.5, abs(vPx.y));
    float a = dash * line * 0.6;
    pre = vec3(0.243, 0.949, 1.0) * a; A = a;
  } else {
    // bar + diamond caps (4px half-diagonal) at both ends, then a 1px dark outline around the union
    float dBar = max(abs(vPx.y) - vBh, max(-vPx.x, vPx.x - vLen));
    float dc = min(abs(vPx.x) + abs(vPx.y), abs(vPx.x - vLen) + abs(vPx.y)) * 0.70710678 - 4.0 * pr * 0.70710678;
    float d = min(dBar, dc);
    float core = 1.0 - smoothstep(-0.5, 0.5, d);
    float outl = (1.0 - smoothstep(1.0 * pr - 0.5, 1.0 * pr + 0.5, d)) * (1.0 - core);
    vec3 tint = mix(vec3(1.0), vec3(1.0, 0.812, 0.29), vGold);
    float a = core * 0.85;
    pre = tint * a + vec3(0.02, 0.06, 0.12) * outl * 0.75;
    A = a + outl * 0.75;
  }
  float f = vA * hudFade(vFar);
  gl_FragColor = vec4(pre * f, A * f);
}`;

const RIBBON_VS = /* glsl */`
attribute vec2 aUv;   // u across (0..1 = band edges, beyond = outer glow pad), along (world units)
varying vec2 vUv;
varying float vZ;
void main(){
  vUv = aUv; vZ = position.z;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// Hold band — a translucent sheet of coloured light. Body: inner gradient from a darker centre
// (#2fbf93 / dark gold) to the pure hue at the edges, coverage 0.45 centre -> 0.6 edges so the lane
// dividers read through; colour hard-clamped to <= 1.1x the edge hue (never white-out). 2px bright
// edge rim @0.95 + a faint 4px outer halo. Held: +15% lift and a slow sheen (0.6 tiles/s).
const RIBBON_FS = /* glsl */`
uniform vec3 uCol, uEdge;
uniform float uTime, uHeld, uAlpha, uDim, uL, uLW, uPulse;
varying vec2 vUv;
varying float vZ;
${COMMON}
void main(){
  float pr = uView.z;
  float e = abs(vUv.x - 0.5) * 2.0;           // 0 center .. 1 edge (> 1 in the pad)
  float fw = fwidth(e) + 1e-6;
  float dpx = (1.0 - e) / fw;                 // pixels inside the band edge (negative outside)
  float inB = smoothstep(-0.5, 0.5, dpx);
  float cd = min(e, 1.0);
  float g = smoothstep(0.05, 1.0, cd);
  vec3 body = mix(uCol, uEdge, g * g);
  float A = mix(0.45, 0.6, g);
  // soft cross-band light streak (a shallow luminous ridge 35% off centre on both sides)
  body *= 1.0 + 0.08 * exp(-pow((cd - 0.55) / 0.18, 2.0));
  // held: +15% and a slow sheen band flowing toward the line
  float T = uLW * 6.0;
  float dg = fract(vUv.y / T + uTime * 0.6);
  float sheen = smoothstep(0.0, 0.25, dg) * (1.0 - smoothstep(0.25, 0.6, dg));
  body *= 1.0 + uHeld * (0.15 + 0.12 * sheen) + uPulse * 0.12;
  A += uHeld * (0.05 + 0.05 * sheen);
  body = min(body, uEdge * 1.1);              // never blow out to white
  // mildly emissive (colour term 1.15x coverage) so the band reads as light over the dark lane
  vec3 pre = toSRGB(body) * min(A * 1.35, 1.0) * inB;
  float Aa = A * inB;
  // 2px bright edge rim @0.95
  float edge = (1.0 - smoothstep(2.0 * pr - 0.5, 2.0 * pr + 0.5, dpx)) * inB;
  vec3 eS = toSRGB(min(mix(uEdge, vec3(1.0), 0.22), uEdge * 1.3));
  pre = mix(pre, eS * 0.95, edge); Aa = mix(Aa, 0.95, edge);
  // faint 4px outer halo
  float og = (1.0 - inB) * pow(1.0 - smoothstep(0.0, 4.0 * pr, -dpx), 2.0) * 0.14;
  pre += toSRGB(uEdge) * og; Aa += og * 0.5;
  // far approach fade (same 6% curve as the notes) + pass-through fade below the line
  float prog = 1.0 + vZ / uL;
  float fadeFar = smoothstep(0.003, 0.04, prog);
  float fadeNear = 1.0 - smoothstep(0.0, uLW * 4.0, vZ);
  float lum = dot(pre, vec3(0.3, 0.59, 0.11));
  pre = mix(pre, vec3(lum) * vec3(0.5, 0.55, 0.75) * 0.6, uDim);
  float f = fadeFar * fadeNear * uAlpha * (1.0 - uDim * 0.45) * hudFade(clamp(-vZ / uL, 0.0, 1.0));
  gl_FragColor = vec4(pre * f, min(Aa, 1.0) * f);
}`;

// Held-hold light: a short, soft ADDITIVE column rising from the held cap — 0.35 peak at the base,
// gone by 40% of its height (expo), 60% core width with 20% feathers. Drawn beneath the bodies, so
// incoming notes always sit on top of it.
const GLOW_VS = /* glsl */`
uniform float uY;
uniform vec3 uView;
attribute vec2 aCorner;   // x -1..1, y -1..1
attribute vec4 iA;        // x, hw (world), gold, beat pulse
varying vec2 vQ;          // (across / half width, up / height)
varying vec4 vM;          // W px, H px, gold, pulse
void main(){
  mat4 pmv = projectionMatrix * modelViewMatrix;
  vec4 c = pmv * vec4(iA.x, uY, 0.0, 1.0);
  vec4 cl = pmv * vec4(iA.x - iA.y, uY, 0.0, 1.0);
  vec4 cr = pmv * vec4(iA.x + iA.y, uY, 0.0, 1.0);
  vec2 hv = 0.5 * uView.xy;
  float sw = abs(cr.x / cr.w - cl.x / cl.w) * hv.x;     // head width in px
  float pr = uView.z;
  float vh = uView.y / max(pr, 1.0);
  float H = 220.0 * pr * clamp(vh / 900.0, 0.45, 1.2);
  float W = 0.5 * sw;
  vec2 q = vec2(aCorner.x * W, aCorner.y < 0.0 ? -0.04 * H : 0.42 * H);
  vQ = vec2(aCorner.x, q.y / H);
  vM = vec4(W, H, iA.z, iA.w);
  vec2 sp = c.xy / c.w * hv + q;
  gl_Position = vec4(sp / hv, 0.0, 1.0);
}`;

const GLOW_FS = /* glsl */`
uniform float uTime;
varying vec2 vQ;
varying vec4 vM;
${COMMON}
void main(){
  float u = vQ.x, v = vQ.y;
  float pulse = vM.w;
  vec3 col = mix(vec3(0.36, 1.0, 0.77), vec3(1.0, 0.81, 0.29), vM.z);   // display-space mint / gold
  float side = 1.0 - smoothstep(0.6, 0.8, abs(u));
  float up = (exp2(-10.0 * v / 0.4) - exp2(-10.0)) * smoothstep(-0.03, 0.005, v) * step(v, 0.4);
  // kept low: effects.js already draws the hold sustain column, this is only the contact warmth
  float a = side * up * (0.18 + 0.05 * pulse);
  gl_FragColor = vec4(col * a, 0.0);                    // pure additive
}`;

function premulMaterial(params) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false, toneMapped: false,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    side: THREE.DoubleSide,
    ...params,
  });
}

// ---------------------------------------------------------------------------------------------
// geometry builders
function quadGeometry(x0, x1, y0, y1) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('aCorner', new THREE.Float32BufferAttribute([x0, y0, x1, y0, x1, y1, x0, y1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

function instAttr(geo, name, count) {
  const arr = new Float32Array(count * 4);
  const a = new THREE.InstancedBufferAttribute(arr, 4);
  a.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute(name, a);
  return a;
}

// ---------------------------------------------------------------------------------------------
export class NoteRenderer {
  constructor(scene, stage, chart, settings = {}) {
    this.scene = scene;
    this.stage = stage;
    this.settings = settings;
    this.group = new THREE.Group();
    this.group.name = 'notes';
    scene.add(this.group);

    this.LW = LANE_WIDTH;
    this.L = LANE_LENGTH;
    // laneToX semantics: we need the x of a lane *edge* position f (0 = left field edge).
    // Contract says laneToX gives a sub-lane center; detect whether laneToX(0) is an edge or a center.
    const c0 = laneToX(0), c11 = laneToX(11), c12 = laneToX(12);
    this._xOff = Math.abs(c0 + c11) < Math.abs(c0 + c12) ? -0.5 * (laneToX(1) - c0) : 0;

    const pal = PAL_KEYS.map((k) => new THREE.Color(NOTE_COLORS[k].col));
    const deep = PAL_KEYS.map((k) => new THREE.Color(NOTE_COLORS[k].deep));
    this.uTime = { value: 0 };
    this.uView = { value: new THREE.Vector3(1600, 900, 1) };
    this._showcase = typeof location !== 'undefined' && /[?&]showcase=1(&|$)/.test(location.search);
    this.uHud = { value: new THREE.Vector4(0, 0, -1, 0) };   // combo rect (buffer px, gl y-up); disabled
    this._hudTick = 0; this._hudEl = null;
    this._vsz = new THREE.Vector2();
    this.overlay = new THREE.Scene();
    this.overlay.name = 'notes-overlay';
    const LW = this.LW;

    // bodies
    this.bodyGeo = quadGeometry(-1, 1, -1, 1);
    this.bA = instAttr(this.bodyGeo, 'iA', MAX_BODIES);
    this.bB = instAttr(this.bodyGeo, 'iB', MAX_BODIES);
    this.bC = instAttr(this.bodyGeo, 'iC', MAX_BODIES);
    this.bodyGeo.instanceCount = 0;
    this.bodyMat = premulMaterial({
      uniforms: { uCol: { value: pal }, uDeep: { value: deep }, uLW: { value: LW }, uL: { value: this.L },
        uY: { value: NOTE_Y }, uTime: this.uTime, uView: this.uView, uHud: this.uHud },
      vertexShader: BODY_VS, fragmentShader: BODY_FS,
    });
    this.bodyMesh = new THREE.Mesh(this.bodyGeo, this.bodyMat);
    this.bodyMesh.frustumCulled = false; this.bodyMesh.renderOrder = 20;

    // flick arrows
    this.arrowGeo = quadGeometry(-1, 1, -1, 1);
    this.aA = instAttr(this.arrowGeo, 'iA', MAX_ARROWS);
    this.aB = instAttr(this.arrowGeo, 'iB', MAX_ARROWS);
    this.arrowGeo.instanceCount = 0;
    this.arrowMat = premulMaterial({
      uniforms: { uCol: { value: pal }, uY: { value: NOTE_Y }, uL: { value: this.L }, uTime: this.uTime, uView: this.uView, uHud: this.uHud },
      vertexShader: ARROW_VS, fragmentShader: ARROW_FS,
    });
    this.arrowMesh = new THREE.Mesh(this.arrowGeo, this.arrowMat);
    this.arrowMesh.frustumCulled = false; this.arrowMesh.renderOrder = 30;

    // simultaneous connectors
    this.linkGeo = quadGeometry(0, 1, -1, 1);
    this.lA = instAttr(this.linkGeo, 'iA', MAX_LINKS);
    this.lB = instAttr(this.linkGeo, 'iB', MAX_LINKS);
    this.linkGeo.instanceCount = 0;
    this.linkMat = premulMaterial({
      uniforms: { uY: { value: NOTE_Y }, uL: { value: this.L }, uView: this.uView, uHud: this.uHud },
      vertexShader: LINK_VS, fragmentShader: LINK_FS,
    });
    this.linkMesh = new THREE.Mesh(this.linkGeo, this.linkMat);
    this.linkMesh.frustumCulled = false; this.linkMesh.renderOrder = 18;

    // held-hold light columns (beneath the bodies so the head stays crisp)
    this.glowGeo = quadGeometry(-1, 1, -1, 1);
    this.gA = instAttr(this.glowGeo, 'iA', MAX_GLOWS);
    this.glowGeo.instanceCount = 0;
    this.glowMat = premulMaterial({
      uniforms: { uY: { value: NOTE_Y }, uTime: this.uTime, uView: this.uView, uHud: this.uHud },
      vertexShader: GLOW_VS, fragmentShader: GLOW_FS,
    });
    this.glowMesh = new THREE.Mesh(this.glowGeo, this.glowMat);
    this.glowMesh.frustumCulled = false; this.glowMesh.renderOrder = 19;

    this.group.add(this.linkMesh, this.glowMesh, this.bodyMesh, this.arrowMesh);

    // ribbons (pooled)
    this.ribbonPool = [];
    this.ribbonIdx = new Uint16Array(MAX_SEG * 6);
    for (let i = 0; i < MAX_SEG; i++) {
      const a = i * 2;
      this.ribbonIdx.set([a, a + 1, a + 3, a, a + 3, a + 2], i * 6);
    }
    // [band body, saturated edge line] — the edge is the pure palette hue (#5dffc4 / #ffcf4a)
    this._ribPal = {
      hold: [new THREE.Color('#2fbf93'), new THREE.Color('#5dffc4')],
      crit: [new THREE.Color('#c98d1a'), new THREE.Color('#ffcf4a')],
    };

    this._lastTime = -1e9;
    this.setChart(chart);
  }

  // ------------------------------------------------------------------------------------------
  setChart(chart) {
    this.chart = chart;
    this._scBase = null;
    this._index(this._showcase ? [] : (chart && chart.notes) || []);
  }

  // debug: &showcase=1 replaces the chart (render-side only) with one of every note type,
  // including critical tap / flick / trace / hold and a held band, re-spawned every 3 s.
  _buildShowcase(t0) {
    const w = this.L / (this.settings.noteSpeed || 12);
    const T = (f) => t0 + f * w;
    const N = [];
    let id = 0;
    const add = (o) => { o.id = 'sc' + (id++); o.critical = !!o.critical; N.push(o); return o; };
    const hold = (f0, f1, pts, crit, tailFlick, dir) => add({ type: 'hold', time: T(f0), lane: pts[0][0], width: pts[0][1], critical: crit, tailFlick, dir,
      hold: pts.map((p, k) => ({ time: T(f0 + (f1 - f0) * k / (pts.length - 1)), lane: p[0], width: p[1], ease: 'inout' })) });
    hold(-0.05, 0.3, [[4, 4], [5, 3], [6, 3]], false);           // held band (state set below)
    add({ type: 'tap', time: T(0.14), lane: 0, width: 3 });
    add({ type: 'flick', time: T(0.14), lane: 8, width: 3, dir: 'up' });
    add({ type: 'tap', time: T(0.3), lane: 0, width: 3, critical: true });
    add({ type: 'flick', time: T(0.3), lane: 9, width: 3, dir: 'right', critical: true });
    add({ type: 'trace', time: T(0.44), lane: 0, width: 2 });
    add({ type: 'trace', time: T(0.5), lane: 1, width: 2 });
    add({ type: 'trace', time: T(0.44), lane: 9, width: 2, critical: true });
    add({ type: 'flick', time: T(0.58), lane: 3, width: 3, dir: 'left' });
    hold(0.4, 0.82, [[0, 3], [0, 3], [2, 3], [3, 3]], false);
    hold(0.62, 0.9, [[8, 3], [7, 3], [7, 3]], true, true, 'up');
    add({ type: 'tap', time: T(0.95), lane: 5, width: 3 });
    N.sort((a, b) => a.time - b.time);
    this._index(N);
    this.state[N.findIndex((n) => n.time < t0)] = ST_HOLDING;
    this._scBase = t0;
  }

  _index(notes) {
    this.notes = notes;
    const n = notes.length;
    this.state = new Uint8Array(n);
    this.missT = new Float32Array(n);
    this.relT = new Float32Array(n);   // hold: time the ribbon stopped being consumed
    this.endT = new Float32Array(n);
    this.active = new Int32Array(n + 1);
    this.activeCount = 0;
    this.cursor = 0;
    this.index = new Map();
    this.idIndex = new Map();
    for (let i = 0; i < n; i++) {
      const nt = notes[i];
      this.index.set(nt, i);
      if (nt.id !== undefined) this.idIndex.set(nt.id, i);
      const hp = nt.type === 'hold' && nt.hold && nt.hold.length >= 2 ? nt.hold : null;
      this.endT[i] = hp ? hp[hp.length - 1].time : nt.time;
    }
    // simultaneous connector pairs (tap / flick / hold heads sharing a timestamp)
    const pairs = [];
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && Math.abs(notes[j + 1].time - notes[i].time) < 0.002) j++;
      if (j > i) {
        const grp = [];
        for (let k = i; k <= j; k++) if (notes[k].type !== 'trace') grp.push(k);
        grp.sort((a, b) => notes[a].lane - notes[b].lane);
        for (let k = 0; k + 1 < grp.length; k++) {
          const A = notes[grp[k]], B = notes[grp[k + 1]];
          if (B.lane - (A.lane + A.width) >= 0.5) pairs.push({ a: grp[k], b: grp[k + 1], time: A.time, gold: A.critical || B.critical ? 1 : 0 });
        }
      }
      i = j + 1;
    }
    this.pairs = pairs;
    // trace guides: consecutive trace notes (<= 0.5 s apart) joined by a dotted line
    // (each trace links back to the nearest-lane unlinked trace of an earlier timestamp)
    const tp = [], recent = [], used = new Set();
    const ctr = (nt) => nt.lane + nt.width * 0.5;
    for (let k = 0; k < n; k++) {
      const nk = notes[k];
      if (nk.type !== 'trace') continue;
      while (recent.length && nk.time - notes[recent[0]].time > 0.5) recent.shift();
      let best = -1, bd = 7;
      for (const j of recent) {
        if (used.has(j) || nk.time - notes[j].time <= 0.01) continue;
        const d = Math.abs(ctr(notes[j]) - ctr(nk));
        if (d <= bd) { bd = d; best = j; }
      }
      if (best >= 0) { used.add(best); tp.push({ a: best, b: k, time: notes[best].time }); }
      recent.push(k);
    }
    tp.sort((x, y) => x.time - y.time);
    this.tpairs = tp;
    this.tpairCursor = 0;
    this.pairCursor = 0;
    for (const r of this.ribbonPool) r.mesh.visible = false;
  }

  reset() { this.setChart(this.chart); this._lastTime = -1e9; }

  _idx(note) {
    let i = this.index.get(note);
    if (i === undefined && note && note.id !== undefined) i = this.idIndex.get(note.id);
    return i;
  }

  // grade: 'perfect'|'great'|'good'|'bad'|'miss'. Non-hold: hide on hit, slide+fade on miss.
  // hold: first judgement = head (hit -> holding), second = tail (hide). A miss while holding = release.
  onJudge(note, grade, part) {
    const i = this._idx(note); if (i === undefined) return;
    const t = this._lastTime;
    const miss = grade === 'miss';
    const nt = this.notes[i];
    if (nt.type === 'hold' && this.endT[i] > nt.time) {
      const st = this.state[i];
      const isTail = part === 'tail' || part === 'end' || (st !== ST_PENDING && part !== 'head');
      if (!isTail) {
        if (miss) { this.state[i] = ST_MISS; this.missT[i] = t; this.relT[i] = nt.time; }
        else { this.state[i] = ST_HOLDING; }
      } else if (miss) {
        if (st === ST_HOLDING) { this.state[i] = ST_MISS; this.missT[i] = t; this.relT[i] = Math.max(nt.time, t); }
        else this.state[i] = ST_DONE;
      } else this.state[i] = ST_DONE;
      return;
    }
    if (miss) { this.state[i] = ST_MISS; this.missT[i] = t; }
    else this.state[i] = ST_HIT;
  }
  // optional finer hold control (wire judge 'holdStart' / 'holdEnd' here if desired)
  onHoldStart(note) { const i = this._idx(note); if (i !== undefined && this.state[i] !== ST_DONE) this.state[i] = ST_HOLDING; }
  onHoldEnd(note, completed = true) {
    const i = this._idx(note); if (i === undefined) return;
    if (completed) this.state[i] = ST_DONE;
    else { this.state[i] = ST_MISS; this.missT[i] = this._lastTime; this.relT[i] = Math.max(this.notes[i].time, this._lastTime); }
  }

  get visibleCount() { return this.bodyGeo.instanceCount; }

  // ------------------------------------------------------------------------------------------
  _edgeX(f) { return laneToX(f) + this._xOff; }

  // eased lane/width of a hold path at time t -> this._pl, this._pw
  _evalPath(pts, t) {
    const n = pts.length;
    if (t <= pts[0].time) { this._pl = pts[0].lane; this._pw = pts[0].width; return; }
    if (t >= pts[n - 1].time) { this._pl = pts[n - 1].lane; this._pw = pts[n - 1].width; return; }
    let k = 0;
    while (k < n - 2 && pts[k + 1].time <= t) k++;
    const a = pts[k], b = pts[k + 1];
    const span = b.time - a.time;
    const u = span > 1e-6 ? easeSeg(a.ease, (t - a.time) / span) : 1;
    this._pl = a.lane + (b.lane - a.lane) * u;
    this._pw = a.width + (b.width - a.width) * u;
  }

  _approach(z) {
    // ALPHA-ONLY arrival: 1% clear zone under the lane end cap, then 0 -> 1 over the next 5%
    // (easeOutCubic) so the spawn reads as a quick, deliberate fade-in, not a dim block.
    const u = Math.min(1, Math.max(0, (1 + z / this.L - 0.003) / 0.037));
    return u * u * (3 - 2 * u);
  }
  _approachScale(z) {
    // "arrive" scale: 0.92 -> 1.0 over the first 8% of the lane (easeOutCubic)
    const u = Math.min(1, Math.max(0, (0.99 + z / this.L) / 0.08));
    return 0.92 + 0.08 * (1 - (1 - u) * (1 - u) * (1 - u));
  }

  _pushBody(x, z, hw, hd, ci, shape, crit, seed, alpha, kind, dim, hl) {
    const k = this._nb; if (k >= MAX_BODIES) return;
    const A = this.bA.array, B = this.bB.array, C = this.bC.array, o = k * 4;
    A[o] = x; A[o + 1] = z; A[o + 2] = hw; A[o + 3] = hd;
    B[o] = ci; B[o + 1] = shape; B[o + 2] = crit; B[o + 3] = seed;
    C[o] = alpha; C[o + 1] = kind; C[o + 2] = dim; C[o + 3] = hl;
    this._nb = k + 1;
  }

  _pushArrow(x, z, hd, dir, ci, alpha, minMul, hw) {
    const k = this._na; if (k >= MAX_ARROWS) return;
    const A = this.aA.array, B = this.aB.array, o = k * 4;
    A[o] = x; A[o + 1] = z; A[o + 2] = hd; A[o + 3] = dir;
    B[o] = ci; B[o + 1] = alpha; B[o + 2] = minMul; B[o + 3] = hw;
    this._na = k + 1;
  }

  // a standard note body (+ arrow) at lane/width/z. kind: K_* silhouette (pill shape only)
  _drawNote(lane, width, z, ci, shape, crit, seed, alpha, kind, dim, hl, flickDir) {
    const LW = this.LW, size = this.settings.noteSize || 1;
    const x0 = this._edgeX(lane), x1 = this._edgeX(lane + width);
    const x = (x0 + x1) * 0.5;
    let hw = Math.max(LW * 0.2, Math.abs(x1 - x0) * 0.5 - LW * 0.04);
    // hold heads 10% wider than their band (the band springs out of the head), tails 5%
    if (shape === SH_PILL) hw *= kind === K_HEAD ? 1.1 : kind === K_TAIL ? 1.05 : 1;
    hw *= this._approachScale(z);
    let hd;
    if (shape === SH_PILL) hd = (kind === K_HEAD ? 0.6 : kind === K_TAIL ? 0.36 : kind >= K_FLICK_UP ? 0.6 : 0.55) * LW * (crit ? 1.15 : 1);
    else hd = (shape === SH_DIAMOND ? 0.48 : 0.12) * LW;
    if (hl > 0.5) { const k = 1 + 0.04 * Math.max(0, hl - 1); hw *= k; hd *= 0.72 * k; }   // held cap: centred on the line, beat pulse 1.0 -> 1.04
    hd *= size;
    this._pushBody(x, z, hw, hd, ci, shape, crit, seed, alpha, kind, dim, hl);
    if (flickDir) {
      // one bold chevron anchored on the body's projected centre (screen-space, see ARROW_VS)
      if (alpha <= 0.001) return;
      const dir = flickDir === 'left' ? 1 : flickDir === 'right' ? 2 : 0;
      this._pushArrow(x, z, hd, dir, ci === C_CRIT ? C_CRIT : C_FLICK, alpha * (1 - dim * 0.7), crit ? 1.265 : 1.1, hw);
    }
  }

  _getRibbon(k) {
    while (this.ribbonPool.length <= k) {
      const g = new THREE.BufferGeometry();
      const pos = new THREE.BufferAttribute(new Float32Array((MAX_SEG + 1) * 2 * 3), 3);
      const uv = new THREE.BufferAttribute(new Float32Array((MAX_SEG + 1) * 2 * 2), 2);
      pos.setUsage(THREE.DynamicDrawUsage); uv.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('position', pos); g.setAttribute('aUv', uv);
      g.setIndex(new THREE.BufferAttribute(this.ribbonIdx, 1));
      g.setDrawRange(0, 0);
      const m = premulMaterial({
        uniforms: { uCol: { value: new THREE.Color() }, uEdge: { value: new THREE.Color() },
          uTime: this.uTime, uView: this.uView, uHud: this.uHud,
          uHeld: { value: 0 }, uPulse: { value: 0 }, uAlpha: { value: 1 }, uDim: { value: 0 }, uL: { value: this.L }, uLW: { value: this.LW } },
        vertexShader: RIBBON_VS, fragmentShader: RIBBON_FS,
      });
      const mesh = new THREE.Mesh(g, m);
      mesh.frustumCulled = false; mesh.visible = false;
      this.group.add(mesh);
      this.ribbonPool.push({ mesh, pos, uv, geo: g, mat: m });
    }
    return this.ribbonPool[k];
  }

  _buildRibbon(r, pts, t0, t1, songTime, speed) {
    const LW = this.LW;
    const len = (t1 - t0) * speed;
    let segs = Math.ceil(len / (LW * 0.35));
    segs = Math.max(2, Math.min(MAX_SEG, segs));
    const P = r.pos.array, U = r.uv.array;
    const inset = LW * 0.04, pad = LW * 0.3;   // pad: room for the outer edge glow
    for (let s = 0; s <= segs; s++) {
      const t = t0 + (t1 - t0) * (s / segs);
      this._evalPath(pts, t);
      const xl = this._edgeX(this._pl) + inset, xr = this._edgeX(this._pl + this._pw) - inset;
      const z = -(t - songTime) * speed;
      const o = s * 6, q = s * 4, al = t * speed;
      const bw = Math.max(xr - xl, 1e-4), pu = pad / bw;
      P[o] = xl - pad; P[o + 1] = RIBBON_Y; P[o + 2] = z;
      P[o + 3] = xr + pad; P[o + 4] = RIBBON_Y; P[o + 5] = z;
      U[q] = -pu; U[q + 1] = al; U[q + 2] = 1 + pu; U[q + 3] = al;
    }
    r.pos.needsUpdate = true; r.uv.needsUpdate = true;
    r.pos.clearUpdateRanges(); r.pos.addUpdateRange(0, (segs + 1) * 6);
    r.uv.clearUpdateRanges(); r.uv.addUpdateRange(0, (segs + 1) * 4);
    r.geo.setDrawRange(0, segs * 6);
  }

  // ------------------------------------------------------------------------------------------
  update(songTime) {
    if (this._showcase && (this._scBase === null || songTime > this._scBase + 3 || songTime < this._scBase - 0.1)) {
      this._buildShowcase(songTime); this._lastTime = songTime;
    }
    const notes = this.notes, n = notes.length;
    const speed = this.settings.noteSpeed || 12;
    const size = this.settings.noteSize || 1;
    const LW = this.LW, L = this.L;
    this.uTime.value = songTime;

    // seek backwards: rewind everything after songTime
    if (songTime < this._lastTime - 0.05) {
      this.activeCount = 0; this.cursor = 0; this.pairCursor = 0; this.tpairCursor = 0;
      for (let i = 0; i < n; i++) if (notes[i].time > songTime - 0.01) { this.state[i] = ST_PENDING; }
    }
    this._lastTime = songTime;

    const window = L / speed;
    // admit notes entering the lane
    while (this.cursor < n && notes[this.cursor].time - songTime <= window) {
      const i = this.cursor++;
      const st = this.state[i];
      if (st === ST_HIT || st === ST_DONE) continue;
      if (this.endT[i] < songTime - 1.0) continue;
      this.active[this.activeCount++] = i;
    }

    // compact active list (keeps time order)
    let w = 0;
    for (let r = 0; r < this.activeCount; r++) {
      const i = this.active[r];
      const st = this.state[i];
      let keep = true;
      if (st === ST_HIT || st === ST_DONE) keep = false;
      else if (st === ST_MISS && songTime - this.missT[i] > HIT_FADE && songTime > this.endT[i] + 0.1) keep = false;
      else if (songTime > this.endT[i] + LATE_WINDOW + HIT_FADE) keep = false;
      if (keep) this.active[w++] = i;
    }
    this.activeCount = w;

    this._nb = 0; this._na = 0; this._ng = 0;
    // song beat phase -> held-head pulse (rise 1.0 -> 1.06 in 120 ms ease-out, then settle)
    const bpm = (this.stage && this.stage.bpm) || 120, bl = 60 / bpm;
    const tb = ((songTime - ((this.stage && this.stage.offset) || 0)) % bl + bl) % bl;
    const bu = Math.min(1, tb / 0.12);
    const beatK = tb < 0.12 ? 1 - (1 - bu) * (1 - bu) * (1 - bu) : Math.max(0, 1 - (tb - 0.12) / Math.max(0.1, bl * 0.7));
    let nr = 0;

    // far -> near so premultiplied blending composes correctly
    for (let r = this.activeCount - 1; r >= 0; r--) {
      const i = this.active[r];
      const nt = notes[i];
      const st = this.state[i];
      const crit = nt.critical ? 1 : 0;
      const seed = ((i * 0.6180339) % 1);
      let ci = crit ? C_CRIT : nt.type === 'flick' ? C_FLICK : nt.type === 'hold' ? C_HOLD : nt.type === 'trace' ? C_TRACE : C_TAP;

      // miss / late dimming
      let dim = 0, fade = 1;
      const lateT = st === ST_MISS ? this.missT[i] : (st === ST_PENDING && songTime > nt.time + LATE_WINDOW ? nt.time + LATE_WINDOW : -1);
      if (lateT >= 0 && !(nt.type === 'hold' && st === ST_HOLDING)) {
        const e = songTime - lateT;
        dim = Math.min(1, e / 0.12);
        fade = 1 - Math.min(1, e / HIT_FADE); fade = fade * fade * (3 - 2 * fade);
      }

      const hp = nt.type === 'hold' && nt.hold && nt.hold.length >= 2 ? nt.hold : null;
      if (hp) {
        const tailT = hp[hp.length - 1].time;
        const held = st === ST_HOLDING;
        // ribbon span
        let t0 = hp[0].time;
        if (held) t0 = Math.max(t0, songTime);
        else if (st === ST_MISS) t0 = Math.max(t0, this.relT[i]);
        t0 = Math.max(t0, songTime - (LW * 4) / speed);
        const t1 = Math.min(tailT, songTime + window);
        const rib = this._getRibbon(nr);
        if (t1 > t0 + 1e-4) {
          this._buildRibbon(rib, hp, t0, t1, songTime, speed);
          const pal = crit ? this._ribPal.crit : this._ribPal.hold;
          const u = rib.mat.uniforms;
          u.uCol.value.copy(pal[0]); u.uEdge.value.copy(pal[1]);
          u.uHeld.value = held ? 1 : 0;
          // 0.2 s pulse on each relay tick (and the head) passing the line while held
          let pulse = 0;
          if (held) {
            let tk = hp[0].time;
            for (let k = 1; k < hp.length - 1; k++) { if (hp[k].time <= songTime) tk = hp[k].time; else break; }
            pulse = Math.max(0, 1 - (songTime - tk) / 0.2); pulse *= pulse;
          }
          u.uPulse.value = pulse;
          const ribDim = st === ST_MISS ? Math.min(1, (songTime - this.missT[i]) / 0.15) : 0;
          u.uDim.value = ribDim;
          u.uAlpha.value = st === ST_MISS ? Math.max(0.35, 1 - (songTime - this.missT[i]) * 0.8) * (songTime > tailT ? fade : 1) : 1;
          rib.mesh.visible = true;
          rib.mesh.renderOrder = 5 + (nr % 8);
          nr++;
        }
        const ciH = crit ? C_CRIT : C_HOLD;
        // tail
        if (songTime < tailT + LATE_WINDOW + HIT_FADE && !(held && songTime >= tailT)) {
          const zt = -(tailT - songTime) * speed;
          if (zt > -L) {
            const last = hp[hp.length - 1];
            const tailFlick = !!nt.tailFlick;
            const tci = tailFlick ? (crit ? C_CRIT : C_FLICK) : ciH;
            let td = 0, tf = 1;
            if (!held && songTime > tailT + 0.05) { const e = songTime - tailT - 0.05; td = Math.min(1, e / 0.12); tf = 1 - Math.min(1, e / HIT_FADE); }
            if (st === ST_MISS) td = Math.max(td, dim * 0.8);
            this._drawNote(last.lane, last.width, zt, tci, SH_PILL, crit, seed + 0.37, tf,
              tailFlick ? flickKind(nt.dir) : K_TAIL, td, 0, tailFlick ? (nt.dir || 'up') : null);
          }
        }
        // relay ticks for intermediate path points
        for (let k = 1; k < hp.length - 1; k++) {
          const p = hp[k];
          if (p.time < songTime || p.tick === false) continue;
          const zk = -(p.time - songTime) * speed;
          if (zk < -L) break;
          this._drawNote(p.lane, p.width, zk, ciH, SH_TICK, crit, seed + k * 0.13, 1, K_TAP, st === ST_MISS ? dim : 0, 0, null);
        }
        // head: sticks to the judgment line while held
        if (held) {
          const tt = Math.min(songTime, tailT);
          this._evalPath(hp, tt);
          this._drawNote(this._pl, this._pw, 0, ciH, SH_PILL, crit, seed, 1, K_HEAD, 0, 1 + beatK, null);
          if (this._ng < MAX_GLOWS) {
            const x0 = this._edgeX(this._pl), x1 = this._edgeX(this._pl + this._pw), G = this.gA.array, o = this._ng * 4;
            G[o] = (x0 + x1) * 0.5; G[o + 1] = Math.abs(x1 - x0) * 0.5; G[o + 2] = crit; G[o + 3] = beatK;
            this._ng++;
          }
        } else if (st === ST_PENDING || st === ST_MISS) {
          const zh = -(hp[0].time - songTime) * speed;
          if (zh > -L) {
            this._drawNote(hp[0].lane, hp[0].width, zh, ciH, SH_PILL, crit, seed, fade, K_HEAD, dim, 0, null);
          }
        }
        continue;
      }

      if (st !== ST_PENDING && st !== ST_MISS) continue;
      const z = -(nt.time - songTime) * speed;
      if (z < -L) continue;
      const shape = nt.type === 'trace' ? SH_DIAMOND : SH_PILL;
      const isFlick = nt.type === 'flick';
      this._drawNote(nt.lane, nt.width, z, ci, shape, crit, seed, fade, isFlick ? flickKind(nt.dir) : K_TAP, dim, 0,
        isFlick ? (nt.dir || 'up') : null);
    }

    for (let k = nr; k < this.ribbonPool.length; k++) this.ribbonPool[k].mesh.visible = false;

    // simultaneous connectors
    const pairs = this.pairs;
    while (this.pairCursor < pairs.length && pairs[this.pairCursor].time < songTime - 1) this.pairCursor++;
    let nl = 0;
    const LA = this.lA.array, LB = this.lB.array;
    for (let k = this.pairCursor; k < pairs.length && nl < MAX_LINKS; k++) {
      const p = pairs[k];
      if (p.time - songTime > window) break;
      if (this.state[p.a] !== ST_PENDING || this.state[p.b] !== ST_PENDING) continue;
      if (songTime > p.time + LATE_WINDOW) continue;
      const A = notes[p.a], B = notes[p.b];
      const z = -(p.time - songTime) * speed;
      const ap = this._approach(z);
      // inset to the note edges (knobs sit on the edges, under the bodies)
      const x0 = this._edgeX(A.lane + A.width) - LW * 0.04;
      const x1 = this._edgeX(B.lane) + LW * 0.04;
      const o = nl * 4;
      LA[o] = x0; LA[o + 1] = x1; LA[o + 2] = z; LA[o + 3] = ap;
      LB[o] = p.gold; LB[o + 1] = 0; LB[o + 2] = 0; LB[o + 3] = 0;
      nl++;
    }
    // dotted trace guides (centre to centre; the start clamps to the judgment line once passed)
    const tps = this.tpairs;
    while (this.tpairCursor < tps.length && tps[this.tpairCursor].time < songTime - 1) this.tpairCursor++;
    for (let k = this.tpairCursor; k < tps.length && nl < MAX_LINKS; k++) {
      const p = tps[k];
      if (p.time - songTime > window) break;
      const A = notes[p.a], B = notes[p.b];
      if (A.time <= songTime || this.state[p.a] === ST_HIT || this.state[p.b] === ST_HIT || this.state[p.b] === ST_MISS) continue;
      const za = -(A.time - songTime) * speed, xa = this._edgeX(A.lane + A.width * 0.5);
      const zb = -(B.time - songTime) * speed, xb = this._edgeX(B.lane + B.width * 0.5);
      if (zb < -L) continue;
      const o = nl * 4;
      LA[o] = xa; LA[o + 1] = xb; LA[o + 2] = za; LA[o + 3] = this._approach(zb);
      LB[o] = 0; LB[o + 1] = 1; LB[o + 2] = zb; LB[o + 3] = 0;
      nl++;
    }

    this._flush(this.bodyGeo, this._nb, this.bA, this.bB, this.bC);
    this._flush(this.arrowGeo, this._na, this.aA, this.aB);
    this._flush(this.linkGeo, nl, this.lA, this.lB);
    this._flush(this.glowGeo, this._ng, this.gA);
  }

  _flush(geo, count, a, b, c) {
    geo.instanceCount = count;
    this._flushAttr(a, count); if (b) this._flushAttr(b, count); if (c) this._flushAttr(c, count);
  }
  _flushAttr(a, count) {
    a.clearUpdateRanges();
    if (count > 0) { a.addUpdateRange(0, count * 4); a.needsUpdate = true; }
  }

  setVisible(v) { this.group.visible = v; }

  // Overlay pass: call right after post-processing has written the frame. Notes are drawn
  // straight to the canvas (no bloom, no grade, no tone mapping; shaders output sRGB).
  render(renderer, camera) {
    if (this.group.parent !== this.overlay) { if (this.group.parent) this.group.parent.remove(this.group); this.overlay.add(this.group); }
    renderer.getDrawingBufferSize(this._vsz);
    this.uView.value.set(this._vsz.x, this._vsz.y, renderer.getPixelRatio());
    if (++this._hudTick >= 12) { this._hudTick = 0; this._pollHud(renderer.domElement); }
    const ac = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.render(this.overlay, camera);
    renderer.autoClear = ac;
  }

  // combo label rect -> uHud (drawing-buffer px, gl y-up). Polled ~5x/s; far notes fade near it.
  _pollHud(canvas) {
    const h = this.uHud.value;
    h.z = -1; h.x = 0;
    if (typeof document === 'undefined' || !canvas) return;
    if (!this._hudEl || !this._hudEl.isConnected) this._hudEl = document.querySelector('#ui .hud-combo');
    const el = this._hudEl;
    if (!el || !el.classList.contains('on')) return;
    const r = el.getBoundingClientRect(), c = canvas.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || c.width <= 0) return;
    const sx = this._vsz.x / c.width, sy = this._vsz.y / c.height;
    h.x = (r.left - c.left) * sx; h.z = (r.right - c.left) * sx;
    h.y = this._vsz.y - (r.bottom - c.top) * sy; h.w = this._vsz.y - (r.top - c.top) * sy;
  }

  dispose() {
    if (this.group.parent) this.group.parent.remove(this.group);
    this.bodyGeo.dispose(); this.bodyMat.dispose();
    this.arrowGeo.dispose(); this.arrowMat.dispose();
    this.linkGeo.dispose(); this.linkMat.dispose();
    this.glowGeo.dispose(); this.glowMat.dispose();
    for (const r of this.ribbonPool) { r.geo.dispose(); r.mat.dispose(); }
    this.ribbonPool.length = 0;
  }
}
