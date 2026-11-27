// PRISMLINE — procedural chart generator.
// getChart(song, difficulty) -> deterministic, musical, validated Chart (see CONTRACT.md).
//
// Design notes
//  * Rhythm is built per beat from musical "cells" (quarter, 8ths, dotted, gallop, 16ths, triplets)
//    and per 2-bar motifs, so phrases repeat (bars 3-4 mirror bars 1-2), phrase ends get flicks
//    and fills, section drops get critical (gold) downbeats.
//  * With the real arrangement (getBeatGrid events) onsets are the source of truth: notes sit on
//    kick / snare / lead onsets (>= 76-84 % on Expert/Master), bass/chord/fx steps only top up,
//    hats only in fills or climax 8ths, never on silence; pad-only bars become held chords.
//    Lead pitch contour drives lane movement; repeating trills/ladders/jacks are capped at 6 notes.
//  * Each difficulty adds a rhythmic layer: Normal 8ths, Hard straight 8ths, Expert syncopated 8ths +
//    16th gallops, Master the implied 8th pulse + 16th bursts / breakbeat fills cut from runs of real
//    consecutive onsets (3-7 notes, staircase motion). Pairs are offset chords (not mirror doubles),
//    capped at ~20-25 % of a bar outside drops; traces only come as 3-7 note slide chains.
//  * Levels: measured demand, ~3 levels per average note/s (levelFor), capped by density
//    (npsCeil: <= 9 + 3.4 * avg nps) and 26+ needs >= 5 nps (NPS_GATE). Master's target = capacity.
//  * Density follows section energy. Master maps the song's audible capacity; lower charts are
//    calibrated subsets of it (SUBSET). Levels come from measured demand (levelFor), not ranges.
//  * Accent layer (placed first): drop downbeats get a full-width gold slam; hot sections run a
//    per-phrase accent cycle on bar downbeats (Expert+: flare / 8-wide hit / 3-note chord / outward
//    flick pair; a full slam every 8 bars) so climaxes look and feel different from verses.
//  * Holds follow sustained lead notes and chord changes; on Hard+ a new one-sided hold may RELAY
//    the running one (starts on the other hand before it ends, never within a lane of it).
//  * Critical (gold) accents at 2-4 %: breaks' first notes, section downbeats, phrase-end flicks.
//  * Every note goes through a Placer that enforces playability (no same-lane overlap < 60 ms,
//    max 2 contacts incl. held holds, no full-field jumps < 120 ms, no jacks below hard,
//    room after flicks, nothing inside a hold's body). validateChart() re-checks independently.
//
// Hold path semantics: note.hold = [{time, lane, width, ease}], first point == head, last == tail.
// `ease` of point k shapes the segment k -> k+1: 'linear' | 'in' (quadratic in) | 'out' (quadratic out).
// Points strictly between head and tail are TRACE TICKS (1 combo each). Use holdStateAt() to sample.

import { getBeatGrid } from '../audio/music.js';

export const LANES = 12;
export const DIFFICULTIES = ['easy', 'normal', 'hard', 'expert', 'master'];

export const DIFFICULTY_INFO = {
  easy:   { id: 'easy',   label: 'EASY',   color: '#5dffc4', levels: [3, 9],   targetNps: 1.2 },
  normal: { id: 'normal', label: 'NORMAL', color: '#3ef2ff', levels: [8, 15],  targetNps: 2.5 },
  hard:   { id: 'hard',   label: 'HARD',   color: '#ffd36e', levels: [13, 22], targetNps: 4.5 },
  expert: { id: 'expert', label: 'EXPERT', color: '#ff5a7a', levels: [16, 28], targetNps: 7.0 },
  master: { id: 'master', label: 'MASTER', color: '#c77dff', levels: [20, 30], targetNps: 9.5 },
};

// ---------------------------------------------------------------- tuning per difficulty
const PROFILES = {
  easy: {
    minGap: 0.22, maxPer: 2, jacks: false, jackMin: 9, sameCap: 6,
    widths: { 2: 0.4, 3: 4, 4: 5, 5: 1.2, 6: 0.6 }, holdWidths: { 3: 3, 4: 5, 5: 1 }, maxWidth: 6, critAdd: 2,
    holdChance: 0.34, climaxHold: 0.55, holdSecs: [1.6, 2.4, 3.2], tickBeats: 2, accompany: 0,
    slam: { w: 6, flare: 0, chord: false, cycle: [null, null, null, null] },
    pairChance: 0.05, flickPhrase: 0.6, flickRate: 0.025, flickGap: 0.45,
    trace: 0, syncop: 0, fillBeats: 0, contrast: 1.0,
    patterns: { low: ['melody', 'sweep', 'melody', 'converge'], mid: ['melody', 'stairs', 'sweep'], high: ['stairs', 'melody'] },
  },
  normal: {
    minGap: 0.15, maxPer: 2, jacks: false, jackMin: 9,
    widths: { 2: 0.8, 3: 5, 4: 4, 5: 0.8 }, holdWidths: { 3: 4, 4: 4, 5: 0.6 }, maxWidth: 6, critAdd: 2,
    holdChance: 0.34, climaxHold: 0.5, holdSecs: [1.2, 1.6, 2.0, 2.4, 3.2], tickBeats: 1, accompany: 0.35,
    slam: { w: 8, flare: 8, chord: false, cycle: ['flare8', null, null, null] },
    pairChance: 0.12, flickPhrase: 0.75, flickRate: 0.07, flickGap: 0.3,
    trace: 0.07, syncop: 0.12, fillBeats: 1, contrast: 1.1,
    patterns: { low: ['melody', 'sweep', 'converge'], mid: ['stairs', 'melody', 'trill', 'zigzag'], high: ['stairs', 'zigzag', 'trill', 'melody'] },
  },
  hard: {
    minGap: 0.095, baseGap: 0.16, burst: 0, maxPer: 4, jacks: true, jackMin: 0.22,
    widths: { 2: 2, 3: 5, 4: 2.4, 5: 0.4 }, holdWidths: { 2: 2, 3: 4, 4: 2 }, maxWidth: 5, critAdd: 1,
    holdChance: 0.7, climaxHold: 0.6, holdSecs: [0.8, 1.6, 2.0, 2.4, 3.2], tickBeats: 1, accompany: 0.7,
    slam: { w: 12, flare: 4, chord: false, cycle: ['flare', null, 'wide', null] },
    relay: 0.45, pairChance: 0.16, pairStack: 0.1, jumpCap: 0.2, flickPhrase: 0.85, flickRate: 0.13, flickGap: 0.2,
    trace: 0.2, syncop: 0.22, fillBeats: 1, contrast: 1.2,
    patterns: { low: ['melody', 'sweep', 'converge', 'trill'], mid: ['stairs', 'melody', 'trill', 'zigzag', 'jack'], high: ['stairs', 'zigzag', 'trill', 'split', 'jack'] },
  },
  expert: {
    minGap: 0.08, baseGap: 0.14, burst: 4, burstE: 0.6, maxPer: 4, jacks: true, jackMin: 0.17,
    widths: { 2: 1.2, 3: 4.5, 4: 2.2, 5: 0.4 }, holdWidths: { 2: 2, 3: 4, 4: 1.5 }, maxWidth: 5, critAdd: 1, flickPre: 0.2,
    holdChance: 1.4, climaxHold: 0.6, holdSecs: [0.8, 1.6, 2.0, 2.4, 3.2], tickBeats: 1, accompany: 0.9,
    slam: { w: 12, flare: 4, chord: true, cycle: ['flare', 'wide', 'chord', 'fpair'] }, maxSimul: 3,
    relay: 0.6, pairChance: 0.18, pairStack: 0.2, jumpCap: 0.24, flickPhrase: 0.9, flickRate: 0.1, flickGap: 0.12,
    trace: 0.26, syncop: 0.28, fillBeats: 2, contrast: 1.25,
    patterns: { low: ['melody', 'trill', 'converge', 'sweep'], mid: ['stairs', 'zigzag', 'trill', 'jack', 'split'], high: ['stairs', 'zigzag', 'split', 'trill', 'jack'] },
  },
  master: {
    minGap: 0.062, baseGap: 0.1, burst: 9, burstE: 0.5, maxPer: 6, jacks: true, jackMin: 0.14, jackGroup: 2,
    widths: { 2: 4, 3: 2.2, 4: 1 }, holdWidths: { 2: 3, 3: 4, 4: 1 }, maxWidth: 5, critAdd: 1, flickPre: 0.25, flickW: [3, 4],
    holdChance: 1.5, climaxHold: 0.75, holdSecs: [0.8, 1.6, 2.0, 2.4, 3.2], tickBeats: 1, accompany: 0.95,
    // Master's own accent cycle (Expert: flare / wide / chord / flick pair): 3-note chord, inward
    // flick pair, split wide jump, flare; the drop downbeat is a gold L/R flick pair
    slam: { w: 12, flare: 4, chord: true, drop: 'dropF', cycle: ['chord3', 'fpairIn8', 'split', 'flare8'] }, maxSimul: 3,
    relay: 0.6, pairChance: 0.26, pairStack: 0.5, jumpCap: 0.3, flickPhrase: 0.6, flickRate: 0.06, flickGap: 0.2,
    trace: 0.3, syncop: 0.32, fillBeats: 2, contrast: 1.3,
    patterns: { low: ['melody', 'cross', 'sweep', 'converge'], mid: ['cross', 'zigzag', 'split', 'sweep', 'stairs'], high: ['split', 'cross', 'zigzag', 'sweep', 'stairs'] },
  },
};

// Playability limits (shared by placer and validator)
const SAME_LANE_GAP = 0.06;   // s
const JUMP_GAP = 0.12;        // s
const JUMP_DIST = 7;          // max center distance (lanes) between consecutive hits faster than JUMP_GAP
const FLICK_ROOM = 0.12;      // s of free space after a flick (overlapping lanes, +1 lane margin)
const SLOT_EPS = 0.005;       // s; notes closer than this are "simultaneous"
const SLOW_JACK = 0.4;        // repeats slower than this aren't jacks
const RUN_GAP = 0.45;         // 3+ hits in a row on the same spot faster than this = forbidden jack run
const LEAD_IN = 2.0;          // first note not before this time (s)
const FAST_LEAP_GAP = 0.2;    // s; leaps of FAST_LEAP_DIST+ lanes faster than this only onto on-beat accents
const FAST_LEAP_DIST = 6;
const CROWD_GAP = 0.09;       // s; keep this clear of a simultaneous pair's connector span
const M = 0.004;              // placer safety margin so float rounding never trips the validator

