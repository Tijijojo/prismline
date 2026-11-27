// PRISMLINE — integrator: renderer, scene state machine, module wiring, render loop, debug params.
import * as THREE from 'three';
import { AudioEngine } from './audio/engine.js';
import { SONGS, renderSong, renderPreview } from './audio/music.js';
import { getChart, DIFFICULTIES } from './chart/charts.js';
import { Judge } from './game/judge.js';
import { createInput } from './game/input.js';
import { Stage, LANE_LENGTH, laneToX } from './render/stage.js';
import { NoteRenderer } from './render/notes.js';
import { Effects } from './render/effects.js';
import { createUI } from './ui/screens.js';
import { DEFAULT_SETTINGS, speedToUnits } from './ui/theme.js';

// ------------------------------------------------------------------ errors / params
const ERRORS = (window.__errors = window.__errors || []);
addEventListener('error', (e) => ERRORS.push(String((e && (e.message || (e.error && e.error.message))) || e)));
addEventListener('unhandledrejection', (e) => ERRORS.push('unhandled rejection: ' + String((e.reason && (e.reason.stack || e.reason.message)) || e.reason)));
window.__ready = false;

const Q = new URLSearchParams(location.search);
const P = {
  scene: Q.get('scene') || 'title',
  song: Q.has('song') ? Math.max(0, Math.min(SONGS.length - 1, parseInt(Q.get('song'), 10) || 0)) : null,
  diff: DIFFICULTIES.includes(Q.get('diff')) ? Q.get('diff') : null,
  t: Q.has('t') ? parseFloat(Q.get('t')) || 0 : null,
  freeze: Q.get('freeze') === '1',
  auto: Q.get('auto') === '1',
  mute: Q.get('mute') === '1',
};

// ------------------------------------------------------------------ persistence
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};
const settings = Object.assign({}, DEFAULT_SETTINGS, LS.get('prismline.settings', {}));
// tablets / phones (coarse pointer, e.g. iPad): default to medium quality (pixel ratio 1.5) unless the player chose one
const IS_TOUCH = (() => { try { return matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1; } catch (_) { return false; } })();
if (IS_TOUCH && !(LS.get('prismline.settings', {}) || {}).quality) settings.quality = 'medium';
// Approach time (s a note is on screen) for display speed d: 6.2/(1+(d-1)*7/11) -> 1.29 s at the
// default 7 (was 0.83 s, i.e. ~0.4 s of real read-ahead). Kept proportional to theme's curve so
// the relative feel of the speed setting is unchanged.
const APPROACH_SCALE = 6.2 / 4.0;
// Per-difficulty speed preset (gameplay): the same display speed shows less time on screen the denser
// the chart, so Expert / Master read ~0.95 s ahead (dense patterns stay sight-readable instead of a calm,
// half-empty far lane) while Easy / Normal keep a relaxed ~1.3-1.4 s. settings.diffSpeed=false = off.
const DIFF_SPEED = { easy: 0.92, normal: 1.0, hard: 1.12, expert: 1.32, master: 1.38 };
const noteSpeedFor = (display, diff) => speedToUnits(display, LANE_LENGTH) / APPROACH_SCALE * (settings.diffSpeed === false ? 1 : DIFF_SPEED[diff] || 1);
settings.noteSpeed = noteSpeedFor(settings.speed);
const best = LS.get('prismline.best', {});
for (const s of SONGS) s.best = best[s.id] || {};
const selection = Object.assign({ index: 0, difficulty: 'expert' }, LS.get('prismline.selection', {}));
if (P.song != null) selection.index = P.song;
if (P.diff) selection.difficulty = P.diff;
selection.index = Math.max(0, Math.min(SONGS.length - 1, selection.index | 0));
if (!DIFFICULTIES.includes(selection.difficulty)) selection.difficulty = 'expert';

// ------------------------------------------------------------------ renderer / scene
const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x0b0820, 1);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 2000);
const stage = new Stage(renderer, scene, camera);
const effects = new Effects(renderer, scene, camera, stage);
// v2 hit / hold light columns have exactly one implementation: effects.js (the same one dev/effects.html tunes).
// The stage keeps its lane glow + judge-line pulse but no longer draws its own column quads.
stage.hitColumns = false;
effects.deferOverlay = true; // hold light columns are drawn after the notes (effects.renderOverlay)
const engine = new AudioEngine();
if (P.mute) engine.setMuted(true);

