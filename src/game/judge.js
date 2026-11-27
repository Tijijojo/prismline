// PRISMLINE — judgement, scoring, life, holds, flicks, autoplay.
// Pure logic: no DOM, no three.js. Safe to import from node (tools/judge-test.mjs).
//
// Coordinates: laneFloat is a continuous, EDGE-based sub-lane coordinate in [0, 12]
// (sub-lane k spans [k, k+1]). A note {lane, width} covers [lane, lane+width].
//
// Judge items (each one = 1 combo): tap, flick, trace, and for holds: head + ticks + tail.
// Hold ticks = note.ticks (array of times) if given, else the intermediate hold path
// points (hold[1..n-2]) whose `tick !== false`.
//
// Events (judge.on(name, cb) returns an unsubscribe fn):
//   'judge'     {note, grade, offsetMs, lane, width, kind, critical, combo, time, age, flick}
//               kind: 'tap'|'flick'|'head'|'tail'|'trace'. Fired for misses too.
//   'holdStart' {note, lane, width, pointerId, time, age}
//   'holdTick'  {note, grade, lane, width, critical, combo, time, age}  (grade 'perfect'|'miss')
//   'holdEnd'   {note, grade, ok, lane, width, time, age}
//   'holdBreak' {note, time}   finger slid off the path (can re-grab)
//   'holdResume'{note, pointerId, time}
//   'combo'     n (after every counted judgement; 0 when broken)
//   'miss'      {note, kind, lane, width, time, age}
//   'press'     {pointerId, lane, hit, time}   any touch/key down (for lane flashes)
//   'life'      {life, failed}
//   'fail'      stats  (life reached 0 the first time; play continues)
//   'complete'  stats  (all items judged)
// `age` = seconds between the item's exact time and the moment it was processed. After a
// seek/big frame jump many events fire at once with age > 0 — visuals may skip old ones.

export const WINDOWS = Object.freeze({ perfect: 0.042, great: 0.083, good: 0.108, bad: 0.125 });
// PRISM: the inner tier of 'perfect' (|offset| <= 25 ms on timed items). The grade stays 'perfect'
// (HUD / FX / score ladder unchanged); the judge event carries prism:true, stats.prism counts them and
// stats.exScore (PRISM 3 / perfect 2 / great 1 per timed item) separates top players at equal score.
export const PRISM_WINDOW = 0.025;
export const OFFSET_BIN_MS = 5;       // stats.offsetHist: 5 ms bins over [-125, +125] ms (51 bins, centre = 0)
export const OFFSET_BINS = 51;
export const OFFSET_SUGGEST_MS = 12;  // |mean offset| above this (with >= 20 hits) -> stats.suggestOffsetMs
export const GRADES = Object.freeze(['perfect', 'great', 'good', 'bad', 'miss']);
export const FLICK_TIME = 0.2;        // s: swipe must complete within this after touch-down
export const FLICK_DIST = 0.04;       // fraction of screen height ...
export const FLICK_MIN_PX = 6 * 96 / 25.4; // ... but never less than 6 mm (CSS px are ~96/in)
export const FLICK_VEL = 0.45;        // px/ms: minimum swipe speed (rejects slow drift / jitter)
export const REACH = 0.5;
export const EDGE_REACH = 0.5;        // extra outward slack for notes on lane 0 / lane 11             // sub-lanes of slack on each side for hits
export const HOLD_TOL = 1.5;          // sub-lanes of slack while following a hold path
export const HOLD_GRACE = 0.15;       // s: a released hold may be re-grabbed this long before its tail is lost
export const DOUBLE_PRESS = 0.02;     // s: a 2nd press this close to a hit press in the same reach is the same hit
export const MAX_LAG = 0.1;           // s: event-timestamp compensation is clamped to this
export const RELEASE_PERFECT = 0.083; // s: a hold let go up to this early (while still held) is a perfect release
export const TRACE_IDLE = 0.5;        // s: a trace is collected only by a contact pressed / moved this recently
export const KEY_DOUBLE_FLICK = 0.12; // s: keyboard — re-pressing the same lane key this soon after release flicks
export const KEY_DOUBLE_GUARD = 0.15; // s: ...unless another press note sits under that key this soon after the flick (a real jack /
                                      //    16th stream): then the re-press plays that note and the flick needs Space / arrows
export const MAX_SCORE = 1000000;
export const COMBO_BONUS = 10000;
export const LIFE_MAX = 1000;
// Same thresholds/ids as src/ui/theme.js RANKS (HUD + result screen), so stats.rank always agrees.
export const RANKS = Object.freeze([
  ['S+', 975000], ['S', 950000], ['A', 900000], ['B', 800000], ['C', 700000], ['D', 0],
]);

const BAD = WINDOWS.bad;
const GREAT = WINDOWS.great;
const EARLY_MAX = WINDOWS.good;       // presses earlier than -good are ignored (no early 'bad', no combo break)
const GRADE_NUM = { perfect: 10, great: 8, good: 5, bad: 1, miss: 0 };
// life deltas: [big item, small item(tick/trace)]
const LIFE_D = { perfect: [3, 1], great: [1, 0], good: [0, 0], bad: [-20, -10], miss: [-60, -25] };
const UNJ = 0, CLAIMED = 1, DONE = 2;
const TAN60 = 1.7320508;

export const EASES = Object.freeze({
  linear: (u) => u,
  in: (u) => u * u,
  out: (u) => 1 - (1 - u) * (1 - u),
  inout: (u) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u)),
});

