// PRISMLINE — AudioEngine: sample-accurate music clock, synthesized chord-aware hit/UI sounds, master bus + analyser.
//
// Clock model: the song position is derived from the AUDIO clock (AudioContext output timestamp /
// currentTime minus output+base latency, minus user offset). The raw audio position is de-jittered as an offset
// against performance.now() (one-pole, tau 0.5 s; jumps > 8 ms re-anchor at once), and the visual clock follows it
// slew-rate limited: +-0.5 % speed for errors under 4 ms, +-5 % up to 12 ms, so timestamp jitter and frame gaps
// never show up as note-speed wobble. While playing, songTime is strictly MONOTONIC: > 12 ms behind snaps
// forward, > 12 ms ahead runs the visual clock at >= 0.5x speed (never rewinds). After a FRAME GAP (> 50 ms between
// two songTime reads: a main-thread hitch) the visual clock does not jump the whole gap in one frame: it eases toward
// the audio clock over the next 3 frames (half the remaining error per frame), so notes glide through a hitch instead
// of teleporting; judgement never uses this clock (songTimeAt maps input onto the raw audio clock). If currentTime stalls (> 100 ms
// without advancing while 'running' — the audio thread was starved), the clock coasts on performance.now() for
// at most 150 ms and then holds until audio resumes. Only explicit play/seek re-anchors backwards. While the
// context is suspended (autoplay policy, interruption) a performance.now() clock anchored at the current visual
// time keeps the game running at 1.0x; on resume (polled every frame) the audio restarts at the visual position
// once the output clock really advances, so a suspend/resume costs no visual slow-down.
//
// Bus: music + sfx -> master -> soft-clip WaveShaper (transparent below 0.75; no look-ahead, no added
// latency, no pumping) -> analyser -> out.
//
// Hit sounds follow the HARMONY (setHarmony: the song's chord timeline) — tap sparkles sit on the current
// chord's root + 5th, critical arps spell the current chord, hold sustains cross-fade to the new chord's
// root + 5th when the harmony moves under a held note. Key-level sounds (full combo, ui) follow setKeys.
// Judgement tiers differ in TIMBRE and ENVELOPE, not level: the peaks sit within 3.5 dB (PERFECT -3, GREAT -4.5,
// GOOD -6.5 dBFS) and all attacks land within 0-2 ms, so timing feels identical and GOOD never sounds like a dud:
//  PERFECT  = body + a +3 dB 2-5 kHz click layer (6 ms) + 2 ms high click + 3-6 kHz metallic "glint" + FM sparkle
//             (root / 5th / octave) + 7 kHz air, +4 dB shelf at 6 kHz; 140 ms, the tonal tail is -12 dB by 60 ms (a
//             16th stream at 174 BPM — 86 ms apart — stays a row of distinct sparkles, not a chord wash)
//  GREAT    = the same body + sparkle a 4th lower, click layer at -6 dB, no glint / air, low-passed at 8 kHz, 120 ms
//  GOOD     = body only (lower, 420 -> 260 Hz), low-passed at 2.5 kHz, 80 ms long, no sparkle (a dull "thock")
//  TICK     = a 15 ms band-passed noise tick only (hold / trace ticks: rhythm, no pitch to mask the music)
// Hit bus: every hit voice sums into a zero-latency soft limiter capped at -6 dBFS (at the default sfx volume);
// voices fired within 15 ms of each other (chords) share the level (1/sqrt(n)), and a DENSITY limiter keeps streams
// clean: when more than 2 hit voices started in the last 120 ms, the new one plays at 0.7x and the older tails (60 ms
// past their attack) are released over 20 ms.
//  MISS     = a 90 ms detuned low tick (~95 Hz pair + a muted knock), peak ~0.3
//  CRITICAL = PERFECT + chord arpeggio + a 1.5x pitched shimmer tail through a short 120 ms plate

const MUTE = (() => { try { return new URLSearchParams(location.search).get('mute') === '1'; } catch { return false; } })();
const TAU = Math.PI * 2;
// user-facing defaults (settings sliders) and the bus gains they map to
const MUSIC_DEFAULT = 0.8, SFX_DEFAULT = 0.7;
const MUSIC_GAIN = 0.8, SFX_GAIN = 0.55;
// 3-step mix balance: [music multiplier, sfx multiplier]
const BALANCE = { music: [1, 0.72], balanced: [1, 1], sfx: [0.82, 1.3] };
const KEYED = new Set(['fullcombo']);
const CHORDAL = new Set(['perfect', 'great', 'critical', 'flick', 'flick-l', 'flick-r', 'tick', 'trace', 'hold', 'hold-loop']);
const RR_RATE = { perfect: 0.004, great: 0.004, good: 0.012, critical: 0.003, tick: 0.006, trace: 0.006, hold: 0.004, flick: 0.012, 'flick-l': 0.012, 'flick-r': 0.012 };
const PC_NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// sine table (x in cycles) for fast offline synthesis of the hit-sound sets
const SIN_N = 4096, SIN_T = new Float32Array(SIN_N + 1); for (let i = 0; i <= SIN_N; i++) SIN_T[i] = Math.sin(TAU * i / SIN_N);
const tsin = (x) => { x -= Math.floor(x); const p = x * SIN_N, k = p | 0; return SIN_T[k] + (SIN_T[k + 1] - SIN_T[k]) * (p - k); };