// note: multisampled composer targets render black in some ANGLE configs, so AA comes from pixel ratio
const QUALITY = { low: { pr: 1, intensity: 0.45, bloom: 0.75 }, medium: { pr: 1.5, intensity: 0.75, bloom: 0.9 }, high: { pr: 2, intensity: 1, bloom: 1 } };
let bloomBase = null;
function applyQuality() {
  const q = QUALITY[settings.quality] || QUALITY.high;
  effects.intensity = q.intensity;
  effects.maxPixelRatio = q.pr;
  if (effects.bloom) { if (bloomBase == null) bloomBase = effects.bloom.strength; effects.bloom.strength = bloomBase * q.bloom; }
  resize();
}
function resize() {
  const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
  effects.resize(w, h); // sets renderer size / pixel ratio / camera aspect
  stage.setupCamera(w / h); // must come after effects.resize
  if (judge) judge.screenHeight = h;
  if (hudLayout) hudLayout();
}
// HUD layout: project the judge line and the far end of the field so the HUD stays off the note path
let hudLayout = null;
const _hudV = new THREE.Vector3();
const _hudBox = { judgeY: 0, farY: 0, judgeR: 0, farR: 0 };
function projHud(x, z, o, ky, kx) { _hudV.set(x, 0, z).project(camera); o[ky] = (1 - _hudV.y) / 2; o[kx] = (1 + _hudV.x) / 2; }
let resizeRaf = 0;
const queueResize = () => { if (!resizeRaf) resizeRaf = requestAnimationFrame(() => { resizeRaf = 0; resize(); }); };
addEventListener('resize', queueResize);
addEventListener('orientationchange', () => setTimeout(resize, 120));
if (window.visualViewport) visualViewport.addEventListener('resize', queueResize);

// ------------------------------------------------------------------ countdown overlay (owned by main)
const cdStyle = document.createElement('style');
cdStyle.textContent = `
.pl-cd{position:fixed;inset:0;z-index:12;pointer-events:none;font-family:'Outfit','M PLUS Rounded 1c',system-ui,sans-serif;--cy:47%}
.pl-cd .v{position:absolute;top:var(--cy);left:50%;width:min(44vh,26vw);aspect-ratio:1;transform:translate(-50%,-50%);border-radius:50%;
 background:radial-gradient(closest-side,rgba(7,6,26,.5),rgba(7,6,26,.2) 60%,transparent);opacity:0;transition:opacity .45s cubic-bezier(.16,1,.3,1)}
.pl-cd.on .v{opacity:1}
.pl-cd .n{position:absolute;top:var(--cy);left:50%;transform:translate(-50%,-50%);font-weight:400;font-size:min(96px,12vh,11vw);line-height:1;letter-spacing:0;
 color:#fff;text-shadow:0 0 8px rgba(62,242,255,.35);opacity:0;font-variant-numeric:tabular-nums}
.pl-cd .n.go{font-weight:500;font-size:min(56px,7vh,7vw);letter-spacing:.32em;padding-left:.32em;text-shadow:0 0 8px rgba(255,211,110,.35)}
.pl-cd .r{position:absolute;top:var(--cy);left:50%;width:min(200px,25vh,22vw);aspect-ratio:1;border-radius:50%;transform:translate(-50%,-50%);
 border:1px solid rgba(255,255,255,.4);opacity:0}
.pl-cd .s{position:absolute;top:calc(var(--cy) + min(124px,15.5vh,14vw));left:50%;transform:translateX(-50%);font-weight:400;letter-spacing:.42em;padding-left:.42em;white-space:nowrap;
 font-size:max(11px,min(1.5vh,1.1vw));color:rgba(255,255,255,.72);opacity:0;transition:opacity .4s}
.pl-cd.on .s{opacity:1}`;
document.head.appendChild(cdStyle);
const cdEl = document.createElement('div');
cdEl.className = 'pl-cd';
cdEl.innerHTML = '<div class="v"></div><div class="r"></div><div class="n"></div><div class="s">GET READY</div>';
document.body.appendChild(cdEl);
const cdNum = cdEl.querySelector('.n'), cdRing = cdEl.querySelector('.r');
let cdShown = null;
function showCount(label, stepMs = 620) {
  if (label === cdShown) return; cdShown = label;
  if (label == null) { cdEl.classList.remove('on'); return; }
  cdEl.classList.toggle('on', label !== 'GO');
  cdNum.textContent = label; cdNum.classList.toggle('go', label === 'GO');
  // v2 thin-line count: each beat the numeral settles 1.15 -> 1 (280ms expo-out), holds, then fades;
  // the 1px ring settles with it at 40% and fades through the beat
  const dur = label === 'GO' ? Math.max(700, stepMs * 1.4) : Math.max(380, stepMs * 0.98), k0 = Math.min(0.6, 280 / dur);
  cdNum.animate([
    { opacity: 0, transform: 'translate(-50%,-50%) scale(1.15)', easing: 'cubic-bezier(.16,1,.3,1)' },
    { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: k0 },
    { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.8, easing: 'cubic-bezier(.55,0,1,.45)' },
    { opacity: 0, transform: 'translate(-50%,-50%) scale(.98)' },
  ], { duration: dur, fill: 'forwards' });
  cdRing.animate([
    { opacity: 0, transform: 'translate(-50%,-50%) scale(1.15)', easing: 'cubic-bezier(.16,1,.3,1)' },
    { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: k0, easing: 'cubic-bezier(.65,0,.35,1)' },
    { opacity: 0, transform: 'translate(-50%,-50%) scale(1.04)' },
  ], { duration: Math.max(500, stepMs * 1.1), fill: 'forwards' });
}
function hideCount() { showCount(null); cdNum.getAnimations().forEach((a) => a.cancel()); cdRing.getAnimations().forEach((a) => a.cancel()); }