// ---------------------------------------------------------------- small utils
function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry(a) {
  a >>>= 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function rngFor(seed, ...parts) {
  let h = seed >>> 0;
  for (const p of parts) h = Math.imul(h ^ ((p * 2654435761) >>> 0), 2246822519) >>> 0, h ^= h >>> 13;
  return mulberry(h);
}
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const clamp01 = (x) => clamp(x, 0, 1);
function pick(r, arr) { return arr[Math.floor(r() * arr.length) % arr.length]; }
function pickW(r, obj) {
  let tot = 0; for (const k in obj) tot += obj[k];
  let x = r() * tot;
  for (const k in obj) { x -= obj[k]; if (x <= 0) return +k; }
  return +Object.keys(obj)[0];
}
function pickKey(r, obj) {
  let tot = 0; for (const k in obj) tot += obj[k];
  let x = r() * tot;
  for (const k in obj) { x -= obj[k]; if (x <= 0) return k; }
  return Object.keys(obj)[0];
}
function reflect01(x) { x = ((x % 2) + 2) % 2; return x > 1 ? 2 - x : x; }

export function ease(kind, u) {
  if (kind === 'in') return u * u;
  if (kind === 'out') return 1 - (1 - u) * (1 - u);
  return u;
}

/** Sample a hold's {lane, width} (float) at songTime. Clamps to head/tail. `out` optional reuse obj. */
export function holdStateAt(note, time, out = { lane: 0, width: 0 }) {
  const p = note.hold;
  if (!p || p.length === 0) { out.lane = note.lane; out.width = note.width; return out; }
  if (time <= p[0].time) { out.lane = p[0].lane; out.width = p[0].width; return out; }
  const n = p.length - 1;
  if (time >= p[n].time) { out.lane = p[n].lane; out.width = p[n].width; return out; }
  let k = 0;
  while (k < n - 1 && p[k + 1].time <= time) k++;
  const a = p[k], b = p[k + 1];
  const u = (time - a.time) / Math.max(1e-6, b.time - a.time);
  const e = ease(a.ease, u);
  out.lane = a.lane + (b.lane - a.lane) * e;
  out.width = a.width + (b.width - a.width) * e;
  return out;
}

/** Combo value of one note: tap/flick/trace = 1, hold = head + ticks + tail. */
export function noteCombo(n) { return n.type === 'hold' ? n.hold.length : 1; }

const center = (n) => n.lane + n.width / 2;
/** Does x overlap the open gap between simultaneous notes a and b (the connector bar)? */
function inGap(a, b, x) {
  const L = a.lane <= b.lane ? a : b, R = L === a ? b : a;
  const g0 = L.lane + L.width, g1 = R.lane;
  return g1 - g0 >= 0.5 && x.lane < g1 - 1e-6 && x.lane + x.width > g0 + 1e-6;
}
function overlaps(al, aw, bl, bw, margin = 0) {
  return al < bl + bw + margin - 1e-6 && bl < al + aw + margin - 1e-6;
}

// ---------------------------------------------------------------- song analysis
function resolveGrid(song) {
  let g = null;
  try { g = getBeatGrid(song); } catch (e) { g = null; }
  let beats = null;
  let bpb = song.beatsPerBar || song.meter || 4;
  let triplet = !!(song.swing || song.triplet || song.feel === 'triplet' || song.feel === 'shuffle' || song.shuffle);
  if (Array.isArray(g)) beats = g;
  else if (g && typeof g === 'object') {
    beats = g.beats || g.beatTimes || g.quarters || null;
    bpb = g.beatsPerBar || g.meter || bpb;
    if (g.swing || g.triplet || g.feel === 'triplet' || g.feel === 'shuffle') triplet = true;
  }
  if (beats && beats.length && typeof beats[0] === 'object') beats = beats.map((b) => b.time ?? b.t ?? 0);
  const bpm = song.bpm || 120;
  const offset = song.offset || 0;
  const duration = song.duration || 120;
  const bd = 60 / bpm;
  if (!beats || beats.length < 8 || !beats.every((x) => Number.isFinite(x))) {
    beats = [];
    for (let t = offset; t < duration + bd * 8; t += bd) beats.push(t);
  } else {
    beats = beats.slice().sort((a, b) => a - b);
    let last = beats[beats.length - 1];
    const li = beats[beats.length - 1] - beats[beats.length - 2];
    while (last < duration + li * 4) { last += li; beats.push(last); }
  }
  // bar phase: the beat closest to the song's first downbeat
  let phase = 0, best = Infinity;
  for (let i = 0; i < beats.length; i++) { const d = Math.abs(beats[i] - offset); if (d < best) { best = d; phase = i; } }
  phase = phase % bpb;
  const events = g && typeof g === 'object' && !Array.isArray(g) && g.events && typeof g.events === 'object' ? g.events : null;
  const musicEnd = g && Number.isFinite(g.musicEnd) ? g.musicEnd : (Number.isFinite(song.musicEnd) ? song.musicEnd : duration);
  return { beats, bpb: Math.max(2, Math.round(bpb)), triplet, bpm, duration, events, musicEnd };
}

function makeBeatTime(beats) {
  const n = beats.length;
  const first = beats[1] - beats[0], last = beats[n - 1] - beats[n - 2];
  return function (idx) {
    if (idx <= 0) return beats[0] + idx * first;
    if (idx >= n - 1) return beats[n - 1] + (idx - (n - 1)) * last;
    const i = Math.floor(idx), f = idx - i;
    return beats[i] + (beats[i + 1] - beats[i]) * f;
  };
}

function buildContext(song, diff) {
  const P = PROFILES[diff];
  const grid = resolveGrid(song);
  const beatTime = makeBeatTime(grid.beats);
  const duration = grid.duration;
  let sections = Array.isArray(song.sections) && song.sections.length ? song.sections.slice() : null;
  if (!sections) sections = [{ start: 0, end: duration, energy: 0.6 }];
  sections.sort((a, b) => a.start - b.start);
  const secAt = (t) => { let k = 0; for (let i = 0; i < sections.length; i++) if (t >= sections[i].start - 1e-3) k = i; return k; };
  const tripletSec = (s) => grid.triplet || !!(s && (s.triplet || s.swing || s.feel === 'triplet' || s.feel === 'shuffle'));
  const maxE = Math.max(...sections.map((s) => s.energy ?? 0.5));
  const tStart = Math.max(LEAD_IN, grid.beats[0] - 1e-3);
  const tEnd = Math.min(duration - 1.0, grid.musicEnd - 0.1);   // never after the music stops
  // bars
  const bpb = grid.bpb;
  let phase = 0, best = Infinity;
  for (let i = 0; i < Math.min(grid.beats.length, 64); i++) { const d = Math.abs(grid.beats[i] - (song.offset || 0)); if (d < best) { best = d; phase = i; } }
  const bars = [];
  for (let b = 0; ; b++) {
    const i0 = phase + b * bpb;
    const t0 = beatTime(i0), t1 = beatTime(i0 + bpb);
    if (t0 >= tEnd) break;
    const sec = secAt((t0 + t1) / 2);
    const S = sections[sec];
    bars.push({ b, i0, t0, t1, sec, e: S.energy ?? 0.5, triplet: tripletSec(S), kind: String(S.kind || S.name || '') });
  }
  const secBars = new Map();
  for (const B of bars) secBars.set(B.sec, (secBars.get(B.sec) || 0) + 1);
  const support = grid.events ? analyseMusic(grid.events, bars, bpb, beatTime, sections) : null;
  for (let k = 0; k < bars.length; k++) {
    const B = bars[k];
    B.inSec = k > 0 && bars[k - 1].sec === B.sec ? bars[k - 1].inSec + 1 : 0;
    B.last = k === bars.length - 1 || bars[k + 1].sec !== B.sec;
    B.nextE = k < bars.length - 1 ? bars[k + 1].e : 0;
    B.prevE = k > 0 ? bars[k - 1].e : 0;
  }
  for (const B of bars) {
    const nb = secBars.get(B.sec);
    B.prog = nb > 1 ? (B.inSec) / (nb - 1) : 0;
    B.secLen = nb;
    B.build = /build|pre|riser|rise/i.test(B.kind) || !!B.riser;
  }
  const bpmF = clamp01((grid.bpm - 90) / 90);
  const info = DIFFICULTY_INFO[diff];
  const hint = Number.isFinite(song.levelHint) ? clamp01(song.levelHint) : bpmF;   // song difficulty hint from music.js
  const FEAS = { easy: 1.1, normal: 1.9, hard: 2.6, expert: 3.1, master: 3.5 };      // max sane avg notes per beat
  const target = Math.min(info.targetNps * (0.8 + 0.35 * hint), FEAS[diff] * grid.bpm / 60);
  const seed = hashStr(String(song.id ?? song.title ?? 'song') + '|' + (song.title || '') + '|' + diff);
  const genre = genreOf(song);
  return { song, diff, P, grid, beatTime, sections, bars, maxE, tStart, tEnd, bpb, bpmF, hint, target, seed, info, support, phase, genre };
}

// ---------------------------------------------------------------- pattern library (genre x energy)
/** Coarse genre family from the song's metadata: picks which figures a chart leans on. */
function genreOf(song) {
  const g = String((song && (song.genre || song.style)) || '').toLowerCase();
  if (/drum|dnb|break|jungle/.test(g)) return 'dnb';
  if (/future|edm|house|trance/.test(g)) return 'fb';
  if (/city|pop|funk|disco/.test(g)) return 'pop';
  if (/lo-?fi|piano|chill|ambient/.test(g)) return 'lofi';
  return (song && song.bpm >= 165) ? 'dnb' : 'pop';
}
/** Extra figures a genre adds to a difficulty's own list per density tier (Hard+ only):
 *  DnB: rolls / stair runs / shifting trills (breakbeat motion); future bass: waves and trills (the
 *  supersaw swells); city-pop: rolls and call-and-response; lo-fi: slow waves and converging hands. */
const GENRE_PATTERNS = {
  dnb:  { low: ['wave'], mid: ['roll', 'trill2', 'stairs'], high: ['roll', 'stairs', 'trill2', 'roll'] },
  fb:   { low: ['wave', 'converge'], mid: ['wave', 'trill2', 'roll'], high: ['wave', 'trill2', 'sweep'] },
  pop:  { low: ['melody', 'wave'], mid: ['roll', 'trill2'], high: ['roll', 'zigzag', 'trill2'] },
  lofi: { low: ['wave', 'converge'], mid: ['wave', 'roll'], high: ['roll', 'wave'] },
};
/** Master 16th-stream figures, weighted per genre: hand alternation, a 2-lane stair run across the
 *  field, a 3-point roll and a trill that walks one step every 4 notes. */
const BURST_FIGS = {
  dnb:  { stair: 3.5, roll: 3, alt: 2, trill: 1.5 },
  fb:   { alt: 3, stair: 2.5, trill: 2.5, roll: 2 },
  pop:  { roll: 3, alt: 3, stair: 2, trill: 2 },
  lofi: { roll: 3, stair: 3, alt: 2, trill: 2 },
};
/** Master dual layer: the drum hand walks a figure over its half (centres from the outer edge,
 *  2-wide notes) instead of pinning kicks / snares to one spot (a static quarter-note jack). */
const DRUM_FIGS = [[1, 3, 5, 3], [1, 4, 2, 5], [2, 4, 1, 3], [1, 3, 2, 4, 3, 5], [5, 3, 1, 3], [1, 2, 4, 5, 3, 1]];

// ---------------------------------------------------------------- placer (playability gate)
class Placer {
  constructor(P) { this.P = P; this.notes = []; this.holds = []; this._s = { lane: 0, width: 0 }; }

  lowerBound(t) {
    const a = this.notes; let lo = 0, hi = a.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].time < t) lo = m + 1; else hi = m; }
    return lo;
  }
  insert(n) {
    const a = this.notes; let lo = 0, hi = a.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].time <= n.time) lo = m + 1; else hi = m; }
    a.splice(lo, 0, n);
    if (n.type === 'hold') this.holds.push(n);
  }
  holdActiveAt(t) {
    for (const h of this.holds) if (t >= h.time - SLOT_EPS && t <= h.hold[h.hold.length - 1].time + 0.06) return h;
    return null;
  }

  // distinct slot times around t: [prev2, prev1], [next1, next2]
  slotsAround(t) {
    const a = this.notes, before = [], after = [];
    for (let i = this.lowerBound(t - SLOT_EPS) - 1; i >= 0 && before.length < 3; i--) {
      const tt = a[i].time; if (t - tt > 1) break;
      if (!before.length || before[before.length - 1] - tt > SLOT_EPS) before.push(tt);
    }
    for (let i = this.lowerBound(t + SLOT_EPS); i < a.length && after.length < 3; i++) {
      const tt = a[i].time; if (tt - t > 1) break;
      if (!after.length || tt - after[after.length - 1] > SLOT_EPS) after.push(tt);
    }
    return [before.slice(0, 2), after.slice(0, 2)];
  }
  slotNotes(T) {
    const a = this.notes, out = [];
    for (let i = this.lowerBound(T - SLOT_EPS); i < a.length && a[i].time <= T + SLOT_EPS; i++) out.push(a[i]);
    return out;
  }
  ovSlot(T, x) {
    if (x.type === 'trace') return false;
    for (const p of this.slotNotes(T)) if (p.type !== 'trace' && overlaps(p.lane, p.width, x.lane, x.width)) return true;
    return false;
  }
  jackRun(n) {
    const t = n.time;
    const [[p1, p2], [n1, n2]] = this.slotsAround(t);
    if (p2 !== undefined && t - p2 < RUN_GAP + M && this.ovSlot(p1, n) && this.ovSlot(p2, n)) return true;
    if (p1 !== undefined && n1 !== undefined && n1 - p1 < RUN_GAP + M) {
      for (const x of this.slotNotes(n1)) if (x.type !== 'trace' && overlaps(x.lane, x.width, n.lane, n.width) && this.ovSlot(p1, x)) return true;
    }
    if (n2 !== undefined && n2 - t < RUN_GAP + M) {
      for (const x of this.slotNotes(n2)) if (x.type !== 'trace' && overlaps(x.lane, x.width, n.lane, n.width) && this.ovSlot(n1, x)) return true;
    }
    return false;
  }

  /** Identical lane+width presses in a row (each < 0.5 s apart), counting n itself, both directions.
   *  A slot only matches when it holds exactly one press note with the same lane and width. */
  sameRun(n) {
    const a = this.notes;
    const keyAt = (T) => {
      let k = null;
      for (const p of this.slotNotes(T)) { if (p.type === 'trace') continue; if (k !== null) return 'x'; k = p.lane + ':' + p.width; }
      return k;
    };
    const me = n.lane + ':' + n.width;
    let run = 1, t = n.time;
    for (let i = this.lowerBound(n.time - SLOT_EPS) - 1; i >= 0; i--) {
      const p = a[i]; if (p.type === 'trace') continue;
      if (t - p.time >= 0.5) break;
      if (keyAt(p.time) !== me) break;
      run++; t = p.time;
      while (i > 0 && p.time - a[i - 1].time < SLOT_EPS) i--;
    }
    t = n.time;
    for (let i = this.lowerBound(n.time + SLOT_EPS); i < a.length; i++) {
      const p = a[i]; if (p.type === 'trace') continue;
      if (p.time - t >= 0.5) break;
      if (keyAt(p.time) !== me) break;
      run++; t = p.time;
      while (i + 1 < a.length && a[i + 1].time - p.time < SLOT_EPS) i++;
    }
    return run;
  }

  /** Connector crowding: no note within CROWD_GAP of a simultaneous pair may sit in the gap the
   *  pair's connector bar spans (it would read as part of the chord), in either direction. */
  crowds(n) {
    const a = this.notes, t = n.time;
    const lo = this.lowerBound(t - CROWD_GAP), hi = this.lowerBound(t + CROWD_GAP + 1e-9);
    const mine = [];
    for (let i = lo; i < hi; i++) { const p = a[i]; if (p.type !== 'trace' && Math.abs(p.time - t) < SLOT_EPS) mine.push(p); }
    for (let i = lo; i < hi; i++) {
      const p = a[i];
      if (p.type === 'trace' || Math.abs(p.time - t) < SLOT_EPS) continue;
      // p belongs to a pair whose inner gap n would sit in
      for (let k = lo; k < hi; k++) {
        const q = a[k];
        if (q === p || q.type === 'trace' || Math.abs(q.time - p.time) >= SLOT_EPS) continue;
        if (inGap(p, q, n)) return true;
      }
      // n forms a pair with a note in its own slot whose gap p sits in
      for (const q of mine) if (inGap(q, n, p)) return true;
    }
    return false;
  }

  /** A flick needs P.flickPre s of free time before it in its hand zone (left / right half). */
  flickCrowded(n) {
    const a = this.notes, t = n.time, pre = this.P.flickPre, zn = handZone(n);
    if (n.type === 'flick') {
      for (let i = this.lowerBound(t - pre + 1e-6) ; i < a.length && a[i].time < t - SLOT_EPS; i++) {
        const p = a[i]; if (p.type !== 'trace' && (handZone(p) & zn)) return true;
      }
    }
    {
      for (let i = this.lowerBound(t + SLOT_EPS); i < a.length && a[i].time < t + pre - 1e-6; i++) {
        const p = a[i]; if (p.type === 'flick' && (handZone(p) & zn)) return true;
      }
    }
    return false;
  }

  fits(n) {
    const P = this.P, a = this.notes, t = n.time;
    if (n.lane < -1e-6 || n.lane + n.width > LANES + 1e-6) return false;
    let slot = 0;
    let prevT = -Infinity, nextT = Infinity;
    const lo = this.lowerBound(t - 0.45);
    for (let i = lo; i < a.length; i++) {
      const p = a[i];
      const dt = p.time - t;
      if (dt > 0.45) break;
      const ov = overlaps(p.lane, p.width, n.lane, n.width);
      const adt = Math.abs(dt);
      if (adt < SLOT_EPS) { slot++; if (ov) return false; continue; }
      if (adt < SAME_LANE_GAP + M && ov) return false;
      if (p.type === 'flick' && dt < 0 && -dt < FLICK_ROOM + M && overlaps(p.lane, p.width, n.lane, n.width, 1)) return false;
      if (n.type === 'flick' && dt > 0 && dt < FLICK_ROOM + M && overlaps(p.lane, p.width, n.lane, n.width, 1)) return false;
      if (dt < 0 && p.time > prevT) prevT = p.time;
      if (dt > 0 && p.time < nextT) nextT = p.time;
    }
    // consecutive-slot rules (jump distance & jacks), both directions
    for (const st of [prevT, nextT]) {
      if (!Number.isFinite(st)) continue;
      const gap = Math.abs(t - st);
      let minD = Infinity, ov = false;
      for (let i = this.lowerBound(st - SLOT_EPS); i < a.length && a[i].time <= st + SLOT_EPS; i++) {
        const p = a[i];
        minD = Math.min(minD, Math.abs(center(p) - center(n)));
        if (n.type !== 'trace' && p.type !== 'trace' && overlaps(p.lane, p.width, n.lane, n.width)) ov = true;
      }
      if (gap < JUMP_GAP + M && minD > JUMP_DIST) return false;
      // ...and the other way round: every note of the NEXT slot must have a near enough note in ours
      if (st === nextT && gap < JUMP_GAP + M) {
        const mine = this.slotNotes(t);
        for (let i = this.lowerBound(st - SLOT_EPS); i < a.length && a[i].time <= st + SLOT_EPS; i++) {
          const p = a[i];
          let d = Math.abs(center(p) - center(n));
          for (const q of mine) d = Math.min(d, Math.abs(center(p) - center(q)));
          if (d > JUMP_DIST) return false;
        }
      }
      // fast cross-field leaps only as on-beat accents (the later note of the two decides)
      if (gap < FAST_LEAP_GAP && minD >= FAST_LEAP_DIST && n.type !== 'trace' && n.width < 6) {
        let accent = false;
        if (!P.jacks) accent = false;   // Easy / Normal: never
        else if (st === prevT) accent = !!n._onBeat;
        else for (let i = this.lowerBound(st - SLOT_EPS); i < a.length && a[i].time <= st + SLOT_EPS; i++) if (a[i]._onBeat || a[i].width >= 6) accent = true;
        if (!accent) return false;
      }
      if (ov && !P.jacks && gap < SLOW_JACK + M) return false;
      if (ov && P.jacks && gap < P.jackMin + M) return false;
    }
    if (P.flickPre && n.type !== 'trace' && this.flickCrowded(n)) return false;
    if (n.type !== 'trace' && this.jackRun(n)) return false;
    if (n.type !== 'trace' && !this.slotNotes(t).some((p) => p.type !== 'trace') && this.sameRun(n) > (P.sameCap || 4)) return false;
    if (n.type !== 'trace' && this.crowds(n)) return false;
    // holds: bodies are solid, and they occupy a finger
    let active = 0;
    const s = this._s;
    for (const h of this.holds) {
      if (h === n) continue;
      const tail = h.hold[h.hold.length - 1].time;
      if (t > h.time + SLOT_EPS && t <= tail + SLOT_EPS) active++;
      const post = (h.tailFlick ? FLICK_ROOM : SAME_LANE_GAP) + M;
      if (t > h.time + SLOT_EPS && t < tail + post) {
        holdStateAt(h, Math.min(t, tail), s);
        if (overlaps(s.lane, s.width, n.lane, n.width, t > tail && h.tailFlick ? 1 : 0.1)) return false;
      }
    }
    // two contacts per slot (incl. held holds); accent chords on Expert+ may use a third finger
    if (slot + active + 1 > (n._chord && !active ? (P.maxSimul || 2) : 2)) return false;
    if (n.type === 'hold') {
      const tail = n.hold[n.hold.length - 1].time;
      const post = (n.tailFlick ? FLICK_ROOM : SAME_LANE_GAP) + M;
      let both = -Infinity;   // end of a two-hand window (relay hold over the previous one)
      for (const h of this.holds) {
        const ht = h.hold[h.hold.length - 1].time;
        if (h.time < tail + post && ht + 0.06 > t - 0.06) {
          // no overlapping holds, except a relay: the next hold starts on the other hand while the
          // previous one is still sounding, never closer than one lane, and outlives it
          if (!(n._relay && !h.tailFlick && h.time < t - 0.1 && ht < tail - 0.1 && holdsApart(h, n, t, ht, this._s))) return false;
          both = Math.max(both, ht + 0.06);
        }
      }
      for (const p of n.hold) if (p.lane < -1e-6 || p.lane + p.width > LANES + 1e-6) return false;
      // existing notes inside the body
      let lastT = -1, cnt = 0;
      for (let i = this.lowerBound(t + SLOT_EPS); i < a.length && a[i].time < tail + post; i++) {
        const p = a[i];
        holdStateAt(n, Math.min(p.time, tail), s);
        if (overlaps(s.lane, s.width, p.lane, p.width, p.time > tail && n.tailFlick ? 1 : 0.1)) return false;
        if (p.time <= both) return false;   // both hands are busy holding
        if (p.time <= tail + SLOT_EPS) {
          if (Math.abs(p.time - lastT) < SLOT_EPS) { cnt++; if (cnt >= 2) return false; } else { lastT = p.time; cnt = 1; }
          if (p.type === 'hold') return false;
        }
      }
    }
    return true;
  }

  tryPlace(n) {
    const baseLane = n.lane, baseW = n.width;
    const offs = [0, 1, -1, 2, -2, 3, -3, 4, -4, 6, -6];
    if (n.type === 'hold') {
      const base = n.hold.map((p) => p.lane);
      for (const o of offs.slice(0, 7)) {
        let ok = true;
        for (let k = 0; k < base.length; k++) {
          const l = base[k] + o; if (l < 0 || l + n.hold[k].width > LANES) { ok = false; break; }
        }
        if (!ok) continue;
        for (let k = 0; k < base.length; k++) n.hold[k].lane = base[k] + o;
        n.lane = n.hold[0].lane;
        if (this.fits(n)) { this.insert(n); return true; }
      }
      return false;
    }
    // pass 0 keeps the anti-anchor preference (first 3 candidate spots only, so the figure's shape
    // survives); pass 1 is the plain nearest-fit search
    for (let pass = n._anti ? 0 : 1; pass < 2; pass++) {
      for (const w of baseW > 2 ? [baseW, baseW - 1] : [baseW]) {
        const l0 = Math.round(baseLane + (baseW - w) / 2);
        // 2- and 4-wide notes prefer even lanes: they then sit exactly on one / two keys of the
        // 6-key keyboard layout (2 sub-lanes per key); odd lanes stay a fallback
        const grid = (w === 2 || w === 4) && n.type !== 'trace';
        const list = grid ? (l0 % 2 ? EVEN_OFFS_ODD : EVEN_OFFS_EVEN) : offs;
        for (let oi = 0; oi < (pass ? list.length : 3); oi++) {
          const l = l0 + list[oi];
          if (l < 0 || l + w > LANES) continue;
          n.lane = l; n.width = w;
          if (pass === 0 && anchorCount(this, n, 4) >= 2) continue;
          if (this.fits(n) && (n.type === 'trace' || repeatRun(this, n) < MAX_FIGURE)) { this.insert(n); return true; }
        }
      }
    }
    return false;
  }
}

