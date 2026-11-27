// PRISMLINE — stage: lane field, judgment line, rails, dark-stage backdrop, hit light columns, camera.
// Owner: stage. See CONTRACT.md — Art direction v2 "quiet stage, loud notes":
//   calm low-luminance indigo backdrop (blurred silhouettes, faint prism shafts, soft bokeh),
//   dark translucent lane glass with 1px crisp dividers, restrained 2px rails,
//   thin sharp judgment line, tall tinted vertical light columns on hit.
import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------
// Playfield constants (world units). Sub-lane edge coordinate laneFloat runs 0..12 across the field.
export const LANE_COUNT = 12;
export const LANE_WIDTH = 0.5;
export const FIELD_WIDTH = LANE_COUNT * LANE_WIDTH; // 6
export const FIELD_HALF = FIELD_WIDTH / 2;
export const LANE_LENGTH = 32;
export const JUDGE_Z = 0;
const NEAR_EXT = 7; // apron: field continues past the judgment line toward the player, darkening // field continues a little past the judgment line toward the player

/** World x of a sub-lane edge-coordinate (0 = left field edge, 12 = right edge, 6 = center).
 *  Note centre: laneToX(note.lane + note.width / 2). */
export function laneToX(laneFloat) { return (laneFloat - LANE_COUNT / 2) * LANE_WIDTH; }
/** Centre x of a note spanning [lane, lane+width). */
export function laneCenterX(lane, width = 1) { return laneToX(lane + width / 2); }
/** Inverse of laneToX. */
export function xToLane(x) { return x / LANE_WIDTH + LANE_COUNT / 2; }

// ---------------------------------------------------------------------------------------------
// Shared GLSL
const GLSL_COMMON = /* glsl */`
float hash11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1,0)), u.x), mix(hash21(i + vec2(0,1)), hash21(i + vec2(1,1)), u.x), u.y); }
float fbm3(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 3; i++){ s += a * vnoise(p); p = p * 2.07 + vec2(5.3, 11.9); a *= .5; } return s; }
`;
const OUT = /* glsl */`
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

const C = (hex) => new THREE.Color(hex); // sRGB hex -> linear working colour
const PAL = {
  bg0: C(0x07061a), bg1: C(0x141033), cyan: C(0x3ef2ff), magenta: C(0xff4fd8), gold: C(0xffd36e),
  violet: C(0x7a4dff), hold: C(0x5dffc4), flick: C(0xff5a7a), critical: C(0xffcf4a),
};
// hit-column tints by note kind (sRGB hex, contract palette)
const KIND_TINT = { tap: 0x3ef2ff, hold: 0x5dffc4, flick: 0xff5a7a, critical: 0xffcf4a, trace: 0xb6fff2 };
// lane-flash grade tints (perfect keeps the note colour)
const GRADE_TINT = { great: 0x8fd8ff, good: 0x9a7bff, bad: 0x6a6a8a };

const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));
const easeInExpo = (t) => (t <= 0 ? 0 : Math.pow(2, 10 * (Math.min(t, 1) - 1)));

// ---------------------------------------------------------------------------------------------
// Backdrop (screen-space) — "dark stage, prism light". One shared function skyColor(uv) so the far-end
// haze strip can paint *exactly* the backdrop colour over the end of the track: lanes, rails and spawning
// notes dissolve into the sky instead of ending on a ledge.
//   - deep indigo vertical ground + soft stage glow behind the vanishing point
//   - ONE smooth horizon gaussian (sigma ~40px), prism-tinted, +25% on kicks (250ms expo)
//   - two fans of prism light shafts (3 each) from the upper corners, spectral fringe, only off-field and
//     above the horizon; sway speed follows section energy
//   - two bokeh clusters (upper-left / upper-right): real out-of-focus discs with a soft 1.15x rim
//   - vignette whose radius breathes +-3% over the bar; relative dither against banding
const SKY_FN = /* glsl */`
uniform float uTime, uAspect, uHorizon, uEnergy, uKick, uShaftKick, uLow, uHigh, uPx, uJudgeY, uDown, uBarPh, uSway, uBreath, uEnv, uShaftT;
uniform vec2 uVP, uFieldJ, uFieldF;
uniform vec3 uBg0, uBg1, uGlowA, uInk, uHaze;
uniform vec3 uShaft[3];
uniform vec3 uBokeh[3];
${GLSL_COMMON}
float fieldMask(vec2 uv, float grow){
  float ft = clamp((uv.y - uFieldJ.x) / max(uFieldF.x - uFieldJ.x, 1e-4), 0., 1.);
  float fhw = mix(uFieldJ.y, uFieldF.y, ft) + grow;
  return (1. - smoothstep(fhw - .004, fhw + .05, abs(uv.x - .5))) * smoothstep(uFieldF.x + .02, uFieldF.x - .03, uv.y);
}
vec3 prismTint(float s){ // -1 cyan .. 0 violet .. +1 magenta
  return s < 0. ? mix(uShaft[1], uShaft[0], smoothstep(0., -1., s)) : mix(uShaft[1], uShaft[2], smoothstep(0., 1., s));
}
vec3 skyColor(vec2 uv){
  vec2 p = vec2((uv.x - .5) * uAspect, uv.y);
  vec2 vp = vec2((uVP.x - .5) * uAspect, uVP.y);
  float above = uv.y - uVP.y;
  float pulse = .7 + .6 * uEnv;                       // beat envelope (30ms attack / 250ms release), +-30%
  // ground: deep indigo, slightly lifted around the vanishing point, near-black at the top and the floor
  vec3 col = mix(uBg1 * .5, uBg0 * .62, smoothstep(0., .34, above));
  col = mix(col, uBg0 * .8, smoothstep(0., .34, -above));
  // horizon fog band: soft 300px gaussian across the whole width, peak luma ~.10, music-driven
  float hy = above / (75. * uPx);
  float hx = (uv.x - .5) * uAspect;
  float band = exp(-.5 * hy * hy) * (.35 + .65 * exp(-hx * hx * 1.6));
  vec3 bandCol = mix(uHaze, prismTint(clamp(hx * 1.4, -1., 1.)) * .05, .25);
  col += bandCol * band * pulse * (1.15 + .45 * uEnergy);
  // faint floor glow off-field below the horizon so the side wedges are a lit stage floor, not a void
  float fl = smoothstep(0., .45, -above) * (1. - smoothstep(.45, .95, -above));
  col += uBg1 * .55 * fl * (1. - fieldMask(uv, .0)) * (.9 + .2 * uEnergy);
  // razor-thin horizon line through the vanishing point (the stage floor edge), brightest behind the field
  float hl = clamp(1. - abs(above) / (1.2 * uPx), 0., 1.) * exp(-hx * hx * .9);
  col += uHaze * hl * 1.6 * pulse;
  // a tight hot core where the track meets the horizon (lanes resolve into light, not into nothing)
  float dv = length(vec2(hx * .9, above / (22. * uPx * uAspect)));
  col += mix(uHaze, vec3(.06, .07, .12), .4) * exp(-dv * dv * 9.) * pulse;
  // prism light shafts: a fan of 5 beams from above the top centre, falling onto the horizon.
  // opacity .04-.07, 0.05 Hz sway, slowly colour-cycled cyan <-> violet <-> magenta
  vec3 sh = vec3(0.);
  vec2 o = vec2(0., 1.42);
  for (int i = 0; i < 5; i++){
    float fi = float(i);
    float hs = hash11(fi * 7.31 + 1.7);
    float a = (fi - 2.) * .36 + .04 * sin(uShaftT * 6.28318 + fi * 1.9) + (hs - .5) * .05;
    vec2 d = vec2(sin(a), -cos(a));
    vec2 q = p - o;
    float along = dot(q, d), perp = dot(q, vec2(-d.y, d.x));
    float w = .007 + .005 * hs + max(along, 0.) * .035;
    float pn = perp / w;
    float beam = exp(-pn * pn) * smoothstep(.05, .35, along);
    float op = .04 + .03 * hs;
    vec3 tc = mix(prismTint(sin(uTime * .21 + fi * 1.3 + pn * .35)), vec3(.75, .78, 1.), .35);
    sh += tc * beam * op;
  }
  col += sh * 2.6 * smoothstep(uVP.y - .01, uVP.y + .16, uv.y) * pulse * (.85 + .3 * uLow);
  // bokeh: one loose band of 11 big, very soft discs behind the far end of the field (mid-background), kept
  // inside the central 44% of the width so they never sit behind the score / life HUD corners
  vec3 bok = vec3(0.);
  for (int i = 0; i < 11; i++){
    float fi = float(i);
    float h1 = hash11(fi * 3.17 + 1.3), h2 = hash11(fi * 5.71 + 7.1), h3 = hash11(fi * 9.13 + 2.9);
    vec2 c = vec2((fi / 10. - .5) * .4 * uAspect + (h1 - .5) * .03 * uAspect, uVP.y + .025 + h2 * .085);
    c += vec2(sin(uTime * (.05 + .03 * h3) + fi * 2.1) * .01, sin(uTime * (.07 + .03 * h1) + fi * 1.7) * .006);
    float rad = (45. + 55. * h3) * uPx * (1. + .04 * uDown);
    float dd = length(p - c) / rad;
    float disc = exp(-dd * dd * 2.2) * (.75 + .25 * smoothstep(.2, .9, dd));
    int ci = int(mod(fi, 3.));
    vec3 bc = mix(ci == 0 ? uBokeh[0] : (ci == 1 ? uBokeh[1] : uBokeh[2]), vec3(.7, .7, .9), .4);
    bok += bc * disc * mix(.05, .085, h2) * (.85 + .3 * uHigh);
  }
  float onField = fieldMask(uv, .0);
  col += bok * .75 * smoothstep(uVP.y - .01, uVP.y + .05, uv.y) * (1. - .6 * onField);
  // below the judgment line: dark bg1 apron (never a black void)
  float pxU = (uJudgeY - uv.y) / uPx;
  col = mix(col, uBg1 * .45, smoothstep(0., 90., pxU) * .5);
  // vignette, radius breathing +-3% over the bar
  float vr = length((uv - vec2(.5, .5)) * vec2(1.0, .9 * 1.78 / max(uAspect, .5)));
  col *= 1. - .5 * smoothstep(.42 * uBreath, .95 * uBreath, vr);
  col *= 1. + .03 * uEnergy + .04 * uKick;
  return col;
}`;
const SKY_VERT = /* glsl */`
varying vec2 vUv;
void main(){ vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, .99999, 1.); }`;
const SKY_FRAG = /* glsl */`
varying vec2 vUv;
${SKY_FN}
void main(){
  vec3 col = skyColor(vUv);
  col *= 1. + (hash21(gl_FragCoord.xy + fract(uTime * 7.) * 61.) - .5) * .09;   // relative dither (~ +-.4 lsb)
  gl_FragColor = vec4(col, 1.);
  ${OUT}
}`;

// ---------------------------------------------------------------------------------------------
const WORLD_VERT = /* glsl */`
varying vec3 vWorld; varying vec2 vUv;
void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