// ------------------------------------------------------------------ game state
let scene_ = 'boot';
let play = null;           // current play session
let judge = null, notes = null, input = null;
const activeHolds = [];
let previewSong = -1;

const fxColorFor = (e) => (e.critical ? 0xffcf4a : e.flick || e.kind === 'flick' ? 0xff5a7a : e.kind === 'head' || e.kind === 'tail' ? 0x5dffc4 : 0x3ef2ff);
const panFor = (lane, width) => Math.max(-1, Math.min(1, (lane + width / 2 - 6) / 6)) * 0.45;

function soundFor(kind, critical, flick, grade) {
  if (kind === 'tick' || kind === 'trace') return kind;
  if (flick || kind === 'flick') return 'flick';
  if (critical && grade === 'perfect') return 'critical';
  return grade === 'great' ? 'great' : grade === 'good' || grade === 'bad' ? 'good' : 'perfect';
}

function teardownPlay() {
  if (input) { try { input.dispose(); } catch { /* */ } input = null; }
  if (judge) { judge.dispose(); judge = null; }
  if (notes) { notes.dispose(); notes = null; }
  activeHolds.length = 0;
  engine.stopAllHolds();
  hideCount();
  play = null;
}

function lastNoteTime(chart) {
  let m = 0;
  for (const n of chart.notes) { const e = n.hold && n.hold.length ? n.hold[n.hold.length - 1].time : n.time; if (e > m) m = e; }
  return m;
}

/** Create judge/notes/input for a song+difficulty; does not start the clock. */
function buildPlay(songIdx, diff, auto) {
  teardownPlay();
  const song = SONGS[songIdx];
  const chart = getChart(song, diff);
  // judgement offset (ms, + = player taps late) is separate from the audio/visual offset (engine.setOffset)
  judge = new Judge(chart, engine, { autoplay: auto, get inputOffset() { return +settings.judgeOffset || 0; } });
  judge.screenHeight = innerHeight;
  notes = new NoteRenderer(scene, stage, chart, settings);
  input = createInput(canvas, stage, judge);
  stage.setSong(song);
  engine.setKeys(song.keys || [{ time: 0, tonic: song.tonic ?? 2, mode: song.mode }]); // in-key hit sounds
  if (song.harmony) engine.setHarmony(song.harmony); // hit sounds follow the chord timeline
  settings.noteSpeed = noteSpeedFor(settings.speed, diff);
  stage.setNoteSpeed(settings.noteSpeed);
  // countdown: 3 beats-ish (each step 0.55..0.9 s, on the song's beat grid), music starts at t=0
  const beat = 60 / song.bpm;
  const step = beat * Math.max(1, Math.round(0.7 / beat));
  play = {
    songIdx, song, chart, diff, auto,
    step, lead: step * 4,
    endNote: lastNoteTime(chart),
    t: 0, frozen: false, paused: false, resuming: 0,
    completeAt: 0, finishing: false, resultShown: false, schedCursor: 0, nextMilestone: 100,
  };
  wireJudge(judge);
  ui.showPlay({ title: song.title, artist: song.artist, difficulty: diff, level: chart.level, bpm: song.bpm, sections: song.sections, length: play.endNote + 1 });
  ui.hud.setLife(1);
  return play;
}