export function gradeFor(offsetSec) {
  const a = offsetSec < 0 ? -offsetSec : offsetSec;
  if (a <= WINDOWS.perfect) return 'perfect';
  if (a <= WINDOWS.great) return 'great';
  if (a <= WINDOWS.good) return 'good';
  if (a <= WINDOWS.bad) return 'bad';
  return 'miss';
}

export function rankFor(score) {
  for (let i = 0; i < RANKS.length; i++) if (score >= RANKS[i][1]) return RANKS[i][0];
  return RANKS[RANKS.length - 1][0];
}

/** Lane/width of a hold at song time t (eased per segment, ease taken from the segment's start point). */
export function holdLaneAt(note, t, out = { lane: 0, width: 1 }) {
  const pts = note.hold;
  const n = pts ? pts.length : 0;
  if (n === 0) { out.lane = note.lane; out.width = note.width; return out; }
  const p0 = pts[0];
  if (n === 1 || t <= p0.time) { out.lane = p0.lane ?? note.lane; out.width = p0.width ?? note.width; return out; }
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (t <= b.time) {
      const span = b.time - a.time;
      const u = span > 0 ? (t - a.time) / span : 1;
      const k = (EASES[a.ease] || EASES.linear)(u < 0 ? 0 : u > 1 ? 1 : u);
      const al = a.lane ?? note.lane, bl = b.lane ?? al;
      const aw = a.width ?? note.width, bw = b.width ?? aw;
      out.lane = al + (bl - al) * k; out.width = aw + (bw - aw) * k;
      return out;
    }
  }
  const l = pts[n - 1];
  out.lane = l.lane ?? note.lane; out.width = l.width ?? note.width;
  return out;
}

function holdTail(note) {
  const pts = note.hold;
  return pts && pts.length ? pts[pts.length - 1] : { time: note.time, lane: note.lane, width: note.width };
}

const KIND_ORDER = { head: 0, tap: 1, flick: 1, trace: 2, tick: 3, tail: 4 };

/** Flattens a chart into time-sorted judge items. */
export function buildItems(chart) {
  const items = [], holds = [];
  for (const note of chart.notes || []) {
    const crit = !!note.critical;
    const mk = (kind, time, lane, width, small) => ({
      kind, note, time, lane, width, critical: crit,
      w: (small ? 1 : 4) * (crit ? 2 : 1),
      flick: kind === 'flick', dir: kind === 'flick' ? note.dir : null,
      state: UNJ, claim: null, claimT: 0, hold: null, early: EARLY_MAX, late: BAD,
    });
    if (note.type === 'hold') {
      const hs = {
        note, head: null, tail: null, ticks: [], active: false, bound: null, started: false,
        broken: false, pending: 0, headGrade: null, tailGrade: null, lane: note.lane, width: note.width,
        releasedAt: -1,
      };
      const head = mk('head', note.time, note.lane, note.width, false);
      head.hold = hs; hs.head = head; items.push(head);
      const pts = note.hold || [];
      const tickTimes = [];
      if (Array.isArray(note.ticks)) for (const t of note.ticks) tickTimes.push(typeof t === 'number' ? t : t.time);
      else for (let i = 1; i < pts.length - 1; i++) if (pts[i].tick !== false) tickTimes.push(pts[i].time);
      const tmp = { lane: 0, width: 1 };
      for (const t of tickTimes) {
        holdLaneAt(note, t, tmp);
        const it = mk('tick', t, tmp.lane, tmp.width, true);
        it.hold = hs; hs.ticks.push(it); items.push(it);
      }
      const tp = holdTail(note);
      const tail = mk('tail', tp.time, tp.lane ?? note.lane, tp.width ?? note.width, false);
      tail.hold = hs; tail.flick = !!note.tailFlick; tail.dir = note.tailFlick ? (note.tailDir || note.dir || null) : null;
      hs.tail = tail; items.push(tail);
      holds.push(hs);
    } else {
      const kind = note.type === 'flick' ? 'flick' : note.type === 'trace' ? 'trace' : 'tap';
      items.push(mk(kind, note.time, note.lane, note.width, kind === 'trace'));
    }
  }
  items.sort((a, b) => (a.time - b.time) || (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]));
  assignWindows(items);
  return { items, holds };
}

const isPressItem = (it) => it.kind === 'tap' || it.kind === 'flick' || it.kind === 'head';
/** Per-note acceptance windows. Within a chain of notes on overlapping lanes, each note's early
 *  window ends half-way to the previous note and its late window half-way to the next one (never
 *  below the great window, never above good early / bad late), so one skipped note in a dense
 *  stream can't steal the next hit (no note-lock cascade). */
export function assignWindows(items) {
  const n = items.length;
  for (let i = 0; i < n; i++) { const it = items[i]; it.early = EARLY_MAX; it.late = BAD; }
  for (let i = 0; i < n; i++) {
    const a = items[i];
    if (!isPressItem(a)) continue;
    for (let k = i + 1; k < n; k++) {
      const b = items[k];
      const gap = b.time - a.time;
      if (gap > 2 * BAD) break;
      if (gap < 0.005 || !isPressItem(b)) continue;
      if (a.lane < b.lane + b.width && b.lane < a.lane + a.width) {
        const h = Math.max(GREAT, gap * 0.5);
        if (h < a.late) a.late = h;
        if (h < b.early) b.early = h;
      }
    }
  }
}

/** Number of combo items in a chart (what chart.totalCombo should be). */
export function countCombo(chart) { return buildItems(chart).items.length; }