/** Hand zone bits: 1 = left half, 2 = right half, 3 = a wide note spanning both. */
function handZone(n) { return n.width >= 6 ? 3 : center(n) < LANES / 2 ? 1 : 2; }

/** Two holds never come within one lane of each other over [t0, t1]. */
const _hs2 = { lane: 0, width: 0 };
function holdsApart(a, b, t0, t1, s) {
  for (let k = 0; k <= 16; k++) {
    const t = t0 + (t1 - t0) * k / 16;
    holdStateAt(a, t, s); holdStateAt(b, t, _hs2);
    if (overlaps(s.lane, s.width, _hs2.lane, _hs2.width, 1)) return false;
  }
  return true;
}

// candidate lane offsets that try even lanes first (from an odd / even start lane), then the rest
const EVEN_OFFS_ODD = [1, -1, 3, -3, 0, 2, -2, 4, -4, 5, -5, 6, -6];
const EVEN_OFFS_EVEN = [0, 2, -2, 4, -4, 6, -6, 1, -1, 3, -3];

// ---------------------------------------------------------------- music analysis (real beat grid events)
// Every bar gets 16th-step salience from the actual arrangement, so notes land where the music speaks.
const EVENT_WEIGHTS = { lead: 1.0, snare: 0.75, kick: 0.7, chords: 0.45, bass: 0.35, hat: 0.15 };
const TIME_PRIORITY = ['kick', 'snare', 'lead', 'bass', 'chords', 'hat'];
function analyseMusic(events, bars, bpb, beatTime, sections) {
  const lists = {};
  for (const k of Object.keys(EVENT_WEIGHTS)) {
    const arr = Array.isArray(events[k]) ? events[k] : [];
    lists[k] = arr.map((x) => (typeof x === 'number' ? { time: x } : x)).filter((x) => x && Number.isFinite(x.time)).sort((a, b) => a.time - b.time);
  }
  const fx = Array.isArray(events.fx) ? events.fx : [];
  // lead pitch range per section (for pitch-driven motion)
  const secRange = sections.map(() => ({ lo: Infinity, hi: -Infinity }));
  const secIdx = (t) => { let k = 0; for (let i = 0; i < sections.length; i++) if (t >= sections[i].start - 1e-3) k = i; return k; };
  for (const n of lists.lead) if (Number.isFinite(n.midi)) { const r = secRange[secIdx(n.time)]; r.lo = Math.min(r.lo, n.midi); r.hi = Math.max(r.hi, n.midi); }
  const lb = (arr, t) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].time < t) lo = m + 1; else hi = m; } return lo; };
  const S = 4 * bpb;
  let prevMidi = null;
  for (const B of bars) {
    const st = (B.t1 - B.t0) / S;
    const sal = new Float32Array(S), time = new Array(S), pri = new Array(S).fill(99);
    const lead = new Array(S).fill(null), leadDur = new Array(S).fill(0), chordDur = new Float32Array(S);
    const on = new Uint8Array(S), sup = new Uint8Array(S), inst = new Uint8Array(S); // onset (kick/snare/lead), audible support (w>=0.35), instrument bits
    for (let s = 0; s < S; s++) time[s] = beatTime(B.i0 + s / 4);
    for (const k of Object.keys(lists)) {
      const arr = lists[k];
      for (let i = lb(arr, B.t0 - st * 0.5); i < arr.length && arr[i].time < B.t1 - st * 0.5; i++) {
        const ev = arr[i];
        const s = Math.round((ev.time - B.t0) / st);
        if (s < 0 || s >= S || Math.abs(ev.time - time[s]) > st * 0.45) continue;
        let w = EVENT_WEIGHTS[k] * (ev.vel != null ? 0.6 + 0.4 * ev.vel : 1);
        if (k === 'lead') {
          if (lead[s] !== null) continue;
          lead[s] = Number.isFinite(ev.midi) ? ev.midi : null; leadDur[s] = ev.dur || 0;
          if (ev.dur >= st * 4 * 0.9) w += 0.25;
          if (prevMidi !== null && Number.isFinite(ev.midi) && Math.abs(ev.midi - prevMidi) >= 5) w += 0.15;
          if (Number.isFinite(ev.midi)) prevMidi = ev.midi;
        }
        if (k === 'chords' && ev.dur > chordDur[s]) chordDur[s] = ev.dur;
        if (sal[s] > 0 && k === 'hat') w *= 0.5;
        sal[s] += w;
        if (k === 'kick' || k === 'snare' || k === 'lead') on[s] = 1;
        if (EVENT_WEIGHTS[k] >= 0.35) sup[s] = 1;
        inst[s] |= INST_BIT[k];
        const p = TIME_PRIORITY.indexOf(k);
        if (p < pri[s]) { pri[s] = p; if (k !== 'lead' || Math.abs(ev.time - time[s]) < st * 0.3) time[s] = ev.time; }
      }
    }
    B.steps = { sal, time, lead, leadDur, chordDur, stepLen: st, on, sup, inst };
    B.leadRange = secRange[B.sec];
    B.impact = fx.some((f) => /impact|hit|crash/i.test(f.kind || '') && Math.abs(f.time - B.t0) < 0.08);
    B.crash = B.impact || fx.some((f) => /crash/i.test(f.kind || '') && f.time >= B.t0 - 0.08 && f.time < B.t1 - 0.08);
    B.riser = fx.some((f) => /riser|rise|build/i.test(f.kind || '') && f.time <= B.t0 + 0.05 && f.time + (f.dur || 0) >= B.t1 - 0.05);
  }
  // sorted times of everything audible enough to justify a note (weight >= 0.35), and of onsets
  const supT = [], onT = [];
  for (const k of Object.keys(lists)) {
    if (EVENT_WEIGHTS[k] < 0.35) continue;
    for (const x of lists[k]) { supT.push(x.time); if (k === 'kick' || k === 'snare' || k === 'lead') onT.push(x.time); }
  }
  for (const f of fx) if (Number.isFinite(f.time)) supT.push(f.time);
  supT.sort((a, b) => a - b); onT.sort((a, b) => a - b);
  // sustained stems (long bass / reese notes, long lead notes): the only places a hold may MOVE
  const bd0 = bars.length ? (bars[0].t1 - bars[0].t0) / bpb : 0.5;
  const sus = [];
  for (const k of ['bass', 'lead']) for (const x of lists[k]) if ((x.dur || 0) >= bd0 * 0.9) sus.push([x.time, x.time + x.dur]);
  sus.sort((a, b) => a[0] - b[0]);
  const snareT = lists.snare.map((x) => x.time);
  // pad-only bars (no kick / snare): the pad itself carries the hold
  for (const B of bars) B.drumless = !B.steps.inst.some((x) => x & 3);
  return { supT, onT, sus, snareT };
}
const INST_BIT = { kick: 1, snare: 2, lead: 4, bass: 8, chords: 16, hat: 32 };

/** distance (s) from t to the nearest time in sorted array arr */
function nearestTime(arr, t) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < t) lo = m + 1; else hi = m; }
  if (lo >= arr.length) return arr.length ? arr[arr.length - 1] : t;
  if (lo > 0 && t - arr[lo - 1] < arr[lo] - t) return arr[lo - 1];
  return arr[lo];
}
function nearest(arr, t) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < t) lo = m + 1; else hi = m; }
  let d = Infinity;
  if (lo < arr.length) d = arr[lo] - t;
  if (lo > 0) d = Math.min(d, t - arr[lo - 1]);
  return d;
}

/** Rhythm from music salience: choose the n most salient 16th steps under spacing rules. */
// Onsets are the source of truth: a step is a candidate only if something audible starts there.
//   class 0 = onset (kick / snare / lead), class 1 = support only (bass / chord change / fx),
//   class 2 = hat only (allowed inside the fill beats of a phrase end, never elsewhere).
// At least ONSET_REQ of the chosen steps must be onsets (support steps only top up a bar).
const ONSET_REQ = { easy: 0.6, normal: 0.65, hard: 0.8, expert: 0.93, master: 0.93 };
// Each difficulty adds a rhythmic LAYER, not just doubles: Easy/Normal ride the 8th grid sparsely,
// Hard fills straight 8ths, Expert syncopated 8ths (off-8th onsets allowed) + 16th gallops, Master
// adds 16th bursts / breakbeat fills taken from runs of real consecutive onsets (kick-kick-snare,
// snare ghosts, bass + hat pickups).
function buildBarFromSteps(B, n, P, r, fillBeats, maxPer, bpb, diff, hatOk = false, burstN = 0, ghost8 = false, dense = false) {
  const { sal, time, lead, stepLen, on, sup, inst } = B.steps;
  const S = sal.length;
  const grid = diff === 'easy' || diff === 'normal' || diff === 'hard' ? 2 : 1;   // 8th grid up to hard
  let minStep = Math.max(grid, Math.ceil(Math.max(P.minGap, P.baseGap || 0) / stepLen - 0.02));
  if (maxPer <= 1) minStep = Math.max(minStep, 4);
  else if (maxPer === 2) minStep = Math.max(minStep, 2);
  const metricW = diff === 'easy' ? 1.6 : diff === 'normal' ? 1.25 : 1;
  const fill0 = fillBeats > 0 ? Math.max(0, S - Math.min(fillBeats, bpb) * 4) : S;
  const score = new Float32Array(S), cls = new Uint8Array(S);
  const order = [];
  for (let s = 0; s < S; s++) {
    const metric = s === 0 ? 0.6 : s % 8 === 0 ? 0.45 : s % 4 === 0 ? 0.3 : s % 2 === 0 ? 0.12 : 0;
    cls[s] = on[s] ? 0 : sup[s] ? 1 : (inst[s] & INST_BIT.hat) && (s >= fill0 || (hatOk && s % 2 === 0)) ? 2
      // Master rides the implied off-beat 8th between two sounding quarters (a pulse the drums imply)
      : ghost8 && s % 4 === 2 && on[s - 2] && !inst[s - 1] && !inst[s + 1] && (s + 2 >= S || on[s + 2]) ? 2 : 3;
    score[s] = s % grid || cls[s] === 3 ? -1 : sal[s] + metric * metricW + r() * 0.08;
    order.push(s);
  }
  order.sort((a, b) => cls[a] - cls[b] || score[b] - score[a] || a - b);
  const chosen = new Uint8Array(S);
  // dense (Master drops / climaxes): two real onsets may sit a 16th apart when at least one of them
  // is a DRUM hit (kick-kick-snare, lead + snare pickups, the 3-3-2 bass push), so the break's own
  // syncopation is charted as played instead of being quantised onto an even 8th conveyor belt.
  // Gated: at most ~1 such tight pair per 2 beats, strongest onsets first (order is by salience).
  const minOn = dense ? Math.max(1, Math.ceil(P.minGap / stepLen - 0.02)) : minStep;
  const closeCap = dense ? Math.max(1, Math.round(bpb * 0.6)) : 0;
  let close = 0, wasClose = false;
  const free = (s) => {
    wasClose = false;
    for (let d = -minStep + 1; d < minStep; d++) {
      const q = s + d;
      if (q < 0 || q >= S || !chosen[q]) continue;
      const ad = d < 0 ? -d : d;
      if (dense && ad >= minOn && close < closeCap && cls[s] === 0 && on[q] && ((inst[s] & 3) || (inst[q] & 3))) { wasClose = true; continue; }
      return false;
    }
    return true;
  };
  // dense bars may also ride the bass line's own pushes (support onsets) a little more often
  const req = dense ? 0.86 : ONSET_REQ[diff] || 0.7;
  let cnt = 0, nOn = 0;
  for (const s of order) {
    if (cnt >= n) break;
    if (score[s] < 0) continue;
    if (cls[s] > 0 && nOn > 0 && (cnt + 1 - nOn) > nOn * (1 - req) / req) continue; // keep the onset ratio
    if (cls[s] > 0 && nOn === 0 && cnt >= 1) continue;
    if (free(s)) { chosen[s] = 1; cnt++; if (cls[s] === 0) nOn++; if (wasClose) close++; }
  }
  if (fillBeats > 0) {
    // fills ride the drums that are really there (snare rolls / hats), never empty steps
    for (let s = fill0; s < S; s++) if (score[s] >= 0 && cls[s] !== 1 && free(s)) chosen[s] = 1;
  }
  // 16th bursts: runs of consecutive audible 16th steps (any instrument, at least one drum onset
  // inside), taken whole (3..P.burst notes). Ranked by drum content and by landing on a beat.
  const burst = new Uint8Array(S);
  if (burstN > 0 && stepLen >= P.minGap) {
    const runs = [];
    // Master hears the implied 16th groove: an off-16th between two sounding 8ths (sustained lead /
    // bass line, hat pickups) can carry a ghost note inside a run.
    // Expert / Master bursts are cut only from runs of REAL onsets (kick / snare / lead): every
    // note of a stream has something audible starting under it
    const strict = P.burst >= 4;
    const aud = (q) => q >= 0 && q < S && (strict ? !!on[q] : !!inst[q]);
    for (let s = 0; s < S;) {
      if (!aud(s)) { s++; continue; }
      let e = s; while (e + 1 < S && aud(e + 1)) e++;
      // a long sounding stretch is cut into separate figures (3..P.burst notes, each landing on a
      // quarter where possible, with a breath between them) instead of one endless stream
      let hi = e;
      while (hi - s + 1 >= 3) {
        let end = hi;
        for (let q = hi; q >= s + 2; q--) if (q % 4 === 0) { end = q; break; }
        const len = Math.min(P.burst, 3 + Math.floor(r() * (P.burst - 2)));
        const st = Math.max(s, end - len + 1);
        let drums = 0, real = 0; for (let q = st; q <= end; q++) { if (inst[q] & 3) drums++; if (inst[q]) real++; }
        if (end - st + 1 >= 3 && drums >= 1 && real >= Math.ceil((end - st + 1) / 2)) runs.push({ s: st, e: end, w: drums + (end % 4 === 0 ? 1.5 : 0) + (inst[end] & 2 ? 1 : 0) + r() * 0.5 });
        hi = st - 2;
      }
      s = e + 1;
    }
    runs.sort((a, b) => b.w - a.w);
    for (let k = 0; k < Math.min(burstN, runs.length); k++) {
      const R = runs[k];
      let clash = false; for (let q = R.s - 1; q <= R.e + 1; q++) if (q >= 0 && q < S && burst[q]) clash = true;
      if (clash) continue;
      // clear the main layer right next to the burst so the run reads as one figure
      for (let q = R.s - 1; q <= R.e + 1; q++) if (q >= 0 && q < S) chosen[q] = 0;
      for (let q = R.s; q <= R.e; q++) { chosen[q] = 1; burst[q] = 1; }
    }
  }
  const out = [];
  for (let s = 0; s < S; s++) if (chosen[s]) {
    out.push({ idx: B.i0 + s / 4, time: time[s], j: s >> 2, f: (s & 3) / 4, str: s === 0 ? 3 : s % 8 === 0 ? 2 : s % 4 === 0 ? 1 : 0, lead: lead[s], step: s, on: !!on[s], inst: inst[s], burst: !!burst[s],
      close: dense && !burst[s] && minStep > 1 && ((s > 0 && chosen[s - 1] && !burst[s - 1]) || (s + 1 < S && chosen[s + 1] && !burst[s + 1])) });
  }
  return out;
}