// ---------------------------------------------------------------------------------------------
// Lane surface: dark translucent glass, explicit divider hierarchy (3 groups of 4 sub-lanes: major 1px /
// 35%, minor 1px / 10%; nothing brighter on the centre axis), dividers fade out 40px above the judge line
// and over the far 30%. Below the line: a dim bg1 apron with 12 key ticks that light up on hit.
// Hit flash: note-coloured additive wash over the first 35% of the track, pow(1-v, 2.2), 2px edges early.
const MAX_FLASH = 12;
const LANE_FRAG = /* glsl */`
varying vec3 vWorld; varying vec2 vUv;
uniform float uTime, uBeat, uPulse, uEnergy, uLW, uLen, uNear, uBeatSpeed, uZBot;
uniform vec4 uFlash[${MAX_FLASH}];
uniform vec4 uFlashCol[${MAX_FLASH}];
uniform vec3 uBaseA, uBaseB, uLine, uLineMaj, uLift, uApron;
void main(){
  float lane = vWorld.x / uLW + 6.;
  float z = vWorld.z;
  float zn = clamp(-z / uLen, 0., 1.);
  float fz = max(fwidth(z), 1e-5);
  float pxBelow = max(z, 0.) / fz;
  float pxAbove = max(-z, 0.) / fz;
  float isBelow = step(0., z);
  float farFade = 1. - smoothstep(.70, 1., zn);
  farFade *= farFade;
  float fwl = max(length(vec2(dFdx(lane), dFdy(lane))), 1e-4);
  float edge = min(lane, 12. - lane);
  // --- play area body
  vec3 col = mix(uBaseA, uBaseB, smoothstep(0., .6, zn));
  col += uLift * exp(-zn * 7.);
  col *= 1. - .07 * mod(floor(lane / 4.), 2.);           // 3 groups of 4 sub-lanes, middle one a shade darker
  col *= 1. - .35 * exp(-edge * 2.2);                     // inner shadow along the rails
  float alpha = .72 * (1. - .5 * smoothstep(.2, 1., zn)) * farFade;
  // --- below the line the lane glass simply fades out over 40px (no apron furniture)
  float apronA = alpha * (1. - smoothstep(0., 40., pxBelow));
  col = mix(col, uApron, isBelow);
  alpha = mix(alpha, apronA, isBelow);
  // --- dividers
  float dl = abs(fract(lane + .5) - .5);
  float li = floor(lane + .5);
  float inner = step(.5, li) * step(li, 11.5);
  // 6 lanes of 2 sub-lanes: one line on every lane boundary (= every note edge), nothing in between
  float major = 1. - step(.5, mod(li, 2.));
  float dpx = dl / fwl;
  float line1 = clamp(1. - dpx, 0., 1.);
  float merge = smoothstep(.3, .1, fwl);                  // minors fade out before they alias into moire
  float nearF = smoothstep(4., 40., pxAbove) * (1. - isBelow);
  float la = inner * farFade * nearF * major * line1 * .38;
  vec3 add = (major > .5 ? uLineMaj : uLine) * la;
  // --- travelling beat / measure lines (barely there)
  float bcoord = uBeat + (-z) / uBeatSpeed;
  float fb = fwidth(bcoord);
  float bd = abs(fract(bcoord + .5) - .5);
  float bl = clamp(1. - bd / max(fb, 1e-4), 0., 1.) * smoothstep(.3, .1, fb);
  float measure = 1. - step(.5, abs(mod(floor(bcoord + .5), 4.)));
  add += uLineMaj * bl * mix(.01, .03, measure) * (1. - isBelow) * (1. - zn) * farFade * nearF;
  // --- per-lane hit / touch flash: grade-tinted gradient strip from the judgment line up 30% of the lane,
  // .35 -> 0 (pow 1.5 along the lane), crisp 2px edge lines for the first 60ms
  float up = clamp(-z / (uLen * .3), 0., 1.);
  float along = pow(1. - up, 2.) * (1. - isBelow);
  float flashA = 0.;
  for (int i = 0; i < ${MAX_FLASH}; i++){
    vec4 f = uFlash[i];
    if (f.z <= 0.) continue;
    vec4 fc = uFlashCol[i];
    float m = smoothstep(f.x - .08, f.x + .25, lane) * smoothstep(f.y + .08, f.y - .25, lane);
    float e = clamp(2. - abs(lane - f.x) / fwl, 0., 1.) + clamp(2. - abs(lane - f.y) / fwl, 0., 1.);
    float k = m * .3 * f.z * f.w * along;
    add += mix(fc.rgb, vec3(1.), .2) * (k + e * .25 * fc.w * along);
    flashA = max(flashA, k);
  }
  vec3 pre = col * alpha + add;
  float a2 = clamp(alpha + dot(add, vec3(.3333)) + flashA, 0., 1.);
  gl_FragColor = vec4(pre / max(a2, 1e-4), a2);
  ${OUT}
}`;