function diagOk(ox, oy) {
  // angle of (ox, oy) from the diagonal (1, 1); must be within 50 deg, and not mostly downward
  const len = Math.hypot(ox, oy); if (len < 1e-6) return false;
  return (ox + oy) / (len * Math.SQRT2) >= Math.cos(50 * Math.PI / 180);
}
function dirOk(want, sdir, dx, dy) {
  if (!want) return true;
  if (sdir) return sdir === 'any' || sdir === want;
  switch (want) {
    case 'up': return -dy > 0 && Math.abs(dx) <= -dy * TAN60;
    case 'down': return dy > 0 && Math.abs(dx) <= dy * TAN60;
    // 'left' / 'right' flicks are DIAGONAL: up-left / up-right. Accept strokes within 50 deg of the diagonal
    // (screen y grows downward, so "up" is -dy).
    case 'left': return diagOk(-dx, -dy);
    case 'right': return diagOk(dx, -dy);
    default: return true;
  }
}

const RING = 32;
function newPointer() {
  return {
    id: 0, down: false, lane: 0, span: 0, bound: null, claim: null,
    sx: new Float64Array(RING), sy: new Float64Array(RING), st: new Float64Array(RING), si: 0, sn: 0,
    perf: true,   // swipe-sample timebase of this stroke: performance-time s (real input) or song time (synthetic)
  };
}
const AUTO_PTR = Object.freeze({ id: 'auto', down: true, lane: 0, span: 0 });
const LINGER = Object.freeze({ id: 'linger' });   // claim owner of a keyboard flick awaiting its re-press

export class Judge {
  constructor(chart, engine = null, settings = {}) {
    this.chart = chart;
    this.engine = engine;
    this.settings = settings || {};
    this.sfx = !!this.settings.judgeSfx;     // opt-in: judge calls engine.playSfx itself
    this.screenHeight = (typeof window !== 'undefined' && window.innerHeight) || 900;
    const { items, holds } = buildItems(chart);
    this.items = items;
    this.holds = holds;
    this.total = items.length;
    let W = 0; for (const it of items) W += it.w;
    this._W = W;
    this._holdByNote = new Map();
    for (const hs of holds) { this._holdByNote.set(hs.note, hs); if (hs.note.id != null) this._holdByNote.set(hs.note.id, hs); }
    this._listeners = Object.create(null);
    this._ptrMap = new Map(); this._ptrs = []; this._pool = [];
    this._active = [];
    this._linger = null; this._lingerObj = { id: null, item: null, upT: 0 };
    this._tmp = { lane: 0, width: 1 };
    this._auto = false;
    this.stats = {};
    this.reset();
    this.autoplay = !!this.settings.autoplay;
  }

  // ---------- events ----------
  on(name, cb) { (this._listeners[name] || (this._listeners[name] = [])).push(cb); return () => this.off(name, cb); }
  off(name, cb) { const l = this._listeners[name]; if (l) { const i = l.indexOf(cb); if (i >= 0) l.splice(i, 1); } }
  _emit(name, payload) {
    const l = this._listeners[name]; if (!l) return;
    for (let i = 0; i < l.length; i++) {
      try { l[i](payload); } catch (e) { (typeof console !== 'undefined') && console.error('[judge] listener error', name, e); }
    }
  }

  get autoplay() { return this._auto; }
  set autoplay(v) {
    v = !!v; if (v === this._auto) return;
    this._auto = v;
    for (const hs of this._active) {
      if (hs.bound && hs.bound !== AUTO_PTR) hs.bound.bound = null;
      hs.bound = v ? AUTO_PTR : null;
    }
    if (v) this._releaseAllPointers();
  }

  // ---------- state ----------
  reset() {
    for (const it of this.items) { it.state = UNJ; it.claim = null; it.claimT = 0; }
    for (const hs of this.holds) {
      hs.active = false; hs.bound = null; hs.started = false; hs.broken = false;
      hs.pending = hs.ticks.length + 2; hs.headGrade = null; hs.tailGrade = null;
      hs.lane = hs.note.lane; hs.width = hs.note.width; hs.releasedAt = -1;
    }
    this._releaseAllPointers();
    if (this._linger) { this._linger = null; }
    this._active.length = 0;
    this._cursor = 0;
    this._judgedCount = 0;
    this._accum = 0; this._judgedW = 0;
    this.time = -Infinity;
    this._clock = 0;
    this._completed = false;
    this._lpT = -Infinity; this._lpLane = 0; this._lpSpan = 0; this._lpItemT = 0;
    const s = this.stats;
    s.perfect = 0; s.great = 0; s.good = 0; s.bad = 0; s.miss = 0;
    s.criticalPerfect = 0;
    s.prism = 0; s.exScore = 0; s.exMax = 0;
    if (!s.offsetHist) s.offsetHist = new Uint16Array(OFFSET_BINS); else s.offsetHist.fill(0);
    s.offsetN = 0; s.offsetMean = 0; s.offsetSd = 0; s.suggestOffsetMs = 0;
    this._oSum = 0; this._oSq = 0;
    s.paceScore = 0; s.paceRank = rankFor(0);
    s.combo = 0; s.maxCombo = 0; s.fast = 0; s.late = 0;
    s.score = 0; s.baseScore = 0; s.bonusScore = 0;
    s.accuracy = 100; s.rank = rankFor(0);
    s.life = LIFE_MAX; s.failed = false;
    s.totalCombo = this.total; s.judged = 0;
    s.fullCombo = false; s.allPerfect = false;
    // let HUDs resync (life bar full, combo 0) after a restart / seek
    this._emit('life', { life: s.life, failed: false });
    this._emit('combo', 0);
  }