// ---------------------------------------------------------------- rhythm
function maxPerBeat(P, bd, triplet) {
  let m = 1;
  if (bd * 0.5 >= P.minGap) m = 2;
  if ((triplet ? bd / 3 : bd * 0.25) >= P.minGap) m = 3;
  if (bd * 0.25 >= P.minGap) m = 4;
  if (m === 4 && bd / 6 >= P.minGap) m = 6;
  return Math.min(m, P.maxPer);
}

const STRONG_ORDERS = { 4: [[0, 2, 1, 3], [0, 2, 3, 1], [0, 3, 2, 1]], 3: [[0, 2, 1], [0, 1, 2]] };
const WEAK_ORDERS = { 4: [[3, 1, 2, 0], [1, 3, 2, 0], [3, 2, 1, 0], [2, 3, 1, 0]], 3: [[2, 1, 0], [1, 2, 0]] };
function orderFor(bpb, strong, r) {
  const tbl = strong ? STRONG_ORDERS : WEAK_ORDERS;
  if (tbl[bpb]) return pick(r, tbl[bpb]);
  const ev = [], od = [];
  for (let i = 0; i < bpb; i++) (i % 2 ? od : ev).push(i);
  return strong ? ev.concat(od) : od.reverse().concat(ev.reverse());
}

/** Returns per-beat arrays of fractional positions. */
function buildBarRhythm(n, bpb, maxPerAll, r, P, bd, triplet, fill) {
  const counts = new Array(bpb).fill(0);
  const maxPer = triplet ? maxPerAll : Math.min(4, maxPerAll); // sextuplets: swing songs, or fills
  if (n <= bpb) {
    const ord = orderFor(bpb, true, r);
    for (let k = 0; k < n; k++) counts[ord[k]] = 1;
  } else {
    counts.fill(1);
    let left = n - bpb;
    const ord = orderFor(bpb, false, r);
    let guard = 0;
    while (left > 0 && guard++ < 64) {
      for (const j of ord) { if (left > 0 && counts[j] < maxPer) { counts[j]++; left--; } }
    }
  }
  if (fill > 0 && maxPer >= 2) {
    for (let k = 0; k < fill; k++) counts[bpb - 1 - k] = Math.max(counts[bpb - 1 - k], k === 0 ? maxPerAll : maxPer);
  }
  const dotOk = bd * 0.25 >= P.minGap;
  const swingOk = bd / 3 >= P.minGap;
  const cells = [];
  for (let j = 0; j < bpb; j++) {
    const c = counts[j];
    const x = r(); // always consume to keep motifs stable
    if (c === 0) cells.push([]);
    else if (c === 1) cells.push(j % 2 === 1 && x < P.syncop * 0.6 && counts[j - 1] > 0 ? [0.5] : [0]);
    else if (c === 2) {
      if (triplet && swingOk) cells.push([0, 2 / 3]);
      else if (dotOk && x < P.syncop) cells.push([0, 0.75]);
      else cells.push([0, 0.5]);
    } else if (c === 3) {
      if (triplet && swingOk) cells.push([0, 1 / 3, 2 / 3]);
      else cells.push(x < 0.5 ? [0, 0.5, 0.75] : x < 0.8 ? [0, 0.25, 0.5] : [0, 0.25, 0.75]);
    } else if (c === 4) cells.push([0, 0.25, 0.5, 0.75]);
    else cells.push([0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6]);
  }
  return cells;
}

// ---------------------------------------------------------------- motion (normalized 0..1 positions)
function motionU(pattern, count, r, span, w, P) {
  const out = new Array(count);
  const S = Math.max(span, 1e-3);
  switch (pattern) {
    case 'stairs': {
      const u0 = r() < 0.5 ? 0 : 1, d = u0 ? -1 : 1, step = (w + (r() < 0.3 ? 1 : 0)) / S;
      for (let k = 0; k < count; k++) out[k] = reflect01(u0 + d * k * step);
      break;
    }
    case 'trill': {
      const ua = 0.15 + 0.7 * r();
      const dl = w + 1 + Math.floor(r() * 2);
      let sg = r() < 0.5 ? -1 : 1;
      let ub = ua + sg * dl / S; if (ub < 0 || ub > 1) ub = ua - sg * dl / S;
      ub = clamp01(ub);
      for (let k = 0; k < count; k++) out[k] = k % 2 ? ub : ua;
      break;
    }
    case 'zigzag': {
      const dz = Math.min(3.1, S / 2) * (0.6 + 0.4 * r());
      const s0 = r() < 0.5 ? 1 : -1;
      for (let k = 0; k < count; k++) {
        const sg = k % 2 ? -s0 : s0;
        out[k] = clamp01(0.5 + (sg * dz + (r() - 0.5) * 1.2) / S);
      }
      break;
    }
    case 'split': {
      const s0 = r() < 0.5 ? 1 : -1;
      const ph = r() * 5;
      for (let k = 0; k < count; k++) {
        const tri = reflect01((ph + (k >> 1) * w) / 5) * 5; // 0..5
        const d = (2 + tri) / 2;
        const sg = k % 2 ? -s0 : s0;
        out[k] = clamp01(0.5 + sg * d / S);
      }
      break;
    }
    case 'jack': {
      const g = P.jackGroup || 2, u0 = r(), d = r() < 0.5 ? -1 : 1;
      const step = (w + 1) / S;
      for (let k = 0; k < count; k++) out[k] = reflect01(u0 + d * Math.floor(k / g) * step);
      break;
    }
    case 'sweep': {
      let u = r(), d = r() < 0.5 ? -1 : 1;
      for (let k = 0; k < count; k++) {
        out[k] = reflect01(u);
        u += d * (w + 1 + Math.floor(r() * 3)) / S;
        if (r() < 0.25) d = -d;
      }
      break;
    }
    case 'glide': { // smooth slide for trace chains: half-sine sweep across the field
      const u0 = r() < 0.5 ? 0.05 : 0.95, u1 = 1 - u0;
      const cyc = 0.7 + r() * 0.3;
      for (let k = 0; k < count; k++) {
        const ph = count > 1 ? k / (count - 1) : 0;
        const q = Math.min(1, ph / cyc);
        out[k] = u0 + (u1 - u0) * (0.4 * q + 0.6 * (0.5 - 0.5 * Math.cos(Math.PI * q)));
      }
      break;
    }
    case 'cross': { // crossover jumps: the hands swap outer lanes (1 <-> 9) on the 8ths, drifting inward
      const s0 = r() < 0.5 ? 0 : 1;
      for (let k = 0; k < count; k++) {
        const outer = ((k + s0) % 2) ? 1 : 0, inward = ((k >> 1) % 3) * 0.08;
        out[k] = outer ? clamp01(0.9 - inward) : clamp01(0.1 + inward);
      }
      break;
    }
    case 'roll': { // 3-point roll: a b c b a b c b (one hand rolling across three spots)
      const sp = (w + 1) / S, u0 = 0.05 + r() * Math.max(0.01, 0.9 - 2 * sp), d = r() < 0.5 ? 1 : -1;
      const base = d > 0 ? u0 : Math.min(1, u0 + 2 * sp);
      const ord = [0, 1, 2, 1];
      for (let k = 0; k < count; k++) out[k] = clamp01(base + d * ord[k % 4] * sp);
      break;
    }
    case 'trill2': { // two-spot trill that walks one notch every 4 notes (never a frozen trill)
      const gap = (w + 2) / S, st = w / S;
      let ua = 0.1 + r() * 0.5, d = r() < 0.5 ? 1 : -1;
      for (let k = 0; k < count; k++) {
        if (k && k % 4 === 0) { ua += d * st; if (ua < 0 || ua + gap > 1) { d = -d; ua += 2 * d * st; } }
        out[k] = clamp01(k % 2 ? ua + gap : ua);
      }
      break;
    }
    case 'wave': { // long sine sweep across the field, one cycle per 8 notes
      const ph = r() * Math.PI * 2, A = 0.36 + 0.08 * r();
      for (let k = 0; k < count; k++) out[k] = clamp01(0.5 + A * Math.sin(ph + (k / 8) * Math.PI * 2));
      break;
    }
    case 'converge': {
      const s = (w + 1) / S;
      const lim = Math.max(1, Math.floor(0.5 / s) + 1);
      for (let k = 0; k < count; k++) {
        const m = (k >> 1) % lim;
        out[k] = k % 2 ? clamp01(1 - m * s) : clamp01(m * s);
      }
      break;
    }
    default: { // melody: persistent random walk
      let u = r(), d = r() < 0.5 ? -1 : 1;
      for (let k = 0; k < count; k++) {
        out[k] = reflect01(u);
        u += d * (w + Math.floor(r() * 2) - (P.jacks ? 1 : 0) + 0.0001) / S;
        if (r() < 0.3) d = -d;
      }
    }
  }
  return out;
}

function laneFromCenter(c, w) { return clamp(Math.round(c - w / 2), 0, LANES - w); }

// ---------------------------------------------------------------- holds
// Moving holds follow the groove, not a free-running sine:
//  * a hold may only move while a sustained stem sounds under it (long bass / reese note, long lead
//    note, or a pad-only bar); elsewhere it is a straight band that simply keeps the note;
//  * its path is a list of beat-quantised WAYPOINTS: turning points sit on snare beats (the real snare
//    events, or beats 2 / 4 of the bar), at most 2 reversals per bar and never closer than 2 beats;
//  * between two waypoints the band eases ('in' away from a turning point, 'out' into the next one),
//    so it sways with the backbeat; every intermediate point is a whole beat (= a trace tick).

/** Fraction of [t0, t1] covered by a sustained stem (sampled at 9 points). */
function sustainCover(C, t0, t1) {
  const S = C.support;
  if (!S) return 1;
  const sus = S.sus;
  let hit = 0;
  for (let k = 0; k <= 8; k++) {
    const t = t0 + (t1 - t0) * k / 8;
    let lo = 0, hi = sus.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (sus[m][0] <= t) lo = m + 1; else hi = m; }
    for (let i = lo - 1; i >= 0 && i >= lo - 12; i--) if (sus[i][1] >= t) { hit++; break; }
  }
  return hit / 9;
}
/** Can a hold over beat indices [i0, i1] move? (sustained stem under most of it, or pad-only bars) */
function curveAllowed(C, i0, i1) {
  if (!C.support) return true;
  const t0 = C.beatTime(i0), t1 = C.beatTime(i1);
  let drumless = true;
  for (const B of C.bars) if (B.t1 > t0 + 1e-3 && B.t0 < t1 - 1e-3 && !B.drumless) { drumless = false; break; }
  return drumless || sustainCover(C, t0, t1) >= 0.55;
}
/** Is absolute beat index idx a snare beat (real snare within 30 ms, else beats 2 / 4)? */
function snareBeat(C, idx) {
  if (Math.abs(idx - Math.round(idx)) > 1e-6) return false;
  if (C.support && C.support.snareT.length) return nearest(C.support.snareT, C.beatTime(idx)) <= 0.03;
  return (((Math.round(idx) - C.phase) % C.bpb) + C.bpb) % C.bpb % 2 === 1;
}
/** Eased knots for a span of n segments between two waypoints. */
const SPAN_KNOTS = { 1: [0, 1], 2: [0, 0.5, 1], 3: [0, 0.22, 0.78, 1], 4: [0, 0.125, 0.5, 0.875, 1] };
function spanEase(n, j) { return n === 1 ? 'out' : j === 0 ? 'in' : j === n - 1 ? 'out' : 'linear'; }
function spanKnot(n, j) {
  const K = SPAN_KNOTS[n];
  if (K) return K[j];
  const u = j / n; return u * u * (3 - 2 * u);
}
/** Path from waypoints [{k, lane}] (k = segment index, first k=0, last k=nseg). */
function pathFromWaypoints(C, headIdx, segB, nseg, w, wps) {
  const lanes = new Array(nseg + 1), eases = new Array(nseg + 1).fill('linear');
  for (let q = 0; q + 1 < wps.length; q++) {
    const A = wps[q], Bw = wps[q + 1], n = Bw.k - A.k;
    for (let j = 0; j < n; j++) {
      lanes[A.k + j] = A.lane + (Bw.lane - A.lane) * spanKnot(n, j);
      eases[A.k + j] = A.lane === Bw.lane ? 'linear' : spanEase(n, j);
    }
  }
  lanes[nseg] = wps[wps.length - 1].lane;
  const hold = [];
  for (let k = 0; k <= nseg; k++) {
    hold.push({ time: C.beatTime(headIdx + k * segB), lane: Math.round(lanes[k] * 2) / 2, width: w, ease: eases[k] });
  }
  hold[nseg].ease = 'linear';
  return hold;
}

function buildHold(C, r, headIdx, L, w, region, shapeSet) {
  const { P } = C;
  const tick = L <= 1 ? L : Math.min(P.tickBeats, L);
  const nseg = Math.max(1, Math.round(L / tick));
  const segB = L / nseg;
  const lo = region[0], hi = region[1] - w; // lane range
  const span = Math.max(0, hi - lo);
  const l0 = lo + Math.round(r() * span);
  let shape = pickKey(r, shapeSet);
  const farLane = () => {
    const dist = Math.min(span, 3 + Math.floor(r() * 4));
    let l1 = l0 + (r() < 0.5 ? -dist : dist);
    if (l1 < lo || l1 > hi) l1 = l0 + (l1 < lo ? dist : -dist);
    return clamp(l1, lo, hi);
  };
  if (shape !== 'straight' && (span < 2 || !curveAllowed(C, headIdx, headIdx + L))) shape = 'straight';
  // snare-beat turning points (whole beats, >= 2 beats apart, not the head / tail)
  const turns = [];
  for (let k = 1; k < nseg; k++) {
    const b = k * segB;
    if (Math.abs(b - Math.round(b)) > 1e-6 || !snareBeat(C, headIdx + b)) continue;
    if (turns.length && b - turns[turns.length - 1] * segB < 2 - 1e-6) continue;
    turns.push(k);
  }
  const wps = [{ k: 0, lane: l0 }];
  if (shape === 'slide') {
    // one move that lands on a snare beat (or the tail): eased in / out over 1-2 beats
    const l1 = farLane();
    const land = turns.length ? turns[Math.min(turns.length - 1, Math.floor(r() * Math.min(2, turns.length)))] : nseg;
    const len = Math.min(land, Math.max(1, Math.round(2 / segB)));
    if (land - len > 0) wps.push({ k: land - len, lane: l0 });
    wps.push({ k: land, lane: l1 });
    if (land < nseg) wps.push({ k: nseg, lane: l1 });
  } else if (shape === 'zig' && turns.length) {
    // sway: reverse on each snare beat, ease between them (<= 2 reversals per bar)
    const l1 = farLane();
    let tgt = l1;
    for (const k of turns) { wps.push({ k, lane: tgt }); tgt = tgt === l1 ? l0 : l1; }
    const lastK = turns[turns.length - 1];
    if (lastK < nseg) wps.push({ k: nseg, lane: nseg - lastK >= Math.round(2 / segB) ? tgt : wps[wps.length - 1].lane });
  } else if (shape === 'drift' || shape === 'zig') {
    wps.push({ k: nseg, lane: farLane() });   // a slant across the whole hold (eased)
  } else wps.push({ k: nseg, lane: l0 });
  const path = pathFromWaypoints(C, headIdx, segB, nseg, w, wps);
  path._shape = shape;
  return path;
}