/** chord root pitch class from a chord name like 'C#7sus', 'Bbmaj9', 'A/C#', 'Em7b5(+1)' */
export function chordRootPc(name) {
  const m = /^([A-G])(#|b)?/.exec(name || ''); if (!m) return null;
  let pc = PC_NAMES[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  const tr = /\(\+(\d+)\)/.exec(name); if (tr) pc += +tr[1];
  return ((pc % 12) + 12) % 12;
}

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null; // pre-clipper master
    this.musicGain = null;
    this.sfxGain = null;
    this.analyser = null;
    this.muted = MUTE;
    this.onEnded = null;
    this.ended = false;
    this.hitAssist = true;    // early (in-window) taps: hit sound lands exactly on the note's audio time
    this._hitOffset = 0;      // s, extra shift for hit sounds only (settings "hit-sound offset")
    this._buffer = null; this._src = null; this._srcGain = null;
    this._playing = false; this._pausedAt = 0; this._offset = 0;
    this._startCtx = 0; this._perfAnchor = 0; this._perfAnchorSong = 0;
    this._smooth = 0; this._lastSmoothPerf = 0; this._lastCt = -1; this._lastCtPerf = 0;
    this._stallAt = -1;       // smoothed song time when a currentTime stall was detected (-1 = none)
    this._susp = false;       // context suspended under a playing song (raw clock runs on performance.now())
    this._resCt = -1;         // currentTime when a resume was first seen (-1 = none)
    this._rawOff = 0; this._rawOffT = 0; // de-jittered (raw song time - perf seconds) and when it was last updated
    this.clockStats = { backSnaps: 0, maxBackMs: 0, stalls: 0, catchUps: 0 };
    this._catchN = 0; // frames left in a post-hitch catch-up
    this._sfx = {}; this._pool = []; this._holdPool = []; this._holds = new Map(); this._rr = {};
    this._keySets = new Map(); this._keys = [{ time: 0, set: null }]; this._keyName = '';
    this._chordSets = new Map(); this._harm = null; this._holdTimer = 0;
    this._vol = { music: MUSIC_DEFAULT, sfx: SFX_DEFAULT }; this._balance = 'balanced';
    this._levels = { level: 0, low: 0, mid: 0, high: 0, beat: 0, rms: 0 };
    this._lowAvg = 0; this._lastBeat = 0;
    this._preview = null;
    this._initP = null;
    this._seed = 0x2545f491;
  }

  // ------------------------------------------------------------ setup
  init() {
    if (this._initP) return this._initP;
    this._initP = (async () => {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AC) { console.warn('[audio] WebAudio unavailable — running silent clock'); return; }
      // iOS / iPadOS 16.4+: play through the ring/silent switch like a music app
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (_) { /* unsupported */ }
      const ctx = this.ctx = new AC({ latencyHint: 'interactive' });
      this.musicGain = ctx.createGain(); this.musicGain.gain.value = MUSIC_GAIN;
      this.sfxGain = ctx.createGain(); this.sfxGain.gain.value = SFX_GAIN;
      // hit bus cap: tanh soft limiter, linear to -7.6 dBFS, asymptote -6 dBFS (output terms at the default bus gain);
      // a WaveShaper has no look-ahead, so hit sounds keep their sample-accurate timing
      this._hitBus = ctx.createGain(); this._hitBus.gain.value = 0.5; // pre-scale: the curve spans +-2 of signal
      const hc = this._hitCap = ctx.createWaveShaper();
      { const n = 4096, c = new Float32Array(n), cap = 0.5 / SFX_GAIN, k = cap * 0.83; for (let i = 0; i < n; i++) { const x = ((i / (n - 1)) * 2 - 1) * 2, a = Math.abs(x); c[i] = Math.sign(x) * (a <= k ? a : k + (cap - k) * Math.tanh((a - k) / (cap - k))); } hc.curve = c; hc.oversample = 'none'; }
      this._hitBus.connect(hc); hc.connect(this.sfxGain);
      this.masterGain = ctx.createGain();
      // soft clipper instead of a compressor: no gain pumping on hits, and no hidden look-ahead delay
      const clip = this._clip = ctx.createWaveShaper();
      { const n = 2048, c = new Float32Array(n), k = 0.75; for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2.4 - 1.2, a = Math.abs(x); c[i] = Math.sign(x) * (a <= k ? a : k + (1 - k) * Math.tanh((a - k) / (1 - k))); } clip.curve = c; clip.oversample = 'none'; }
      this.analyser = ctx.createAnalyser(); this.analyser.fftSize = 1024; this.analyser.smoothingTimeConstant = 0.6;
      // the low band of the masters is dense: give the analyser headroom so the kick detector (getLevels) can see transients
      this.analyser.minDecibels = -100; this.analyser.maxDecibels = -20;
      this._out = ctx.createGain(); this._out.gain.value = this.muted ? 0 : 1;
      // WaveShaper curve spans [-1, 1] of its input; pre-scale so the curve's x range (+-1.2) maps to signal +-1.2
      this._pre = ctx.createGain(); this._pre.gain.value = 1 / 1.2;
      this.musicGain.connect(this.masterGain); this.sfxGain.connect(this.masterGain);
      this.masterGain.connect(this._pre); this._pre.connect(clip); clip.connect(this.analyser); this.analyser.connect(this._out); this._out.connect(ctx.destination);
      this._freq = new Uint8Array(this.analyser.frequencyBinCount);
      this._td = new Float32Array(this.analyser.fftSize);
      for (let i = 0; i < 28; i++) {
        const g = ctx.createGain(), p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        if (p) { g.connect(p); p.connect(this._hitBus); } else g.connect(this._hitBus);
        this._pool.push({ gain: g, pan: p, src: null, until: 0, when: 0, base: 1, chordal: false });
      }
      // hold sustain voices: 2 cross-fade slots -> gain -> low-pass (opens over the hold) -> pan
      for (let i = 0; i < 8; i++) {
        const g = ctx.createGain(), f = ctx.createBiquadFilter(), p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        const a = ctx.createGain(), b = ctx.createGain(); a.connect(g); b.connect(g);
        g.gain.value = 0; f.type = 'lowpass'; f.frequency.value = 1500; f.Q.value = 0.7;
        g.connect(f); if (p) { f.connect(p); p.connect(this._hitBus); } else f.connect(this._hitBus);
        this._holdPool.push({ gain: g, filt: f, pan: p, slots: [{ g: a, src: null }, { g: b, src: null }], cur: 0, set: null, until: 0, id: null });
      }
      this._buildSfx();
      this.setKey(2, 'major');
      this._applyBus(0);
      ctx.addEventListener('statechange', () => this._onState());
      this._watchDevices();
      // iOS Safari only unlocks WebAudio from inside a user gesture: resume AND start a silent 1-sample buffer.
      // Also recovers the 'interrupted' state after a phone call / app switch.
      const unlock = () => {
        if (ctx.state === 'running') return;
        ctx.resume().catch(() => {});
        try { const s = ctx.createBufferSource(); s.buffer = ctx.createBuffer(1, 1, ctx.sampleRate); s.connect(ctx.destination); s.start(0); } catch (_) { /* ok */ }
      };
      for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, unlock, { capture: true, passive: true });
      try { if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]); } catch { /* needs gesture */ }
    })();
    return this._initP;
  }
  setMuted(m) { this.muted = !!m; if (this._out) this._out.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.01); }
  /** user-facing volumes 0..1 (settings sliders; defaults 0.8 / 0.7) — mapped onto the bus gains + mix balance */
  setVolumes({ music, sfx } = {}) {
    if (music != null) this._vol.music = +music;
    if (sfx != null) this._vol.sfx = +sfx;
    if (this.ctx) this._applyBus(0.02);
  }
  /** 3-step music / hit-sound balance: 'music' | 'balanced' (default) | 'sfx' (also accepts 0 / 1 / 2) */
  setMixBalance(mode) {
    const m = typeof mode === 'number' ? ['music', 'balanced', 'sfx'][Math.max(0, Math.min(2, mode | 0))] : mode;
    this._balance = BALANCE[m] ? m : 'balanced';
    if (this.ctx) this._applyBus(0.02);
  }
  get mixBalance() { return this._balance; }
  static get mixBalanceModes() { return Object.keys(BALANCE); }
  _applyBus(tc) {
    const [bm, bs] = BALANCE[this._balance], t = this.ctx.currentTime;
    const m = this._vol.music / MUSIC_DEFAULT * MUSIC_GAIN * bm, s = this._vol.sfx / SFX_DEFAULT * SFX_GAIN * bs;
    if (tc > 0) { this.musicGain.gain.setTargetAtTime(m, t, tc); this.sfxGain.gain.setTargetAtTime(s, t, tc); } else { this.musicGain.gain.value = m; this.sfxGain.gain.value = s; }
  }
  static get defaultVolumes() { return { music: MUSIC_DEFAULT, sfx: SFX_DEFAULT }; }
  /** user offset in ms (positive = audio heard later → visuals/judgement shift later). Also remembered for the
   *  current output device (see deviceOffsetMs), unless opts.store === false. */
  setOffset(ms, opts) {
    this._offset = (+ms || 0) / 1000; this._lastSmoothPerf = 0;
    if (!opts || opts.store !== false) this._storeDeviceOffset(this._offset * 1000);
  }
  get offsetMs() { return this._offset * 1000; }
  // ---- per-output-device latency offsets: Bluetooth / USB / Android outputs differ by 100-250 ms, so a calibrated
  // offset is stored per device (sinkId + a 20 ms output-latency bucket) and re-applied when the device changes
  /** key of the current output device */
  get deviceKey() {
    const c = this.ctx; if (!c) return 'none';
    const sk = typeof c.sinkId === 'string' ? c.sinkId : c.sinkId && c.sinkId.type ? c.sinkId.type : '';
    return (sk || 'default') + '|' + Math.round(this._latency() / 0.02);
  }
  _deviceOffsets() { try { return JSON.parse(localStorage.getItem('prismline.deviceOffsets') || '{}') || {}; } catch { return {}; } }
  _storeDeviceOffset(ms) { if (!this.ctx) return; try { const m = this._deviceOffsets(); m[this.deviceKey] = Math.round(ms); localStorage.setItem('prismline.deviceOffsets', JSON.stringify(m)); } catch { /* storage blocked */ } }
  /** calibrated offset (ms) stored for the current output device, or null (never calibrated on this device) */
  deviceOffsetMs() { const v = this._deviceOffsets()[this.deviceKey]; return Number.isFinite(v) ? v : null; }
  /** true when this output device has no stored calibration (the UI can offer the tap-calibration prompt) */
  get needsCalibration() { return this.deviceOffsetMs() == null; }
  _watchDevices() {
    const md = globalThis.navigator && navigator.mediaDevices; if (!md || !md.addEventListener) return;
    md.addEventListener('devicechange', () => {
      // the output latency settles a moment after a route change: re-read it, then apply that device's stored offset
      setTimeout(() => { const o = this.deviceOffsetMs(); if (o != null && Math.abs(o - this.offsetMs) > 0.5) this.setOffset(o, { store: false }); if (this.onDeviceChange) this.onDeviceChange(this.deviceKey, o); }, 400);
    });
  }
  /** hit-sound-only offset in ms (positive = later); applies to scheduled / assisted hit sounds */
  setHitSoundOffset(ms) { this._hitOffset = Math.max(-0.1, Math.min(0.1, (+ms || 0) / 1000)); }

  // ------------------------------------------------------------ key + harmony (musical hit sounds)
  /** tonic: pitch class 0..11 (C=0), mode 'major'|'minor' */
  setKey(tonic, mode = 'major') { this.setKeys([{ time: 0, tonic, mode }]); }
  /** key timeline [{time (song s), tonic, mode}] — e.g. song.keys (follows key lifts). Clears the harmony
   *  (call setHarmony afterwards); without a harmony, the key's I chord is used. */
  setKeys(keys) {
    if (!this.ctx || !keys || !keys.length) return;
    const list = keys.map((k) => ({ time: k.time || 0, tonic: ((k.tonic % 12) + 12) % 12, mode: k.mode === 'minor' ? 'minor' : 'major' })).sort((a, b) => a.time - b.time);
    // key-level sets (full-combo jingle, ~100-250 ms of synthesis) are only needed after the song: built in idle time
    for (const k of list) { k.set = this._keySets.get(k.tonic + k.mode) || null; k.chord = this._chordSet(k.tonic, k.mode === 'minor' ? [0, 3, 7] : [0, 4, 7]); }
    list[0].time = -Infinity;
    this._keys = list; this._harm = null;
    const lazy = (dl) => {
      if (this._keys !== list) return; const k = list.find((x) => !x.set); if (!k) return;
      const id = k.tonic + k.mode, have = this._keySets.get(id);
      if (have) { k.set = have; idle(); return; }
      // step the generator only while the idle deadline lasts (>= 3 ms left): the jingle never costs a frame
      const it = this._keyGen && this._keyGen.id === id ? this._keyGen.it : (this._keyGen = { id, it: this._buildKeyedGen(k.tonic, k.mode) }).it;
      let r; const t0 = performance.now();
      do r = it.next(); while (!r.done && (dl && dl.timeRemaining ? dl.timeRemaining() > 3 : performance.now() - t0 < 4));
      if (r.done) { this._keySets.set(id, r.value); k.set = r.value; this._keyGen = null; }
      idle();
    };
    const idle = () => (globalThis.requestIdleCallback ? requestIdleCallback(lazy, { timeout: 4000 }) : setTimeout(lazy, 30));
    idle();
    this._keyName = keys.map((k) => `${k.tonic}${k.mode === 'minor' ? 'm' : ''}`).join(',');
  }
  /** chord timeline [{time (song s), dur, root (pc) | name, pcs: [pitch classes]}] — e.g. song.harmony */
  setHarmony(list) {
    if (!this.ctx) return;
    if (!list || !list.length) { this._harm = null; return; }
    const out = [];
    for (const h of list) {
      const pcs = [...new Set([...(h.pcs || [])].map((p) => ((p % 12) + 12) % 12))];
      const root = h.root != null ? ((h.root % 12) + 12) % 12 : chordRootPc(h.name);
      if (root == null || !pcs.length) continue;
      const iv = [...new Set(pcs.map((p) => (p - root + 12) % 12))].sort((a, b) => a - b);
      const id = root + ':' + iv.join('.');
      out.push({ time: h.time, root, iv, set: this._chordSets.get(id) || null });
    }
    out.sort((a, b) => a.time - b.time);
    if (!out.length) { this._harm = null; return; }
    out[0].time = -Infinity;
    this._harm = out;
    // the first chord now; the rest are built in small idle slices (each ~5 ms) during the count-in, in song order
    this._harmSet(out[0]);
    this._prebuild();
  }
  _harmSet(e) { return e.set || (e.set = this._chordSet(e.root, e.iv)); }
  _prebuild() {
    if (this._prebuildPending) return;
    const H = this._harm; const next = H && H.find((e) => !e.set && !this._chordSets.has(e.root + ':' + e.iv.join('.')));
    if (H) for (const e of H) if (!e.set) { const s = this._chordSets.get(e.root + ':' + e.iv.join('.')); if (s) e.set = s; }
    if (!next) return;
    this._prebuildPending = true;
    const run = () => { this._prebuildPending = false; if (this._harm === H) { this._harmSet(next); this._prebuild(); } };
    if (globalThis.requestIdleCallback) requestIdleCallback(run, { timeout: 120 }); else setTimeout(run, 16);
  }
  _keyAt(st) { const K = this._keys; let k = K[0]; for (let i = 1; i < K.length; i++) if (st >= K[i].time - 0.05) k = K[i]; return k; }
  _keySet(tonic, mode) {
    const id = tonic + mode; let s = this._keySets.get(id);
    if (!s) { s = this._buildKeyed(tonic, mode); this._keySets.set(id, s); }
    return s;
  }
  /** cached chord-tone set; ivs = chord intervals above the root */
  _chordSet(root, ivs) {
    const iv = [...new Set(ivs)].sort((a, b) => a - b);
    const id = root + ':' + iv.join('.');
    let s = this._chordSets.get(id);
    if (!s) { s = this._buildChord(root, iv); this._chordSets.set(id, s); }
    return s;
  }
  /** song time a context time corresponds to (no latency: hit sounds are scheduled on the music's own timeline) */
  _songAtCtx(when) { return this._playing && !this._virtual ? when - this._startCtx : this._playing ? this.songTime : -1; }
  _harmAt(st) {
    const H = this._harm; let lo = 0, hi = H.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (H[m].time <= st) lo = m; else hi = m - 1; }
    return this._harmSet(H[lo]);
  }
  _bufFor(name, when) {
    if (!CHORDAL.has(name) && !KEYED.has(name)) return this._sfx[name];
    const st = this._songAtCtx(when) + 0.02; // a tap a hair early on a chord change already hears the new chord
    if (CHORDAL.has(name)) {
      const set = this._harm && this._playing ? this._harmAt(st) : (this._playing ? this._keyAt(st) : this._keys[0]).chord;
      return set ? set[name] : null;
    }
    const k = this._playing ? this._keyAt(st) : this._keys[0];
    if (!k.set) k.set = this._keySet(k.tonic, k.mode);
    return k.set[name];
  }

  // ------------------------------------------------------------ transport
  /** Start `buffer` so that songTime === startAt now. Negative startAt gives a lead-in (music starts later). */
  play(buffer, startAt = 0, resync = false) {
    this._stopSource(0.004); if (!resync) this.stopAllHolds();
    this._buffer = buffer || this._buffer; this.ended = false;
    const pn = performance.now();
    const ctx = this.ctx;
    const lead = 0.06;
    this._virtual = !(ctx && this._buffer);
    if (!this._virtual) {
      const when = ctx.currentTime + lead;
      const src = ctx.createBufferSource(); src.buffer = this._buffer;
      const g = ctx.createGain(); src.connect(g); g.connect(this.musicGain);
      const off = Math.max(0, startAt), startWhen = when + Math.max(0, -startAt);
      if (off < this._buffer.duration) {
        g.gain.setValueAtTime(0, startWhen); g.gain.linearRampToValueAtTime(1, startWhen + (off > 0 ? 0.008 : 0.001));
        src.start(startWhen, off);
      }
      src.onended = () => { if (this._src === src) { this.ended = true; if (this.onEnded) this.onEnded(); } };
      this._src = src; this._srcGain = g;
      this._startCtx = when - startAt;
      this._perfAnchor = pn + lead * 1000 + this._latency() * 1000; this._perfAnchorSong = startAt;
      this._lastCt = ctx.currentTime; this._lastCtPerf = pn;
    } else {
      this._perfAnchor = pn; this._perfAnchorSong = startAt;
    }
    this._playing = true; this._stallAt = -1; this._susp = !this._virtual && ctx.state !== 'running'; this._resCt = -1; this._rawOffT = 0;
    if (!resync) { this._smooth = startAt - this._offset - lead; this._lastSmoothPerf = 0; }
  }
  stop() { this._stopSource(0.03); this.stopAllHolds(); this._playing = false; this._pausedAt = 0; }
  pause() { if (!this._playing) return; this._pausedAt = this.songTime; this._stopSource(0.015); this.stopAllHolds(); this._playing = false; }
  resume() { if (this._playing) return; this.play(this._buffer, this._pausedAt + this._offset); }
  /** jump to song position t (keeps play/pause state) */
  seek(t) { if (this._playing) this.play(this._buffer, t + this._offset); else this._pausedAt = t; }
  get isPlaying() { return this._playing; }
  get duration() { return this._buffer ? this._buffer.duration : 0; }

  _stopSource(fade) {
    const src = this._src, g = this._srcGain; this._src = null; this._srcGain = null;
    if (!src || !this.ctx) return;
    const t = this.ctx.currentTime;
    try { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.linearRampToValueAtTime(0, t + fade); src.stop(t + fade + 0.01); } catch { /* not started */ }
    src.onended = () => { try { src.disconnect(); g.disconnect(); } catch { /* */ } };
  }
  _latency() { const c = this.ctx; return c ? (c.outputLatency || 0) + (c.baseLatency || 0) : 0; }

  // ------------------------------------------------------------ clock
  /** context time currently audible at performance time pn (ms) */
  _audibleCtxTime(pn) {
    const ctx = this.ctx; const ct = ctx.currentTime;
    if (ct !== this._lastCt) { this._lastCt = ct; this._lastCtPerf = pn; }
    const fallback = ct + Math.min(0.03, (pn - this._lastCtPerf) / 1000) - this._latency();
    if (ctx.getOutputTimestamp) {
      const ts = ctx.getOutputTimestamp();
      if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
        // the timestamp can be a whole long task old (it is refreshed between tasks): extrapolate it up to 250 ms
        // instead of clamping at 60 ms (the clamp made raw lag ~15 ms behind after a 90 ms main-thread block)
        const v = ts.contextTime + Math.min(0.25, Math.max(0, (pn - ts.performanceTime) / 1000));
        // reject a stale timestamp (e.g. the first callbacks after a resume): it must agree with currentTime to 40 ms
        if (Math.abs(v - fallback) < 0.04) return v;
      }
    }
    return fallback;
  }
  /** unsmoothed latency-compensated song position (may jump either way; never drive visuals with it) */
  get rawSongTime() {
    if (!this._playing) return this._pausedAt;
    const pn = performance.now();
    if (this._virtual || !this.ctx || this.ctx.state !== 'running' || this._susp) return (pn - this._perfAnchor) / 1000 + this._perfAnchorSong - this._offset;
    return this._audibleCtxTime(pn) - this._startCtx - this._offset;
  }
  /** smoothed song position in seconds — strictly monotonic while playing */
  get songTime() {
    if (!this._playing) return this._pausedAt;
    const pn = performance.now();
    // context suspended / resumed under a playing song: polled here every frame (the 'statechange' event can arrive
    // a whole long task late). On suspend the raw clock switches to a perf clock anchored at the CURRENT visual time;
    // after a resume it stays there until currentTime really advances (the output device takes a few ms to restart),
    // then the audio is restarted at the visual position — the visuals never slow down for it.
    if (!this._virtual && this.ctx) {
      const run = this.ctx.state === 'running';
      if (!run && !this._susp) this._suspendAt(pn);
      else if (run && this._susp) { const ct = this.ctx.currentTime; if (this._resCt < 0) this._resCt = ct; else if (ct - this._resCt > 0.012) this._resync(pn); }
    }
    // the raw audio position is de-jittered as an offset against performance.now() (one-pole, tau 0.5 s; a jump
    // > 8 ms re-anchors at once), so the visual clock runs at a steady rate instead of chasing timestamp jitter
    const inst = this.rawSongTime - pn / 1000;
    if (!this._rawOffT || Math.abs(inst - this._rawOff) > 0.008) this._rawOff = inst;
    else this._rawOff += (inst - this._rawOff) * (1 - Math.exp(-(pn - this._rawOffT) / 500));
    this._rawOffT = pn;
    const target = pn / 1000 + this._rawOff;
    if (this._lastSmoothPerf === 0) { this._smooth = target; this._lastSmoothPerf = pn; this._catchN = 0; this._inCatch = false; return this._smooth; } // explicit play / seek
    const dt = (pn - this._lastSmoothPerf) / 1000;
    if (dt > 0) {
      const prev = this._smooth;
      let pred = prev + dt;
      // audio-clock stall: currentTime frozen > 100 ms while 'running' -> coast at most 150 ms, then hold
      const running = !this._virtual && this.ctx && this.ctx.state === 'running' && !this._susp;
      if (running && pn - this._lastCtPerf > 100) {
        if (this._stallAt < 0) { this._stallAt = prev; this.clockStats.stalls++; }
        pred = Math.min(pred, this._stallAt + 0.15);
      } else this._stallAt = -1;
      let err = target - pred;
      let v;
      // post-hitch catch-up: on the gap frame advance by half of (gap + error) at most, then close half of the
      // remaining error per frame for 3 frames
      this._inCatch = false;
      if (dt > 0.05 && this._stallAt < 0 && err > -0.012) { this._catchN = 3; this.clockStats.catchUps++; }
      if (this._stallAt >= 0) v = pred;
      else if (this._catchN > 0) {
        this._catchN--;
        const lag = target - prev; // where the audio is, relative to the last visual position
        // ease 0.5 on the gap frame, then 0.6 and 1.0 of the remaining error -> aligned again 3 frames after the hitch
        v = dt > 0.05 ? prev + Math.max(0.0167, lag * 0.5) : pred + Math.max(0, err) * (this._catchN === 0 ? 1 : 0.6);
        this._inCatch = true;
      }
      // > 12 ms behind audio (a frame hitch): jump to within 6 ms of the audio clock in this frame, and let the slew
      // below catch up the rest over the next ~8 frames -> a hitch is never followed by a full-size highway jump
      else if (err > 0.012) v = Math.max(pred, target - 0.006);
      else if (err > -0.012) {
        // small errors: slew-rate limited (+-0.5 % speed under 4 ms, +-5 % up to 12 ms) -> no visible speed wobble
        const cap = (Math.abs(err) < 0.004 ? 0.005 : 0.05) * dt;
        v = pred + Math.max(-cap, Math.min(cap, err * Math.min(1, dt * 8)));
      } else {
        // ahead of audio -> run slower (>= 0.5x real time), never rewind
        v = pred + Math.max(err * Math.min(1, dt * 12), -0.5 * dt);
        if (err < -0.04) { this.clockStats.backSnaps++; this.clockStats.maxBackMs = Math.max(this.clockStats.maxBackMs, -err * 1000); }
      }
      if (v > prev) this._smooth = v;
    }
    this._lastSmoothPerf = pn;
    return this._smooth;
  }
  /** map a performance.now()/event.timeStamp (ms) to song time — for precise input judgement */
  //  (mapped through the RAW audio clock, never the smoothed visual one; does not touch the smoothing state)
  songTimeAt(perfMs) { if (!this._playing) return this._pausedAt; const lag = Math.max(0, Math.min(0.25, (performance.now() - perfMs) / 1000)); return this.rawSongTime - lag; }

  /** visual clock extrapolated to perf time pn without touching the smoothing state */
  _visualAt(pn) { return this._lastSmoothPerf ? this._smooth + Math.max(0, pn - this._lastSmoothPerf) / 1000 : this._smooth; }
  _suspendAt(pn) {
    this._susp = true; this._resCt = -1; this._perfAnchor = pn;
    // (inside a post-hitch catch-up the visual clock trails the audio on purpose: anchor at the audio position, so a
    // suspend in those 3 frames does not rewind the song by the catch-up lag)
    const vis = this._visualAt(pn), aud = this._rawOffT ? pn / 1000 + this._rawOff : vis;
    this._perfAnchorSong = (this._catchN > 0 || this._inCatch ? Math.max(vis, aud) : vis) + this._offset;
  }
  _resync(pn) {
    this._susp = false; this._resCt = -1;
    if (!this._playing || !this._buffer || this._virtual) return;
    this.play(this._buffer, this._visualAt(pn) + this._offset + 0.06 + this._latency(), true);
  }
  _onState() {
    if (!this.ctx) return;
    if (this.ctx.state !== 'running') { if (this._playing && !this._virtual && !this._susp) this._suspendAt(performance.now()); return; }
    if (this._susp) return; // resumed: the songTime poll restarts the audio once currentTime advances
    if (this.ctx.state === 'running' && this._playing && this._buffer && !this._virtual) {
      // context was suspended while the virtual clock ran: re-sync audio to the visual position. The audio restarts
      // so that it is audible exactly at the current visual time (+ lead + latency); the visual clock is NOT rewound.
      // (extrapolate the visual clock directly: running the songTime getter here would compare it with the audio
      // clock from before the suspend and log a bogus 'slewed back' event)
      const t = this._lastSmoothPerf ? this._smooth + Math.max(0, performance.now() - this._lastSmoothPerf) / 1000 : this.songTime;
      if (Math.abs(this.rawSongTime - t) > 0.03) this.play(this._buffer, t + this._offset + 0.06 + this._latency(), true);
    }
  }

  // ------------------------------------------------------------ sfx playback
  _rand() { let x = this._seed; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this._seed = x; return ((x >>> 0) / 4294967296); }
  _voice(when) {
    let best = null;
    for (const v of this._pool) { if (!v.src || v.until <= when) return v; if (!best || v.until < best.until) best = v; }
    try { best.src.stop(when); } catch { /* */ }
    return best;
  }
  _pick(name, when) {
    const b = this._bufFor(name, when); if (!b) return null;
    if (!Array.isArray(b)) return b;
    const i = this._rr[name] = ((this._rr[name] | 0) + 1) % b.length; // round-robin
    return b[i];
  }
  _fire(name, when, gain = 1, pan = 0, rate = 1, loop = false) {
    const ctx = this.ctx; if (!ctx) return null;
    const buf = this._pick(name, when); if (!buf) return null;
    const v = this._voice(when);
    const jit = RR_RATE[name]; if (jit && !loop) rate *= 1 + (this._rand() * 2 - 1) * jit;
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = loop; if (rate !== 1) src.playbackRate.value = rate;
    src.connect(v.gain);
    // chord sharing: hit voices starting within 15 ms of each other split the level (1/sqrt(n)), earlier ones included
    const hitV = !name.startsWith('ui'); let n = 1;
    if (hitV) for (const u of this._pool) if (u !== v && u.src && u.chordal && Math.abs(u.when - when) < 0.015) n++;
    const share = n > 1 ? 1 / Math.sqrt(n) : 1;
    if (n > 1) for (const u of this._pool) if (u !== v && u.src && u.chordal && Math.abs(u.when - when) < 0.015) u.gain.gain.setValueAtTime(u.base * share, Math.max(u.when, ctx.currentTime));
    // density limiter: > 2 hit voices started in the last 120 ms -> this one at 0.7x, older tails released in 20 ms
    let dens = 1;
    if (hitV && !loop) {
      let recent = 0; for (const u of this._pool) if (u !== v && u.src && u.chordal && u.when <= when + 1e-4 && when - u.when < 0.12) recent++;
      if (recent >= 2) {
        dens = 0.7;
        const at = Math.max(when, ctx.currentTime);
        for (const u of this._pool) if (u !== v && u.src && u.chordal && when - u.when >= 0.06 && u.until > at + 0.02) {
          const gp = u.gain.gain; gp.cancelScheduledValues(at); gp.setValueAtTime(u.base * share, at); gp.linearRampToValueAtTime(0, at + 0.02);
          try { u.src.stop(at + 0.022); } catch { /* */ } u.until = at + 0.022;
        }
      }
    }
    v.when = when; v.base = gain * dens; v.chordal = hitV;
    v.gain.gain.cancelScheduledValues(when); v.gain.gain.setValueAtTime(gain * share * dens, when);
    if (v.pan) v.pan.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), when);
    src.start(when);
    v.src = src; v.until = loop ? Infinity : when + buf.duration / rate;
    src.onended = () => { try { src.disconnect(); } catch { /* */ } if (v.src === src) { v.src = null; v.until = 0; } };
    return v;
  }
  _name(kind, o) {
    if (kind === 'flick' && o && o.dir) return o.dir === 'left' ? 'flick-l' : o.dir === 'right' ? 'flick-r' : 'flick';
    return kind;
  }
  /** Play a sound now. kinds: perfect great good flick hold tick trace critical miss ui-hover ui-select ui-confirm ui-back fullcombo. opts {gain, pan, rate, dir} */
  playSfx(kind, opts) {
    if (!this.ctx) return;
    const o = opts || {}; const now = this.ctx.currentTime;
    this._fire(this._name(kind, o), now, o.gain ?? 1, o.pan ?? 0, o.rate ?? 1);
  }
  /** Live hit sound for a judged input. With hitAssist, an early tap inside the great window is scheduled to
   *  sound exactly on the note's audio time (on the beat); otherwise it plays immediately. */
  hitSound(kind, noteTime, opts) {
    const ctx = this.ctx; if (!ctx) return;
    const o = opts || {}; const now = ctx.currentTime; let at = now;
    if (this.hitAssist && this._playing && !this._virtual && ctx.state === 'running' && Number.isFinite(noteTime)) {
      const exact = this._startCtx + noteTime + this._hitOffset;
      // (capped at 35 ms: a tap further ahead of the beat sounds at once — feedback later than ~50 ms after the finger
      // lands reads as input lag, exactly when the player is rushing)
      if (exact > now && exact - now < 0.035) at = exact;
    }
    this._fire(this._name(kind, o), at, o.gain ?? 1, o.pan ?? 0, o.rate ?? 1);
  }
  /** Schedule a hit sound sample-accurately at song position `when` (s). Late calls (<40ms) play immediately. */
  scheduleHitSound(kind, when, opts) {
    const ctx = this.ctx; if (!ctx || !this._playing || this._virtual) return;
    const now = ctx.currentTime;
    let at = this._startCtx + when + (kind.startsWith('ui') ? 0 : this._hitOffset); // same output latency as the music
    if (ctx.state !== 'running') return;
    if (at < now) { if (now - at > 0.04) return; at = now; }
    const o = opts || {};
    this._fire(this._name(kind, o), at, o.gain ?? 1, o.pan ?? 0, o.rate ?? 1);
  }

  // ------------------------------------------------------------ hold sustains (chord-following)
  /** looping hold sustain; id = any key (note id). pan -1..1. Gain ducks by 1/sqrt(active holds). The pad
   *  cross-fades (40 ms) to the new chord's root + 5th whenever the harmony changes during the hold. */
  startHold(id, pan = 0) {
    if (!this.ctx || this._holds.has(id)) return;
    const now = this.ctx.currentTime;
    const buf = this._bufFor('hold-loop', now); if (!buf) return;
    let v = this._holdPool.find((h) => h.id == null && h.until <= now);
    if (!v) { v = this._holdPool.reduce((a, b) => (a.until < b.until ? a : b)); if (v.id != null) this._holds.delete(v.id); this._killSlots(v, now); }
    v.until = Infinity; v.id = id; v.cur = 0; v.set = buf;
    if (v.pan) v.pan.pan.setValueAtTime(Math.max(-1, Math.min(1, pan)), now);
    const f = v.filt.frequency; f.cancelScheduledValues(now); f.setValueAtTime(1500, now); f.setTargetAtTime(4000, now + 0.05, 1.4); // brightens over the hold
    this._slotStart(v, 0, buf, now, 0.004);
    this._holds.set(id, v);
    this._duckHolds(now, v);
    if (!this._holdTimer) this._holdTimer = setInterval(() => this._holdFollow(), 40);
  }
  _slotStart(v, k, buf, when, fade) {
    const s = v.slots[k], ctx = this.ctx;
    if (s.src) { try { s.src.stop(when); } catch { /* */ } }
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true; src.connect(s.g);
    s.g.gain.cancelScheduledValues(when); s.g.gain.setValueAtTime(0, when); s.g.gain.linearRampToValueAtTime(1, when + fade);
    src.start(when, (this._rand() * 0.9) * buf.duration);
    src.onended = () => { try { src.disconnect(); } catch { /* */ } if (s.src === src) s.src = null; };
    s.src = src;
  }
  _killSlots(v, when) {
    for (const s of v.slots) { if (s.src) { try { s.src.stop(when); } catch { /* */ } } }
  }
  /** cross-fade active holds to the chord that will be sounding ~60 ms from now */
  _holdFollow() {
    if (!this._holds.size || !this.ctx) { clearInterval(this._holdTimer); this._holdTimer = 0; return; }
    if (!this._harm || !this._playing) return;
    const now = this.ctx.currentTime, when = now + 0.06;
    const buf = this._bufFor('hold-loop', when);
    for (const v of this._holds.values()) {
      if (!buf || v.set === buf) continue;
      const old = v.slots[v.cur], k = v.cur ^ 1;
      old.g.gain.cancelScheduledValues(when); old.g.gain.setValueAtTime(1, when); old.g.gain.linearRampToValueAtTime(0, when + 0.04);
      if (old.src) { try { old.src.stop(when + 0.06); } catch { /* */ } }
      this._slotStart(v, k, buf, when, 0.04);
      v.cur = k; v.set = buf;
    }
  }
  _duckHolds(now, fresh) {
    const n = this._holds.size; if (!n) return; const g = 0.5 / Math.sqrt(n);
    for (const v of this._holds.values()) {
      const p = v.gain.gain; p.cancelScheduledValues(now);
      if (v === fresh) { p.setValueAtTime(0, now); p.linearRampToValueAtTime(g, now + 0.04); }
      else { p.setValueAtTime(p.value, now); p.linearRampToValueAtTime(g, now + 0.05); }
    }
  }
  stopHold(id) {
    const v = this._holds.get(id); if (!v) return; this._holds.delete(id);
    const now = this.ctx.currentTime;
    v.gain.gain.cancelScheduledValues(now); v.gain.gain.setValueAtTime(v.gain.gain.value, now); v.gain.gain.linearRampToValueAtTime(0, now + 0.08);
    this._killSlots(v, now + 0.1); v.until = now + 0.1; v.id = null; v.set = null;
    this._duckHolds(now, null);
  }
  stopAllHolds() { for (const id of [...this._holds.keys()]) this.stopHold(id); }

  // ------------------------------------------------------------ song-select preview
  /** loop a section of a song buffer with fades (does not touch songTime) */
  playPreview(buffer, start = 0, dur = 15) {
    if (!this.ctx || !buffer) return;
    this.stopPreview();
    const ctx = this.ctx, t = ctx.currentTime + 0.03;
    // a short preview-window buffer (music.renderPreview) starts at 0; a full song buffer starts at `start`
    const off = buffer.previewStart != null ? Math.max(0, start - buffer.previewStart) : start;
    const src = ctx.createBufferSource(); src.buffer = buffer; src.loop = true;
    src.loopStart = off; src.loopEnd = Math.min(buffer.duration, off + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.85, t + 0.6);
    src.connect(g); g.connect(this.musicGain); src.start(t, off);
    this._preview = { src, g, start, t };
  }
  stopPreview(fade = 0.35) {
    const p = this._preview; if (!p) return; this._preview = null;
    const t = this.ctx.currentTime;
    p.g.gain.cancelScheduledValues(t); p.g.gain.setValueAtTime(p.g.gain.value, t); p.g.gain.linearRampToValueAtTime(0, t + fade);
    try { p.src.stop(t + fade + 0.02); } catch { /* */ }
  }

  // ------------------------------------------------------------ analysis for visuals (allocation-free)
  /** returns a shared object {level, rms, low, mid, high (0..1), beat (1 on kick, decays)} — call once per frame */
  getLevels() {
    const L = this._levels; const a = this.analyser;
    if (!a) return L;
    a.getByteFrequencyData(this._freq); a.getFloatTimeDomainData(this._td);
    const f = this._freq; const binHz = this.ctx.sampleRate / a.fftSize;
    const b1 = Math.max(1, Math.round(150 / binHz)), b2 = Math.round(2000 / binHz), b3 = Math.min(f.length, Math.round(10000 / binHz));
    let lo = 0, mi = 0, hi = 0;
    for (let i = 1; i < b1; i++) lo += f[i]; for (let i = b1; i < b2; i++) mi += f[i]; for (let i = b2; i < b3; i++) hi += f[i];
    lo /= Math.max(1, b1 - 1) * 255; mi /= (b2 - b1) * 255; hi /= (b3 - b2) * 255;
    let ss = 0; const td = this._td; for (let i = 0; i < td.length; i++) ss += td[i] * td[i];
    const rms = Math.sqrt(ss / td.length);
    L.rms = rms; L.level = Math.min(1, rms * 3.4); L.low = lo; L.mid = mi; L.high = hi;
    const now = performance.now();
    this._lowAvg += (lo - this._lowAvg) * 0.06;
    L.beat *= 0.86;
    if (lo > 0.35 && lo > this._lowAvg * 1.18 && now - this._lastBeat > 180) { L.beat = 1; this._lastBeat = now; }
    return L;
  }

  // ------------------------------------------------------------ sound synthesis (once, into AudioBuffers)
  _synthKit() {
    const ctx = this.ctx, SR = ctx.sampleRate;
    let seed = 0x9e3779b9;
    const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const reseed = (s) => { seed = s | 0; };
    const make = (secs, fn) => {
      const n = Math.floor(secs * SR); const b = ctx.createBuffer(2, n, SR); const L = b.getChannelData(0), R = b.getChannelData(1);
      const o = [0, 0];
      for (let i = 0; i < n; i++) { o[0] = 0; o[1] = 0; fn(i / SR, o, i, n); L[i] = o[0]; R[i] = o[1]; }
      const fo = Math.min(n, Math.floor(0.004 * SR)); for (let i = 0; i < fo; i++) { const w = i / fo; L[n - 1 - i] *= w; R[n - 1 - i] *= w; }
      return b;
    };
    const norm = (b, peak) => { let m = 0; for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i])); } const g = m > 0 ? peak / m : 1; for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= g; } return b; };
    const bell = (t, f, ratio, idx, idxDec, dec) => Math.sin(TAU * f * t + idx * Math.exp(-t / idxDec) * Math.sin(TAU * f * ratio * t)) * Math.exp(-t / dec);
    // simple TPT state-variable filter factory (per-buffer state)
    const svf = (fc, q) => { const g = Math.tan(Math.PI * Math.min(fc, SR * 0.45) / SR), k = 1 / q, a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2; let ic1 = 0, ic2 = 0; const s = { lp: 0, bp: 0, hp: 0, run(x) { const v3 = x - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3; ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2; s.lp = v2; s.bp = v1; s.hp = x - k * v1 - v2; return v2; } }; return s; };
    const shimmer = (t, o, freqs, dec, amp) => { for (let k = 0; k < freqs.length; k++) { const f = freqs[k]; const e = Math.exp(-t / dec) * amp * (t < 0.003 ? t / 0.003 : 1); o[0] += Math.sin(TAU * f * t) * e; o[1] += Math.sin(TAU * (f + 4 + k * 2) * t) * e; } };
    return { SR, rnd, reseed, make, norm, bell, svf, shimmer };
  }

  // non-tonal sounds (good tick, miss, UI)
  _buildSfx() {
    const { make, norm, bell, svf, rnd, reseed } = this._synthKit();
    const S = this._sfx;
    // GOOD: the tap body only, but lower (420 -> 260 Hz) and SHORT (80 ms buffer, 18 ms body decay), a soft 1.8 kHz
    // knock instead of the click layer, 2-pole low-pass at 2.5 kHz, -7 dB under PERFECT: "hit, but dull" at any volume
    S.good = [0, 1, 2, 3].map((v) => {
      reseed(0x600d + v * 131);
      const bp = svf(1800 * (1 + (v - 1.5) * 0.03), 1.2), lp1 = svf(2500, 0.7), lp2 = svf(2500, 0.7);
      const f0 = 420 * (1 + (v - 1.5) * 0.015), f1 = 260; let ph = 0; const SR = this.ctx.sampleRate;
      return norm(make(0.08, (t, o) => {
        ph += (f1 + (f0 - f1) * Math.exp(-t / 0.01)) / SR;
        bp.run(rnd() * 2 - 1);
        const a = t < 0.0008 ? t / 0.0008 : 1;
        const x = (Math.sin(TAU * ph) * 0.6 * Math.exp(-t / 0.018) + bp.bp * Math.exp(-t / 0.003) * 0.3) * a;
        lp1.run(x); const c = lp2.run(lp1.lp);
        o[0] += c; o[1] += c * 0.96;
      }), Math.pow(10, -6.5 / 20)); // -6.5 dBFS
    });
    // TICK (hold / trace ticks): 15 ms of band-passed noise (5 kHz, Q 1.4), 2 ms decay — pure rhythm, no pitch
    S.tick = [0, 1].map((v) => {
      reseed(0x71c + v * 17); const bp = svf(5000 * (1 + v * 0.06), 1.4);
      return norm(make(0.015, (t, o) => { bp.run(rnd() * 2 - 1); const c = bp.bp * Math.exp(-t / 0.002) * (t < 0.0003 ? t / 0.0003 : 1); o[0] += c; o[1] += c * 0.94; }), 0.3);
    });
    // miss: a short (90 ms) detuned LOW tick — two sines ~95 / 101 Hz (beating = "off"), a muted 600 Hz knock and a
    // pinch of low-passed noise; peak ~0.3 (it sits under the music, but is unmistakably not a hit sound)
    {
      reseed(0x3155); const lp = svf(900, 0.8); let p1 = 0, p2 = 0; const SR = this.ctx.sampleRate;
      S.miss = norm(make(0.09, (t, o) => {
        const dn = Math.pow(0.8, Math.min(1, t / 0.05)); p1 += 95 * dn / SR; p2 += 101 * dn / SR;
        const a = (t < 0.0015 ? t / 0.0015 : 1) * Math.exp(-t / 0.028);
        const c = (Math.sin(TAU * p1) * 0.6 + Math.sin(TAU * p2) * 0.5) * a + Math.sin(TAU * 600 * t) * Math.exp(-t / 0.006) * 0.35 + lp.run(rnd() * 2 - 1) * Math.exp(-t / 0.01) * 0.5;
        o[0] += c; o[1] += c * 0.94;
      }), 0.3);
    }
    // ui-hover: 2-op FM click, 25 ms, on E6 (the UI's own E-major set: ui-confirm/back use B5/E6)
    S['ui-hover'] = norm(make(0.03, (t, o) => {
      const c = Math.sin(TAU * 1318.5 * t + 2.2 * Math.exp(-t / 0.004) * Math.sin(TAU * 1318.5 * 3 * t)) * Math.exp(-t / 0.007) * (t < 0.0005 ? t / 0.0005 : 1);
      o[0] += c; o[1] += c;
    }), 0.16);
    S['ui-select'] = norm(make(0.14, (t, o) => { const f = 1100 + 240 * Math.min(1, t / 0.02); const c = Math.sin(TAU * f * t) * Math.exp(-t / 0.035) * (t < 0.002 ? t / 0.002 : 1) + Math.sin(TAU * 2637 * t) * Math.exp(-t / 0.02) * 0.2; o[0] += c; o[1] += c; }), 0.45);
    S['ui-confirm'] = norm(make(0.6, (t, o) => {
      const a = bell(t, 987.8, 2.0, 1.4, 0.06, 0.18), d = t - 0.075; const b = d > 0 ? bell(d, 1318.5, 2.0, 1.4, 0.06, 0.28) : 0;
      o[0] += a * 0.5 + b * 0.45; o[1] += a * 0.42 + b * 0.5;
      if (d > 0) { for (const [f, k] of [[5274, 0], [7902, 1]]) { const e = Math.exp(-d / 0.12) * 0.05 * (d < 0.003 ? d / 0.003 : 1); o[0] += Math.sin(TAU * f * d) * e; o[1] += Math.sin(TAU * (f + 4 + k * 2) * d) * e; } }
    }), 0.7);
    S['ui-back'] = norm(make(0.4, (t, o) => {
      const a = bell(t, 1318.5, 2.0, 0.8, 0.05, 0.1) * 0.45, d = t - 0.065; const b = d > 0 ? bell(d, 987.8, 2.0, 0.8, 0.05, 0.16) * 0.45 : 0;
      o[0] += a + b; o[1] += a + b;
    }), 0.5);
    S['ui-start'] = S['ui-confirm'];
  }

  // key-level tonal sounds (full-combo jingle) — played after the song, so the key's I chord is right
  _buildKeyed(tonic, mode) { const g = this._buildKeyedGen(tonic, mode); let r; while (!(r = g.next()).done); return r.value; }
  // the same build as a generator: it yields after every ~2-3 ms stage, so idle callbacks can spread it over frames
  * _buildKeyedGen(tonic, mode) {
    const { norm } = this._synthKit(); const SR = this.ctx.sampleRate;
    const third = mode === 'minor' ? 3 : 4;
    const hz = (semi, oct) => 440 * Math.pow(2, (tonic + semi + 12 * (oct + 1) - 69) / 12);
    const T = {};
    const arp = [hz(0, 5), hz(third, 5), hz(7, 5), hz(0, 6), hz(third, 6), hz(7, 6)];
    const chord = [hz(0, 6), hz(third, 6), hz(7, 6), hz(0, 7)];
    const n = Math.floor(3.0 * SR), b = this.ctx.createBuffer(2, n, SR), L = new Float32Array(n), Rr = new Float32Array(n);
    // recursive-envelope FM bell (table sine, stops when inaudible): ~20x cheaper than per-sample sin/exp
    const fm = (start, f, ratio, idx, idxDec, dec, amp, gl, gr, atkS) => {
      const dk = Math.exp(-1 / (dec * SR)), ik = Math.exp(-1 / (idxDec * SR)), inc = f / SR, incm = inc * ratio, atk = Math.max(1, Math.round(atkS * SR));
      let e = amp, ix = idx / TAU, pc = 0, pm = 0;
      for (let i = Math.round(start * SR), k = 0; i < n; i++, k++) {
        const v = tsin(pc + ix * tsin(pm)) * e * (k < atk ? k / atk : 1);
        pc += inc; pm += incm; if (pc > 1) pc -= 1; if (pm > 1) pm -= 1;
        L[i] += v * gl; Rr[i] += v * gr; e *= dk; ix *= ik; if (e < 1e-5) break;
      }
    };
    for (let k = 0; k < arp.length; k++) { fm(k * 0.075, arp[k], 2.0, 1.5, 0.05, 0.35, 0.22, 0.6 + 0.4 * (k % 2), 1 - 0.4 * (k % 2), 0.0008); yield; }
    for (const f of chord) { fm(0.5, f, 3.0, 0.9, 0.2, 1.1, 0.14, 1, 0.4, 0.01); yield; fm(0.5, f + 3, 1, 0, 1, 1.1, 0.072, 0, 1, 0.01); yield; }
    for (const [f, k] of [[hz(0, 8), 0], [hz(7, 8), 1], [hz(third, 9), 2]]) { fm(0.5, f, 1, 0, 1, 0.7, 0.02, 1, 0, 0.003); fm(0.5, f + 4 + k * 2, 1, 0, 1, 0.7, 0.02, 0, 1, 0.003); yield; }
    fm(0.5, hz(0, 2), 1, 0, 1, 0.6, 0.25, 1, 1, 0.0005);
    const fo = Math.floor(0.004 * SR); for (let i = 0; i < fo; i++) { const w = i / fo; L[n - 1 - i] *= w; Rr[n - 1 - i] *= w; }
    b.copyToChannel(L, 0); b.copyToChannel(Rr, 1);
    for (let c = 0; c < 2; c++) {
      const dd = b.getChannelData(c), dry = Float32Array.from(dd);
      const combs = [0.0297, 0.0371, 0.0411, 0.0437].map((x) => Math.floor((x + c * 0.0023) * SR));
      for (const D of combs) { const ring = new Float32Array(D); let p = 0, lp = 0; for (let i = 0; i < dd.length; i++) { const y = ring[p]; lp += (y - lp) * 0.4; ring[p] = dry[i] + lp * 0.78; if (++p === D) p = 0; dd[i] += y * 0.18; } yield; }
    }
    T.fullcombo = norm(b, 0.9);
    return T;
  }

  // chord-level tonal sounds. root = pitch class, iv = chord intervals above the root (sorted, includes 0)
  _buildChord(root, iv) {
    const { SR, rnd, reseed, make, norm, svf } = this._synthKit();
    const has = (x) => iv.includes(x);
    // sparkle register: root placed in [C6, B6] (1047-1976 Hz) — bright, above the music's lead
    const rootMidi = 84 + root;
    const mf = (m) => 440 * Math.pow(2, (m - 69) / 12);
    // the "fifth" partner: P5 if present, else the chord's 3rd (no tritone sparkle over m7b5 / dim)
    const third = has(4) ? 4 : has(3) ? 3 : has(5) ? 5 : has(2) ? 2 : 7;
    const fifth = has(7) ? 7 : has(8) ? 8 : third;
    const R0 = mf(rootMidi), F0 = mf(rootMidi + fifth), O0 = mf(rootMidi + 12);
    const T = {};
    // multiplicative FM bell into L/R (fast; envelopes are recursive)
    const bellInto = (L, Rr, start, f, ratio, idx, idxDec, dec, amp, gl, gr) => {
      const n = L.length; const dk = Math.exp(-1 / (dec * SR)), ik = Math.exp(-1 / (idxDec * SR)), inc = f / SR, incm = inc * ratio;
      let e = amp, ix = idx / TAU, pc = 0, pm = 0; const s0 = Math.max(0, Math.round(start * SR)), atk = Math.round(0.0008 * SR);
      for (let i = s0, k = 0; i < n; i++, k++) {
        const v = tsin(pc + ix * tsin(pm)) * e * (k < atk ? k / atk : 1);
        pc += inc; pm += incm; if (pc > 1) pc -= 1; if (pm > 1) pm -= 1;
        L[i] += v * gl; Rr[i] += v * gr; e *= dk; ix *= ik; if (e < 2e-5) break;
      }
    };
    // tap body (300-450 Hz, no low tail) + 2-4 kHz transient (4 ms) [+ 6-8 kHz air for PERFECT]
    const tapCache = this._tapCache || (this._tapCache = new Map());
    const tapBase = (variant, air, secs, trK = 1) => {
      const ck = variant + '|' + air + '|' + secs + '|' + trK, hit = tapCache.get(ck);
      if (hit) return [hit[0].slice(), hit[1].slice()];
      const res = tapBaseSynth(variant, air, secs, trK); tapCache.set(ck, res);
      return [res[0].slice(), res[1].slice()];
    };
    const tapBaseSynth = (variant, air, secs, trK) => {
      reseed(0x51ed27 + variant * 7919);
      const n = Math.floor(secs * SR), L = new Float32Array(n), Rr = new Float32Array(n);
      const bp = svf(3000 * (1 + (variant - 1.5) * 0.04), 1.1), hp = svf(6800, 0.8);
      const f0 = 450 * (1 + (variant - 1.5) * 0.015), f1 = 320; let ph = 0;
      const bodyK = Math.exp(-1 / (0.024 * SR)); let be = 0.55;
      for (let i = 0; i < n; i++) {
        const t = i / SR;
        ph += (f1 + (f0 - f1) * Math.exp(-t / 0.008)) / SR;
        const body = Math.sin(TAU * ph) * be * (t < 0.0006 ? t / 0.0006 : 1); be *= bodyK;
        const x = rnd() * 2 - 1; bp.run(x); hp.run(x);
        // 2-5 kHz click layer: PERFECT +3 dB and 40 % longer, GREAT -6 dB — the tiers' first milliseconds differ
        const tr = bp.bp * (t < (air ? 0.0042 : 0.003) ? 1 : Math.exp(-(t - (air ? 0.0042 : 0.003)) / 0.0012)) * 0.9 * trK;
        const ai = air ? hp.hp * (t < 0.002 ? 1 : Math.exp(-(t - 0.002) / 0.002)) * 0.3 : 0;
        L[i] = body + tr + ai * 1.05; Rr[i] = body + tr * 0.96 + ai * 0.95;
      }
      return [L, Rr];
    };
    const toBuf = (L, Rr, peak) => {
      const n = L.length, b = this.ctx.createBuffer(2, n, SR); const fo = Math.min(n, Math.floor(0.004 * SR));
      for (let i = 0; i < fo; i++) { const w = i / fo; L[n - 1 - i] *= w; Rr[n - 1 - i] *= w; }
      b.copyToChannel(L, 0); b.copyToChannel(Rr, 1); return norm(b, peak);
    };
    // metallic glint: the chord root lifted into 3-6 kHz plus its 3rd above (4:5 major / 5:6 minor / 2:3 otherwise),
    // each a pair of sines detuned +-7 cents (beating = metallic), 25 ms decay, 0.3 ms attack
    const gOct = R0 * 2 >= 3000 ? 1 : 2, gMidi = rootMidi + 12 * gOct, gIv = has(4) ? 4 : has(3) ? 3 : 7;
    const glintInto = (L, Rr, amp) => {
      const n = Math.min(L.length, Math.floor(0.15 * SR)), dk = Math.exp(-1 / (0.025 * SR)), atk = Math.max(1, Math.round(0.0003 * SR));
      const fr = [mf(gMidi) * 1.004, mf(gMidi) / 1.004, mf(gMidi + gIv) * 1.004, mf(gMidi + gIv) / 1.004].map((f) => f / SR);
      let e = amp; const ph = [0, 0.25, 0.5, 0.75];
      for (let i = 0; i < n; i++) {
        let s = 0; for (let k = 0; k < 4; k++) { s += tsin(ph[k]) * (k < 2 ? 0.55 : 0.45); ph[k] += fr[k]; }
        const v = s * e * (i < atk ? i / atk : 1); L[i] += v * 1.05; Rr[i] += v * 0.95; e *= dk;
      }
    };
    const tap = (variant, tier, secs) => {
      const [L, Rr] = tapBase(variant, tier === 'perfect', secs, tier === 'perfect' ? 1.41 : 0.5);
      const det = 1 + (variant - 1.5) * 0.0008;
      if (tier === 'perfect') {
        glintInto(L, Rr, 0.3);
        // (sparkle decays 45 / 38 / 28 ms: the tonal tail is ~-12 dB 60 ms after the hit)
        bellInto(L, Rr, 0, R0 * det, 2.0, 1.2, 0.03, 0.045, 0.34, 1, 0.82);
        bellInto(L, Rr, 0, F0 / det, 2.0, 1.0, 0.025, 0.038, 0.25, 0.72, 1);
        bellInto(L, Rr, 0.004, O0, 3.0, 0.7, 0.02, 0.028, 0.12, 0.6, 1);
      } else { // GREAT: softer, shorter sparkle a 4th lower (5th below the root + root), no glint, no air
        bellInto(L, Rr, 0, mf(rootMidi + fifth - 12) * det, 2.0, 0.45, 0.02, 0.04, 0.24, 1, 0.85);
        bellInto(L, Rr, 0, R0 / det, 2.0, 0.35, 0.02, 0.032, 0.14, 0.8, 1);
      }
      if (tier === 'perfect') {
        // 2 ms click (high-passed noise burst) + a +4 dB high shelf at 6 kHz -> PERFECT is audibly the brightest tier
        reseed(0xc11c + variant); const hpC = svf(5000, 0.7), nC = Math.floor(0.002 * SR);
        for (let i = 0; i < nC; i++) { hpC.run(rnd() * 2 - 1); const v = hpC.hp * (1 - i / nC) * 0.45; L[i] += v; Rr[i] += v * 0.9; }
        const c6 = 1 - Math.exp(-TAU * 6000 / SR), k = Math.pow(10, 4 / 20) - 1;
        for (const X of [L, Rr]) { let lp = 0; for (let i = 0; i < X.length; i++) { lp += (X[i] - lp) * c6; X[i] += (X[i] - lp) * k; } }
      } else {
        // GREAT: 2-pole 8 kHz low-pass (no sheen)
        const fl = svf(8000, 0.7), fr = svf(8000, 0.7);
        for (let i = 0; i < L.length; i++) { L[i] = fl.run(L[i]); Rr[i] = fr.run(Rr[i]); }
      }
      return [L, Rr];
    };
    // short plate (120 ms RT): 4 parallel damped combs + 2 allpasses, wet only, added onto L/R from `from` on
    const plateInto = (L, Rr, srcL, srcR, wet) => {
      for (let c = 0; c < 2; c++) {
        const X = c ? Rr : L, src = c ? srcR : srcL, n = X.length, out = new Float32Array(n);
        for (const ms of [11.3, 13.7, 16.1, 18.9]) {
          const D = Math.round((ms + c * 0.7) / 1000 * SR), fb = Math.pow(10, -3 * (ms / 1000) / 0.12), ring = new Float32Array(D); let p = 0, lp = 0;
          for (let i = 0; i < n; i++) { const y = ring[p]; lp += (y - lp) * 0.45; ring[p] = src[i] + lp * fb; out[i] += y * 0.25; if (++p === D) p = 0; }
        }
        for (const ms of [4.7, 1.6]) {
          const D = Math.round(ms / 1000 * SR), ring = new Float32Array(D); let p = 0; const g = 0.6;
          for (let i = 0; i < n; i++) { const b = ring[p], x = out[i], y = -g * x + b; ring[p] = x + g * y; out[i] = y; if (++p === D) p = 0; }
        }
        for (let i = 0; i < n; i++) X[i] += out[i] * wet;
      }
    };
    T.perfect = [0, 1, 2, 3].map((v) => { const [L, Rr] = tap(v, 'perfect', 0.14); return toBuf(L, Rr, Math.pow(10, -3 / 20)); }); // -3 dBFS
    T.great = [0, 1, 2, 3].map((v) => { const [L, Rr] = tap(v, 'great', 0.12); return toBuf(L, Rr, Math.pow(10, -4.5 / 20)); }); // -4.5 dBFS
    // ---- critical: perfect tap + an arpeggio that spells THIS chord (root, 3rd/sus, 5th, 7th or octave) + glitter
    const top = has(10) ? 10 : has(11) ? 11 : has(9) ? 9 : 12;
    const arpIv = [0, third, fifth === third ? (has(6) ? 6 : 12) : fifth, top].filter((x, i, a) => a.indexOf(x) === i);
    // shimmer: the sparkle pitched up 1.5x (= the chord's 5th; the octave where the chord has no perfect 5th)
    const shIv = has(7) ? 7 : 12;
    T.critical = [0, 1].map((v) => {
      const [L, Rr] = tap(v * 2, 'perfect', 0.7);
      for (let i = 0; i < L.length; i++) { L[i] *= 0.8; Rr[i] *= 0.8; }
      arpIv.forEach((x, k) => bellInto(L, Rr, 0.032 * k, mf(rootMidi + x), 2.01, 1.1, 0.05, 0.17, 0.17, k % 2 ? 0.6 : 1, k % 2 ? 1 : 0.6));
      const n = L.length, sL = new Float32Array(n), sR = new Float32Array(n);
      bellInto(sL, sR, 0.01, mf(rootMidi + shIv) * 1.002, 2.0, 0.5, 0.06, 0.26, 0.12, 1, 0.55);
      bellInto(sL, sR, 0.018, mf(rootMidi + shIv + 12) / 1.002, 2.0, 0.3, 0.05, 0.2, 0.07, 0.55, 1);
      for (let i = 0; i < n; i++) { L[i] += sL[i]; Rr[i] += sR[i]; }
      plateInto(L, Rr, sL, sR, 0.9);
      reseed(0xc417 + v * 31);
      for (let g = 0; g < 12; g++) {
        const gt = 0.02 + rnd() * 0.28, gf = 6000 + rnd() * 4000, gp = rnd() * 2 - 1, s0 = Math.round(gt * SR), w = TAU * gf / SR, dk = Math.exp(-1 / (0.012 * SR));
        let e = 0.05; for (let k = 0; k < 0.05 * SR && s0 + k < L.length; k++) { const s = Math.sin(w * k) * e; L[s0 + k] += s * (1 - gp) * 0.5; Rr[s0 + k] += s * (1 + gp) * 0.5; e *= dk; }
      }
      return toBuf(L, Rr, 0.95);
    });
    // ---- flicks: band-passed noise whoosh + glint (chord 5th -> root); pan sweeps with the swipe direction
    T.flick = this._flickSweep(rootMidi, fifth, 'u'); T['flick-l'] = this._flickSweep(rootMidi, fifth, 'l'); T['flick-r'] = this._flickSweep(rootMidi, fifth, 'r');
    // ---- ticks: hold tick (chord 5th, bright) and trace tick (chord root, softer) — two variants each
    T.tick = this._sfx.tick; // pitch-free noise tick (shared by every chord, see _buildSfx)
    T.trace = [0, 1].map((v) => { reseed(0x7ac + v); const f = O0 * (1 + v * 0.002); return norm(make(0.09, (t, o) => { const c = Math.sin(TAU * f * t + 0.5 * Math.exp(-t / 0.01) * Math.sin(TAU * f * 2 * t)) * Math.exp(-t / 0.025) * (t < 0.0008 ? t / 0.0008 : 1) + Math.sin(TAU * 340 * t) * Math.exp(-t / 0.008) * 0.18; o[0] += c; o[1] += c * 0.9; }), 0.36); });
    // ---- hold head: soft bell on the chord's 3rd + 5th
    T.hold = [0, 1].map((v) => {
      const n = Math.floor(0.26 * SR), L = new Float32Array(n), Rr = new Float32Array(n);
      bellInto(L, Rr, 0, mf(rootMidi + third - 12), 2.0, 0.7, 0.03, 0.09, 0.5, 1, 1);
      bellInto(L, Rr, 0, mf(rootMidi + fifth - 12), 2.0, 0.5, 0.03, 0.07, 0.35, 1, 1);
      bellInto(L, Rr, 0.002, mf(rootMidi + 12), 1.0, 0, 1, 0.05, 0.05, 0.8, 1);
      const w = TAU * (380 + v * 8) / SR; for (let i = 0; i < n; i++) { const s = Math.sin(w * i) * Math.exp(-i / (0.018 * SR)) * 0.22; L[i] += s; Rr[i] += s; }
      return toBuf(L, Rr, 0.55);
    });
    // ---- hold sustain loop: filtered detuned 3-voice saw pad on root + 5th (+ octave), seamless 1 s loop.
    // Every partial is a whole number of Hz, so the 1 s buffer loops without a seam; band-limited wavetable saw.
    {
      const n = Math.round(SR), b = this.ctx.createBuffer(2, n, SR), L = b.getChannelData(0), Rr = b.getChannelData(1);
      const TN = 2048, tab = this._sawTable || (this._sawTable = (() => { const a = new Float32Array(TN + 1); for (let i = 0; i <= TN; i++) { let s = 0; for (let k = 1; k <= 24; k++) s += Math.sin(TAU * k * i / TN) / k * Math.pow(Math.cos(Math.PI * (k - 1) / 48), 2); a[i] = s * 0.55; } return a; })());
      const notes = [[rootMidi - 24, 0.42], [rootMidi - 24 + fifth, 0.3], [rootMidi - 12, 0.2]];
      const lpL = svf(2600, 0.6), lpR = svf(2600, 0.6);
      for (const [m, a] of notes) {
        const f = Math.round(mf(m)), voices = [[f, -0.6, 0.36], [f + 1, 0.6, 0.34], [f * 2 - 1 > 0 ? f : f, 0, 0.3]];
        voices[2][0] = Math.max(1, f - 1);
        for (const [fv, pan, va] of voices) {
          const gl = Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2 * a * va, gr = Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2 * a * va;
          let ph = rnd(); const d = fv / SR;
          for (let i = 0; i < n; i++) { const p = ph * TN, k = p | 0, s = tab[k] + (tab[k + 1] - tab[k]) * (p - k); L[i] += s * gl; Rr[i] += s * gr; ph += d; if (ph >= 1) ph -= 1; }
        }
      }
      // gentle static low-pass (the voice filter does the 1.5 -> 4 kHz opening), run twice so the loop point is settled
      for (let pass = 0; pass < 2; pass++) for (let i = 0; i < n; i++) { const l = lpL.run(L[i]), r = lpR.run(Rr[i]); if (pass) { L[i] = l; Rr[i] = r; } }
      // slow 2 Hz breathing (integer Hz -> seamless)
      for (let i = 0; i < n; i++) { const tr = 0.88 + 0.12 * Math.sin(TAU * 2 * i / n); L[i] *= tr; Rr[i] *= tr; }
      norm(b, 0.5);
      T['hold-loop'] = b;
    }
    // pitch report (midi) for tests: every tonal layer is built from these chord tones only
    T.info = { root, iv, sparkle: [rootMidi, rootMidi + fifth, rootMidi + 12, gMidi, gMidi + gIv, rootMidi + shIv, rootMidi + shIv + 12], great: [rootMidi + fifth - 12, rootMidi], arp: arpIv.map((x) => rootMidi + x), hold: [rootMidi + third - 12, rootMidi + fifth - 12], loop: [rootMidi - 24, rootMidi - 24 + fifth, rootMidi - 12] };
    return T;
  }

  _flickSweep(rootMidi, fifth, dir) {
    const ctx = this.ctx, SR = ctx.sampleRate;
    const mf = (m) => 440 * Math.pow(2, (m - 69) / 12);
    let seed = dir === 'l' ? 0xf11 : dir === 'r' ? 0xf12 : 0xf13;
    const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const n = Math.floor(0.28 * SR), b = ctx.createBuffer(2, n, SR), L = b.getChannelData(0), R = b.getChannelData(1);
    let l1 = 0, l2 = 0, r1 = 0, r2 = 0, a1 = 0, a2 = 0, a3 = 0, gph = 0;
    const g0 = mf(rootMidi - 12 + fifth), g1 = mf(rootMidi) * (dir === 'u' ? 2 : 1);
    let m = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR, p = Math.min(1, t / 0.16);
      if ((i & 15) === 0) { const fc = Math.min(900 * Math.pow(7, p), SR * 0.45); const g = Math.tan(Math.PI * fc / SR), k = 1 / 1.6; a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2; }
      const env = t < 0.012 ? t / 0.012 : Math.exp(-(t - 0.012) / 0.07);
      let x = rnd() * 2 - 1, v3 = x - l2, v1 = a1 * l1 + a2 * v3, v2 = l2 + a2 * l1 + a3 * v3; l1 = 2 * v1 - l1; l2 = 2 * v2 - l2; const bl = v1;
      x = rnd() * 2 - 1; v3 = x - r2; v1 = a1 * r1 + a2 * v3; v2 = r2 + a2 * r1 + a3 * v3; r1 = 2 * v1 - r1; r2 = 2 * v2 - r2; const br = v1;
      const gf = g0 * Math.pow(g1 / g0, Math.min(1, t / 0.09)); gph += gf / SR;
      const glint = Math.sin(TAU * gph) * Math.exp(-t / 0.08) * 0.22 * (t < 0.002 ? t / 0.002 : 1);
      const pan = dir === 'l' ? 0.4 - 0.8 * p : dir === 'r' ? -0.4 + 0.8 * p : 0;
      const gl = Math.cos((pan + 1) * Math.PI / 4) * Math.SQRT2, gr = Math.sin((pan + 1) * Math.PI / 4) * Math.SQRT2;
      L[i] = (bl * env * 1.1 + glint) * gl; R[i] = (br * env * 1.1 + glint) * gr;
      m = Math.max(m, Math.abs(L[i]), Math.abs(R[i]));
    }
    const fo = Math.floor(0.004 * SR), g = 0.85 / (m || 1);
    for (let i = 0; i < n; i++) { const w = i >= n - fo ? (n - 1 - i) / fo : 1; L[i] *= g * w; R[i] *= g * w; }
    return b;
  }
}

/** shared singleton for convenience (main.js may construct its own) */
export const audio = new AudioEngine();