  /** Jump to t without judging anything before it (practice / restart mid-song). */
  seek(t) {
    const wasAuto = this._auto;
    this.reset();
    // everything before t, plus what is too close to react to (< bad window after t), is skipped
    // silently — a seek never starts the session at a penalty
    for (const it of this.items) {
      if (it.time >= t + BAD) break;
      it.state = DONE; // skipped: not counted, not scored
      if (it.hold) {
        const hs = it.hold; hs.pending--;
        if (it.kind === 'head') { hs.active = true; this._active.push(hs); if (wasAuto) hs.bound = AUTO_PTR; }
      }
    }
    this._pruneActive();
    this._advanceCursor();
    this.time = t;
    this._clock = t;
  }

  getHoldState(noteOrId) { return this._holdByNote.get(noteOrId) || null; }
  isHolding(noteOrId) { const hs = this._holdByNote.get(noteOrId); return !!(hs && hs.bound); }

  _now(ev) {
    let t;
    if (ev && typeof ev.songTime === 'number' && Number.isFinite(ev.songTime)) return ev.songTime;
    const e = this.engine;
    // Judge on the UNSMOOTHED audio clock (output-timestamp based). The smoothed songTime is a
    // visual clock: it is slew-limited (up to ~40 ms off before it re-anchors), and reading that
    // getter from an input handler would also advance its smoothing state outside the frame loop.
    const raw = e ? e.rawSongTime : undefined;
    if (e && e.isPlaying !== false && (typeof raw === 'number' ? Number.isFinite(raw) : Number.isFinite(e.songTime))) {
      t = typeof raw === 'number' && Number.isFinite(raw) ? raw : e.songTime;
      // compensate event dispatch latency: the event happened `lag` before we process it
      // (main-thread delay, long frames). Clamped, never discarded, so a slow frame can't
      // turn into a late judgement.
      if (ev && typeof ev.timeStamp === 'number' && typeof performance !== 'undefined') {
        let lag = (performance.now() - ev.timeStamp) / 1000;
        lag = lag < 0 ? 0 : lag > MAX_LAG ? MAX_LAG : lag;
        t -= lag;
      }
    } else t = Number.isFinite(this.time) ? this.time : 0;
    const off = this.settings.inputOffset;
    return off ? t - off / 1000 : t;
  }

  // ---------- pointers ----------
  _ptr(id, create) {
    let p = this._ptrMap.get(id);
    if (!p && create) {
      p = this._pool.pop() || newPointer();
      p.id = id; p.down = false; p.bound = null; p.claim = null; p.si = 0; p.sn = 0; p.span = 0; p.act = -Infinity;
      this._ptrMap.set(id, p); this._ptrs.push(p);
    }
    return p;
  }
  _freePtr(p) {
    this._ptrMap.delete(p.id);
    const i = this._ptrs.indexOf(p);
    if (i >= 0) { this._ptrs[i] = this._ptrs[this._ptrs.length - 1]; this._ptrs.pop(); }
    p.down = false; p.bound = null; p.claim = null;
    this._pool.push(p);
  }
  _releaseAllPointers() {
    if (!this._ptrs) return;
    while (this._ptrs.length) {
      const p = this._ptrs[this._ptrs.length - 1];
      if (p.claim) { p.claim.state = UNJ; p.claim.claim = null; }
      if (p.bound) p.bound.bound = null;
      this._freePtr(p);
    }
  }
  /** Swipe samples live on ONE timebase per stroke (velocity = distance / sample dt). Real input is
   *  performance time (ev.timeStamp, or performance.now() for a sample without one — e.g. a synthetic
   *  release); a purely synthetic stroke (songTime only, no timeStamp on its first sample) stays on
   *  song time. Never a mix: a mixed ring would give huge / negative dt and a wrong flick speed. */
  _sampleTime(p, ev, t) {
    if (p.perf) {
      const ts = ev && ev.timeStamp;
      if (typeof ts === 'number' && ts > 0 && Number.isFinite(ts)) return ts / 1000;
      return (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
    }
    return t;
  }
  _pushSample(p, ev, t) {
    if (!ev) return;
    const x = ev.clientX ?? ev.x, y = ev.clientY ?? ev.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (p.sn === 0) p.perf = !(typeof ev.songTime === 'number' && !(typeof ev.timeStamp === 'number' && ev.timeStamp > 0));
    const st = this._sampleTime(p, ev, t);
    const i = p.si;
    p.sx[i] = x; p.sy[i] = y; p.st[i] = st;
    p.si = (i + 1) & (RING - 1);
    if (p.sn < RING) p.sn++;
  }
  _detectSwipe(p, ev, t) {
    if (p.sn < 2) return;
    const ni = (p.si - 1) & (RING - 1);
    const nx = p.sx[ni], ny = p.sy[ni], nt = p.st[ni];
    const h = (ev && ev.screenH) || this.screenHeight || 900;
    const thr = Math.max(FLICK_DIST * h, FLICK_MIN_PX), thr2 = thr * thr;
    // walk back from the newest sample to the most recent one that is >= thr away: that is the
    // shortest stroke covering the distance; its speed must be a real flick (not a slow drift)
    let dx = 0, dy = 0, found = false;
    for (let k = 1; k < p.sn; k++) {
      const idx = (p.si - 1 - k) & (RING - 1);
      const span = nt - p.st[idx];
      if (span > FLICK_TIME || span < 0) break;
      const ddx = nx - p.sx[idx], ddy = ny - p.sy[idx];
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 >= thr2) {
        // px/ms; sample times are seconds; 8 ms floor = one coalesced sample interval
        if (Math.sqrt(d2) / Math.max(8, span * 1000) >= FLICK_VEL) { dx = ddx; dy = ddy; found = true; }
        break;
      }
    }
    if (found) {
      // keep only newest sample so a continuing stroke needs a fresh threshold distance
      p.sx[0] = nx; p.sy[0] = ny; p.st[0] = nt; p.si = 1; p.sn = 1;
      this._swipe(p, null, dx, dy, t);
    }
  }