/** Breakdown hold (pad under it): a slow sway, one reversal per bar on its downbeat, eased between. */
function buildSnake(C, r, headIdx, L, w, region) {
  const { P, bpb } = C;
  const tick = Math.max(1, P.tickBeats);
  const nseg = Math.max(2, Math.round(L / tick));
  const segB = L / nseg;
  const lo = region[0], hi = region[1] - w;
  let a = r() < 0.5 ? lo : hi, b = a === lo ? hi : lo;
  if (!curveAllowed(C, headIdx, headIdx + L)) b = a;
  const wps = [{ k: 0, lane: a }];
  const perBar = Math.max(1, Math.round(bpb / segB));
  for (let k = perBar; k <= nseg; k += perBar) { wps.push({ k, lane: b }); const t = a; a = b; b = t; }
  if (wps[wps.length - 1].k < nseg) wps.push({ k: nseg, lane: wps[wps.length - 1].lane });
  const path = pathFromWaypoints(C, headIdx, segB, nseg, w, wps);
  path._shape = 'snake';
  return path;
}

/** Hold heads are presses: on Expert / Master they sit on a real onset (kick / snare / lead), on the
 *  lower charts on anything audible (bass / chord change too). */
function headList(C) { return C.diff === 'expert' || C.diff === 'master' ? [C.support.onT, 0.012] : [C.support.supT, 0.03]; }
function headOk(C, t) { if (!C.support) return true; const [arr, tol] = headList(C); return nearest(arr, t) <= tol; }
function snapHead(C, path) {
  if (!C.support) return;
  const [arr, tol] = headList(C);
  const st = nearestTime(arr, path[0].time);
  if (Math.abs(st - path[0].time) <= tol && st < path[1].time - 0.05) path[0].time = st;
}

/** Accent layer. 'slam': full-width critical hit on a drop's first beat (narrower fallbacks when
 *  a hold is still sounding); 'flare': half-width critical flick outward on a climax phrase start;
 *  'chord': three-note chord across the field (Expert+, third finger); 'fpair': both hands flick
 *  outward together. Returns true when something was placed. */
function placeAccent(placer, kind, t, P, B) {
  const mk = (lane, width, type, crit, dir) => {
    const n = { type, time: t, lane, width, critical: crit, _cp: crit ? 9 : 0, _onBeat: true, _accent: kind };
    if (type === 'flick') n.dir = dir;
    return n;
  };
  const tryOne = (cands) => {
    for (const c of cands) if (placer.fits(c)) { placer.insert(c); return c; }
    return null;
  };
  if (kind === 'slam') {
    const W = P.slam.w;
    const cands = W >= 12 ? [mk(0, 12, 'tap', true), mk(0, 8, 'tap', true), mk(4, 8, 'tap', true), mk(0, 6, 'tap', true), mk(6, 6, 'tap', true)]
      : W >= 8 ? [mk(2, 8, 'tap', true), mk(0, 8, 'tap', true), mk(4, 8, 'tap', true), mk(3, 6, 'tap', true)]
        : [mk(3, 6, 'tap', true), mk(0, 6, 'tap', true), mk(6, 6, 'tap', true)];
    return !!tryOne(cands);
  }
  if (kind === 'flare') {
    const left = (B.inSec >> 2) % 2 === 0;
    const a = mk(left ? 0 : 6, 6, 'flick', true, left ? 'left' : 'right'), b = mk(left ? 6 : 0, 6, 'flick', true, left ? 'right' : 'left');
    return !!tryOne([a, b, mk(3, 6, 'flick', true, 'up')]);
  }
  if (kind === 'dropF') {
    // Master drop downbeat: both hands flick outward together, gold (or a single gold up-flick)
    const g = [mk(0, 5, 'flick', true, 'left'), mk(7, 5, 'flick', true, 'right')];
    if (g.every((n) => placer.fits(n))) { for (const n of g) placer.insert(n); return true; }
    return !!tryOne([mk(3, 6, 'flick', true, 'up'), mk(0, 12, 'tap', true)]);
  }
  if (kind === 'split') {
    // split jump: both outer quarters at once
    const g = [mk(0, 4, 'tap', false), mk(8, 4, 'tap', false)];
    if (g.every((n) => placer.fits(n))) { for (const n of g) placer.insert(n); return true; }
    return false;
  }
  if (kind === 'wide') {
    const side = (B.inSec >> 2) % 2;
    return !!tryOne([mk(2, 8, 'tap', false), mk(side ? 4 : 0, 8, 'tap', false), mk(side ? 0 : 6, 6, 'tap', false), mk(3, 6, 'tap', false)]);
  }
  const group = kind === 'chord'
    ? [mk(0, 3, 'tap', false), mk(4, 4, 'flick', false, 'up'), mk(9, 3, 'tap', false)]
    : kind === 'chord3'
      ? [mk(1, 2, 'tap', false), mk(5, 2, 'tap', false), mk(9, 2, 'tap', false)]
      : kind === 'fpairIn'
        ? [mk(1, 4, 'flick', false, 'right'), mk(7, 4, 'flick', false, 'left')]
        : [mk(0, 4, 'flick', false, 'left'), mk(8, 4, 'flick', false, 'right')];
  for (const n of group) n._chord = kind === 'chord' || kind === 'chord3';
  // all parts must fit on their own (they never overlap each other) before any is placed
  for (const n of group) if (!placer.fits(n)) return false;
  for (const n of group) { if (!placer.fits(n)) return false; placer.insert(n); }
  return true;
}