function wireJudge(j) {
  j.on('judge', (e) => {
    const visual = e.age < 0.25;
    if (notes) notes.onJudge(e.note, e.grade, e.kind === 'head' ? 'head' : e.kind === 'tail' ? 'tail' : undefined);
    if (e.kind === 'tail' && e.grade === 'miss' && notes) notes.onHoldEnd(e.note, false);
    const s = j.stats;
    if (visual) {
      ui.hud.judge(e.grade, e.offsetMs);
      if (e.grade !== 'miss') {
        const x = laneToX(e.lane + e.width / 2);
        const fxKind = e.flick || e.kind === 'flick' ? 'flick' : e.kind === 'trace' ? 'trace' : e.kind === 'head' || e.kind === 'tail' ? 'hold' : e.critical ? 'critical' : 'tap';
        effects.burst(x, e.grade, fxKind, e.width, e.critical, e.note && e.note.dir);
        if (stage.hit) stage.hit(e.lane, e.width, e.critical && fxKind !== 'flick' && fxKind !== 'trace' ? 'critical' : fxKind, e.grade, e.age);
        if (!j.autoplay && e.age < 0.1) engine.hitSound(soundFor(e.kind, e.critical, e.flick, e.grade), e.time - (e.offsetMs || 0) / 1000, { pan: panFor(e.lane, e.width), gain: e.kind === 'trace' ? 0.8 : 1, dir: e.note && e.note.dir });
      }
    }
    ui.hud.setScore(s.score);
    ui.hud.setCombo(s.combo);
    if (play && s.combo >= play.nextMilestone) {
      const m = play.nextMilestone; play.nextMilestone += 100;
      if (visual) { effects.milestone(m); stage.flashJudge(0.8); }
    } else if (play && s.combo < 100) play.nextMilestone = 100;
  });
  j.on('holdTick', (e) => {
    ui.hud.setCombo(j.stats.combo); ui.hud.setScore(j.stats.score);
    if (e.age < 0.25 && e.grade !== 'miss') {
      effects.burst(laneToX(e.lane + e.width / 2), 'perfect', 'trace', e.width, e.critical);
      if (!j.autoplay && e.age < 0.1) engine.playSfx('tick', { pan: panFor(e.lane, e.width), gain: 0.8 });
    }
  });
  j.on('holdStart', (e) => {
    if (notes) notes.onHoldStart(e.note);
    if (activeHolds.indexOf(e.note) < 0) activeHolds.push(e.note);
    if (e.age < 0.25 && !(play && play.frozen)) engine.startHold(e.note.id ?? e.note, panFor(e.lane, e.width));
  });
  j.on('holdResume', (e) => {
    if (notes) notes.onHoldStart(e.note);
    if (activeHolds.indexOf(e.note) < 0) activeHolds.push(e.note);
    engine.startHold(e.note.id ?? e.note, 0);
  });
  const dropHold = (note) => { const i = activeHolds.indexOf(note); if (i >= 0) activeHolds.splice(i, 1); engine.stopHold(note.id ?? note); };
  j.on('holdBreak', (e) => dropHold(e.note));
  j.on('holdEnd', (e) => { dropHold(e.note); if (notes) notes.onHoldEnd(e.note, e.ok); });
  j.on('life', (e) => ui.hud.setLife(e.life / 1000));
  j.on('complete', (s) => {
    if (!play) return;
    play.completeAt = play.t;
    if (s.fullCombo) {
      setTimeout(() => {
        if (!play || play.resultShown) return;
        if (s.allPerfect) ui.hud.allPerfect(); else ui.hud.fullCombo();
        engine.playSfx('fullcombo'); stage.flashJudge(1.2); effects.milestone(Math.max(500, s.maxCombo));
      }, play.frozen ? 0 : 450);
    }
  });
}