  _inReach(p, lane, width, slack) {
    // notes touching a side rail reach EDGE_REACH further outward: thumbs near the screen edge /
    // system-gesture zone land short of the rail on phones
    const lo = lane - slack - (lane <= 0 ? EDGE_REACH : 0), hi = lane + width + slack + (lane + width >= 12 ? EDGE_REACH : 0);
    return p.lane + p.span >= lo && p.lane - p.span <= hi;
  }

  handlePointerDown(ev, laneFloat) {
    if (this._auto || !Number.isFinite(laneFloat)) return;
    const t = this._now(ev);
    const id = ev && ev.pointerId != null ? ev.pointerId : 0;
    let p = this._ptr(id, false);
    if (p) this.handlePointerUp(ev, laneFloat);
    // keyboard: the same lane key re-pressed right after releasing it on a flick = that flick
    const lg = this._linger;
    if (lg && lg.id === id && lg.item.state === CLAIMED && t - lg.upT <= KEY_DOUBLE_FLICK && t - lg.item.claimT <= FLICK_TIME + 0.02
      && !this._pressAfter(lg.item, KEY_DOUBLE_GUARD)) {
      this._linger = null;
      const it = lg.item; it.claim = null;
      this._judgeTimed(it, it.claimT - it.time, t, null);
      this._emit('press', { pointerId: id, lane: laneFloat, hit: true, time: t });
      p = this._ptr(id, true);
      p.down = true; p.lane = laneFloat; p.span = (ev && ev.span) || 0; p.si = 0; p.sn = 0; p.act = t;
      return;
    }
    p = this._ptr(id, true);
    p.down = true; p.lane = laneFloat; p.span = (ev && ev.span) || 0;
    p.si = 0; p.sn = 0; p.act = t;
    this._pushSample(p, ev, t);
    this._clock = t;

    // target = the unjudged tap/flick/hold-head in reach CLOSEST in time; an earlier one only
    // wins while it is still within the great window (consistently-late players keep their order)
    let best = null, bestA = Infinity, first = null;
    const items = this.items;
    for (let i = this._cursor; i < items.length; i++) {
      const it = items[i];
      if (it.time > t + EARLY_MAX) break;
      if (it.state !== UNJ) continue;
      const k = it.kind;
      if (k !== 'tap' && k !== 'flick' && k !== 'head') continue;
      const off = t - it.time;
      if (off > it.late || off < -it.early) continue;
      if (!this._inReach(p, it.lane, it.width, REACH)) continue;
      const a = off < 0 ? -off : off;
      if (!best || a < bestA - 1e-4 || (a <= bestA + 1e-4 && this._closer(p, it, best))) { best = it; bestA = a; }
      if (!first || it.time < first.time - 1e-4 || (Math.abs(it.time - first.time) <= 1e-4 && this._closer(p, it, first))) first = it;
    }
    if (first && best && first !== best && first.time < best.time - 1e-4 && t - first.time <= GREAT) best = first;
    // two contacts landing together on the same spot (fat finger, two keys) = one hit, not two
    let hit = false;
    if (best && t - this._lpT < DOUBLE_PRESS && best.time - this._lpItemT > 0.005
      && p.lane + p.span >= this._lpLane - this._lpSpan - REACH && p.lane - p.span <= this._lpLane + this._lpSpan + REACH) { best = null; hit = true; }
    if (best) {
      this._lpT = t; this._lpLane = p.lane; this._lpSpan = p.span; this._lpItemT = best.time;
      hit = true;
      if (best.kind === 'flick') { best.state = CLAIMED; best.claim = p; best.claimT = t; p.claim = best; }
      else this._judgeTimed(best, t - best.time, t, p);
    } else {
      // slide onto an already-running hold
      hit = this._tryBind(p, t);
    }
    this._emit('press', { pointerId: id, lane: laneFloat, hit, time: t });
  }

  handlePointerMove(ev, laneFloat) {
    if (this._auto) return;
    const id = ev && ev.pointerId != null ? ev.pointerId : 0;
    const p = this._ptr(id, false);
    if (!p || !p.down) return;
    const t = this._now(ev);
    if (Number.isFinite(laneFloat)) { if (Math.abs(laneFloat - p.lane) > 0.05) p.act = t; p.lane = laneFloat; }
    this._pushSample(p, ev, t);
    this._detectSwipe(p, ev, t);
  }

  handlePointerUp(ev, laneFloat) {
    if (this._auto) return;
    const id = ev && ev.pointerId != null ? ev.pointerId : 0;
    const p = this._ptr(id, false);
    if (!p) return;
    const t = this._now(ev);
    if (Number.isFinite(laneFloat)) p.lane = laneFloat;
    this._pushSample(p, ev, t);
    this._detectSwipe(p, ev, t);
    if (p.claim) {
      const c = p.claim; p.claim = null;
      if (ev && ev.keyboard && c.state === CLAIMED) {
        // keep the claim alive briefly: a quick re-press of the same key completes the flick
        if (this._linger && this._linger.item !== c && this._linger.item.state === CLAIMED) { this._linger.item.state = UNJ; this._linger.item.claim = null; }
        c.claim = LINGER; const lg = this._lingerObj; lg.id = id; lg.item = c; lg.upT = t; this._linger = lg;
      } else { c.state = UNJ; c.claim = null; }
    }
    const hs = p.bound;
    p.down = false;
    if (hs) {
      if (hs.bound === p) hs.bound = null;
      p.bound = null;
      const tail = hs.tail;
      if (tail.state === UNJ) {
        // hand-off: another key / finger already on the path takes over (keyboard rolls on
        // moving holds, two-finger relays) — no break at all
        const q = this._findHolder(hs, t);
        if (q) this._bind(hs, q, t);
        else {
          const off = t - tail.time;
          if (off < -BAD) {
            // released early: grace period; the tail is lost only if nothing re-grabs the
            // path within HOLD_GRACE (see _updateManual)
            hs.releasedAt = t;
            this._emit('holdBreak', { note: hs.note, time: t });
          } else if (!tail.flick) {
            // players let go a touch early on a clean hold: a release still on the path within
            // RELEASE_PERFECT of the tail is perfect, up to the bad window it is great
            this._finishTail(hs, off >= -RELEASE_PERFECT ? 'perfect' : 'great', off, t);
          }
        }
      }
    }
    this._freePtr(p);
  }