// ---------------------------------------------------------------- generation
function generate(C, m) {
  const { P, bars, beatTime, bpb, tStart, tEnd, seed, maxE } = C;
  const placer = new Placer(P);
  const baseNpb = C.target / (C.grid.bpm / 60);
  let carry = 0;
  let prevC = 6;
  const climaxE = Math.max(0.78, maxE - 0.06);
  const holdShapes = C.diff === 'easy' ? { straight: 4, slide: 4, drift: 1 }
    : C.diff === 'normal' ? { straight: 2, slide: 4, zig: 1.5, drift: 1.5 }
      : { straight: 1.2, slide: 4, zig: 2.5, drift: 2 };

  // ---- accent layer first (spectacle moments on downbeats: drop slams, climax flares, chords), so
  // holds and the rhythm layer are built around them instead of blocking them
  const accents = new Map();
  const onsetStrict = C.diff === 'expert' || C.diff === 'master';
  if (P.slam) for (const B of bars) {
    if (B.t1 <= tStart || !B.steps || !(B.steps.on[0] || (B.steps.sup[0] && !onsetStrict))) continue;
    if (!B.steps.on.some((x) => x)) continue;
    const e = Math.min(1, B.e + (B.build ? 0.3 * B.prog : 0));
    const drop = (B.inSec === 0 && e >= 0.65 && e - B.prevE >= 0.15) || !!B.impact;
    const hot = e >= Math.min(0.85, maxE - 0.02) && !B.build;
    // hot sections run an accent cycle per 4-bar phrase (e.g. flare / wide / chord / flick pair);
    // every 8th bar opens with a full-width slam instead of the flare
    const q4 = B.inSec % 4;
    let kind = null;
    if (drop) kind = P.slam.drop || 'slam';
    else if (hot) {
      kind = P.slam.cycle[q4] || null;
      if (kind === 'flare8') kind = B.inSec % 8 === 0 || (q4 === 3 && B.inSec % 8 === 7) ? 'flare' : null;   // once per 8 bars
      else if (kind === 'fpairIn8') kind = B.inSec % 8 === 1 ? 'fpairIn' : 'chord3';
      else if (kind === 'flare' && B.inSec % 8 === 0 && P.slam.w >= 12) kind = 'slam';
      else if (q4 === 0 && B.inSec % 8 === 0 && P.slam.drop) kind = P.slam.drop;
    }
    const t0 = B.steps.time[0];
    if (kind && t0 >= tStart && t0 <= tEnd && placeAccent(placer, kind, t0, P, B)) accents.set(B, t0);
  }
  const accentAt = (t) => { for (const x of accents.values()) if (Math.abs(x - t) < 0.03) return true; return false; };

  for (const B of bars) {
    if (B.t1 <= tStart) continue;
    const e = Math.min(1, B.e + (B.build ? 0.3 * B.prog : 0));   // builds accelerate into the drop
    const bd = (B.t1 - B.t0) / bpb;
    const isPhraseEnd = B.inSec % 4 === 3 || B.last;
    const isBigEnd = B.inSec % 8 === 7 || B.last;
    const climax = e >= climaxE;
    const drop = (B.inSec === 0 && e >= 0.65 && e - B.prevE >= 0.15) || !!B.impact;
    const rise = B.last && B.nextE - e >= 0.15;
    // phrase form A A' B A: bar 2 restates bar 1 shifted two lanes, bar 3 answers with a new figure,
    // bar 4 returns to A; the second half of every 8-bar phrase plays the whole form MIRRORED
    // (left <-> right), and new motifs arrive every 8 bars
    const q4 = B.inSec % 4;
    const mirror = ((B.inSec >> 2) & 1) === 1;
    const shiftA = q4 === 1 ? ((B.inSec >> 3) & 1 ? -2 : 2) : 0;
    const rM = rngFor(seed, 11, B.sec, B.inSec % 2, isPhraseEnd ? 1 : 0, B.inSec % 4 === 3 ? 1 : 0);   // rhythm motif: repeats every 2 bars in a section
    const rMo = rngFor(seed, 13, B.sec, B.inSec >> 3, q4 === 2 ? 1 : 0);                                // motion motif
    const rB = rngFor(seed, 23, B.b);

    // ---- density for this bar
    const shape = Math.max(0.08, 0.25 + 1.5 * Math.pow(e, 1.2) * P.contrast - (P.contrast - 1) * 0.4);
    const maxPer = maxPerBeat(P, bd, B.triplet);
    const tgt = baseNpb * shape * m * bpb + carry;
    const ceil = Math.round(Math.min(4, maxPer) * bpb * clamp(0.3 + 0.85 * e, 0.3, 1)) + (maxPer > 4 ? 2 : 0);
    let n = clamp(Math.round(tgt), 0, Math.min(maxPer * bpb, Math.max(ceil, bpb)));
    carry = clamp(tgt - n, -2, 2);
    // no kick / snare / lead in this bar (pad / fx intro, breakdown): only chord changes, as holds
    const quiet = !!(B.steps && !B.steps.on.some((x) => x));
    if (quiet) { n = Math.min(n, C.diff === 'easy' ? 1 : 2); carry = 0; }
    if ((drop || (climax && B.inSec % 8 === 0)) && n < 1) n = 1;
    const fill = rise ? (P.fillBeats >= 2 && e >= 0.45 ? 2 : P.fillBeats) : (isBigEnd && climax && P.fillBeats >= 2 ? 1 : 0);
    const fillN = maxPer >= 3 || C.diff === 'normal' ? fill : 0;
    let ev = [];
    if (B.steps) {
      const hatOk = C.diff === 'master' ? e >= 0.5 : C.diff === 'expert' ? e >= 0.6 : C.diff === 'hard' ? climax : false;
      const burstN = P.burst && !quiet && e >= (P.burstE || 1) ? (C.diff === 'master' ? (climax ? 6 : e >= 0.7 ? 4 : 2) : (climax ? 2 : 1)) : 0;
      // Master drops / climaxes chart the break's 16th pushes on real drum onsets (see buildBarFromSteps)
      const dense = C.diff === 'master' && !quiet && e >= 0.6;
      ev = buildBarFromSteps(B, n, P, rM, fillN, maxPer, bpb, C.diff, hatOk, burstN, false, dense).filter((x) => x.time >= tStart && x.time <= tEnd);
    } else {
      const cells = buildBarRhythm(n, bpb, maxPer, rM, P, bd, B.triplet, fillN);
      for (let j = 0; j < bpb; j++) for (const f of cells[j]) {
        const time = beatTime(B.i0 + j + f);
        if (time < tStart || time > tEnd) continue;
        ev.push({ idx: B.i0 + j + f, time, j, f, str: f === 0 ? (j === 0 ? 3 : j % 2 === 0 ? 2 : 1) : 0, lead: null });
      }
    }
    if (!ev.length && n === 0) continue;

    const accT = accents.has(B) ? accents.get(B) : null;

    // ---- hold decisions (one per half bar at most; never overlapping). Holds may run on over the
    // next bars (sustained chords / melody); notes keep coming on the free half under accompany holds.
    const barHolds = [];
    const tailFlickBar = climax && isPhraseEnd;
    const half = Math.max(1, Math.floor(bpb / 2));
    const barsLeft = Math.max(0, (B.secLen || 1) - 1 - B.inSec);    // bars after this one in the section
    // breakdown: one long, slowly curving hold carries the first 4 bars (Expert+: one hand holds,
    // the other plays the melody on the free half)
    const breakdown = B.inSec === 0 && e <= 0.45 && B.prevE - e >= 0.25 && !quiet && B.steps;
    if (breakdown && !placer.holdActiveAt(B.t0 + 0.01)) {
      const bars = Math.min(4, 1 + barsLeft);
      const L = bars * bpb;
      const headIdx = B.i0;
      const tailT = beatTime(headIdx + L);
      if (bars >= 2 && B.t0 >= tStart && tailT <= tEnd && headOk(C, B.t0)) {
        const acc = C.diff === 'expert' || C.diff === 'master';
        const side = acc ? (rB() < 0.5 ? -1 : 1) : 0;
        const region = !acc ? [0, LANES] : side < 0 ? [0, 6] : [6, LANES];
        const w = acc ? 2 : C.diff === 'easy' ? 4 : 3;
        const path = buildSnake(C, rB, headIdx, L, w, region);
        snapHead(C, path);
        const h = { type: 'hold', time: path[0].time, lane: path[0].lane, width: w, critical: false, hold: path, tailFlick: false, _acc: acc, _side: side, _post: 0.14, _shape: 'snake' };
        if (placer.tryPlace(h)) barHolds.push(h);
      }
    }
    // relay: the free hand takes a new hold on its own side while the running one still sounds
    // (hand over hand), so the ribbons overlap for a moment and the phrase carries across
    function tryRelay(A, sb0, e) {
      const headIdx = B.i0 + sb0, headT = beatTime(headIdx);
      const at = A.hold[A.hold.length - 1].time;
      const over = (at - headT) / bd;                       // beats both hands hold
      if (over < 0.45 || over > (C.diff === 'master' ? 1.05 : 2.05)) return;   // Master keeps both hands busy only briefly
      if (rB() >= P.relay * (e >= climaxE - 0.1 ? 0.3 : 1)) return;   // rare in the climax (it pauses the stream)
      if (headT < tStart || accentAt(headT)) return;
      if (!headOk(C, headT)) return;
      let L = Math.ceil(over) + (e < 0.6 ? bpb * (rB() < 0.5 ? 2 : 1) : bpb);
      L = Math.min(L, bpb * (1 + Math.min(barsLeft, 2)) - sb0);
      if (accentAt(beatTime(headIdx + L))) L -= 0.5;
      if (L < over + 1 || beatTime(headIdx + L) > tEnd) return;
      const side = -A._side, region = side < 0 ? [0, 6] : [6, LANES];
      const w = Math.min(pickW(rB, P.holdWidths), 3);
      const path = buildHold(C, rB, headIdx, L, w, region, holdShapes);
      snapHead(C, path);
      const h = { type: 'hold', time: path[0].time, lane: path[0].lane, width: w, critical: false, hold: path, tailFlick: false, _acc: true, _side: side, _post: 0.14, _relay: true, _shape: path._shape };
      if (placer.tryPlace(h)) { A._relayed = true; barHolds.push(h); }
    }
    for (let hb = 0; hb < 2 && n >= 1 && !drop; hb++) {
      const sb0 = hb * half;
      const act = placer.holdActiveAt(beatTime(B.i0 + sb0) + 0.01);
      if (act) {
        if (P.relay && act._side && !act._relayed && !act.tailFlick && !quiet) tryRelay(act, sb0, e);
        continue;
      }
      let pH = quiet ? 0.95 : P.holdChance * (1.25 - 0.55 * e) * (hb ? 0.8 : 1);
      if (B.steps) {
        const { leadDur, chordDur } = B.steps;
        for (let s = sb0 * 4; s < (sb0 + half) * 4; s++) if (leadDur[s] >= bd * 0.9) { pH = Math.min(0.9, pH * (C.diff === "easy" ? 1.25 : 1.8)); break; }
        if (e < 0.6 && chordDur[sb0 * 4] >= bd * bpb * 0.9) pH = Math.min(0.9, pH * 1.4);   // chord change: a pad to hold
      }
      if (tailFlickBar && hb === 1) pH = Math.max(pH, P.climaxHold);
      if (rB() >= pH) continue;
      let L = Math.max(1, Math.round(pick(rB, P.holdSecs) / bd));   // musical length in seconds -> beats
      let sb = sb0;
      // a chord change in a calm section: hold the pad for 1-2 bars (it moves with the next chord)
      if (B.steps && e < 0.6 && B.steps.chordDur[sb0 * 4] >= bd * bpb * 0.9 && C.diff !== 'easy') {
        L = Math.max(L, bpb * (rB() < 0.45 ? 2 : 1));
      } else if (e < 0.4 && rB() < 0.5) L = Math.min(L * 2, bpb * 2);
      // prefer a sustained melody note in this half bar: hold it (at least) for its real length
      if (B.steps && !(tailFlickBar && hb === 1)) {
        const { leadDur } = B.steps;
        for (let s = sb0 * 4; s < (sb0 + half) * 4; s += C.diff === 'easy' || C.diff === 'normal' ? 2 : 1) {
          if (leadDur[s] >= bd * 0.9) { sb = s / 4; L = Math.max(clamp(Math.round((leadDur[s] / bd) * 2) / 2, 1, bpb * 2), L); break; }
        }
        // driving sections (Hard+): a hold lasts as long as the sustained sound under it, at most a bar
        // unless the stem really sounds longer — long free-running holds would ignore the groove
        if (C.support && e >= 0.6 && P.jacks) {
          const t0 = beatTime(B.i0 + sb);
          let susEnd = t0;
          for (const iv of C.support.sus) { if (iv[0] > t0 + 0.03) break; if (iv[1] > susEnd && iv[0] >= t0 - 2) susEnd = Math.max(susEnd, iv[1]); }
          const susB = Math.round(((susEnd - t0) / bd) * 2) / 2;
          L = Math.min(L, Math.max(bpb, susB));
        }
      }
      if (tailFlickBar && hb === 1) { L = Math.min(L, bpb); sb = bpb - L; }
      // Easy / Normal in driving sections: a hold is a short gesture (<= 2 beats, ~1 s at most), never a
      // 2-3 s rest while the drums run — long pads stay for the calm sections
      if (!P.jacks && e >= 0.5 && !quiet) L = Math.min(L, Math.max(1, Math.min(2, Math.round(1.05 / bd))) + (C.diff === 'normal' && e < 0.8 ? 1 : 0));
      const maxL = bpb * (1 + Math.min(barsLeft, e < 0.6 ? 2 : 1)) - sb;   // never past the section end
      if (L > maxL) L = maxL;
      if (accentAt(beatTime(B.i0 + sb + L))) L -= 0.5;          // release before an accent, not on it
      const headIdx = B.i0 + sb;
      const headT = beatTime(headIdx), tailT = beatTime(headIdx + L);
      if (headT < tStart || tailT > tEnd || L < 1) continue;
      if (accentAt(headT)) continue;
      if (!headOk(C, headT)) continue;   // heads only where the music speaks
      // long holds always leave a hand free on Hard+ (one hand holds, the other keeps playing)
      const accompany = (L > half && P.accompany >= 0.7) || (C.diff === 'normal' && L > 2 && e >= 0.45) || rB() < P.accompany * (0.5 + e);
      const w = pickW(rB, P.holdWidths);
      let side = 0, region = [0, LANES];
      if (accompany) { side = rB() < 0.5 ? -1 : 1; region = side < 0 ? [0, 6] : [6, LANES]; }
      const path = buildHold(C, rB, headIdx, L, Math.min(w, region[1] - region[0]), region, holdShapes);
      snapHead(C, path);   // head exactly on the audible onset (swing / humanised lead), not the grid
      const h = {
        type: 'hold', time: path[0].time, lane: path[0].lane, width: path[0].width,
        critical: false, hold: path, tailFlick: tailFlickBar && hb === 1 && rB() < 0.85,
        _acc: accompany, _side: side, _post: 0.14, _shape: path._shape,
      };
      if (h.tailFlick) {
        const dl = path[path.length - 1].lane - path[path.length - 2].lane;
        const pc = path[path.length - 1].lane + path[path.length - 1].width / 2;
        h.dir = Math.abs(dl) >= 1 ? (dl > 0 ? 'right' : 'left') : rB() < 0.5 ? 'up' : pc < LANES / 2 ? 'left' : 'right';
        h._post = 0.22;
      }
      const D = globalThis.__chartDebug; if (D) D.holdTry++;
      if (!placer.tryPlace(h)) continue;
      if (D) D.holdOk++;
      barHolds.push(h);
    }
    const hold = barHolds.length ? barHolds[0] : null;
    // any placed hold (this bar's or one carried over) covering t, including its release room;
    // the one that sounds longest wins (after a relay the free hand is the other one)
    const holdCovering = (t) => {
      let best = null, bt = -Infinity;
      for (const h of placer.holds) {
        const ht = h.hold[h.hold.length - 1].time;
        if (t >= h.time - SLOT_EPS && t <= ht + (h._post || 0.14) && ht > bt) { best = h; bt = ht; }
      }
      return best;
    };

    // ---- motion
    const dens = ev.length / bpb;
    const minEvGap = ev.reduce((g, x, i) => (i ? Math.min(g, x.time - ev[i - 1].time) : g), Infinity);
    const tier = dens >= 2.5 ? 'high' : dens >= 1.25 ? 'mid' : 'low';
    const gx = P.jacks && GENRE_PATTERNS[C.genre] ? GENRE_PATTERNS[C.genre][tier] : null;
    let pattern = pick(rMo, gx ? P.patterns[tier].concat(gx) : P.patterns[tier]);
    if ((pattern === 'roll' || pattern === 'trill2') && minEvGap < JUMP_GAP) pattern = 'stairs';
    if (pattern === 'jack' && (!P.jacks || minEvGap < P.jackMin)) pattern = 'stairs';
    if (pattern === 'converge' && minEvGap < JUMP_GAP) pattern = 'melody';
    let w = pickW(rMo, P.widths);
    if (pattern === 'sweep') w = Math.min(P.maxWidth, w + (C.diff === 'master' || C.diff === 'expert' ? 1 : 2));
    const leadHits = ev.reduce((a, x) => a + (x.lead != null ? 1 : 0), 0);
    const R0 = B.leadRange;
    const hasPitch = !!(R0 && R0.hi > R0.lo);
    // trace chains ride the lead melody: only in bars with a sung line (>= 3 lead notes)
    const traceBar = P.trace > 0 && dens >= 1.25 && !hold && (!B.steps || (hasPitch && leadHits >= 3)) && rB() < P.trace * (0.5 + e);
    if (traceBar) { pattern = 'glide'; w = Math.min(w, 3); }
    let u;
    const master = C.diff === 'master';
    // Master's own skeleton: DUAL layer — one hand plays the drums (kick outside, snare inside), the
    // other plays the lead by pitch on its half; where both sound together it is a two-hand chord.
    // The hands swap sides every 8 bars. (Expert keeps the single-line pitch / pattern mapping.)
    const drumHits = ev.reduce((a, x) => a + (x.inst & 3 ? 1 : 0), 0);
    const dual = master && !traceBar && hasPitch && leadHits >= 2 && drumHits >= 2 && e >= 0.45 && rMo() < 0.7;
    let dualC = null, dualP = null, dualQ = null;
    if (dual) {
      pattern = 'dual';
      w = 2;
      const leadRight = ((B.inSec >> 3) + B.sec) % 2 === 0;
      const lead0 = leadRight ? 6 : 0, drum0 = leadRight ? 0 : 6;
      const pr = Math.max(5, R0.hi - R0.lo);
      // the drum hand walks a figure over its half (kicks on the figure, snares one notch further in),
      // continuing across the bar pair so A and A' differ; never a pinned jack
      const fig = pick(rMo, DRUM_FIGS);
      const dpos = (di, snare) => { const v = Math.min(5, fig[di % fig.length] + (snare ? 1 : 0)); return leadRight ? v : LANES - v; };
      const pitchC = (m) => { const q = clamp01((m - R0.lo) / pr); return lead0 + 1 + 4 * q; };
      let lastLead = lead0 + 3, di = (B.inSec & 1) * 2, lastMidi = null, alt = 1;
      dualC = ev.map(() => 0); dualP = ev.map(() => null); dualQ = ev.map(() => null);
      ev.forEach((x, k) => {
        const drum = x.inst & 3, snare = (x.inst & 2) && !(x.inst & 1);
        const dc = drum ? dpos(di, snare) : null;
        if (drum) dualQ[k] = (Math.min(5, fig[di % fig.length] + (snare ? 1 : 0)) - 1) / 4;
        if (drum) di++;
        if (x.lead != null) {
          let lc = pitchC(x.lead);
          // a repeated pitch steps aside (2 lanes, alternating) instead of hammering one spot
          if (lastMidi !== null && x.lead === lastMidi) { lc = clamp(lastLead + alt * 2, lead0 + 1, lead0 + 5); alt = -alt; }
          lastLead = lc; lastMidi = x.lead;
          dualC[k] = lc;
          // drums + melody together: a chord on strong beats / snares (not on every quarter)
          if (drum && e >= 0.6 && (x.str >= 2 || (x.inst & 2) || (climax && x.str >= 1 && (di & 1) === 0))) dualP[k] = dc;
        } else dualC[k] = dc != null ? dc : (drum0 + lastLead - lead0);
      });
      u = dualC.map((c) => clamp01((c - w / 2) / (LANES - w)));
    } else if (traceBar && hasPitch && leadHits >= 3) {
      // trace chains follow the lead's pitch contour directly: lane = map(pitch, low..high, 1..10)
      pattern = 'glide';
      const pr = Math.max(5, R0.hi - R0.lo);
      let lastC = 6;
      u = ev.map((x) => {
        if (x.lead != null) lastC = 1 + 9 * clamp01((x.lead - R0.lo) / pr);
        return clamp01((lastC - w / 2) / (LANES - w));
      });
    } else if (!traceBar && hasPitch && leadHits >= Math.max(2, ev.length * 0.4) && rMo() < (master ? 0.35 : tier === 'high' ? 0.6 : 0.8)) {
      // melody contour drives position: the section's pitch range maps onto the field (higher pitch
      // = further right), so the hands visibly trace the tune and repeated melodies repeat the chart;
      // steps are limited to 4 lanes so the line stays connected. Repeated pitches alternate a small
      // step; drum-only hits answer on the other side of the hand (call / response).
      pattern = 'pitch';
      const half = w / 2, lo = half, hi = LANES - half;
      const pr = Math.max(5, R0.hi - R0.lo);
      let cc = clamp(prevC, lo, hi), last = null, alt = rMo() < 0.5 ? 1 : -1, dir = alt;
      u = ev.map((x) => {
        let pos = cc;
        if (x.lead != null) {
          const tgtC = lo + (hi - lo) * clamp01((x.lead - R0.lo) / pr);
          if (last != null && x.lead === last) { pos = cc + dir * Math.max(1, w - 1); dir = -dir; }
          else { pos = cc + clamp(tgtC - cc, -4, 4); dir = tgtC >= cc ? 1 : -1; }
          last = x.lead;
          if (pos < lo || pos > hi) { pos = 2 * (pos < lo ? lo : hi) - pos; dir = -dir; }
          cc = clamp(pos, lo, hi); pos = cc;
        } else {
          pos = cc + alt * (w + 1); alt = -alt;
          if (pos < lo || pos > hi) pos = cc - (pos - cc);
          pos = clamp(pos, lo, hi);
        }
        return LANES - w > 0 ? clamp01((pos - half) / (LANES - w)) : 0.5;
      });
    } else u = motionU(pattern, ev.length, rMo, LANES - w, w, P);

    // trace notes come in slide CHAINS (3..7 notes, head tap + traces) along the lead line, never as
    // lone off-beat diamonds; with a real arrangement only lead notes become traces
    const traceMask = new Uint8Array(ev.length);
    const chainShaped = new Uint8Array(ev.length);
    if (traceBar) {
      const link = (x) => !B.steps || x.lead != null;
      for (let k = 0; k < ev.length;) {
        let j = k; while (j + 1 < ev.length && ev[j + 1].time - ev[j].time <= bd * 0.55 + 1e-3 && link(ev[j + 1])) j++;
        if (j - k + 1 >= 3) {
          const e2 = Math.min(j, k + 6);
          for (let q = k + 1; q <= e2; q++) traceMask[q] = 1;
          shapeChain(k, e2);
        }
        k = j + 1;
      }
    }
    // A trace chain is ONE gesture the finger can follow: the melody's overall shape over the chain
    // (rise / fall / arch / valley) drawn as a smooth eased slide of 3-6 lanes, <= ~1.6 lanes per
    // note, instead of mapping every pitch to its own lane (which zig-zags 2-4 lanes per half beat).
    function shapeChain(k0, k1) {
      const n = k1 - k0 + 1, half = w / 2, lo = half + 0.5, hi = LANES - half - 0.5;
      const pr = hasPitch ? Math.max(5, R0.hi - R0.lo) : 12;
      const pitch = [];
      let last = null;
      for (let q = k0; q <= k1; q++) { if (ev[q].lead != null) last = ev[q].lead; pitch.push(last); }
      const p0 = pitch.find((x) => x != null) ?? 0, pN = pitch[n - 1] ?? p0;
      let pMax = -Infinity, pMin = Infinity, iMax = 0, iMin = 0;
      pitch.forEach((x, i) => { if (x == null) return; if (x > pMax) { pMax = x; iMax = i; } if (x < pMin) { pMin = x; iMin = i; } });
      let kind, dir;
      if (pN - p0 >= 2) { kind = 'line'; dir = 1; }
      else if (p0 - pN >= 2) { kind = 'line'; dir = -1; }
      else if (pMax - p0 >= 3 && iMax > 0 && iMax < n - 1) { kind = 'arch'; dir = 1; }
      else if (p0 - pMin >= 3 && iMin > 0 && iMin < n - 1) { kind = 'arch'; dir = -1; }
      else { kind = 'line'; dir = prevC < LANES / 2 ? 1 : -1; }
      const span = Math.abs(kind === 'line' ? pN - p0 : (dir > 0 ? pMax - p0 : p0 - pMin));
      const A = clamp(Math.round(3 + 3 * span / pr + (n - 3) * 0.5), 3, Math.min(6, Math.round(1.6 * (n - 1))));
      // start where the pitch sits, then pull the start back so the whole gesture fits the field
      let c0 = hasPitch ? 1 + 10 * clamp01((p0 - R0.lo) / pr) : prevC;
      const reach = dir * A;
      if (c0 + reach > hi) c0 = hi - reach; if (c0 + reach < lo) c0 = lo - reach;
      c0 = clamp(c0, lo, hi);
      for (let i = 0; i < n; i++) {
        const f = n > 1 ? i / (n - 1) : 0;
        const g = kind === 'line' ? 0.5 - 0.5 * Math.cos(Math.PI * f) : Math.sin(Math.PI * f);
        const c = clamp(c0 + reach * g, lo, hi);
        u[k0 + i] = LANES - w > 0 ? clamp01((c - half) / (LANES - w)) : 0.5;
        chainShaped[k0 + i] = 1;
      }
    }
    let bDir = 1, bC = 6, bK = 0, bZig = false, barPairs = 0, placedK = -1, bFig = 'alt', bA = 0;
    for (let k = 0; k < ev.length; k++) {
      const E = ev[k];
      // a trace chain always hangs off a placed head (tap) or the previous trace: if the link before
      // it was dropped, this note becomes the chain's new head
      if (traceMask[k] && placedK !== k - 1) traceMask[k] = 0;
      if (accT !== null && Math.abs(E.time - accT) < 0.03) continue;   // the accent owns this beat
      const bh = holdCovering(E.time);
      const during = !!bh;
      const otherHold = false;
      if (quiet && (barHolds.length || k > 0)) continue;   // pad / fx bars: a held chord, nothing else
      if (during) {
        if (!bh._acc) continue;
        if (C.diff === 'normal' && E.f !== 0) continue;
        if (Math.abs(E.time - bh.time) < SLOT_EPS && C.diff === 'normal') continue;
      }
      const pitched = pattern === 'pitch' || pattern === 'dual' || (traceBar && hasPitch);
      let uu = u[k];
      if (!pitched && !chainShaped[k]) {
        if (shiftA && LANES - w > 0) uu = reflect01(uu + shiftA / (LANES - w));
        if (mirror) uu = 1 - uu;
      }
      let ww = w;
      if (C.diff === 'easy' && E.str >= 2 && rB() < 0.35) ww = Math.min(P.maxWidth, w + 1);
      else if (pattern !== 'dual' && E.str >= 2 && E.inst && (E.inst & 3) && rB() < 0.4) ww = Math.min(P.maxWidth, w + 1);   // kick/snare downbeats read heavier
      let region = [0, LANES];
      if (during) region = bh._side < 0 ? [6, LANES] : [0, 6];
      ww = Math.min(ww, during ? 3 : region[1] - region[0]);   // the free hand keeps room to move
      let c = region[0] + ww / 2 + uu * (region[1] - region[0] - ww);
      if (dual && !during) c = dualC[k];
      else if (dual) {
        // one hand holds: the free hand keeps the dual roles inside its half (kick out, snare in,
        // lead by pitch), alternating two snare spots so a roll never turns into a jack
        const q = E.lead != null ? clamp01((E.lead - R0.lo) / Math.max(5, R0.hi - R0.lo)) : dualQ[k] != null ? 0.1 + 0.8 * dualQ[k] : (k % 2 ? 0.55 : 0.85);
        const inner = bh._side < 0 ? q : 1 - q;   // 'in' = toward the field centre
        c = region[0] + ww / 2 + (bh._side < 0 ? inner : 1 - inner) * (region[1] - region[0] - ww);
      }
      // 16th bursts read as one figure: a staircase (or 2-up-1-back zig) of narrow notes that
      // starts next to where the hand is and walks across the field
      const inBurst = E.burst && !traceMask[k] && !(k > 0 && traceMask[k - 1]);
      const burstCont = inBurst && k > 0 && ev[k - 1].burst && E.step - ev[k - 1].step === 1;
      const burstMore = inBurst && k + 1 < ev.length && ev[k + 1].burst && ev[k + 1].step - E.step === 1;
      if (inBurst && master && !during) {
        // Master streams are HAND-ALTERNATION: 2-wide notes swapping left / right every 16th, each hand
        // stepping between two inner positions (never more than 4 lanes between consecutive notes)
        ww = 2;
        if (!burstCont) {
          bFig = pickKey(rB, BURST_FIGS[C.genre] || BURST_FIGS.pop);
          bK = 0; bDir = prevC < LANES / 2 ? 1 : -1;
          bA = bFig === 'alt' ? (prevC < LANES / 2 ? 1 : 0) + (rB() < 0.5 ? 4 : 0)
            : bFig === 'stair' ? (bDir > 0 ? 2 : LANES - 2)
              : bFig === 'roll' ? (bDir > 0 ? 2 + Math.floor(rB() * 2) : LANES - 2 - Math.floor(rB() * 2))
                : (bDir > 0 ? 2 : LANES - 6);
        } else bK++;
        if (bFig === 'alt') c = ALT_WAVE[(bA + bK) % ALT_WAVE.length];
        else {
          const refl = (x, lo, hi) => { const L = hi - lo, m = (((x - lo) % (2 * L)) + 2 * L) % (2 * L); return lo + (m > L ? 2 * L - m : m); };
          if (bFig === 'stair') c = refl(bA + bDir * 2 * bK, 1, LANES - 1);                    // 2 lanes per 16th, turning at the rail
          else if (bFig === 'roll') c = bA + bDir * 3 * [0, 1, 2, 1][bK % 4];                // a-b-c-b roll, 3 lanes apart
          else c = refl(bA + bDir * 2 * Math.floor(bK / 4), 1, LANES - 5) + (bK % 2 ? 4 : 0); // trill walking a notch every 4
        }
      } else if (inBurst) {
        ww = Math.min(ww, during ? 2 : 3);
        const lo = region[0] + ww / 2, hi = region[1] - ww / 2;
        if (!burstCont || bC < lo || bC > hi) {
          bDir = prevC < (lo + hi) / 2 ? 1 : -1; bK = 0; bZig = !during && rB() < 0.35;
          bC = clamp(prevC + bDir * ww, lo, hi);
        } else {
          bK++;
          const d = bZig && bK % 3 === 2 ? -1 : 1;
          let nc = bC + bDir * d * ww;
          if (nc < lo || nc > hi) { bDir = -bDir; nc = bC + bDir * d * ww; }
          bC = clamp(nc, lo, hi);
        }
        c = bC;
      }

      const nextT = k + 1 < ev.length ? ev[k + 1].time : B.t1;
      const isLast = k === ev.length - 1;
      const note = { type: 'tap', time: E.time, lane: 0, width: ww, critical: false, _onBeat: E.f === 0 };
      if (traceMask[k]) { note.type = 'trace'; note.width = Math.min(ww, 3); note._pat = 'trace-chain'; }
      else if (inBurst) note._pat = master && !during ? 'stream-' + bFig : 'burst16';
      else if (E.close) note._pat = 'push16';
      else note._pat = during ? 'hold+' + pattern : pattern;

      // accents
      const crit = (drop && E.str === 3) || (climax && B.inSec % 8 === 0 && E.str === 3 && rB() < 0.8);
      if (crit) { note.critical = true; note.width = Math.min(P.maxWidth, ww + P.critAdd); }
      note._cp = B.inSec === 0 && k === 0 && E.str === 3 && e >= 0.45 ? 4 : B.inSec % 4 === 0 && k === 0 && E.str === 3 && climax ? 2 : 0;
      const gapNext = nextT - E.time, gapPrev = k ? E.time - ev[k - 1].time : 1;
      if (note.type !== 'trace' && !quiet && !burstMore && gapNext >= Math.min(P.flickGap, 0.08)) {
        const phraseFlick = isPhraseEnd && isLast && rB() < (isBigEnd ? 1 : P.flickPhrase);
        const okGap = gapNext >= P.flickGap;
        // Master: flicks are accents — snare / crash hits after a breath, never mid-stream
        const accentFlick = okGap && E.str >= 1 && (!master || ((!B.steps || (E.inst & 2) || E.str >= 2) && gapPrev >= 0.22)) && rB() < P.flickRate * (0.3 + e) * (k === 0 ? 0.5 : 1);
        const burstEnd = !master && okGap && k > 1 && gapNext >= gapPrev * 1.9 && rB() < 0.25;  // end of a stream burst
        if (phraseFlick || accentFlick || burstEnd) {
          note.type = 'flick';
          // lateral flicks follow the hand (flick away from the previous note); 'up' is kept for
          // phrase ends, accents and the odd surprise so direction reading stays a skill
          const dc = c - prevC;
          // (big phrase ends alternate: 'up' on every other one, outward on the rest)
          const upF = (phraseFlick && isBigEnd && (C.diff === 'easy' || (B.inSec >> 3) % 2 === 0)) || crit || rB() < (C.diff === 'easy' ? 0.5 : 0.2);
          note.dir = upF ? 'up' : Math.abs(dc) >= 0.5 ? (dc > 0 ? 'right' : 'left') : (c < LANES / 2 ? 'left' : 'right');
          if (phraseFlick && isBigEnd) note._cp = Math.max(note._cp, 3);
          if (P.flickW) note.width = clamp(note.width, P.flickW[0], P.flickW[1]);   // a swipe target, not a sliver
        }
      }
      note.lane = laneFromCenter(c, note.width);
      // anti-anchor: a spot already used twice in the last 4 presses (a pinned melody note, a drum
      // spot) steps 2 lanes aside, so no 8-note window is dominated by one position
      // anti-anchor: the placer avoids a spot already used twice in the last 4 presses (a pinned
      // melody note, a drum spot), so no 8-note window is dominated by one position
      if (note.type !== 'trace' && !note.critical && !inBurst) note._anti = true;
      // trills / two-column ladders / jacks are capped (the placer refuses a 7th repeat): when a
      // figure is about to run out, break it with a real move rather than a 1-lane nudge
      if (note.type !== 'trace' && repeatRun(placer, note) >= MAX_FIGURE) {
        const sg = center(note) < LANES / 2 ? 1 : -1;
        note.lane = clamp(note.lane + sg * (note.width + 1), 0, LANES - note.width);
      }
      if (!placer.tryPlace(note)) {
        if (note.type !== 'flick') continue;
        note.type = 'tap'; delete note.dir; note.width = Math.min(note.width, ww); note.lane = laneFromCenter(c, note.width);
        if (!placer.tryPlace(note)) continue;
      }
      placedK = k;
      prevC = center(note);

      // simultaneous pair
      const stacked = E.inst ? ((E.inst & 1) + ((E.inst >> 1) & 1) + ((E.inst >> 2) & 1)) : 0;   // kick+snare+lead together
      const pairRoom = crit || drop || barPairs < (P.jumpCap || 1) * Math.max(4, ev.length);   // jumps stay an accent
      const dualPair = dual && !during && dualP[k] != null && note.type !== 'trace';
      const wantPair = dualPair || pairRoom && !burstMore && !(inBurst && burstCont && !burstMore && E.str < 1) && !quiet && !during && !otherHold && note.type !== 'trace' && ((E.str >= 2 && (
        (crit && C.diff !== 'easy') ||
        rB() < P.pairChance * (0.35 + e) * (isLast && isPhraseEnd ? 2 : 1)))
        || (P.pairStack && stacked >= 2 && e >= 0.5 && rB() < P.pairStack * e));
      if (wantPair) {
        // offset chords instead of mirror doubles: the partner sits a few lanes away on the open side
        // (sometimes the other side, rarely the mirror), so pairs build shapes rather than a V
        const cc = center(note), x = rB();
        const sh = note.width + 1 + Math.floor(rB() * 3);
        let side = cc < LANES / 2 ? 1 : -1;
        if (x < 0.25 && cc - sh - note.width / 2 >= 0 && cc + sh + note.width / 2 <= LANES) side = -side;
        let c2 = x > 0.85 ? LANES - cc : cc + side * sh;
        if (Math.abs(c2 - cc) < note.width + 1) c2 = cc + side * (note.width + 2);
        if (dualPair) c2 = dualP[k];   // the drum hand on its own side
        const p2 = { type: note.type === 'trace' ? 'tap' : note.type, time: note.time, lane: 0, width: note.width, critical: note.critical };
        p2.lane = laneFromCenter(c2, p2.width);
        if (p2.type === 'flick') {   // flick pairs: both hands flick outward
          const left = center(p2) < center(note);
          p2.dir = left ? 'left' : 'right';
        }
        if (placer.tryPlace(p2)) {
          barPairs++;
          if (p2.type === 'flick') { const l = center(p2) < center(note); p2.dir = l ? 'left' : 'right'; note.dir = l ? 'right' : 'left'; }
        }
      }
    }
  }

  // ---- finale: last slot becomes critical, ends with a flick
  const notes = placer.notes;
  if (notes.length) {
    const lastT = notes[notes.length - 1].time;
    for (let i = notes.length - 1; i >= 0 && notes[i].time > lastT - SLOT_EPS; i--) {
      const n = notes[i];
      n.critical = true;
      if (n.type === 'hold') { n.tailFlick = true; n.dir = n.dir || 'up'; }
      else if (n.type !== 'flick') { n.type = 'flick'; n.dir = 'up'; }
    }
    assignCriticals(notes);
  }
  return notes;
}