// Side rails: restrained 1.5px lines; ~60% at the judgment line falling to ~22% toward the horizon, gone over
// the far 30%; they end 24px below the judge line with a 40px fade. +15% on downbeats.
const RAIL_FRAG = /* glsl */`
varying vec3 vWorld; varying vec2 vUv;
uniform float uPulse, uEnergy, uLen, uNear, uSide, uDown;
uniform vec3 uCyan, uMagenta;
void main(){
  float z = vWorld.z;
  float zn = clamp(-z / uLen, 0., 1.);
  vec3 tint = mix(uSide < 0. ? uCyan : uMagenta, vec3(.8, .82, .95), .6);   // desaturated 60%
  float fw = max(fwidth(vUv.x), 1e-5);
  float px = abs(vUv.x - .5) / fw;
  float core = clamp(1.25 - px, 0., 1.);
  float pxBelow = max(z, 0.) / max(fwidth(z), 1e-5);
  float below = 1. - smoothstep(0., 2., pxBelow);              // rails end exactly at the judgment line (diamond cap)
  float far = 1. - smoothstep(.70, 1., zn);
  // ~.3 along the track, only the last 15% before the line lifted to full brightness
  float prof = (mix(.32, .14, smoothstep(.15, .7, zn)) + .55 * (1. - smoothstep(0., .15, zn))) * far * far * below;
  gl_FragColor = vec4(tint * core * prof * (1. + .15 * uDown), 1.);
  ${OUT}
}`;

// Judgment line: 2px white core that swells to 3px on beats (220ms expo), glow .25 -> .45, 1px x 6px ticks on
// the 11 inner sub-lane dividers, 10px diamond end caps with a 1px rim, local hit segments (+80%).
const MAX_SEG = 8;
const JUDGE_FRAG = /* glsl */`
varying vec3 vWorld; varying vec2 vUv;
uniform float uHit, uLW, uHalf, uFlashAll, uEnergy, uBeatP;
uniform vec3 uSeg[${MAX_SEG}];
uniform vec3 uGlowCol;
void main(){
  float x = vWorld.x; float dz = vWorld.z;
  float fz = max(fwidth(dz), 1e-5), fx = max(fwidth(x), 1e-5);
  float py = dz / fz;
  float ax = abs(x);
  float inField = clamp((uHalf - ax) / fx + .5, 0., 1.);
  float ay = abs(py);
  float hw = 1. + .5 * uBeatP;
  float core = clamp(hw + .5 - ay, 0., 1.);
  float glow = exp(-ay / (3. * (1. + .6 * uBeatP))) * (.25 + .15 * uBeatP);   // glow width 1 -> 1.6x on each beat
  float lip = py > 0. ? (1. - smoothstep(0., 8., py)) * .25 : 0.;                // 8px soft lip under the line
  float lane = x / uLW + 6.;
  float fwl = max(fwidth(lane), 1e-4);
  float dl = abs(fract(lane + .5) - .5);
  float li = floor(lane + .5);
  float tick = lip * inField;
  // 10px diamond caps with a 1px rim
  float dxp = (ax - uHalf) / fx;
  float dd = abs(dxp) + abs(py);
  float capFill = clamp(5. - dd, 0., 1.) * .3;
  float capRim = clamp(1. - abs(dd - 4.5), 0., 1.);
  float seg = 0.;
  for (int i = 0; i < ${MAX_SEG}; i++){
    vec3 s = uSeg[i];
    if (s.z <= 0.) continue;
    seg += s.z * smoothstep(s.x - .15, s.x + .1, lane) * smoothstep(s.y + .15, s.y - .1, lane);
  }
  seg = min(seg, 1.);
  float k = 1. + .25 * uHit + .25 * uFlashAll + .8 * seg;
  vec3 c = (vec3(1.) * core * .8 + uGlowCol * glow * (1. + 1.5 * seg)) * k * inField + vec3(.9, .95, 1.) * tick;
  c += mix(uGlowCol, vec3(1.), .6) * (capFill + capRim * .95);
  gl_FragColor = vec4(c, 1.);
  ${OUT}
}`;

// Hit halo: screen-facing soft light at the hit point, NOT masked by the field, so the light spills 40-60px
// past the rails like real volumetric light. Additive, depthTest off, drawn under the notes.
const HALO_VERT = /* glsl */`
uniform float uX0, uX1, uZ, uUp, uDown, uPad;
uniform vec2 uRes;
varying vec2 vPx; varying float vHalf;
void main(){
  vec4 a = projectionMatrix * viewMatrix * vec4(uX0, 0., uZ, 1.);
  vec4 b = projectionMatrix * viewMatrix * vec4(uX1, 0., uZ, 1.);
  vec2 na = a.xy / a.w, nb = b.xy / b.w;
  float halfPx = abs(nb.x - na.x) * .25 * uRes.x;
  vec2 cPx = (vec2(na.x + nb.x, na.y + nb.y) * .5 * .5 + .5) * uRes;
  vec2 off = vec2((position.x) * (halfPx + uPad) * 2., position.y > 0. ? uUp : -uDown);
  vPx = off; vHalf = halfPx;
  gl_Position = vec4(((cPx + off) / uRes) * 2. - 1., 0., 1.);
}`;
const HALO_FRAG = /* glsl */`
varying vec2 vPx; varying float vHalf;
uniform vec3 uColor; uniform float uK, uUp, uDown, uPad;
void main(){
  float hx = max(abs(vPx.x) - vHalf * .6, 0.) / (vHalf * .4 + uPad * .55);
  float h = exp(-hx * hx * 2.2);
  float vy = vPx.y > 0. ? exp(-vPx.y / (uUp * .32)) : exp(-pow(-vPx.y / (uDown * .45), 2.));
  float a = h * vy * uK;
  gl_FragColor = vec4(mix(uColor, vec3(1.), .15) * a, 1.);
  ${OUT}
}`;