/** Precise hit sounds for autoplay: schedule upcoming items on the audio clock. */
function scheduleAutoSounds(t) {
  if (!judge || !judge.autoplay || !engine.isPlaying || play.frozen) return;
  const items = judge.items;
  let i = play.schedCursor;
  while (i < items.length && items[i].time < t - 0.03) i++;
  for (; i < items.length; i++) {
    const it = items[i];
    if (it.time > t + 0.25) break;
    const k = soundFor(it.kind, it.critical, it.flick, 'perfect');
    const gain = it.kind === 'tick' ? 0.75 : it.kind === 'trace' ? 0.8 : it.kind === 'tail' && !it.flick ? 0.7 : 1;
    engine.scheduleHitSound(k, it.time, { pan: panFor(it.lane, it.width), gain, dir: it.dir || (it.note && it.note.dir) });
  }
  play.schedCursor = i;
}

/** Advance the simulation from the current state to time t with a fixed step (catch-up for ?t=). */
function simulateTo(t) {
  const pre = Math.max(-play.lead, t - 0.35);
  // without autoplay nobody can hit the catch-up notes: skip the judge straight to t (no misses,
  // full life); only the visuals run the catch-up
  const auto = judge.autoplay;
  if (auto) judge.update(pre); else judge.seek(t);
  notes.update(pre);
  // last ~0.35s in 60 Hz steps so bursts are mid-animation at t
  let s = pre;
  const dt = 1 / 60;
  while (s < t - 1e-6) {
    s = Math.min(t, s + dt);
    notes.update(s); if (auto) judge.update(s); stage.update(s, dt); effects.update(dt); updateHoldSparks(s);
  }
  if (!auto) judge.update(t);
  play.t = t;
}

function updateHoldSparks() {
  for (let i = activeHolds.length - 1; i >= 0; i--) {
    const hs = judge && judge.getHoldState(activeHolds[i]);
    if (!hs || !hs.bound) continue;
    effects.holdSpark(laneToX(hs.lane + hs.width / 2), null, hs.width, !!activeHolds[i].critical, activeHolds[i]);
    // hold sustain light columns are drawn by effects.holdSpark (screen-vertical); the stage's world-plane
    // column duplicated it and skewed on slanted holds, so stage.holdGlow is no longer driven here.
  }
}

// ------------------------------------------------------------------ audio helpers
const bufferFor = (song) => renderSong(song, engine.ctx);
async function ensureSong(idx, withLoading) {
  const song = SONGS[idx];
  if (song.buffer) return song.buffer;
  let done = false, p = 0;
  const t0 = performance.now();
  const est = 3400;
  let raf = 0;
  if (withLoading) {
    ui.showLoading(0, 'Synthesizing “' + song.title + '”');
    const tick = () => {
      if (done) return;
      const k = (performance.now() - t0) / est;
      p = Math.min(0.94, 1 - Math.exp(-k * 2.2));
      ui.showLoading(p, k < 0.5 ? 'Synthesizing “' + song.title + '”' : 'Mixing & mastering');
      raf = requestAnimationFrame(tick);
    };
    tick();
  }
  try { return await bufferFor(song); } finally {
    done = true; cancelAnimationFrame(raf);
    if (withLoading) ui.showLoading(1, 'Ready');
  }
}

async function startPreview(idx) {
  if (scene_ !== 'select') return;
  previewSong = idx;
  engine.stopPreview(0.3);
  const song = SONGS[idx];
  let buf = song.buffer;
  if (!buf) {
    // preview-first: the 15 s preview window renders (or loads from the install cache) far faster than the full song
    try { buf = await renderPreview(song, engine.ctx); } catch (e) {
      try { buf = await ensureSong(idx, false); } catch (e2) { console.warn('[main] preview render failed', e2); return; }
    }
    if (previewSong === idx) ensureSong(idx, false).catch(() => {}); // full song keeps rendering in the background
  }
  if (scene_ !== 'select' || previewSong !== idx) return;
  engine.playPreview(buf, song.previewStart || 0, song.previewDuration || 15);
  stage.setSong(song);
}
function previewTime() {
  const p = engine._preview;
  if (!p || !engine.ctx) return null;
  const el = engine.ctx.currentTime - p.t;
  if (el < 0) return p.start;
  const dur = p.src.loopEnd - p.src.loopStart;
  return p.start + (dur > 0 ? el % dur : el);
}

// ------------------------------------------------------------------ scenes
function saveSelection() { LS.set('prismline.selection', { index: selection.index, difficulty: selection.difficulty }); }