  /** Is there an unjudged press item (tap / flick / hold head) overlapping its lanes within dt after it? */
  _pressAfter(it, dt) {
    const items = this.items;
    for (let i = this._cursor; i < items.length; i++) {
      const q = items[i];
      if (q.time > it.time + dt) break;
      if (q === it || q.state !== UNJ || q.time <= it.time) continue;
      if (q.kind !== 'tap' && q.kind !== 'flick' && q.kind !== 'head') continue;
      if (q.lane < it.lane + it.width && q.lane + q.width > it.lane) return true;
    }
    return false;
  }

  _closer(p, a, b) {
    return Math.abs(p.lane - (a.lane + a.width / 2)) < Math.abs(p.lane - (b.lane + b.width / 2));
  }
  /** A pointer that is down, free and on hs's path at time t (or null). */
  _findHolder(hs, t) {
    const tmp = holdLaneAt(hs.note, t, this._tmp);
    for (let i = 0; i < this._ptrs.length; i++) {
      const q = this._ptrs[i];
      if (q.down && !q.bound && this._inReach(q, tmp.lane, tmp.width, HOLD_TOL)) return q;
    }
    return null;
  }

  /** Keyboard / programmatic flick: dir 'up'|'left'|'right'|'down'|'any'. */
  handleSwipe(pointerId, dir = 'any', ev = null) {
    if (this._auto) return;
    const p = this._ptr(pointerId, false);
    if (!p || !p.down) return;
    this._swipe(p, dir || 'any', 0, 0, this._now(ev));
  }

  _swipe(p, sdir, dx, dy, t) {
    // 1) the flick this finger touched down on
    const c = p.claim;
    if (c && c.state === CLAIMED) {
      if (t - c.claimT <= FLICK_TIME + 0.02 && dirOk(c.dir, sdir, dx, dy)) {
        p.claim = null; c.claim = null;
        this._judgeTimed(c, c.claimT - c.time, t, p);
        return true;
      }
    }
    // 2) flick tail of the hold this finger is on
    const hs = p.bound;
    if (hs && hs.tail.flick && hs.tail.state === UNJ && Math.abs(t - hs.tail.time) <= BAD && dirOk(hs.tail.dir, sdir, dx, dy)) {
      this._finishTail(hs, gradeFor(t - hs.tail.time), t - hs.tail.time, t);
      return true;
    }
    // 3) any flick (or flick tail of an active hold) swiped through
    let best = null;
    const items = this.items;
    for (let i = this._cursor; i < items.length; i++) {
      const it = items[i];
      if (it.time > t + EARLY_MAX + 0.02) break;
      if (it.state !== UNJ || !it.flick) continue;
      const off = t - it.time;
      if (it.kind === 'tail' ? (off > BAD || off < -BAD) : (off > it.late || off < -it.early)) continue;
      if (it.kind === 'tail' && !it.hold.active) continue;
      if (!this._inReach(p, it.lane, it.width, REACH)) continue;
      if (!dirOk(it.dir, sdir, dx, dy)) continue;
      if (!best || it.time < best.time) best = it;
    }
    if (best) {
      if (best.kind === 'tail') this._finishTail(best.hold, gradeFor(t - best.time), t - best.time, t);
      else this._judgeTimed(best, t - best.time, t, p);
      return true;
    }
    return false;
  }

  _tryBind(p, t) {
    const tmp = this._tmp;
    for (const hs of this._active) {
      if (hs.bound || hs.tail.time + BAD < t) continue;
      if (hs.pending <= 0) continue;
      if (hs.tail.state === DONE && !hs.ticks.some((k) => k.state !== DONE)) continue;
      holdLaneAt(hs.note, t, tmp);
      if (this._inReach(p, tmp.lane, tmp.width, HOLD_TOL)) {
        this._bind(hs, p, t);
        return true;
      }
    }
    return false;
  }
  _bind(hs, p, t) {
    hs.bound = p; p.bound = hs; hs.releasedAt = -1;
    const tmp = holdLaneAt(hs.note, t, this._tmp);
    if (!hs.started) {
      hs.started = true;
      this._emit('holdStart', { note: hs.note, lane: tmp.lane, width: tmp.width, pointerId: p.id, time: t, age: Math.max(0, this._clock - t) });
    } else this._emit('holdResume', { note: hs.note, pointerId: p.id, time: t });
  }

  // ---------- judging ----------
  _judgeTimed(it, off, t, p) {
    const grade = gradeFor(off);
    this._record(it, grade, off, t);
    if (it.kind === 'head') {
      const hs = it.hold;
      hs.headGrade = grade;
      this._activate(hs);
      if (p && grade !== 'miss') this._bind(hs, p, t);
    }
  }
  _activate(hs) { if (!hs.active) { hs.active = true; this._active.push(hs); } }

