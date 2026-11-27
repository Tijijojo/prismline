// PRISMLINE — shared theme tokens + procedural jacket art.
// Owner: ui. Safe to import from any module (no DOM side effects at import time).

export const THEME = {
  bg0: '#07061a', bg1: '#141033',
  cyan: '#3ef2ff', magenta: '#ff4fd8', gold: '#ffd36e',
  hold: '#5dffc4', flick: '#ff5a7a', critical: '#ffcf4a', white: '#ffffff',
  violet: '#9b7bff',
  grades: { perfect: '#fff2a8', great: '#ff7bd5', good: '#5dff9a', bad: '#5aa8ff', miss: '#9a98b4' },
  font: "'Outfit', 'M PLUS Rounded 1c', system-ui, sans-serif",
  fontRound: "'M PLUS Rounded 1c', 'Outfit', system-ui, sans-serif",
};

// v2 type system: three weights. Labels are LIGHT (400, 11-12px, .18em, 55% white); titles 600;
// numerals 700-800 tabular. Buttons 600 at .12em. (screens.js publishes these as CSS custom properties.)
export const TYPE = {
  micro:   { size: 'max(11px, calc(var(--u) * 1.35))', weight: 400, track: '.18em', case: 'upper' },  // section/meta labels
  body:    { size: 'max(13px, calc(var(--u) * 1.7))',  weight: 400, track: '.02em', case: 'sentence' }, // hints, artist
  button:  { size: 'max(13px, calc(var(--u) * 1.8))',  weight: 600, track: '.12em', case: 'upper' },
  heading: { size: 'max(16px, calc(var(--u) * 2.5))',  weight: 600, track: '.12em', case: 'upper' },
};
export function typeVars() {
  const o = {};
  for (const k in TYPE) { o[`--t-${k}`] = TYPE[k].size; o[`--t-${k}-w`] = String(TYPE[k].weight); o[`--t-${k}-ls`] = TYPE[k].track; }
  return o;
}

export const DIFFS = ['easy', 'normal', 'hard', 'expert', 'master'];
export const DIFF_META = {
  // one deliberate ramp at matched lightness (palette tokens: hold mint, accent cyan, gold, flick, violet)
  easy:   { label: 'EASY',   color: '#5dffc4', deep: '#0f7a5a' },
  normal: { label: 'NORMAL', color: '#3ef2ff', deep: '#0d6f86' },
  hard:   { label: 'HARD',   color: '#ffd36e', deep: '#a06f10' },
  expert: { label: 'EXPERT', color: '#ff5a7a', deep: '#a0142f' },
  master: { label: 'MASTER', color: '#c77dff', deep: '#5b1aa6' },
};

// Score ranks (score scale 1,000,000).
export const RANKS = [
  { id: 'S+', min: 975000, color: '#ffe27a' },
  { id: 'S',  min: 950000, color: '#ffd36e' },
  { id: 'A',  min: 900000, color: '#ff4fd8' },
  { id: 'B',  min: 800000, color: '#3ef2ff' },
  { id: 'C',  min: 700000, color: '#5dffc4' },
  { id: 'D',  min: 0,      color: '#9a98b4' },
];
export function rankFor(score) { for (const r of RANKS) if (score >= r.min) return r; return RANKS[RANKS.length - 1]; }

export const ease = {
  outExpo: t => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  outCubic: t => 1 - Math.pow(1 - t, 3),
  outBack: t => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
  inOutCubic: t => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
};

// Note speed: display value 1.0..12.0  ->  approach time (seconds a note is visible).
export function speedToApproach(display) { const d = Math.min(12, Math.max(1, display)); return 4.0 / (1 + (d - 1) * 7 / 11); }
// -> world units / second for a lane of given length (stage LANE_LENGTH).
export function speedToUnits(display, laneLength = 60) { return laneLength / speedToApproach(display); }