function goTitle() {
  if (play) { engine.stop(); teardownPlay(); }
  engine.stopPreview();
  scene_ = 'title';
  stage.setSong(null);
  ui.showTitle();
}
function goSelect() {
  if (play) { engine.stop(); teardownPlay(); }
  scene_ = 'select';
  ui.showSelect(SONGS, { index: selection.index, difficulty: selection.difficulty });
  startPreview(selection.index);
}

async function goPlay(idx = selection.index, diff = selection.difficulty, opts = {}) {
  scene_ = 'loading';
  engine.stopPreview(0.25);
  selection.index = idx; selection.difficulty = diff; saveSelection();
  await engine.init();
  const auto = opts.auto ?? P.auto;
  try { await ensureSong(idx, !SONGS[idx].buffer); } catch (e) { ERRORS.push('song render failed: ' + e.message); console.error(e); }
  // song already rendered: still show a short loading interstitial (title + jacket) so the cut into play is staged
  if (opts.t == null && opts.token !== undefined && scene_ === 'loading' && ui.current !== 'loading') { ui.showLoading(1, 'Ready'); await new Promise(r => setTimeout(r, 750)); }
  if (opts.token !== undefined && opts.token !== goToken) return;
  if (!SONGS[idx].buffer && !SONGS[idx].renderFailedOk) { /* still run on the virtual clock */ }
  scene_ = 'play';
  buildPlay(idx, diff, auto);
  const t = opts.t;
  if (t != null) {
    play.frozen = !!opts.freeze;
    simulateTo(t);
    if (!play.frozen) engine.play(SONGS[idx].buffer, t + engine.offsetMs / 1000);
    else engine.stop();
  } else {
    play.t = -play.lead;
    judge.update(play.t);
    engine.play(SONGS[idx].buffer, -play.lead + engine.offsetMs / 1000);
    // metronome clicks for the count-in (sample-accurate on the music clock)
    for (let k = 1; k <= 3; k++) engine.scheduleHitSound('ui-select', -play.lead + k * play.step, { gain: 0.55, rate: k === 3 ? 1.5 : 1 });
  }
}
let goToken = 0;

function finishPlay() {
  if (!play || play.resultShown) return;
  play.resultShown = true;
  const { song, chart, diff } = play;
  const s = judge.stats;
  const cleared = !s.failed;
  const prev = song.best[diff];
  const newRecord = !play.auto && (!prev || s.score > prev.score);
  if (!play.auto) {
    const rec = { score: Math.max(s.score, prev ? prev.score : 0), fc: !!(s.fullCombo || (prev && prev.fc)), ap: !!(s.allPerfect || (prev && prev.ap)) };
    song.best[diff] = rec; best[song.id] = song.best; LS.set('prismline.best', best);
  }
  const stats = { ...s, cleared, newRecord, prevBest: prev ? prev.score : null, auto: !!play.auto };
  engine.stop();
  const ch = chart;
  teardownPlay();
  scene_ = 'result';
  ui.showResult(stats, song, ch);
  engine.playSfx('ui-confirm');
}

function pauseGame() {
  if (!play || play.paused || play.frozen || scene_ !== 'play' || play.resultShown) return;
  play.paused = true; play.resuming = 0;
  engine.pause();
  hideCount();
  if (input) { input.releaseAll(); input.setEnabled(false); }
  ui.showPause({ title: play.song.title });
}
function resumeGame() {
  if (!play || !play.paused) return;
  ui.hidePause();
  engine.playSfx('ui-confirm');
  // short count-in before the clock resumes
  play.resuming = performance.now();
}