  _finishTail(hs, grade, off, t) {
    const tail = hs.tail;
    if (tail.state === DONE) return;
    hs.tailGrade = grade;
    this._record(tail, grade, off, t);
    const b = hs.bound;
    if (b && b !== AUTO_PTR) b.bound = null;
    hs.bound = null;
    this._emit('holdEnd', { note: hs.note, grade, ok: grade !== 'miss', lane: tail.lane, width: tail.width, time: t, age: Math.max(0, this._clock - t) });
  }

  _record(it, grade, off, t) {
    if (it.state === DONE) return;
    it.state = DONE; it.claim = null;
    if (it.hold) it.hold.pending--;
    const s = this.stats;
    s[grade]++;
    if (grade === 'perfect' && it.critical) s.criticalPerfect++;
    const timed = it.kind !== 'tick' && it.kind !== 'trace';
    if (timed && grade !== 'perfect' && grade !== 'miss') { if (off < 0) s.fast++; else s.late++; }
    // PRISM inner tier + precise offset statistics (timed presses only; auto-judged tails / ticks /
    // traces are recorded at offset 0 and would only flatter the histogram)
    const prism = timed && grade === 'perfect' && (off < 0 ? -off : off) <= PRISM_WINDOW;
    if (timed) {
      s.exMax += 3;
      s.exScore += prism ? 3 : grade === 'perfect' ? 2 : grade === 'great' ? 1 : 0;
      if (prism) s.prism++;
      if (grade !== 'miss' && !(it.kind === 'tail' && off === 0)) {
        const ms = off * 1000;
        let b = Math.round(ms / OFFSET_BIN_MS) + (OFFSET_BINS >> 1);
        b = b < 0 ? 0 : b >= OFFSET_BINS ? OFFSET_BINS - 1 : b;
        s.offsetHist[b]++;
        this._oSum += ms; this._oSq += ms * ms;
        const n = ++s.offsetN, mean = this._oSum / n;
        s.offsetMean = Math.round(mean * 10) / 10;
        s.offsetSd = Math.round(Math.sqrt(Math.max(0, this._oSq / n - mean * mean)) * 10) / 10;
        s.suggestOffsetMs = n >= 20 && Math.abs(mean) > OFFSET_SUGGEST_MS ? Math.round(mean) : 0;
      }
    }
    if (grade === 'bad' || grade === 'miss') s.combo = 0;
    else { s.combo++; if (s.combo > s.maxCombo) s.maxCombo = s.combo; }
    this._accum += it.w * GRADE_NUM[grade];
    this._judgedW += it.w;
    this._judgedCount++;
    s.judged = this._judgedCount;
    s.baseScore = this._W > 0 ? Math.floor((MAX_SCORE * this._accum) / (this._W * 10)) : 0;
    s.bonusScore = this.total > 0 ? Math.floor((COMBO_BONUS * s.maxCombo) / this.total) : 0;
    s.score = s.baseScore + s.bonusScore;
    s.accuracy = this._judgedW > 0 ? Math.round((this._accum / (this._judgedW * 10)) * 10000) / 100 : 100;
    s.rank = rankFor(s.score);
    // pace: the final score this play is heading for (accuracy so far x full song + combo share so far),
    // so a flawless player reads S from the first notes instead of climbing up from D
    s.paceScore = Math.floor(MAX_SCORE * s.accuracy / 100) + (this._judgedCount > 0 ? Math.floor((COMBO_BONUS * s.maxCombo) / Math.max(this._judgedCount, 1)) : 0);
    s.paceRank = rankFor(s.paceScore);
    // life
    const ld = LIFE_D[grade][timed ? 0 : 1] * (grade === 'miss' && it.critical ? 1.5 : 1);
    if (ld) {
      const before = s.life;
      s.life = Math.max(0, Math.min(LIFE_MAX, s.life + ld));
      if (s.life !== before) this._emit('life', { life: s.life, failed: s.failed || s.life <= 0 });
      if (s.life <= 0 && !s.failed) { s.failed = true; this._emit('fail', s); }
    }
    const age = Math.max(0, this._clock - t);
    const offsetMs = Math.round(off * 10000) / 10;
    if (it.kind === 'tick') {
      this._emit('holdTick', { note: it.note, grade, lane: it.lane, width: it.width, critical: it.critical, combo: s.combo, time: t, age });
    } else {
      this._emit('judge', {
        note: it.note, grade, offsetMs, lane: it.lane, width: it.width, kind: it.kind,
        critical: it.critical, combo: s.combo, time: t, age, flick: it.flick, prism,
      });
    }
    if (grade === 'miss') this._emit('miss', { note: it.note, kind: it.kind, lane: it.lane, width: it.width, time: t, age });
    this._emit('combo', s.combo);
    if (this.sfx && this.engine && this.engine.playSfx && grade !== 'miss' && age < 0.1) {
      try {
        this.engine.playSfx(it.kind === 'tick' ? 'tick' : it.flick ? 'flick' : grade === 'perfect' ? 'perfect' : grade === 'great' ? 'great' : 'good');
      } catch (e) { /* audio optional */ }
    }
    if (this._judgedCount >= this.total && !this._completed) {
      this._completed = true;
      s.fullCombo = s.bad === 0 && s.miss === 0;
      s.allPerfect = s.perfect === this.total;
      this._emit('complete', s);
    }
  }

  _advanceCursor() {
    const items = this.items;
    while (this._cursor < items.length && items[this._cursor].state === DONE) this._cursor++;
  }
  _pruneActive() {
    const a = this._active;
    let w = 0;
    for (let i = 0; i < a.length; i++) { if (a[i].pending > 0) a[w++] = a[i]; else a[i].bound = null; }
    a.length = w;
  }