// Far-end haze: paints the exact backdrop colour (skyColor) over the last ~28% of the track, after the
// notes, so lines, rails and spawning notes dissolve into the sky (no lid, no pop-in).
const FOG_VERT = /* glsl */`
varying vec3 vWorld; varying vec2 vUv;
void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position, 1.); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const FOG_FRAG = /* glsl */`
varying vec3 vWorld; varying vec2 vUv;
uniform float uLen; uniform vec2 uRes;
${SKY_FN}
void main(){
  float zn = -vWorld.z / uLen;
  vec2 suv = gl_FragCoord.xy / uRes;
  // the far third of the track is only a few dozen px tall, so the dissolve is defined in SCREEN space:
  // ~110px (at 900p) below the far end the haze starts, reaching the full backdrop colour at the end
  float ks = smoothstep(uFieldF.x - .07, uFieldF.x + .004, suv.y);
  float a = max(pow(ks, 1.7), smoothstep(.9, 1.0, zn));
  a *= 1. - smoothstep(1.12, 1.15, zn);
  a *= 1. - smoothstep(.88, 1., abs(vUv.x - .5) * 2.);
  gl_FragColor = vec4(skyColor(suv), a);
  ${OUT}
}`;

// Note-overlay haze: notes are drawn in their own pass after post-processing, so the base-pass haze cannot
// reach them. Right before the notes pass the stage snapshots the far-end strip of the finished frame
// (copyFramebufferToTexture, ~16% of the screen height) and, after the notes, paints that snapshot back over
// them with the same screen-space ramp: spawning notes emerge out of exactly the backdrop behind them.
// Screen-space strip (full width, from ~12% below the far end to above it): everything the notes pass drew
// beyond the end of the track (hold bands running past the far plane etc.) is painted back to backdrop.
const NFOG_VERT = /* glsl */`
uniform vec2 uSpanY;
void main(){ gl_Position = vec4(position.x, mix(uSpanY.x, uSpanY.y, position.y * .5 + .5), 0., 1.); }`;
const NFOG_FRAG = /* glsl */`
uniform sampler2D uSnap; uniform vec4 uSnapRect; uniform vec2 uRes; uniform float uFarY, uLen;
void main(){
  vec2 fc = gl_FragCoord.xy;
  vec2 t = clamp((fc - uSnapRect.xy) / uSnapRect.zw, 0., 1.);
  float y = fc.y / uRes.y;
  float ks = smoothstep(uFarY - .07, uFarY + .004, y);
  gl_FragColor = vec4(texture2D(uSnap, t).rgb, pow(ks, 1.7));
}`;

// Stage floor beyond the rails: a few long runway lines parallel to the lanes (dim, desaturated prism tint)
// that converge on the horizon glow, plus a light comet launched on every beat that travels toward the
// player at note speed (visible music reactivity, deterministic in frozen frames). Nothing below the line.
const FLOOR_FRAG = /* glsl */`
varying vec3 vWorld; varying vec2 vUv;
uniform float uBeat, uBeatSpeed, uLen, uHalf, uEnergy, uEnv;
uniform vec3 uCyan, uMagenta;
void main(){
  float x = vWorld.x, z = vWorld.z;
  float s = (abs(x) - uHalf - .5) / 1.5;
  float n = floor(s + .5);
  float fs = max(fwidth(s), 1e-4);
  float line = clamp(1. - abs(s - n) / fs, 0., 1.) * step(-.01, n) * step(n, 2.) * smoothstep(.35, .12, fs);
  float zn = -z / uLen;
  float far = 1. - smoothstep(.55, 1.08, zn);
  float near = smoothstep(-2., -9., z);
  float bc = uBeat + (-z) / uBeatSpeed;
  float d = fract(bc);
  float comet = exp(-d * 9.) * step(0., uBeat) * step(n, 1.5);
  vec3 tint = mix(x < 0. ? uCyan : uMagenta, vec3(.8, .82, .95), .55);
  float k = line * far * near * (.04 * exp(-n * .7) + comet * (.14 + .08 * uEnergy) * (.8 + .4 * uEnv));
  gl_FragColor = vec4(tint * k, 1.);
  ${OUT}
}`;

// Vertical light column (hits + held holds) — the v2 hero effect. Screen-vertical additive quad exactly as
// wide as the note's full span at the judgment line (projected per frame in the vertex shader), rising uH NDC
// units (~57% of the screen). Vertical gradient .85 * pow(1-v,1.6), soft horizontal edges (smoothstep 0..18%
// of width), 2-3px white core at 40%, prismatic hue shift across x (+-25 deg) with a slow sheen.
// Lives on the FX layer (1) so it is the thing that blooms (effects.js renders that layer into its HDR target).
const COLUMN_VERT = /* glsl */`
uniform float uX0, uX1, uH, uZ;
varying vec2 vUv; varying float vNdcW;
void main(){
  vUv = uv;
  vec4 a = projectionMatrix * viewMatrix * vec4(uX0, 0.01, uZ, 1.);
  vec4 b = projectionMatrix * viewMatrix * vec4(uX1, 0.01, uZ, 1.);
  vec2 na = a.xy / a.w, nb = b.xy / b.w;
  // truly screen-vertical: x range fixed at the judge-line footprint (already clamped to the rails on the CPU)
  vec2 n = vec2(mix(na.x, nb.x, uv.x), mix(na.y, nb.y, .5) + uv.y * uH);
  vNdcW = max(abs(nb.x - na.x), 1e-4);
  gl_Position = vec4(n, 0., 1.);
}`;
const COLUMN_FRAG = /* glsl */`
varying vec2 vUv; varying float vNdcW;
uniform vec3 uColor; uniform float uK, uTime, uSeed, uCorePx, uResX;
void main(){
  float u = vUv.x, v = vUv.y;
  float colPx = vNdcW * .5 * uResX;              // column width in px
  float du = abs(u - .5);
  // hard-edged core (inner 85% of the quad) at 70% + a thin 15% soft halo outside it
  float edgeAA = 1. / max(colPx, 1.);
  float body = 1. - smoothstep(.425 - edgeAA, .425 + edgeAA, du);
  float halo = (1. - smoothstep(.425, .5, du)) * (1. - body);
  float vert = pow(max(1. - v, 0.), 1.6);
  // prism fringe: R/B split ~2px at the body edges
  float px2 = 2. / max(colPx, 1.);
  float er = 1. - smoothstep(.425 - edgeAA, .425 + edgeAA, abs(u - .5 - px2));
  float eb = 1. - smoothstep(.425 - edgeAA, .425 + edgeAA, abs(u - .5 + px2));
  vec3 prism = vec3(er, body, eb);
  float sheen = .5 + .5 * sin((v * 1.3 - uTime * .7 + uSeed) * 6.28318);
  vec3 tint = mix(uColor, vec3(1.), .12 + .1 * sheen);
  vec3 c = tint * prism * .7 * vert + tint * halo * .15 * vert;
  // thin bright centre line (2-3px) near the base
  float cpx = du * colPx;
  c += vec3(clamp(uCorePx - cpx, 0., 1.) * .35 * smoothstep(.25, .02, v));
  // hot base where it meets the judgment line
  c += mix(uColor, vec3(1.), .6) * exp(-v * 30.) * body * .25;
  gl_FragColor = vec4(min(c * uK, vec3(.55)), 1.);   // peak capped at .55 additive
}`;

// Sparse dim dust (monochrome, <=5%)
const MOTE_VERT = /* glsl */`
attribute vec4 aSeed;
uniform float uTime, uPx, uEnergy, uLen;
varying float vA;
void main(){
  float zRange = uLen + 70.;
  vec3 p = position;
  float sp = .4 + aSeed.x * .8;
  p.z = mod(p.z + uTime * sp + 70., zRange) - (zRange - 8.);
  p.y += sin(uTime * (.2 + aSeed.y * .3) + aSeed.z * 6.28) * .4;
  p.x += sin(uTime * .15 + aSeed.w * 6.28) * .5;
  vec4 mv = modelViewMatrix * vec4(p, 1.);
  float d = -mv.z;
  gl_PointSize = clamp((.08 + aSeed.y * .12) * uPx / d, 1.5, 10.);
  gl_Position = projectionMatrix * mv;
  float fadeNear = smoothstep(4., 10., d);
  float fadeFar = 1. - smoothstep(50., 100., d);
  vA = fadeNear * fadeFar * (.6 + .4 * sin(uTime * (.5 + aSeed.z) + aSeed.x * 20.));
}`;
const MOTE_FRAG = /* glsl */`
varying float vA;
uniform vec3 uColor;
void main(){
  vec2 q = gl_PointCoord * 2. - 1.; float r = dot(q, q);
  if (r > 1.) discard;
  gl_FragColor = vec4(uColor * exp(-r * 3.) * vA * .05, 1.);
  ${OUT}
}`;

// ---------------------------------------------------------------------------------------------
function mat(frag, uniforms, opts = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: opts.vert || WORLD_VERT, fragmentShader: frag, uniforms,
    transparent: true, depthWrite: false, depthTest: opts.depthTest !== false,
    blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: opts.side || THREE.FrontSide, toneMapped: true,
  });
}

const MAX_COL = 16;   // pooled hit columns
const MAX_HOLD = 8;   // pooled held-hold columns
const MAX_HALO = 12;  // pooled hit halos
const COL_RISE = 0.07, COL_HOLD = 0.03, COL_FADE = 0.22;
const HALO_LIFE = 0.32;
const FX_LAYER = 1;   // effects.js bloom layer (kept literal to avoid a circular import)
const JUDGE_PULSE = 0.12;
const SEG_HOLD = 0.04, SEG_DECAY = 0.18;

export class Stage {
  constructor(renderer, scene, camera) {
    this.renderer = renderer; this.scene = scene; this.camera = camera;
    this.root = new THREE.Group(); this.root.name = 'stage';
    scene.add(this.root);
    this.song = null; this.bpm = 120; this.offset = 0; this.sections = null;
    this.noteSpeed = 22;
    this.time = 0; this.songTime = 0; this.beat = 0; this.pulse = 0; this.energy = 0.5; this._energyT = 0.5;
    this.flashAll = 0; this._judgeHitT = -1; this._sway = 0;
    this.levels = null; this._low = 0.3; this._high = 0;
    this._ray = new THREE.Raycaster(); this._ndc = new THREE.Vector2();
    this._plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0); this._hit = new THREE.Vector3();
    this._tmpColor = new THREE.Color(); this._tmpColor2 = new THREE.Color();
    this._res = new THREE.Vector2(1600, 900);
    this.judgeNdcY = -0.72; // judgment line at ~86% of the screen height (16:9); ~88% on 2:1 phones
    this.colNdc = 0.75;
    // v2 hero effect: the stage can draw note-wide prismatic hit columns (main.js turns them off and lets
    // effects.js own the columns; the stage still draws lane flashes, key ticks, halos and the line pulse).
    this.hitColumns = true;
    this.clouds = [];

    this._buildSky();
    this._buildField();
    this._buildMotes();
    this._buildFlashes();
    this._buildColumns();
    this._buildHalos();

    const el = renderer.domElement;
    const w = el.clientWidth || window.innerWidth, h = el.clientHeight || window.innerHeight;
    this.setupCamera(w / h);
  }

  // ------------------------------------------------------------------ building
  _buildSky() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.skyU = {
      uTime: { value: 0 }, uAspect: { value: 1.7 }, uHorizon: { value: 0.75 }, uEnergy: { value: 0.5 },
      uKick: { value: 0 }, uShaftKick: { value: 0 }, uDown: { value: 0 }, uBarPh: { value: 0 }, uSway: { value: 0 }, uBreath: { value: 1 },
      uLow: { value: 0.3 }, uHigh: { value: 0 }, uPx: { value: 1 / 900 }, uJudgeY: { value: 0.14 },
      uEnv: { value: 0 }, uShaftT: { value: 0 }, uHaze: { value: C(0x2c2c66).multiplyScalar(1.0) },
      uVP: { value: new THREE.Vector2(0.5, 0.67) },
      uBg0: { value: C(0x07061a) }, uBg1: { value: C(0x141033) }, uGlowA: { value: C(0x1d1650) },
      uInk: { value: C(0x08071a) },
      uShaft: { value: [C(0x3ef2ff), C(0x8a6bff), C(0xff4fd8)] },
      uFieldJ: { value: new THREE.Vector2(0.14, 0.35) }, uFieldF: { value: new THREE.Vector2(0.67, 0.08) },
      uBokeh: { value: [C(0xb9b2ff), C(0x8fe9ff), C(0xffa8ea)] },
    };
    const m = new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms: this.skyU, depthWrite: false, depthTest: false });
    const sky = new THREE.Mesh(g, m); sky.frustumCulled = false; sky.renderOrder = -100;
    this.root.add(sky); this.sky = sky;
  }

  _buildField() {
    const len = LANE_LENGTH + NEAR_EXT;
    const common = {
      uTime: { value: 0 }, uBeat: { value: 0 }, uPulse: { value: 0 }, uEnergy: { value: .5 },
      uLen: { value: LANE_LENGTH }, uNear: { value: NEAR_EXT }, uZBot: { value: 4 },
      uCyan: { value: PAL.cyan.clone() }, uMagenta: { value: PAL.magenta.clone() },
    };
    this.common = common;
    // lane surface
    const flash = []; const flashCol = [];
    for (let i = 0; i < MAX_FLASH; i++) { flash.push(new THREE.Vector4(0, 0, 0, 0)); flashCol.push(new THREE.Vector4()); }
    this.laneU = {
      ...common, uLW: { value: LANE_WIDTH }, uBeatSpeed: { value: this.noteSpeed },
      uFlash: { value: flash }, uFlashCol: { value: flashCol },
      uBaseA: { value: C(0x13103a) }, uBaseB: { value: C(0x0d0b2a) }, uLine: { value: C(0x9a9aff) }, uLineMaj: { value: C(0xc4c6ff) },
      uLift: { value: C(0x2a2468).multiplyScalar(0.3) }, uApron: { value: C(0x141033) },
    };
    const laneGeo = new THREE.PlaneGeometry(FIELD_WIDTH + 0.02, len, 1, 1);
    laneGeo.rotateX(-Math.PI / 2); laneGeo.translate(0, 0, -(LANE_LENGTH - NEAR_EXT) / 2);
    const lane = new THREE.Mesh(laneGeo, mat(LANE_FRAG, this.laneU));
    lane.renderOrder = -20; lane.frustumCulled = false; this.root.add(lane); this.laneMesh = lane;

    // rails (thin, restrained)
    this.rails = [];
    this.railDown = { value: 0 };
    for (const side of [-1, 1]) {
      const ru = { ...common, uSide: { value: side }, uDown: this.railDown };
      const rg = new THREE.PlaneGeometry(0.1, len, 1, 1); rg.rotateX(-Math.PI / 2);
      rg.translate(side * (FIELD_HALF + 0.03), 0.01, -(LANE_LENGTH - NEAR_EXT) / 2);
      const r = new THREE.Mesh(rg, mat(RAIL_FRAG, ru, { additive: true }));
      r.renderOrder = -15; r.frustumCulled = false; this.root.add(r); this.rails.push(r);
    }
    // judgment line
    this.judgeU = {
      uHit: { value: 0 }, uEnergy: { value: .5 }, uLW: { value: LANE_WIDTH }, uHalf: { value: FIELD_HALF + 0.03 }, uFlashAll: { value: 0 },
      uBeatP: { value: 0 }, uSeg: { value: Array.from({ length: MAX_SEG }, () => new THREE.Vector3()) },
      uGlowCol: { value: C(0xbfe6ff) },
    };
    this.segs = this.judgeU.uSeg.value.map((v) => ({ v, t0: -1 }));
    this._segIdx = 0;
    const jg = new THREE.PlaneGeometry(FIELD_WIDTH + 0.4, 1.2); jg.rotateX(-Math.PI / 2); jg.translate(0, 0.02, JUDGE_Z + 0.1);
    const judge = new THREE.Mesh(jg, mat(JUDGE_FRAG, this.judgeU, { additive: true }));
    judge.renderOrder = -12; judge.frustumCulled = false; this.root.add(judge); this.judgeMesh = judge;
    // far-end haze in the exact backdrop colour (drawn after the notes: renderOrder 40)
    this.fogU = { ...this.skyU, uLen: { value: LANE_LENGTH }, uRes: { value: this._res } };
    const fg = new THREE.PlaneGeometry(FIELD_WIDTH + 3.2, LANE_LENGTH * 0.7); fg.rotateX(-Math.PI / 2);
    fg.translate(0, 0.08, -LANE_LENGTH * 0.8);
    const fog = new THREE.Mesh(fg, mat(FOG_FRAG, this.fogU, { depthTest: false, vert: FOG_VERT }));
    fog.renderOrder = 40; fog.frustumCulled = false; this.root.add(fog); this.fogMesh = fog;
    // stage floor runway lines beyond the rails
    this.floorU = {
      uBeat: common.uBeat, uBeatSpeed: this.laneU.uBeatSpeed, uLen: common.uLen, uEnergy: common.uEnergy,
      uHalf: { value: FIELD_HALF }, uEnv: { value: 0 }, uCyan: common.uCyan, uMagenta: common.uMagenta,
    };
    const flg = new THREE.PlaneGeometry(44, LANE_LENGTH * 1.15 + 2, 1, 1); flg.rotateX(-Math.PI / 2);
    flg.translate(0, -0.02, -(LANE_LENGTH * 1.15 - 2) / 2);
    const floor = new THREE.Mesh(flg, mat(FLOOR_FRAG, this.floorU, { additive: true }));
    floor.renderOrder = -60; floor.frustumCulled = false; this.root.add(floor); this.floorMesh = floor;
    // note-overlay haze (own scene, drawn after the notes pass; see NFOG_FRAG)
    this.overScene = new THREE.Scene();
    this._snapPos = new THREE.Vector2();
    this._snap = null;
    this.nfogU = {
      uSnap: { value: null }, uSnapRect: { value: new THREE.Vector4(0, 0, 1, 1) }, uRes: { value: this._res },
      uFarY: { value: 0.67 }, uLen: { value: LANE_LENGTH }, uSpanY: { value: new THREE.Vector2(0, 1) },
    };
    const nfm = new THREE.ShaderMaterial({ vertexShader: NFOG_VERT, fragmentShader: NFOG_FRAG, uniforms: this.nfogU,
      transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
    const nfog = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), nfm); nfog.frustumCulled = false;
    this.overScene.add(nfog); this.noteFog = nfog;
  }

  _buildMotes() {
    const N = 60;
    const pos = new Float32Array(N * 3), seed = new Float32Array(N * 4);
    let s = 1234567;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < N; i++) {
      let x = (rnd() - 0.5) * 70;
      if (Math.abs(x) < FIELD_HALF + 2) x += Math.sign(x || 1) * (FIELD_HALF + 2); // keep the lanes clear
      pos[i * 3] = x; pos[i * 3 + 1] = -1 + rnd() * 14; pos[i * 3 + 2] = -rnd() * (LANE_LENGTH + 70);
      seed[i * 4] = rnd(); seed[i * 4 + 1] = rnd(); seed[i * 4 + 2] = rnd(); seed[i * 4 + 3] = rnd();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    this.moteU = { uTime: { value: 0 }, uPx: { value: 900 }, uEnergy: { value: .5 }, uLen: { value: LANE_LENGTH }, uColor: { value: C(0xb8b2ff) } };
    const m = mat(MOTE_FRAG, this.moteU, { additive: true, vert: MOTE_VERT });
    const pts = new THREE.Points(g, m); pts.frustumCulled = false; pts.renderOrder = -70;
    this.root.add(pts); this.motes = pts;
  }

  _buildFlashes() {
    // lane-surface glow slots (shader uniforms only)
    this.flashes = [];
    for (let i = 0; i < MAX_FLASH; i++) {
      this.flashes.push({ t0: -1, life: 0.16, slot: this.laneU.uFlash.value[i], slotCol: this.laneU.uFlashCol.value[i] });
    }
    this._flashIdx = 0;
  }

  _makeColumn() {
    const u = {
      uColor: { value: new THREE.Color() }, uK: { value: 0 }, uCorePx: { value: 1.5 }, uTime: { value: 0 }, uSeed: { value: 0 },
      uX0: { value: 0 }, uX1: { value: 0 }, uZ: { value: JUDGE_Z }, uH: { value: 0 }, uResX: this._colResX,
    };
    const mesh = new THREE.Mesh(this._colGeo, mat(COLUMN_FRAG, u, { additive: true, side: THREE.DoubleSide, vert: COLUMN_VERT, depthTest: false }));
    mesh.visible = false; mesh.renderOrder = 18; mesh.frustumCulled = false;
    mesh.layers.set(FX_LAYER);
    this.root.add(mesh);
    return { mesh, u };
  }

  _buildColumns() {
    this._colGeo = new THREE.PlaneGeometry(1, 1); this._colGeo.translate(0.5, 0.5, 0);
    this._colResX = { value: 1600 };
    this.columns = [];
    for (let i = 0; i < MAX_COL; i++) this.columns.push({ ...this._makeColumn(), t0: -1, w: 1, k: 1 });
    this._colIdx = 0;
    this.holdCols = [];
    for (let i = 0; i < MAX_HOLD; i++) this.holdCols.push({ ...this._makeColumn(), key: null, lastT: -1, k: 0 });
  }

  _buildHalos() {
    const geo = new THREE.PlaneGeometry(1, 1);
    this.halos = [];
    for (let i = 0; i < MAX_HALO; i++) {
      const u = {
        uColor: { value: new THREE.Color() }, uK: { value: 0 }, uX0: { value: 0 }, uX1: { value: 0 }, uZ: { value: JUDGE_Z },
        uUp: { value: 150 }, uDown: { value: 40 }, uPad: { value: 55 }, uRes: { value: this._res },
      };
      const mesh = new THREE.Mesh(geo, mat(HALO_FRAG, u, { additive: true, side: THREE.DoubleSide, vert: HALO_VERT, depthTest: false }));
      mesh.visible = false; mesh.renderOrder = 4; mesh.frustumCulled = false;
      this.root.add(mesh);
      this.halos.push({ mesh, u, t0: -1, k: 0 });
    }
    this._haloIdx = 0;
  }

  // ------------------------------------------------------------------ public API
  /** Configure camera for a viewport aspect (w/h). Judgment line ~86% down (88% on 2:1+), field ~70% width. */
  setupCamera(aspect) {
    const cam = this.camera;
    aspect = aspect > 0 ? aspect : 16 / 9;
    // 2:1 and wider (phones in landscape): narrower fov (~4deg flatter pitch -> far less foreshortening, so
    // mid-track notes stay thick), judge line at 88%, far end at ~30% from the top (clear of the HUD strip)
    const wide = Math.min(1, Math.max(0, (aspect - 1.8) / 0.2));
    let wfrac = 0.7 + 0.1 * wide;            // 2:1 phones: the field spans 80% of the width
    if (aspect < 1.2) wfrac = Math.min(0.94, 0.7 + (1.2 - aspect) * 0.5);
    const fov = aspect >= 1.2 ? 35 - 11 * wide : Math.min(52, 35 + (1.2 - aspect) * 21);
    const judgeNdc = aspect >= 1.2 ? this.judgeNdcY - 0.04 * wide : this.judgeNdcY;
    // far end of the track at ~26% from the top on 16:9 (~18% on 2:1 phones): long readable approach
    const farNdc = aspect >= 1.2 ? 0.48 + 0.16 * wide : 0.4 + Math.min(0.1, (1.2 - aspect) * 0.14);
    const t = Math.tan(fov * Math.PI / 360);
    const alpha = Math.atan(-judgeNdc * t);
    const hw = FIELD_HALF + 0.12; // include rails
    const depth = hw / (wfrac * t * aspect);
    const r = depth / Math.cos(alpha);
    const L = LANE_LENGTH;
    const farAt = (phi) => { const H = r * Math.sin(phi + alpha), D = r * Math.cos(phi + alpha); return Math.tan(phi - Math.atan(H / (D + L))) / t; };
    let lo = -0.4, hi = 1.3;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (farAt(m) > farNdc) hi = m; else lo = m; }
    const phi = (lo + hi) / 2;
    const H = r * Math.sin(phi + alpha), D = r * Math.cos(phi + alpha);
    cam.fov = fov; cam.aspect = aspect; cam.near = 0.1; cam.far = 2000;
    cam.position.set(0, H, D); cam.rotation.set(-phi, 0, 0); cam.up.set(0, 1, 0);
    cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
    this.pitch = phi;
    const hNdc = Math.tan(phi) / t;
    this.skyU.uHorizon.value = 0.5 + 0.5 * hNdc;
    this.skyU.uAspect.value = aspect;
    this.skyU.uVP.value.set(0.5, 0.5 + 0.5 * farNdc);
    const el = this.renderer.domElement;
    const ph = el.height || 900, pw = el.width || 1600;
    this._res.set(pw, ph);
    this.skyU.uPx.value = 1 / ph;
    this.moteU.uPx.value = ph / (2 * t);
    this.colNdc = Math.min(0.95 - judgeNdc, 0.75);
    this._colResX.value = pw;
    this._pxScale = ph / 900;
    for (const h of this.halos) { h.u.uUp.value = 150 * this._pxScale; h.u.uDown.value = 40 * this._pxScale; h.u.uPad.value = 55 * this._pxScale; }
    this.judgeScreenY = 0.5 - 0.5 * judgeNdc; // fraction from top
    this._ndc.set(0, -1); this._ray.setFromCamera(this._ndc, cam);
    const hb = this._ray.ray.intersectPlane(this._plane, this._hit);
    this.common.uZBot.value = hb ? Math.min(NEAR_EXT - 0.2, Math.max(0.5, hb.z - JUDGE_Z)) : 4;
    this.skyU.uJudgeY.value = 0.5 + 0.5 * judgeNdc;
    const v = this._tmpV || (this._tmpV = new THREE.Vector3());
    v.set(hw, 0, JUDGE_Z).project(cam); this.skyU.uFieldJ.value.set(0.5 + 0.5 * v.y, 0.5 * v.x);
    v.set(hw, 0, -LANE_LENGTH).project(cam); this.skyU.uFieldF.value.set(0.5 + 0.5 * v.y, 0.5 * v.x);
    return cam;
  }
  resize(w, h) { this.setupCamera(w / h); }

  /** Call after post-processing, right before the notes overlay pass: snapshots the far-end strip. */
  captureUnderNotes(renderer = this.renderer) {
    const W = this._res.x, H = this._res.y;
    if (!(W > 0 && H > 0) || !renderer.copyFramebufferToTexture) return;
    const fy = this.skyU.uFieldF.value.x;
    const y0 = Math.max(0, Math.floor((fy - 0.135) * H));
    const y1 = Math.min(H, Math.ceil((fy + 0.07) * H));
    const h = y1 - y0;
    if (h < 2) { this._snapOk = false; return; }
    if (!this._snap || this._snap.image.width !== W || this._snap.image.height !== h) {
      if (this._snap) this._snap.dispose();
      this._snap = new THREE.FramebufferTexture(W, h);
      this._snap.minFilter = this._snap.magFilter = THREE.NearestFilter;
      this.nfogU.uSnap.value = this._snap;
    }
    this._snapPos.set(0, y0);
    this.nfogU.uSnapRect.value.set(0, y0, W, h);
    this.nfogU.uFarY.value = fy;
    this.nfogU.uSpanY.value.set((y0 / H) * 2 - 1, (y1 / H) * 2 - 1);
    renderer.setRenderTarget(null);
    renderer.copyFramebufferToTexture(this._snap, this._snapPos);
    this._snapOk = true;
  }
  /** Call right after the notes overlay pass: dissolves spawning notes into the captured backdrop. */
  renderOverNotes(renderer = this.renderer, camera = this.camera) {
    if (!this._snapOk) return;
    this._snapOk = false;
    const ac = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    renderer.render(this.overScene, camera);
    renderer.autoClear = ac;
  }

  /** song: { bpm, offset, sections:[{start,end,energy}] } */
  setSong(song) {
    this.song = song || null;
    this.bpm = (song && song.bpm) || 120; this.offset = (song && song.offset) || 0;
    this.sections = (song && song.sections) || null;
  }
  /** Note speed (units/s) so the beat-grid lines on the lane travel with the notes. */
  setNoteSpeed(speed) { if (speed > 0) { this.noteSpeed = speed; this.laneU.uBeatSpeed.value = speed * 60 / this.bpm; } }

  _sectionEnergy(t) {
    const s = this.sections; if (!s || !s.length) return 0.5;
    for (let i = 0; i < s.length; i++) if (t >= s[i].start && t < s[i].end) return s[i].energy;
    return t < s[0].start ? 0.25 : 0.3;
  }

  update(songTime = 0, dt = 0.016, energy) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    this.time += dt; this.songTime = songTime;
    const target = energy != null ? energy : this._sectionEnergy(songTime);
    this.energy += (target - this.energy) * (1 - Math.exp(-dt * 3));
    if (dt === 0 && this._firstUpdate !== true) this.energy = target;
    this._firstUpdate = true;
    const beat = (songTime - this.offset) * this.bpm / 60;
    this.beat = beat;
    const fb = beat - Math.floor(beat);
    this.pulse = Math.exp(-fb * 5.5) * (beat >= -0.01 ? 1 : 0.4);
    const spb = 60 / this.bpm;
    const started = beat >= -0.01;
    const tb = fb * spb; // seconds since the last beat
    // kick: beat-grid driven (deterministic, works in frozen frames)
    let kick = started ? Math.exp(-tb / 0.12) : 0;
    let shaftKick = started ? Math.pow(2, -10 * Math.min(1, tb / 0.25)) : 0; // 250ms expo decay
    const bar = beat / 4, fbar = bar - Math.floor(bar);
    const tBar = fbar * 4 * spb;
    const down = started && tBar < 0.2 ? (1 - tBar / 0.2) * (1 - tBar / 0.2) : 0;
    // judge-line breathing: 220ms expo decay on every beat, full on the bar downbeat
    const beatP = started ? Math.pow(2, -10 * Math.min(1, tb / 0.22)) * (tBar < spb * 0.5 ? 1 : 0.55) : 0;
    const lv = this.levels || this._levelSource();
    let lowT = 0.2 + 0.5 * this.energy, highT = 0.15 * this.energy;
    if (lv) { lowT = Math.min(1, lv.low * 1.1); highT = Math.min(1, lv.high * 2.5); kick = Math.max(kick, lv.beat || 0); shaftKick = Math.max(shaftKick, lv.beat || 0); }
    const kb = dt > 0 ? 1 - Math.exp(-dt * 10) : 1;
    this._low += (lowT - this._low) * kb; this._high += (highT - this._high) * kb;
    const E = this.energy, P = this.pulse, T = this.time;
    // shaft sway: speed scales with section energy (0.5x .. 1.5x); frozen frames get a song-time phase
    this._sway += dt * (0.5 + E);
    const sway = dt > 0 ? this._sway : songTime * (0.5 + E);

    this.flashAll *= Math.exp(-dt * 6);
    const su = this.skyU;
    su.uTime.value = T; su.uEnergy.value = E; su.uDown.value = down; su.uBarPh.value = started ? fbar : 0;
    su.uSway.value = sway * 0.5;
    let env = started ? (tb < 0.03 ? tb / 0.03 : Math.exp(-(tb - 0.03) / 0.085)) * (tBar < spb * 0.5 ? 1 : 0.7) : 0;
    if (lv) env = Math.max(env, Math.min(1, lv.beat || 0));
    su.uEnv.value = env * (0.75 + 0.5 * Math.min(1, this._low)); this.floorU.uEnv.value = env;
    su.uShaftT.value = (dt > 0 ? T : songTime) * 0.05;
    su.uBreath.value = 1 + 0.03 * (started ? Math.sin(fbar * Math.PI * 2) : 0);
    su.uKick.value = Math.max(started ? Math.exp(-tb / 0.18) : 0, lv ? (lv.beat || 0) : 0); su.uShaftKick.value = shaftKick; su.uLow.value = this._low; su.uHigh.value = this._high;
    const cu = this.common; cu.uTime.value = T; cu.uBeat.value = beat; cu.uPulse.value = P; cu.uEnergy.value = E;
    this.railDown.value = down;
    this.laneU.uBeatSpeed.value = this.noteSpeed * 60 / this.bpm;
    const jh = this._judgeHitT < 0 ? 1 : (T - this._judgeHitT) / JUDGE_PULSE;
    this.judgeU.uHit.value = jh >= 1 ? 0 : 1 - jh * jh;
    this.judgeU.uEnergy.value = E; this.judgeU.uFlashAll.value = this.flashAll; this.judgeU.uBeatP.value = beatP;
    this.moteU.uTime.value = T; this.moteU.uEnergy.value = E;
    for (const g of this.segs) {
      if (g.t0 < 0) continue;
      const a = T - g.t0;
      if (a >= SEG_HOLD + SEG_DECAY) { g.t0 = -1; g.v.z = 0; continue; }
      g.v.z = a <= SEG_HOLD ? 1 : 1 - easeOutExpo((a - SEG_HOLD) / SEG_DECAY);
    }
    // lane flashes: 25ms attack, expo ease-out over the life; 2px edge lines only for the first 60ms
    for (const f of this.flashes) {
      if (f.t0 < 0) continue;
      const a = T - f.t0;
      if (a >= f.life) { f.t0 = -1; f.slot.z = 0; f.slotCol.w = 0; continue; }
      f.slot.z = a < 0.025 ? easeOutExpo(a / 0.025) : Math.pow(1 - (a - 0.025) / (f.life - 0.025), 2.2);
      f.slotCol.w = a < 0.06 ? f.edge * (1 - (a / 0.06) * (a / 0.06)) : 0;
    }
    // hit halos: expo decay
    for (const h of this.halos) {
      if (h.t0 < 0) continue;
      const a = T - h.t0;
      if (a >= HALO_LIFE) { h.t0 = -1; h.mesh.visible = false; continue; }
      const atk = a < 0.03 ? easeOutExpo(a / 0.03) : 1;
      h.u.uK.value = h.k * atk * Math.pow(2, -8 * a / HALO_LIFE) * (1 - a / HALO_LIFE);
    }
    const cn = this.colNdc;
    for (const c of this.columns) {
      if (c.t0 < 0) continue;
      const a = T - c.t0;
      if (a >= COL_RISE + COL_HOLD + COL_FADE) { c.t0 = -1; c.mesh.visible = false; continue; }
      const sy = 0.2 + 0.8 * easeOutExpo(Math.min(1, a / COL_RISE));
      const fk = a <= COL_RISE + COL_HOLD ? 0 : (a - COL_RISE - COL_HOLD) / COL_FADE;
      c.u.uH.value = cn * c.hk * sy;
      c.u.uK.value = c.k * (1 - easeInExpo(fk));
      c.u.uTime.value = T;
    }
    for (const h of this.holdCols) {
      if (h.key == null && h.k <= 0) continue;
      const live = T - h.lastT < 0.08;
      h.k += ((live ? 1 : 0) - h.k) * (1 - Math.exp(-dt * (live ? 18 : 10)));
      if (!live && h.k < 0.01) { h.k = 0; h.key = null; h.mesh.visible = false; continue; }
      if (dt === 0 && live) h.k = 1;
      h.u.uK.value = h.k * (0.6 + 0.06 * Math.sin(T * 21 + h.u.uSeed.value * 6));
      h.u.uTime.value = T;
      h.u.uH.value = cn * 0.75;
    }
  }

  _laneGlow(lane, width, c, strength, life, age = 0, edge = 1) {
    const f = this.flashes[this._flashIdx]; this._flashIdx = (this._flashIdx + 1) % MAX_FLASH;
    f.t0 = this.time - age; f.life = life; f.edge = edge;
    f.slot.set(lane, lane + width, 1, strength); f.slotCol.set(c.r, c.g, c.b, edge);
  }

  /** Press feedback: short tinted lane-surface glow (no column). color: hex | css string | THREE.Color */
  flashLane(lane, width = 1, color = 0x3ef2ff) {
    const c = this._tmpColor;
    if (color && color.isColor) c.copy(color); else c.set(color == null ? 0x3ef2ff : color);
    this._laneGlow(lane, width, c, 0.6, 0.16, 0, 0.6);
  }

  /** Successful judgement: lane flash + key tick + judge-line segment + unmasked halo (+ column when enabled).
   *  kind: 'tap'|'hold'|'flick'|'critical'|'trace'; grade: 'perfect'|'great'|'good'|'bad'. */
  hit(lane, width = 1, kind = 'tap', grade = 'perfect', age = 0) {
    if (grade === 'miss') return;
    const c = this._tmpColor.set(KIND_TINT[kind] != null ? KIND_TINT[kind] : KIND_TINT.tap);
    const trace = kind === 'trace';
    age = Math.max(0, age || 0);
    const perfect = grade === 'perfect';
    if (grade !== 'perfect' && GRADE_TINT[grade] != null) c.lerp(this._tmpColor2.set(GRADE_TINT[grade]), 0.55);
    this._laneGlow(lane, width, c, trace ? 0.45 : grade === 'bad' ? 0.5 : 1, 0.22, age, trace ? 0 : 1);
    if (!trace) {
      const g = this.segs[this._segIdx]; this._segIdx = (this._segIdx + 1) % MAX_SEG;
      g.t0 = this.time - age; g.v.set(lane, lane + width, 1);
    }
    if (!trace && !(age > JUDGE_PULSE)) this._judgeHitT = this.time - age;
    const wl = Math.max(1, Math.min(LANE_COUNT, width || 1));
    if (age < HALO_LIFE) {
      const h = this.halos[this._haloIdx]; this._haloIdx = (this._haloIdx + 1) % MAX_HALO;
      const cx = laneCenterX(lane, wl), half = wl * LANE_WIDTH * 0.5;
      h.u.uX0.value = cx - half; h.u.uX1.value = cx + half;
      h.u.uColor.value.copy(c);
      h.k = (trace ? 0.12 : perfect ? 0.3 : 0.18) * (wl > 6 ? 0.75 : 1);
      h.t0 = this.time - age; h.u.uK.value = 0; h.mesh.visible = true;
    }
    if (!this.hitColumns) return;
    const col = this.columns[this._colIdx]; this._colIdx = (this._colIdx + 1) % MAX_COL;
    const gk = perfect ? 1 : 0.5;
    const wide = wl > 6 ? 0.72 : wl > 4 ? 0.85 : 1;
    col.t0 = this.time - age;
    const half = wl * LANE_WIDTH * 0.5 * (trace ? 0.6 : 1.0);
    const cx = laneCenterX(lane, wl);
    col.u.uX0.value = Math.max(-FIELD_HALF, cx - half); col.u.uX1.value = Math.min(FIELD_HALF, cx + half);
    col.hk = (trace ? 0.4 : 1) * gk;
    col.k = (trace ? 0.4 : 0.7) * gk * wide;
    col.u.uColor.value.copy(c);
    col.u.uCorePx.value = trace ? 1 : 1.5;
    col.u.uSeed.value = Math.random();
    col.u.uH.value = this.colNdc * col.hk * 0.2;
    col.u.uK.value = col.k; col.u.uTime.value = this.time;
    col.mesh.visible = true;
  }

  /** Call every frame while a hold is held: keeps a continuous light column over it. */
  holdGlow(key, lane, width = 1, critical = false) {
    let h = null, free = null;
    for (const s of this.holdCols) {
      if (s.key === key) { h = s; break; }
      if (!free && s.key == null && s.k <= 0) free = s;
    }
    if (!h) {
      h = free; if (!h) return;
      h.key = key; h.k = 0;
      h.u.uColor.value.set(critical ? KIND_TINT.critical : KIND_TINT.hold);
      h.u.uCorePx.value = 1; h.u.uSeed.value = Math.random();
      h.mesh.visible = true;
    }
    h.lastT = this.time;
    const half = width * LANE_WIDTH * 0.5, cx = laneCenterX(lane, width);
    h.u.uX0.value = Math.max(-FIELD_HALF, cx - half); h.u.uX1.value = Math.min(FIELD_HALF, cx + half);
  }

  /** Optional live analyser bands {low, high, beat} (read-only). Defaults to the audio engine's cache. */
  _levelSource() {
    const g = typeof window !== 'undefined' ? window.__game : null;
    const e = g && g.engine;
    return e && e.isPlaying && e._levels && e._levels.low != null ? e._levels : null;
  }

  /** Brief brightening of the whole judgment line (e.g. on full-combo / big chain). */
  flashJudge(k = 1) { this.flashAll = Math.max(this.flashAll, k); }

  /** Client (CSS px) -> laneFloat 0..12 on the lane plane, or null when outside the field. */
  screenToLane(x, y) {
    const el = this.renderer.domElement; const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    this._ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    this._ray.setFromCamera(this._ndc, this.camera);
    const hit = this._ray.ray.intersectPlane(this._plane, this._hit);
    if (!hit) return null;
    if (hit.z < -LANE_LENGTH * 0.75) return null;
    const lf = xToLane(hit.x);
    const slack = 1.5;
    if (lf < -slack || lf > LANE_COUNT + slack) return null;
    return Math.min(LANE_COUNT - 1e-4, Math.max(0, lf));
  }
  /** World -> screen y fraction of the judgment line (0 top .. 1 bottom). */
  getJudgeScreenY() { return this.judgeScreenY; }
  laneToX(l) { return laneToX(l); }

  dispose() {
    this.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    if (this.noteFog) this.noteFog.material.dispose();
    if (this._snap) this._snap.dispose();
    this.scene.remove(this.root);
  }
}
export default Stage;