// ------------------------------------------------------------------ UI wiring
const ui = createUI(document.getElementById('ui'), {
  laneLength: LANE_LENGTH,
  getAudioContext: () => engine.ctx,
  getLevel: (song, diff) => { try { return getChart(song, diff).level; } catch { return undefined; } },
  onStart: () => { engine.init(); engine.playSfx('ui-start'); goSelect(); },
  onSettings: () => { engine.playSfx('ui-select'); ui.showSettings(settings); },
  onSettingsChange: (s) => { Object.assign(settings, s); settings.noteSpeed = noteSpeedFor(settings.speed, play && play.diff); applySettings(); LS.set('prismline.settings', settings); },
  onSelectSong: (i) => { selection.index = i; saveSelection(); engine.playSfx('ui-select'); },
  onSelectDiff: (d) => { selection.difficulty = d; saveSelection(); engine.playSfx('ui-select', { rate: 1.12 }); },
  onPreview: (i) => startPreview(i),
  onPlay: () => {
    if (scene_ !== 'select') return;
    const sel = ui.selection || selection;
    engine.playSfx('ui-confirm');
    goPlay(sel.index, sel.difficulty, { auto: P.auto, token: ++goToken });
  },
  onPause: () => pauseGame(),
  onResume: () => resumeGame(),
  onRetry: () => {
    engine.playSfx('ui-confirm');
    const idx = play ? play.songIdx : selection.index, d = play ? play.diff : selection.difficulty;
    ui.hidePause();
    engine.stop(); teardownPlay();
    goPlay(idx, d, { auto: P.auto, token: ++goToken });
  },
  onNext: () => { engine.playSfx('ui-back'); goSelect(); },
  onBack: () => {
    const cur = ui.current;
    engine.playSfx('ui-back');
    if (cur === 'settings') { if (scene_ === 'settings') goTitle(); else ui.hideSettings(); return; }
    if (cur === 'pause') { ui.hidePause(); engine.stop(); teardownPlay(); goSelect(); return; }
    if (cur === 'select') { goTitle(); return; }
    if (cur === 'result') { goSelect(); return; }
  },
});
hudLayout = () => { const xr = laneToX(12); projHud(xr, 0, _hudBox, 'judgeY', 'judgeR'); projHud(xr, -LANE_LENGTH, _hudBox, 'farY', 'farR'); ui.hud.layout(_hudBox); };
hudLayout();

function applySettings() {
  engine.setOffset(settings.offset);
  engine.setVolumes({ music: 0.8 * (settings.musicVolume ?? 0.8) / 0.8, sfx: 0.7 * (settings.sfxVolume ?? 0.7) / 0.7 });
  engine.setHitSoundOffset(settings.hitSoundOffset || 0);
  stage.setNoteSpeed(settings.noteSpeed);
  const q = QUALITY[settings.quality] || QUALITY.high;
  if (effects.maxPixelRatio !== q.pr || effects.intensity !== q.intensity) applyQuality();
}

addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && scene_ === 'play' && play) {
    if (play.paused) { if (!play.resuming) resumeGame(); } else pauseGame();
    e.preventDefault();
  }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });

// ------------------------------------------------------------------ main loop
let lastFrame = performance.now();
// Visual latency: the frame built now reaches the screen ~1.5 vsyncs later (render + compositor),
// so notes are drawn at songTime + renderLead and cross the line when the beat is HEARD. The user
// 'visualOffset' (ms, + = draw notes later) is separate from the audio/judgement offsets.
let framePeriod = 1 / 60;
const renderLead = () => Math.min(0.15, Math.max(-0.1, Math.min(0.05, 1.5 * framePeriod) - (+settings.visualOffset || 0) / 1000));
let menuTime = 0;
let readyPending = null; // scene name we are waiting to draw
let framesSinceScene = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));
  lastFrame = now;
  if (dt > 0.004 && dt < 0.05) framePeriod += (dt - framePeriod) * 0.05;   // vsync period estimate (EMA)
  try { step(dt); } catch (e) { ERRORS.push('frame: ' + (e && e.message)); console.error(e); }
  if (readyPending && readyPending === scene_) {
    if (++framesSinceScene >= 2) { readyPending = null; window.__ready = true; }
  }
}