  /** Advance the simulation to songTime. Handles big forward jumps (everything in between is
   *  processed in time order) and backward jumps (state is rewound). */
  update(songTime) {
    if (!Number.isFinite(songTime)) return;
    if (this.time === -Infinity && !this._auto && this.items.length && songTime > this.items[0].time + 1) {
      this.seek(songTime);   // starting mid-song (practice / debug ?t=): skip, don't mass-miss
    } else if (songTime < this.time - 0.3) {
      if (this._auto) this.reset(); else this.seek(songTime);
    }
    this.time = songTime;
    this._clock = songTime;
    if (this._auto) this._updateAuto(songTime);
    else this._updateManual(songTime);
    this._pruneActive();
    this._advanceCursor();
    // expose current lane of active holds for renderers
    for (const hs of this._active) { holdLaneAt(hs.note, songTime, this._tmp); hs.lane = this._tmp.lane; hs.width = this._tmp.width; }
  }

  _updateAuto(T) {
    const items = this.items;
    for (let i = this._cursor; i < items.length; i++) {
      const it = items[i];
      if (it.time > T) break;
      if (it.state === DONE) continue;
      if (it.kind === 'tail') {
        this._finishTail(it.hold, 'perfect', 0, it.time);
      } else if (it.kind === 'head') {
        const hs = it.hold;
        this._record(it, 'perfect', 0, it.time);
        hs.headGrade = 'perfect';
        this._activate(hs);
        hs.bound = AUTO_PTR;
        if (!hs.started) {
          hs.started = true;
          this._emit('holdStart', { note: hs.note, lane: it.lane, width: it.width, pointerId: 'auto', time: it.time, age: Math.max(0, T - it.time) });
        }
      } else {
        this._record(it, 'perfect', 0, it.time);
      }
    }
  }

  _updateManual(T) {
    const lg = this._linger;
    if (lg && (lg.item.state !== CLAIMED || T - lg.item.claimT > FLICK_TIME + 0.02)) {
      if (lg.item.state === CLAIMED) { lg.item.state = UNJ; lg.item.claim = null; }
      this._linger = null;
    }
    // flick claims expire
    for (let i = 0; i < this._ptrs.length; i++) {
      const p = this._ptrs[i], c = p.claim;
      if (c && T - c.claimT > FLICK_TIME + 0.02) { c.state = UNJ; c.claim = null; p.claim = null; }
    }
    // hold following / re-grab
    const tmp = this._tmp;
    for (let h = 0; h < this._active.length; h++) {
      const hs = this._active[h];
      if (hs.pending <= 0) continue;
      holdLaneAt(hs.note, T, tmp);
      const b = hs.bound;
      if (!b && hs.releasedAt >= 0 && hs.tail.state === UNJ) {
        // released early and nobody re-grabbed within the grace period -> tail lost
        if (this._findHolder(hs, T)) { /* re-grab below */ }
        else if (T - hs.releasedAt > HOLD_GRACE) {
          hs.broken = true; const rt = hs.releasedAt; hs.releasedAt = -1;
          this._finishTail(hs, 'miss', rt - hs.tail.time, rt + HOLD_GRACE);
          continue;
        }
      }
      if (b) {
        if (b === AUTO_PTR || !b.down || !this._inReach(b, tmp.lane, tmp.width, HOLD_TOL)) {
          if (b !== AUTO_PTR) b.bound = null;
          hs.bound = null;
          this._emit('holdBreak', { note: hs.note, time: T });
        }
      }
      if (!hs.bound && T <= hs.tail.time + BAD) {
        for (let i = 0; i < this._ptrs.length; i++) {
          const p = this._ptrs[i];
          if (p.down && !p.bound && this._inReach(p, tmp.lane, tmp.width, HOLD_TOL)) { this._bind(hs, p, T); break; }
        }
      }
    }
    // time-driven items
    const items = this.items;
    for (let i = this._cursor; i < items.length; i++) {
      const it = items[i];
      if (it.time > T) break;
      if (it.state !== UNJ) continue;
      const late = T - it.time > it.late;
      switch (it.kind) {
        case 'tap': case 'flick':
          if (late) this._record(it, 'miss', T - it.time, it.time);
          break;
        case 'head':
          if (late) {
            const hs = it.hold; hs.headGrade = 'miss';
            this._record(it, 'miss', T - it.time, it.time);
            this._activate(hs);
          }
          break;
        case 'tick':
          if (it.hold.bound) this._record(it, 'perfect', 0, it.time);
          else if (late) this._record(it, 'miss', 0, it.time);
          break;
        case 'trace': {
          // collected by a contact that is actually playing: pressed or moved within TRACE_IDLE
          // (a thumb parked on the field doesn't farm traces); collecting one keeps the chain alive
          let over = null;
          for (let k = 0; k < this._ptrs.length; k++) {
            const p = this._ptrs[k];
            if (p.down && it.time - p.act <= TRACE_IDLE + 1e-6 && this._inReach(p, it.lane, it.width, REACH)) { over = p; break; }
          }
          if (over) { over.act = it.time; this._record(it, 'perfect', 0, it.time); }
          else if (late) this._record(it, 'miss', 0, it.time);
          break;
        }
        case 'tail': {
          const hs = it.hold;
          if (!it.flick && hs.bound) this._finishTail(hs, 'perfect', 0, it.time);
          else if (late) this._finishTail(hs, 'miss', T - it.time, it.time);
          break;
        }
      }
    }
  }

  dispose() {
    this._listeners = Object.create(null);
    this._releaseAllPointers();
  }
}

export default Judge;