// hand-alternation stream centres (left on even steps, right on odd): a slow wave, <= 4 lanes per move
const ALT_WAVE = [3, 7, 5, 9, 5, 7, 3, 7];
const MAX_FIGURE = 6;   // max notes in one repeating two-position figure (trill / ladder / jack)
/** Length (in notes) of the repeating figure that `n` would extend: slot k repeats slot k-2. */
function repeatRun(placer, n) {
  const a = placer.notes, keys = [], times = [];
  for (let i = placer.lowerBound(n.time - SLOT_EPS) - 1; i >= 0 && keys.length < MAX_FIGURE + 2; i--) {
    const p = a[i];
    if (p.type === 'trace') continue;
    const L = times.length - 1;
    if (L >= 0 && times[L] - p.time < SLOT_EPS) { keys[L] = keys[L] + '|' + p.lane + ':' + p.width; continue; }
    if ((L >= 0 ? times[L] : n.time) - p.time > 0.5) break;
    keys.push(p.lane + ':' + p.width); times.push(p.time);
  }
  const seq = [n.lane + ':' + n.width].concat(keys);   // newest first (multi-note slots never match a single key)
  let run = 0;
  for (let i = 0; i + 2 < seq.length; i++) { if (seq[i] === seq[i + 2]) run++; else break; }
  return run ? run + 2 : 0;
}

/** How many of the last `m` press slots before n (within 2 s) contain n's exact lane + width. */
function anchorCount(placer, n, m) {
  const a = placer.notes;
  let slots = 0, hits = 0, lastT = Infinity;
  for (let i = placer.lowerBound(n.time - SLOT_EPS) - 1; i >= 0 && slots <= m; i--) {
    const p = a[i];
    if (p.type === 'trace') continue;
    if (n.time - p.time > 2) break;
    if (lastT - p.time > SLOT_EPS) { slots++; lastT = p.time; if (slots > m) break; }
    if (p.lane === n.lane && p.width === n.width) hits++;
  }
  return hits;
}

/** Gold accents at 2-4 % of notes: first note after a break, section-start downbeats, phrase-ending
 *  flicks, then climax phrase downbeats. Whole slots light up together; at least ~1.6 s apart. */
function assignCriticals(notes) {
  const N = notes.length;
  if (!N) return;
  let prevEnd = -Infinity;
  for (let i = 0; i < N; i++) {
    const n = notes[i];
    if (i > 0 && n.time - prevEnd >= 1.4) n._cp = Math.max(n._cp || 0, 5);
    const e = n.type === 'hold' ? n.hold[n.hold.length - 1].time : n.time;
    if (e > prevEnd) prevEnd = e;
  }
  const lo = Math.max(2, Math.round(N * 0.025)), hi = Math.max(lo, Math.floor(N * 0.04));
  const slotOf = (i) => { let a = i, b = i; while (a > 0 && notes[i].time - notes[a - 1].time < SLOT_EPS) a--; while (b < N - 1 && notes[b + 1].time - notes[i].time < SLOT_EPS) b++; return [a, b]; };
  let count = 0;
  const crT = [];
  for (const n of notes) if (n.critical) { count++; crT.push(n.time); }
  const farFrom = (t) => crT.every((x) => Math.abs(x - t) >= 1.6 || Math.abs(x - t) < SLOT_EPS);
  const cand = [];
  for (let i = 0; i < N; i++) if ((notes[i]._cp || 0) > 0 && !notes[i].critical) cand.push(i);
  cand.sort((a, b) => (notes[b]._cp - notes[a]._cp) || (a - b));
  for (const i of cand) {
    if (count >= lo) break;
    if (!farFrom(notes[i].time)) continue;
    const [a, b] = slotOf(i);
    for (let k = a; k <= b; k++) if (!notes[k].critical) { notes[k].critical = true; count++; }
    crT.push(notes[i].time);
  }
  if (count > hi) {
    // too many (short easy charts): drop the weakest accents, never the finale
    const lastT = notes[N - 1].time;
    const drop = [];
    for (let i = 0; i < N; i++) if (notes[i].critical && lastT - notes[i].time > SLOT_EPS) drop.push(i);
    drop.sort((a, b) => ((notes[a]._cp || 0) - (notes[b]._cp || 0)) || (b - a));
    for (const i of drop) { if (count <= hi) break; notes[i].critical = false; count--; }
  }
}

// 6-lane grid: every note edge sits on one of the 7 visible lane lines (2 sub-lanes per lane).
// Flick directions are 'up', 'left' (= up-left diagonal) and 'right' (= up-right diagonal).
function snapLW(lane, width) {
  let w = Math.max(2, Math.min(LANES, 2 * Math.round(width / 2)));
  let l = 2 * Math.round((lane + width / 2 - w / 2) / 2);
  l = Math.max(0, Math.min(LANES - w, l));
  return [l, w];
}
function snapGrid(notes) {
  for (const n of notes) {
    [n.lane, n.width] = snapLW(n.lane, n.width);
    if (n.hold) for (const p of n.hold) [p.lane, p.width] = snapLW(p.lane, p.width);
    if (n.hold && n.hold.length) { n.hold[0].lane = n.lane; n.hold[0].width = n.width; }
  }
  // simultaneous notes that now overlap: move to the nearest free span, else drop
  const keep = [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    const same = keep.filter((m) => Math.abs(m.time - n.time) < 0.06);
    const clash = (l) => same.some((m) => l < m.lane + m.width && m.lane < l + n.width);
    if (!clash(n.lane)) { keep.push(n); continue; }
    let placed = false;
    for (let d = 2; d < LANES && !placed; d += 2) for (const s of [n.lane - d, n.lane + d]) {
      if (!placed && s >= 0 && s + n.width <= LANES && !clash(s)) {
        const dl = s - n.lane; n.lane = s;
        if (n.hold) for (const p of n.hold) p.lane = Math.max(0, Math.min(LANES - p.width, p.lane + dl));
        placed = true;
      }
    }
    if (placed) keep.push(n);
  }
  return keep;
}