export const DEFAULT_SETTINGS = {
  speed: 7.0,            // display 1.0..12.0
  noteSpeed: speedToUnits(7.0), // units/s (recomputed by UI with api.laneLength)
  offset: 0,             // ms; + = player taps later (audio lag compensation)
  noteSize: 1.0,         // 0.6..1.4 scale
  quality: 'high',       // 'low' | 'medium' | 'high'
  musicVolume: 0.8,      // 0..1
  sfxVolume: 0.7,        // 0..1
};

export function fmtTime(s) { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

export function levelFor(song, diff) {
  if (song && song.levels && song.levels[diff] != null) return song.levels[diff];
  const base = { easy: 5, normal: 11, hard: 17, expert: 25, master: 30 }[diff] || 10;
  const h = hashStr((song && (song.id ?? song.title)) + '|' + diff);
  return base + (h % 3) + Math.round(((song && song.bpm) || 140) > 165 ? 1 : 0);
}

// ---------------------------------------------------------------- jacket art (v3)
// Jackets are the per-song colour + identity carrier. Each one has:
//   1. a per-song two-stop ground (muted, ~25-35% saturation, never brighter than L 22%)
//   2. ONE bold flat focal shape in the song accent at ~60% alpha (prism pane, moon disc, diamond
//      band, light column) so the four songs are told apart by colour + silhouette at 64px
//   3. crisp 1.5px line art on top at full accent opacity, filling 70-80% of the square
//   4. 4% grain + a light vignette. Flat, no glow, no gloss.
export function hashStr(s) { s = String(s); let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function rngFrom(seed) { let a = seed >>> 0; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

let _grain = null;
function grainCanvas() {
  if (_grain) return _grain;
  const c = document.createElement('canvas'); c.width = c.height = 192;
  const g = c.getContext('2d'); const d = g.createImageData(192, 192); const r = rngFrom(99);
  for (let i = 0; i < d.data.length; i += 4) { const v = r() * 255; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255; }
  g.putImageData(d, 0, 0); return (_grain = c);
}

export const JACKET_ACCENTS = { cyan: '#3ef2ff', mint: '#5dffc4', red: '#ff5a7a', gold: '#ffd36e' };
const ACCENT_HUE = { cyan: 186, mint: 158, red: 350, gold: 42 };
const MOTIFS = ['wings', 'transit', 'storm', 'lantern', 'halo', 'facets'];
const MOTIF_ACCENT = { wings: 'cyan', transit: 'red', storm: 'mint', lantern: 'gold' };
// per-song grounds (top-left -> bottom-right) + a secondary hue for the second prism pane
const MOTIF_GROUND = {
  wings: ['#142a4a', '#2a1648', '#9b7bff'],
  transit: ['#3a1630', '#14203a', '#ffb38a'],
  storm: ['#0b3034', '#131a40', '#3ef2ff'],
  lantern: ['#36260e', '#261338', '#ff8a5c'],
};
const MOTIF_ALIAS = { city: 'transit', skyline: 'transit', night: 'transit', train: 'transit', rain: 'storm', waves: 'storm', wave: 'storm', lines: 'storm',
  lanterns: 'lantern', bloom: 'lantern', rings: 'halo', ring: 'halo', orbit: 'halo', planet: 'halo', circles: 'halo', stars: 'halo',
  shards: 'facets', prism: 'facets', crystal: 'facets', tunnel: 'facets', bars: 'facets', horizon: 'wings', glass: 'wings', wing: 'wings' };
function resolveMotif(jacket) {
  const m = String(jacket.motif || '').toLowerCase();
  return MOTIFS.includes(m) ? m : (MOTIF_ALIAS[m] || MOTIFS[hashStr(m || JSON.stringify(jacket)) % MOTIFS.length]);
}
/** The single accent colour a jacket uses (the select screen tints its details with it). */
export function jacketAccent(jacket = {}) {
  jacket = jacket || {};
  if (jacket.accent && JACKET_ACCENTS[jacket.accent]) return JACKET_ACCENTS[jacket.accent];
  const m = resolveMotif(jacket);
  if (MOTIF_ACCENT[m]) return JACKET_ACCENTS[MOTIF_ACCENT[m]];
  const h = typeof jacket.hueA === 'number' ? jacket.hueA : 190; let best = 'cyan', bd = 1e9;
  for (const k in ACCENT_HUE) { const d = Math.min(Math.abs(h - ACCENT_HUE[k]), 360 - Math.abs(h - ACCENT_HUE[k])); if (d < bd) { bd = d; best = k; } }
  return JACKET_ACCENTS[best];
}
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
function hslHex(h, s, l) { h = ((h % 360) + 360) % 360; const f = n => { const k = (n + h / 30) % 12, v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return Math.round(v * 255).toString(16).padStart(2, "0"); }; return "#" + f(0) + f(8) + f(4); }
function groundOf(jacket, motif) {
  if (MOTIF_GROUND[motif]) return MOTIF_GROUND[motif];
  const a = typeof jacket.hueA === 'number' ? jacket.hueA : 220, b = typeof jacket.hueB === 'number' ? jacket.hueB : a + 60;
  return [hslHex(a, .48, .17), hslHex(b, .42, .14), hslHex(b, .9, .72)];
}

const _jackets = new Map();
/** Render (cached) procedural album art. jacket = { hueA, hueB, motif, accent? }. Returns a canvas. */
export function renderJacket(jacket = {}, size = 512, opts = {}) {
  jacket = jacket || {};
  const key = JSON.stringify([jacket.hueA, jacket.hueB, jacket.motif, jacket.accent, size, opts.title || '', opts.seed || '']);
  if (_jackets.has(key)) return _jackets.get(key);
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); const S = size, L = S / 512;
  const r = rngFrom(hashStr(key));
  const A = jacketAccent(jacket), motif = resolveMotif(jacket), [G0, G1, A2] = groundOf(jacket, motif);
  const W = (a) => `rgba(255,255,255,${a})`;
  const line = (x0, y0, x1, y1, col, w = 1.5) => { g.strokeStyle = col; g.lineWidth = w * L; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
  const diamond = (x, y, rx, ry = rx) => { g.moveTo(x, y - ry); g.lineTo(x + rx, y); g.lineTo(x, y + ry); g.lineTo(x - rx, y); g.closePath(); };
  const rrect = (x, y, w, h, rad) => { g.beginPath(); g.moveTo(x + rad, y); g.arcTo(x + w, y, x + w, y + h, rad); g.arcTo(x + w, y + h, x, y + h, rad); g.arcTo(x, y + h, x, y, rad); g.arcTo(x, y, x + w, y, rad); g.closePath(); };

  // 1. per-song ground
  const bg = g.createLinearGradient(0, 0, S, S); bg.addColorStop(0, G0); bg.addColorStop(1, G1);
  g.fillStyle = bg; g.fillRect(0, 0, S, S);
  g.lineCap = 'round'; g.lineJoin = 'round';

  switch (motif) {
    case 'wings': { // Glasswing Horizon: two glass fans opening from one point on a low horizon
      const ox = S * .5, oy = S * .76, n = 7;
      const ang = (sd, i) => -Math.PI / 2 + sd * (.1 + i * .215), len = i => S * (.62 - i * .04);
      const tip = (sd, i) => [ox + Math.cos(ang(sd, i)) * len(i), oy + Math.sin(ang(sd, i)) * len(i)];
      // mirrored reflection under the horizon
      for (const sd of [-1, 1]) for (let i = 0; i < n; i++) { const [x, y] = tip(sd, i); line(ox, oy, ox + (x - ox) * .55, oy + (oy - y) * .3, rgba(A, .16), 1); }
      // bold flat focal panes (60%): accent on the left, secondary hue on the right
      for (const sd of [-1, 1]) {
        const [x0, y0] = tip(sd, 0), [x1, y1] = tip(sd, 1), [x2, y2] = tip(sd, 2);
        g.fillStyle = rgba(sd < 0 ? A : A2, .6);
        g.beginPath(); g.moveTo(ox, oy); g.lineTo(x0, y0); g.lineTo(x1, y1); g.lineTo(x2, y2); g.closePath(); g.fill();
        const [x4, y4] = tip(sd, 4), [x5, y5] = tip(sd, 5);
        g.fillStyle = rgba(A, .14); g.beginPath(); g.moveTo(ox, oy); g.lineTo(x4, y4); g.lineTo(x5, y5); g.closePath(); g.fill();
      }
      for (const sd of [-1, 1]) for (let i = 0; i < n; i++) {
        const [x, y] = tip(sd, i);
        line(ox, oy, x, y, i < 3 ? A : rgba(A, 1 - i * .09), i === 0 ? 2.5 : 1.5);
        g.fillStyle = '#fff'; g.fillRect(x - 2 * L, y - 2 * L, 4 * L, 4 * L);
      }
      line(S * .04, oy, S * .96, oy, W(.7), 1.5);
      g.fillStyle = '#fff'; g.beginPath(); diamond(ox, oy, S * .026, S * .04); g.fill();
      g.strokeStyle = A; g.lineWidth = 1.5 * L; g.beginPath(); diamond(ox, oy, S * .055, S * .08); g.stroke();
      break;
    }
    case 'transit': { // Velvet Transit: big flat moon disc behind a skyline, three rails, one moving car
      const mx = S * .64, my = S * .36, mr = S * .22, base = S * .68;
      g.fillStyle = rgba(A, .6); g.beginPath(); g.arc(mx, my, mr, 0, Math.PI * 2); g.fill();
      // sunset cuts through the lower half of the disc (ground colour)
      g.fillStyle = G1; for (let k = 0; k < 4; k++) { const yy = my + mr * (.18 + k * .2), hh = S * (.006 + k * .005); g.fillRect(mx - mr - 2, yy, mr * 2 + 4, hh); }
      g.strokeStyle = A; g.lineWidth = 1.5 * L; g.beginPath(); g.arc(mx, my, mr * 1.22, Math.PI * .92, Math.PI * 2.08); g.stroke();
      // skyline: filled with the ground so it occludes the moon, outlined in white
      let x = S * .03; const tops = []; g.beginPath(); g.moveTo(x, base);
      while (x < S * .95) { const w = S * (.06 + r() * .07), hgt = S * (.1 + r() * .26); g.lineTo(x, base - hgt); g.lineTo(x + w, base - hgt); tops.push([x, base - hgt, w, hgt]); x += w; g.lineTo(x, base - hgt * (.35 + r() * .35)); }
      g.lineTo(x, base); g.lineTo(S * .97, base); g.lineTo(S * .97, base + 1); g.lineTo(S * .03, base + 1); g.closePath();
      g.fillStyle = rgba('#0e0a24', .94); g.fill(); g.strokeStyle = W(.85); g.lineWidth = 1.5 * L; g.stroke();
      for (const [tx, ty, tw, th] of tops) for (let k = 0; k < 4; k++) if (r() < .45) { g.fillStyle = r() < .5 ? A : rgba(A2, .9); g.fillRect(tx + tw * (.2 + r() * .55), ty + th * (.15 + r() * .65), 4 * L, 5 * L); }
      g.fillStyle = rgba('#0e0a24', .7); g.fillRect(0, base, S, S - base);
      for (let k = 0; k < 3; k++) line(S * .03, S * (.76 + k * .06), S * .97, S * (.76 + k * .06), k === 1 ? A : W(.4), 1.5);
      const ty = S * .82 - S * .018, tx = S * .44, tw = S * .32, th = S * .036;
      for (let k = 0; k < 5; k++) { const yy = ty + th * (k % 2 ? .3 : .7); line(tx - S * (.05 + k * .06), yy, tx - S * (.012 + k * .04), yy, rgba(A, .9 - k * .15), 1.5); }
      g.fillStyle = A; rrect(tx, ty, tw, th, th / 2); g.fill();
      g.fillStyle = '#fff'; g.fillRect(tx + tw - th * 1.2, ty + th * .3, th * .7, th * .4);
      break;
    }
    case 'storm': { // Overclock Monsoon: slanted rain field, a bold diamond band, nested diamonds, white bolt
      for (let i = 0; i < 110; i++) { const x = r() * S * 1.2 - S * .05, y = r() * S, l = S * (.03 + r() * .1); line(x, y, x - l * .25, y + l, r() < .15 ? rgba(A, .7) : W(.1 + r() * .2), 1); }
      const cx = S * .5, cy = S * .5;
      g.fillStyle = rgba(G1, .85); g.beginPath(); diamond(cx, cy, S * .43); g.fill();
      // bold band between ring 2 and ring 3 (even-odd)
      g.fillStyle = rgba(A, .6); g.beginPath(); diamond(cx, cy, S * .3); diamond(cx, cy, S * .21); g.fill('evenodd');
      for (let k = 0; k < 6; k++) { g.strokeStyle = k < 4 ? A : rgba(A, .7 - (k - 4) * .2); g.lineWidth = (k === 0 ? 2.5 : 1.5) * L; g.beginPath(); diamond(cx, cy, S * (.09 + k * .066)); g.stroke(); }
      g.strokeStyle = '#fff'; g.lineWidth = 3 * L; g.beginPath();
      g.moveTo(cx - S * .24, cy - S * .42); g.lineTo(cx - S * .03, cy - S * .05); g.lineTo(cx - S * .1, cy - S * .02); g.lineTo(cx + S * .16, cy + S * .38); g.stroke();
      g.fillStyle = '#fff'; g.beginPath(); diamond(cx, cy, S * .034); g.fill();
      break;
    }
    case 'lantern': { // Lanterns Over Rainglass: lanterns on threads; the lit one throws a light column on wet glass
      const wl = S * .66;
      for (let i = 0; i < 40; i++) { const x = r() * S, y = r() * S * .62; line(x, y, x, y + S * (.015 + r() * .025), W(.12 + r() * .18), 1); }
      const xs = [.15, .33, .5, .67, .85], ys = [.3, .42, .26, .46, .34];
      for (let i = 0; i < 5; i++) {
        const x = S * xs[i], y = S * ys[i], w = S * (i === 2 ? .15 : .1), h = w * 1.4, lit = i === 2;
        if (lit) { // focal: light column from the lit lantern down through the water (60%)
          const cg = g.createLinearGradient(0, wl, 0, S); cg.addColorStop(0, rgba(A, .6)); cg.addColorStop(1, rgba(A, .32));
          g.fillStyle = cg; g.beginPath(); g.moveTo(x - w * .34, wl); g.lineTo(x + w * .34, wl); g.lineTo(x + w * .5, S); g.lineTo(x - w * .5, S); g.closePath(); g.fill();
          g.fillStyle = G1; for (let k = 0; k < 5; k++) g.fillRect(x - w * .6, wl + S * (.05 + k * .06), w * 1.2, S * (.004 + k * .002));
        }
        line(x, 0, x, y - h / 2, W(.45), 1.5);
        rrect(x - w / 2, y - h / 2, w, h, w * .34);
        if (lit) { g.fillStyle = A; g.fill(); } else { g.fillStyle = rgba(A, .16); g.fill(); g.strokeStyle = A; g.lineWidth = 1.5 * L; g.stroke(); }
        line(x - w * .3, y + h / 2 + 5 * L, x + w * .3, y + h / 2 + 5 * L, A, 1.5);
        if (!lit) for (let k = 0; k < 3; k++) { const ry = wl + S * (.03 + k * .034), rw = w * (.9 - k * .22), o = (k % 2) * 5 * L; line(x - rw / 2 + o, ry, x + rw / 2 + o, ry, rgba(A, .7 - k * .18), 1.5); }
      }
      line(S * .03, wl, S * .97, wl, W(.75), 1.5);
      break;
    }
    case 'halo': {
      const cx = S * .5, cy = S * .5;
      g.fillStyle = rgba(A, .6); g.beginPath(); g.arc(cx, cy, S * .24, 0, Math.PI * 2); g.arc(cx, cy, S * .16, 0, Math.PI * 2, true); g.fill();
      for (let k = 0; k < 7; k++) { g.strokeStyle = k < 4 ? A : W(.3); g.lineWidth = 1.5 * L; g.beginPath(); g.arc(cx, cy, S * (.08 + k * .055), 0, Math.PI * 2); g.stroke(); }
      g.fillStyle = '#fff'; g.beginPath(); g.arc(cx, cy, S * .03, 0, Math.PI * 2); g.fill();
      break;
    }
    default: { // facets
      const cx = S * .5, cy = S * .5;
      g.fillStyle = rgba(A, .6); g.beginPath(); diamond(cx, cy, S * .26, S * .34); diamond(cx, cy, S * .18, S * .24); g.fill('evenodd');
      for (let k = 0; k < 5; k++) { g.strokeStyle = A; g.lineWidth = 1.5 * L; g.beginPath(); diamond(cx, cy, S * (.1 + k * .08), S * (.13 + k * .1)); g.stroke(); }
      g.fillStyle = '#fff'; g.beginPath(); diamond(cx, cy, S * .03, S * .045); g.fill();
    }
  }

  // grain 4%, light vignette
  g.globalAlpha = .04; const gr = grainCanvas();
  for (let y = 0; y < S; y += 192) for (let x = 0; x < S; x += 192) g.drawImage(gr, x, y);
  g.globalAlpha = 1;
  const vg = g.createRadialGradient(S / 2, S / 2, S * .45, S / 2, S / 2, S * .8); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(4,3,14,.3)');
  g.fillStyle = vg; g.fillRect(0, 0, S, S);


  // optional typography, bottom-left only: light imprint line above a fitted 600-weight title
  if (opts.title) {
    const pad = S * .07, maxW = S - pad * 2;
    const sg = g.createLinearGradient(0, S * .7, 0, S); sg.addColorStop(0, 'rgba(4,3,14,0)'); sg.addColorStop(1, 'rgba(4,3,14,.8)'); g.fillStyle = sg; g.fillRect(0, S * .7, S, S * .3);
    const t = String(opts.title).toUpperCase(); let fs = S * .048;
    const setF = f => { g.font = `600 ${Math.round(f)}px Outfit, system-ui, sans-serif`; try { g.letterSpacing = `${(f * .12).toFixed(1)}px`; } catch (e) { /* older canvas */ } };
    setF(fs); while (g.measureText(t).width > maxW && fs > S * .028) { fs -= S * .002; setF(fs); }
    g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = W(.94); g.fillText(t, pad, S - pad);
    g.font = `400 ${Math.round(S * .022)}px Outfit, system-ui, sans-serif`; try { g.letterSpacing = `${(S * .004).toFixed(1)}px`; } catch (e) { /* */ }
    g.fillStyle = W(.55); g.fillText(opts.label || 'PRISMLINE RECORDS', pad, S - pad - fs * 1.25);
  }
  _jackets.set(key, c);
  return c;
}

/** Draw jacket into a target canvas (sized via its own width/height). */
export function paintJacket(target, jacket, opts = {}) {
  const src = renderJacket(jacket, opts.size || 512, opts);
  const g = target.getContext('2d'); g.clearRect(0, 0, target.width, target.height); g.drawImage(src, 0, 0, target.width, target.height); return target;
}