function step(dt) {
  if (scene_ === 'play' && play) {
    let t;
    if (play.frozen) { t = play.t; dt = 0; }
    else if (play.paused) {
      t = engine.songTime;
      if (play.resuming) {
        const k = (performance.now() - play.resuming) / 1000;
        const st = 0.6;
        showCount(k < st ? '3' : k < st * 2 ? '2' : k < st * 3 ? '1' : null, st * 1000);
        if (k >= st * 3) {
          play.paused = false; play.resuming = 0; hideCount();
          engine.resume();
          if (input) input.setEnabled(true);
          t = engine.songTime;
        }
      }
      dt = 0;
    } else {
      t = engine.songTime;
      // count-in
      if (t < 0) {
        const k = (t + play.lead) / play.step;
        showCount(k < 1 ? null : k < 2 ? '3' : k < 3 ? '2' : '1', play.step * 1000);
      } else if (t < play.step * 1.5) showCount('GO', play.step * 1000);
      else if (cdShown) showCount(null);
    }
    play.t = t;
    const tv = play.frozen || play.paused ? t : t + renderLead();   // human judging stays on t
    if (!play.paused || play.frozen) {
      // autoplay judges on the drawn clock so its bursts land in the same frame the note meets the
      // line (and that frame reaches the screen as the scheduled hit sound plays)
      if (!play.frozen) { scheduleAutoSounds(t); judge.update(judge.autoplay ? tv : t); }
      updateHoldSparks();
      ui.hud.setProgress(Math.max(0, t) / Math.max(1, play.endNote + 1));
    }
    notes.update(tv);
    if (input && input.update) input.update(tv);   // keyboard: upcoming-flick glyphs on the key zones
    // audio-reactive energy layered on the song structure
    let energy;
    if (engine.isPlaying && engine.analyser && !play.frozen) {
      const lv = engine.getLevels();
      energy = Math.min(1, stage._sectionEnergy(t) * 0.75 + lv.low * 0.25 + lv.beat * 0.12);
    }
    stage.update(tv, dt, energy);
    effects.update(dt);
    effects.render();
    stage.captureUnderNotes(renderer); // far-end haze snapshot (spawning notes emerge from the backdrop)
    notes.render(renderer, camera); // notes overlay: drawn after post-processing (no bloom / tone mapping)
    stage.renderOverNotes(renderer, camera);
    effects.renderOverlay(); // hold sustain columns / contact lines sit on top of the hold band
    // end of chart → result
    if (!play.frozen && !play.paused && !play.resultShown) {
      const done = judge && judge.stats.judged >= judge.total;
      const tailT = play.endNote + (judge.stats.fullCombo ? 3.6 : 2.0);
      if ((done && t > tailT) || engine.ended || t > play.song.duration + 0.5) finishPlay();
    }
    return;
  }
  // menus: stage as ambient backdrop, driven by preview audio when available
  menuTime += dt;
  let t = menuTime, energy;
  if (scene_ === 'select') {
    const pt = previewTime();
    if (pt != null) t = pt;
    if (engine.analyser && engine._preview) { const lv = engine.getLevels(); energy = Math.min(1, 0.35 + lv.low * 0.45 + lv.beat * 0.15); }
    else energy = 0.35;
  } else energy = scene_ === 'result' ? 0.45 : 0.3;
  stage.update(t, dt, energy);
  effects.update(dt);
  effects.render();
}

// ------------------------------------------------------------------ boot
window.__game = {
  engine, stage, effects, ui, renderer, scene, camera, settings, SONGS, params: P,
  get judge() { return judge; }, get notes() { return notes; }, get input() { return input; }, get play() { return play; },
  get scene() { return scene_; }, activeHolds,
  goPlay, goSelect, goTitle, showCount,
};

async function boot() {
  applyQuality();
  applySettings();
  requestAnimationFrame(frame);
  const target = ['title', 'select', 'play', 'result', 'settings'].includes(P.scene) ? P.scene : 'title';
  if (target === 'title') {
    goTitle(); readyPending = 'title';
    // warm the selected song's preview window in the background (render worker / install cache) so song select starts instantly
    setTimeout(() => { engine.init().then(() => renderPreview(SONGS[selection.index], engine.ctx)).catch(() => {}); }, 1200);
    return;
  }
  engine.init();
  if (target === 'select') { goSelect(); readyPending = 'select'; return; }
  if (target === 'settings') { scene_ = 'settings'; ui.showTitle(); ui.showSettings(settings); readyPending = 'settings'; return; }
  if (target === 'result') {
    // full autoplay run of the chart → result screen with real stats
    const song = SONGS[selection.index];
    const chart = getChart(song, selection.difficulty);
    const j = new Judge(chart, null, { autoplay: P.auto || true });
    j.update(lastNoteTime(chart) + 1);
    scene_ = 'result';
    const s = j.stats;
    ui.showResult({ ...s, cleared: !s.failed, newRecord: false, auto: true }, song, chart);
    readyPending = 'result';
    return;
  }
  // play
  await goPlay(selection.index, selection.difficulty, { auto: P.auto, t: P.t, freeze: P.freeze && P.t != null });
  readyPending = 'play';
}
boot().catch((e) => { ERRORS.push('boot: ' + (e && (e.stack || e.message))); console.error(e); window.__ready = true; });