// After snapping to the 6-lane grid, neighbouring sub-lane patterns (stairs / trills) can collapse into
// jacks or overlaps. Nudge each offending note sideways by whole lanes (keeping hold paths with it) when
// that lowers the violation count; drop it as a last resort. Deterministic.
function repairGrid(C, out) {
  const count = () => {
    let tc = 0; for (const n of out) tc += noteCombo(n);
    return validateChart({ difficulty: C.diff, notes: out, totalCombo: tc }).list.filter((v) => v.kind !== 'totalCombo');
  };
  const shift = (n, dl) => { n.lane += dl; if (n.hold) for (const p of n.hold) p.lane += dl; };
  const fits = (n, dl) => n.lane + dl >= 0 && n.lane + dl + n.width <= LANES && (!n.hold || n.hold.every((p) => p.lane + dl >= 0 && p.lane + dl + p.width <= LANES));
  for (let pass = 0; pass < 6; pass++) {
    out.forEach((n, i) => { n.id = i; });
    let v = count(); if (!v.length) return;
    const ids = [...new Set(v.map((x) => x.a))];
    for (const id of ids) {
      const n = out.find((m) => m.id === id); if (!n) continue;
      const base = count().length; let done = false;
      for (const dl of [2, -2, 4, -4, 6, -6]) {
        if (!fits(n, dl)) continue;
        shift(n, dl);
        if (count().length < base) { done = true; break; }
        shift(n, -dl);
      }
      if (!done && pass >= 3 && count().some((x) => x.a === n.id)) out.splice(out.indexOf(n), 1);
    }
  }
}

function finalize(C, notes) {
  notes = snapGrid(notes);
  const out = notes.map((n, i) => {
    const o = {
      id: i, type: n.type, time: +n.time.toFixed(5), lane: n.lane, width: n.width,
      critical: !!n.critical,
    };
    if (n.type === 'flick') o.dir = n.dir || 'up';
    if (n.type === 'hold') {
      o.hold = n.hold.map((p) => ({ time: +p.time.toFixed(5), lane: p.lane, width: p.width, ease: p.ease }));
      o.tailFlick = !!n.tailFlick;
      if (o.tailFlick) o.dir = n.dir || 'up';
    }
    return o;
  });
  repairGrid(C, out);
  out.forEach((n, i) => { n.id = i; });
  let totalCombo = 0;
  for (const n of out) totalCombo += noteCombo(n);
  return out.length ? { notes: out, totalCombo, patterns: patternIds(notes) } : { notes: [], totalCombo: 0, patterns: {} };
}

/** Pattern vocabulary a chart actually uses: id -> count. Building blocks are tagged where they are
 *  generated (_pat / _accent / hold shape); simultaneous groups are classified here by their shape. */
function patternIds(notes) {
  const out = {};
  const add = (k) => { out[k] = (out[k] || 0) + 1; };
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    if (n._pat) add(n._pat);
    if (n._accent) add('acc-' + n._accent);
    if (n.type === 'flick') add('flick-' + (n.dir || 'up'));
    if (n.type === 'hold') {
      add('hold-' + (n._shape || 'straight'));
      if (n._relay) add('hold-relay');
      if (n.tailFlick) add('hold-tailflick');
    }
    if (i && Math.abs(n.time - notes[i - 1].time) < SLOT_EPS && !n._accent) {
      const p = notes[i - 1];
      if (p.type === 'flick' && n.type === 'flick') add('flick-pair');
      else if (p.type === 'hold' || n.type === 'hold') add('hold+tap-chord');
      else if (p.width !== n.width) add('chord-asym');
      else add('chord');
    }
  }
  return out;
}

function measure(notes) {
  if (notes.length < 2) return { nps: 0, peak: 0 };
  const t0 = notes[0].time, t1 = notes[notes.length - 1].time;
  const nps = notes.length / Math.max(1, t1 - t0);
  let peak = 0, j = 0;
  for (let i = 0; i < notes.length; i++) {
    while (notes[i].time - notes[j].time > 4) j++;
    peak = Math.max(peak, (i - j + 1) / 4);
  }
  return { nps, peak };
}

// ---------------------------------------------------------------- difficulty level from measured demand
/** What a player actually has to do: peak 2 s density, mean density, hand travel, flicks,
 *  notes under a held hold (independence), chords, and off-8th syncopation. */
function measureFeatures(C, notes) {
  const out = { peak2: 0, mean: 0, move: 0, flick: 0, overlap: 0, pairs: 0, syncop: 0, cross: 0 };
  const N = notes.length;
  if (N < 2) return out;
  const t0 = notes[0].time, t1 = notes[N - 1].time, dur = Math.max(1, t1 - t0);
  let j = 0;
  for (let i = 0; i < N; i++) { while (notes[i].time - notes[j].time > 2) j++; out.peak2 = Math.max(out.peak2, (i - j + 1) / 2); }
  out.mean = N / dur;
  const beats = C.grid.beats;
  const bAt = (t) => { let lo = 0, hi = beats.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (beats[m] <= t) lo = m; else hi = m; } return lo; };
  let move = 0, prevC = null, prevT = -1, flick = 0, overlap = 0, pairs = 0, off = 0, press = 0, cross = 0;
  const holds = notes.filter((n) => n.type === 'hold');
  for (let i = 0; i < N; i++) {
    const n = notes[i];
    if (n.type === 'flick' || n.tailFlick) flick++;
    if (i && n.time - notes[i - 1].time < SLOT_EPS) { pairs++; continue; }
    if (n.type === 'trace') continue;
    press++;
    const c = center(n);
    if (prevC !== null && n.time - prevT < 0.6) move += Math.abs(c - prevC);
    if (prevC !== null && n.time - prevT <= 0.25 && Math.abs(c - prevC) >= 6) cross++;   // crossover / field jump
    prevC = c; prevT = n.time;
    for (const h of holds) if (h !== n && n.time > h.time + SLOT_EPS && n.time < h.hold[h.hold.length - 1].time - SLOT_EPS) { overlap++; break; }
    const k = bAt(n.time), bd = (beats[k + 1] ?? beats[k] + 0.5) - beats[k];
    const f = (n.time - beats[k]) / bd;
    if (Math.min(Math.abs(f), Math.abs(f - 0.5), Math.abs(f - 1)) > 0.08) off++;
  }
  out.move = move / dur; out.flick = flick / dur; out.cross = cross / dur; out.overlap = overlap / dur; out.pairs = pairs / dur;
  out.syncop = press ? off / press : 0;
  for (const k in out) out[k] = +out[k].toFixed(3);
  return out;
}
/** Demand -> level. One published formula, the same for every song and difficulty:
 *    D = 0.55 * mean nps + 0.30 * peak-2s nps + 0.15 * crossovers/s
 *        + 0.25 * chords/s + 0.15 * notes-under-a-hold/s + 0.2 * flicks/s
 *  mapped linearly (3.43 levels per demand unit) so that a calm Easy (~1 nps) is a 3 and a
 *  7 nps / 11 peak Master is a 26. Density is the dominant term, so a level always means the
 *  same workload: 26+ is reserved for charts that really average 7+ notes/s with 11+ peaks. */
function demandOf(F) {
  return 0.55 * F.mean + 0.3 * F.peak2 + 0.15 * (F.cross || 0) + 0.25 * (F.pairs || 0) + 0.15 * (F.overlap || 0) + 0.2 * (F.flick || 0);
}
function levelFor(F) { return clamp(Math.round(3 + 3.43 * (demandOf(F) - 0.9)), 1, 31); }
const TOP_GATE = { level: 26, nps: 7, peak: 11 };
function gateLevel(lv, F) { return F.mean < TOP_GATE.nps || F.peak2 < TOP_GATE.peak ? Math.min(lv, TOP_GATE.level - 1) : lv; }

// ---------------------------------------------------------------- public
const cache = new Map();
const SUBSET = { easy: 0.2, normal: 0.36, hard: 0.6, expert: 0.8 };

export function getChart(song, difficulty = 'normal') {
  const diff = PROFILES[difficulty] ? difficulty : 'normal';
  const chart = buildChart(song, diff);
  // a harder chart of the same song is always at least one level above the one below it
  let prev = -Infinity;
  for (const d of DIFFICULTIES) {
    const c = buildChart(song, d);
    prev = Math.max(gateLevel(c.stats.rawLevel, c.stats.features), prev + 1);
    c.level = prev;
    if (d === diff) break;
  }
  return chart;
}

function buildChart(song, diff) {
  const key = String(song.id ?? song.title) + '|' + (song.bpm || 0) + '|' + (song.duration || 0) + '|' + diff;
  if (cache.has(key)) return cache.get(key);
  const C = buildContext(song, diff);
  // Master maps (nearly) every audible hit, so its density is the song's real capacity; the
  // lower charts are proper subsets of that ladder instead of absolute nps targets that a sparse
  // arrangement can't support (which used to flatten Hard/Expert/Master into the same chart).
  if (diff !== 'master' && C.support) {
    const cap = buildChart(song, 'master').stats.nps;
    C.target = Math.min(C.target, cap * SUBSET[diff]);
  } else if (diff === 'master' && C.support) {
    // Master's target is what the arrangement can carry: every audible hit at the densest
    // setting the placer allows (an unreachable nominal target would only be a false promise)
    C.target = Math.min(C.target, measure(generate(C, 3.5)).nps);
  }

  // calibrate density multiplier to hit the target notes-per-second
  let lo = 0.15, hi = 3.5, best = null, bestErr = Infinity, bestM = 1;
  for (let it = 0; it < 11; it++) {
    const m = it === 0 ? 1 : (lo + hi) / 2;
    const notes = generate(C, m);
    const { nps } = measure(notes);
    const err = Math.abs(nps - C.target) / C.target;
    if (err < bestErr) { bestErr = err; best = notes; bestM = m; }
    if (err < 0.02) break;
    if (it > 0) { if (nps < C.target) lo = m; else hi = m; }
    else if (nps < C.target) lo = 1; else hi = 1;
  }
  const { notes, totalCombo, patterns } = finalize(C, best);
  const { nps, peak } = measure(notes);
  const features = measureFeatures(C, notes);
  const level = levelFor(features);
  const counts = { tap: 0, flick: 0, hold: 0, trace: 0, critical: 0, ticks: 0, pairs: 0 };
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i]; counts[n.type]++; if (n.critical) counts.critical++;
    if (n.type === 'hold') counts.ticks += n.hold.length - 2;
    if (i && Math.abs(n.time - notes[i - 1].time) < SLOT_EPS) counts.pairs++;
  }
  const chart = {
    songId: song.id, difficulty: diff, level, notes, totalCombo,
    stats: { nps: +nps.toFixed(2), peakNps: +peak.toFixed(2), target: +C.target.toFixed(2), density: +bestM.toFixed(3), counts, features, patterns, rawLevel: level, demand: +demandOf(features).toFixed(2) },
  };
  cache.set(key, chart);
  return chart;
}

/** Independent playability check. Returns { count, byKind, list }. */
export function validateChart(chart) {
  const P = PROFILES[chart.difficulty] || PROFILES.normal;
  const notes = chart.notes;
  const list = [];
  const bad = (kind, a, b) => list.push({ kind, a: a && a.id, b: b && b.id, t: a && a.time });
  const s = { lane: 0, width: 0 };
  let combo = 0;
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    combo += noteCombo(n);
    if (i && n.time < notes[i - 1].time) bad('order', n);
    if (!['tap', 'flick', 'hold', 'trace'].includes(n.type)) bad('type', n);
    if (n.lane < 0 || n.width < 1 || n.lane + n.width > LANES + 1e-6) bad('bounds', n);
    if ((n.type === 'flick' || n.tailFlick) && !['up', 'left', 'right'].includes(n.dir)) bad('flickDir', n);
    if (n.type === 'hold') {
      if (!n.hold || n.hold.length < 2 || n.hold[0].time !== n.time) bad('holdPath', n);
      for (let k = 0; k < n.hold.length; k++) {
        const p = n.hold[k];
        if (p.lane < -1e-6 || p.lane + p.width > LANES + 1e-6) bad('bounds', n);
        if (k && p.time <= n.hold[k - 1].time) bad('holdPath', n);
      }
    }
    for (let j = i + 1; j < notes.length && notes[j].time - n.time < SAME_LANE_GAP; j++) {
      if (overlaps(n.lane, n.width, notes[j].lane, notes[j].width)) bad('overlap60', n, notes[j]);
    }
  }
  if (combo !== chart.totalCombo) bad('totalCombo', notes[0]);
  const holds = notes.filter((n) => n.type === 'hold');
  for (let a = 0; a < holds.length; a++) {
    const h = holds[a], tail = h.hold[h.hold.length - 1].time;
    for (let b = a + 1; b < holds.length; b++) {
      const g = holds[b];
      const gt = g.hold[g.hold.length - 1].time;
      if (g.time < tail + 0.06 && gt > h.time && (h.tailFlick || gt <= tail || !holdsApart(h, g, g.time, tail, s))) bad('holdOverlap', h, g);
    }
    const post = h.tailFlick ? FLICK_ROOM : SAME_LANE_GAP;
    for (const n of notes) {
      if (n === h || n.time <= h.time + SLOT_EPS || n.time >= tail + post) continue;
      holdStateAt(h, Math.min(n.time, tail), s);
      if (overlaps(s.lane, s.width, n.lane, n.width, n.time > tail && h.tailFlick ? 1 : 0)) bad('holdBody', h, n);
    }
  }
  // slots
  const slots = [];
  for (const n of notes) {
    const last = slots[slots.length - 1];
    if (last && n.time - last.t < SLOT_EPS) last.n.push(n); else slots.push({ t: n.time, n: [n] });
  }
  for (let i = 0; i < slots.length; i++) {
    const S = slots[i];
    let active = 0;
    for (const h of holds) if (S.t > h.time + SLOT_EPS && S.t <= h.hold[h.hold.length - 1].time + SLOT_EPS) active++;
    if (S.n.length + active > (active ? 2 : (P.maxSimul || 2))) bad('contacts', S.n[0]);   // 3-note chords on Expert+ only
    // connector crowding: nothing within CROWD_GAP inside a simultaneous pair's connector span
    if (S.n.length >= 2) {
      for (let k = i - 1; k <= i + 1; k += 2) {
        const T = slots[k];
        if (!T || Math.abs(T.t - S.t) >= CROWD_GAP) continue;
        for (const a of S.n) for (const b of S.n) if (a !== b && a.type !== 'trace' && b.type !== 'trace' && a.lane <= b.lane)
          for (const x of T.n) if (x.type !== 'trace' && inGap(a, b, x)) bad('crowd', x);
      }
    }
    if (i) {
      const R = slots[i - 1], gap = S.t - R.t;
      for (const n of S.n) {
        let minD = Infinity, ov = false;
        for (const p of R.n) { minD = Math.min(minD, Math.abs(center(p) - center(n))); if (n.type !== 'trace' && p.type !== 'trace' && overlaps(p.lane, p.width, n.lane, n.width)) ov = true; }
        if (gap < JUMP_GAP && minD > JUMP_DIST) bad('jump', n);
        if (ov && !P.jacks && gap < SLOW_JACK) bad('jack', n);
        if (ov && P.jacks && gap < P.jackMin) bad('fastJack', n);
        if (i >= 2 && n.type !== 'trace' && S.t - slots[i - 2].t < RUN_GAP) {
          const hit = (slot) => slot.n.some((p) => p.type !== 'trace' && overlaps(p.lane, p.width, n.lane, n.width));
          if (hit(R) && hit(slots[i - 2])) bad('jackRun', n);
        }
      }
    }
  }
  // Expert / Master: a flick has P.flickPre s of free time before it in its hand zone (no mid-stream
  // swipes); the song's final note is exempt (it is converted after placement and always lands after a breath)
  if (P.flickPre) {
    const lastT = notes.length ? notes[notes.length - 1].time : 0;
    for (let i = 0; i < notes.length; i++) {
      const f = notes[i];
      if (f.type !== 'flick' || lastT - f.time < SLOT_EPS) continue;
      for (let j = i - 1; j >= 0 && f.time - notes[j].time < P.flickPre - 1e-6; j--) {
        const p = notes[j];
        if (f.time - p.time < SLOT_EPS || p.type === 'trace') continue;
        if (handZone(p) & handZone(f)) { bad('flickPre', f, p); break; }
      }
    }
  }
  for (const f of notes) {
    const ft = f.type === 'flick' ? f.time : f.tailFlick ? f.hold[f.hold.length - 1].time : null;
    if (ft === null) continue;
    const fl = f.type === 'flick' ? f : f.hold[f.hold.length - 1];
    for (const n of notes) {
      if (n === f || n.time <= ft + SLOT_EPS || n.time >= ft + FLICK_ROOM) continue;
      if (overlaps(fl.lane, fl.width, n.lane, n.width, 1)) bad('flickFollow', f, n);
    }
  }
  const byKind = {};
  for (const v of list) byKind[v.kind] = (byKind[v.kind] || 0) + 1;
  return { count: list.length, byKind, list };
}
