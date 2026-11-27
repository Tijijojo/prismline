// node tools/chart-test.mjs [--fake] [--verbose]
// Generates every chart for every song and prints stats + validation. Exit code 1 on violations.
// Uses the real src/audio/music.js when it imports cleanly in node; otherwise (or with --fake)
// redirects that import to a stub with fake songs + a computed beat grid.
import { register } from 'node:module';
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const verbose = args.includes('--verbose');

const FAKE = `
export const SONGS = [
  { id:'fake-a', title:'Fake A', artist:'test', bpm:128, offset:0.42, duration:132,
    sections:[{start:0,end:15.4,energy:0.25},{start:15.4,end:45.4,energy:0.5},{start:45.4,end:60.4,energy:0.72},
      {start:60.4,end:90.4,energy:1.0},{start:90.4,end:105.4,energy:0.35},{start:105.4,end:124,energy:0.95},{start:124,end:132,energy:0.15}] },
  { id:'fake-b', title:'Fake B', artist:'test', bpm:174, offset:0.2, duration:140,
    sections:[{start:0,end:22,energy:0.3},{start:22,end:55,energy:0.8},{start:55,end:77,energy:0.4},{start:77,end:121,energy:1.0},{start:121,end:140,energy:0.2}] },
  { id:'fake-c', title:'Fake C', artist:'test', bpm:92, offset:0.6, duration:126, swing:true,
    sections:[{start:0,end:21,energy:0.2},{start:21,end:63,energy:0.55},{start:63,end:105,energy:0.85},{start:105,end:126,energy:0.3}] },
  { id:'fake-d', title:'Fake D', artist:'test', bpm:150, offset:0.1, duration:118,
    sections:[{start:0,end:13,energy:0.35},{start:13,end:45,energy:0.65},{start:45,end:77,energy:0.95},{start:77,end:96,energy:0.45},{start:96,end:118,energy:1.0}] },
];
export function getBeatGrid(song){ const bd=60/song.bpm, beats=[]; for(let t=song.offset;t<song.duration+2;t+=bd) beats.push(t); return { beats, beatsPerBar:4, bpm:song.bpm }; }
export async function renderSong(){ return null; }
`;

// package.json declares "type":"commonjs"; force ESM for project src/*.js files, and optionally
// redirect src/audio/music.js to the stub.
const stubUrl = 'data:text/javascript,' + encodeURIComponent(FAKE);
const HOOKS = String.raw`
  let stub = false, stubUrl = '';
  export function initialize({ port, url }) { stubUrl = url; port.on('message', (m) => { stub = m; }); port.unref && port.unref(); }
  export async function resolve(spec, ctx, next) {
    if (stub && /audio\/music\.js(\?.*)?$/.test(spec)) return { url: stubUrl, shortCircuit: true };
    return next(spec, ctx);
  }
  export async function load(url, ctx, next) {
    if (url.startsWith('file:') && /\/src\/.*\.js(\?.*)?$/.test(url)) {
      const r = await next(url, { ...ctx, format: 'module' });
      return { ...r, format: 'module' };
    }
    return next(url, ctx);
  }`;
const { port1, port2 } = new MessageChannel();
register('data:text/javascript,' + encodeURIComponent(HOOKS), { data: { port: port2, url: stubUrl }, transferList: [port2] });
port1.unref();

const musicPath = path.join(root, 'src/audio/music.js');
let mode = 'real';
let music = null;
if (!args.includes('--fake') && existsSync(musicPath)) {
  try { music = await import(pathToFileURL(musicPath).href); } catch (e) { console.log('[chart-test] real music.js failed in node:', e.message); }
}
if (!music || !Array.isArray(music.SONGS) || typeof music.getBeatGrid !== 'function') {
  mode = 'fake';
  port1.postMessage(true);
  await new Promise((r) => setTimeout(r, 50));
  music = await import(stubUrl);
}

globalThis.__hdbg = { try: 0, ok: 0 };
globalThis.__chartDebug = verbose ? { holdTry: 0, holdOk: 0 } : null;
const { getChart, validateChart, DIFFICULTIES } = await import(pathToFileURL(path.join(root, 'src/chart/charts.js')).href);
console.log(`[chart-test] songs from ${mode} music module: ${music.SONGS.length}`);

let totalViolations = 0;
// ---- musicality metrics (vs the real arrangement events in getBeatGrid)
const ONSET_MIN = { easy: 0, normal: 0, hard: 0.8, expert: 0.85, master: 0.85 };   // press notes on kick / snare / lead
const MAX_RUN = 8;                                  // max notes in one trill / ladder / jack figure
function sortedTimes(ev, kinds) {
  const out = [];
  for (const k of kinds) for (const x of (ev && ev[k]) || []) { const t = typeof x === 'number' ? x : x.time; if (Number.isFinite(t)) out.push(t); }
  return out.sort((a, b) => a - b);
}
function near(arr, t) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < t) lo = m + 1; else hi = m; }
  let d = Infinity; if (lo < arr.length) d = arr[lo] - t; if (lo > 0) d = Math.min(d, t - arr[lo - 1]); return d;
}
// A note in silence is OK only as an IMPLIED SUBDIVISION: it sits midway (+-30 ms) between two
// sounding events at most one 8th apart (16th ghost inside a run) or one quarter apart on Master
// (off-beat 8th pulse). Anything else is a note on nothing.
function implied(supT, t, bd, master) {
  let lo = 0, hi = supT.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (supT[m] < t) lo = m + 1; else hi = m; }
  const a = supT[lo - 1], b = supT[lo];
  if (a === undefined || b === undefined) return false;
  const span = b - a;
  return Math.abs(t - (a + b) / 2) <= 0.03 && span <= (master ? 1.05 * bd : 0.55 * bd);
}
function musicality(c, g) {
  const ev = g && g.events;
  const onT = sortedTimes(ev, ['kick', 'snare', 'lead']);
  const supT = sortedTimes(ev, ['kick', 'snare', 'lead', 'bass', 'chords', 'fx', 'hat']);
  const press = c.notes.filter((n) => n.type !== 'trace');
  let on = 0, unsup = 0, late = 0;
  const end = g && Number.isFinite(g.musicEnd) ? g.musicEnd : Infinity;
  for (const n of press) { if (near(onT, n.time) <= 0.012) on++; }
  const bd = 60 / ((g && g.bpm) || c.bpm || 120);
  for (const n of c.notes) { if (near(supT, n.time) > 0.03 && !implied(supT, n.time, bd, c.difficulty === 'master')) unsup++; if (n.time > end - 0.1 + 1e-6) late++; }
  // identical-pattern runs over slots: slot k repeats slot k-2 (trill / two-column ladder) or k-1 (jack)
  const slots = [];
  for (const n of press) {
    const L = slots[slots.length - 1];
    if (L && n.time - L.t < 0.005) L.k.push(n.lane + ':' + n.width); else slots.push({ t: n.time, k: [n.lane + ':' + n.width] });
  }
  for (const S of slots) S.key = S.k.sort().join('|');
  let run = 0, maxRun = 0, runAt = 0;
  for (let i = 2; i < slots.length; i++) {
    const rep = slots[i].t - slots[i - 1].t < 0.5 && slots[i - 1].t - slots[i - 2].t < 0.5
      && (slots[i].key === slots[i - 2].key);
    run = rep ? (run ? run + 1 : 3) : 0;
    if (run > maxRun) { maxRun = run; runAt = slots[i].t; }
  }
  // identical lane+width repeats in a row (jacks), any speed below 0.5 s apart
  let same = 1, maxSame = 1, sameAt = 0;
  for (let i = 1; i < slots.length; i++) {
    same = slots[i].key === slots[i - 1].key && slots[i].t - slots[i - 1].t < 0.5 ? same + 1 : 1;
    if (same > maxSame) { maxSame = same; sameAt = slots[i].t; }
  }
  // pattern entropy: share of distinct 4-slot lane-delta n-grams (relative shapes, so a fixed stair or
  // a mirrored double counts once) in 100-slot windows, averaged
  const tok = slots.map((S, i) => {
    if (!i) return '';
    const base = +slots[i - 1].k[0].split(':')[0];
    return S.k.map((x) => { const [l, w] = x.split(':'); return (l - base) + 'w' + w; }).join('|');
  });
  let entSum = 0, entN = 0;
  for (let a = 1; a + 3 <= tok.length; a += 50) {
    const b = Math.min(tok.length, a + 100);
    if (b - a < 40 && entN) break;
    const set = new Set(); let cnt = 0;
    for (let i = a + 2; i < b; i++) { set.add(tok[i - 2] + ',' + tok[i - 1] + ',' + tok[i]); cnt++; }
    if (cnt) { entSum += set.size / cnt; entN++; }
  }
  const entropy = entN ? entSum / entN : 1;
  // anchoring: share of 8-press windows in which one exact lane+width spot takes 4+ of the 8 notes
  // (a pinned drum spot / melody note: the chart stops moving even if its deltas look varied)
  let anchW = 0, anchN = 0;
  for (let i = 0; i + 8 <= press.length; i++) {
    const m = new Map(); let mx = 0;
    for (let k = i; k < i + 8; k++) { const key = press[k].lane + ':' + press[k].width; const v = (m.get(key) || 0) + 1; m.set(key, v); if (v > mx) mx = v; }
    anchN++; if (mx >= 4) anchW++;
  }
  const anchor = anchN ? anchW / anchN : 0;
  const w2 = c.notes.filter((n) => n.width === 2).length / Math.max(1, c.notes.length);
  let peak2 = 0, j = 0;
  for (let i = 0; i < c.notes.length; i++) { while (c.notes[i].time - c.notes[j].time > 2) j++; peak2 = Math.max(peak2, (i - j + 1) / 2); }
  return { anchor, onset: press.length ? on / press.length : 1, maxSame, sameAt, entropy, unsup, late, maxRun, runAt, w2, crit: c.stats.counts.critical / Math.max(1, c.notes.length), peak2 };
}
const musicRows = [];
const pad = (s, n) => String(s).padEnd(n);
const padL = (s, n) => String(s).padStart(n);
console.log(pad('song', 22) + pad('diff', 8) + padL('lv', 3) + padL('notes', 7) + padL('combo', 7) + padL('nps', 6) + padL('tgt', 6) + padL('peak', 6)
  + padL('tap', 6) + padL('flk', 5) + padL('hold', 5) + padL('trc', 5) + padL('crit', 5) + padL('pair', 5) + padL('ms', 6) + '  violations');
for (const song of music.SONGS) {
  for (const d of DIFFICULTIES) {
    const t0 = performance.now();
    const c = getChart(song, d);
    const ms = performance.now() - t0;
    const again = getChart({ ...song }, d);  // different object -> same key -> cached; check determinism separately below
    const v = validateChart(c);
    if (verbose) { console.log('  hold attempts/placed (all calibration passes):', globalThis.__chartDebug.holdTry, globalThis.__chartDebug.holdOk); globalThis.__chartDebug = { holdTry: 0, holdOk: 0 }; }
    totalViolations += v.count;
    const k = c.stats.counts;
    const pct = (x) => Math.round((x / c.notes.length) * 100) + '%';
    console.log(pad((song.title || song.id).slice(0, 21), 22) + pad(d, 8) + padL(c.level, 3) + padL(c.notes.length, 7) + padL(c.totalCombo, 7)
      + padL(c.stats.nps, 6) + padL(c.stats.target, 6) + padL(c.stats.peakNps, 6)
      + padL(pct(k.tap), 6) + padL(pct(k.flick), 5) + padL(pct(k.hold), 5) + padL(pct(k.trace), 5) + padL(k.critical, 5) + padL(k.pairs, 5)
      + padL(ms.toFixed(0), 6) + '  ' + (v.count ? JSON.stringify(v.byKind) : '0'));
    if (verbose && v.count) for (const x of v.list.slice(0, 6)) console.log(' ', x.kind, JSON.stringify(c.notes[x.a]), x.b != null ? JSON.stringify(c.notes[x.b]) : '');
    if (again !== c) console.log('  (cache miss on identical song)');
    const g = music.getBeatGrid(song);
    if (g && g.events) {
      const mm = musicality(c, g);
      const errs = [];
      if (mm.onset < ONSET_MIN[d]) errs.push('onset<' + ONSET_MIN[d]);
      if (mm.unsup) errs.push(mm.unsup + ' silent');
      if (mm.late) errs.push(mm.late + ' after musicEnd');
      if (mm.maxRun > MAX_RUN) errs.push('run ' + mm.maxRun + '@' + mm.runAt.toFixed(2));
      if (mm.maxSame > (d === 'easy' ? 6 : 4)) errs.push('same x' + mm.maxSame + '@' + mm.sameAt.toFixed(2));
      if ((d === 'expert' || d === 'master') && mm.entropy < 0.35) errs.push('entropy ' + mm.entropy.toFixed(2));
      // 6-lane grid: only 6 positions per width, so repeats are naturally more common than on 12 sub-lanes
      if (d !== 'easy' && d !== 'normal' && mm.anchor > 0.3) errs.push('anchored ' + (mm.anchor * 100).toFixed(0) + '%');
      if (mm.crit < 0.015 || mm.crit > 0.05) errs.push('crit% out of 1.5-5');
      totalViolations += errs.length;
      musicRows.push(pad((song.title || song.id).slice(0, 21), 22) + pad(d, 8) + padL(c.level, 3) + padL((mm.onset * 100).toFixed(0) + '%', 7)
        + padL(mm.maxRun, 5) + padL((mm.w2 * 100).toFixed(0) + '%', 6) + padL((mm.crit * 100).toFixed(1) + '%', 7) + padL(mm.peak2.toFixed(1), 7)
        + padL(c.stats.nps, 7) + padL(mm.maxSame, 5) + padL(mm.entropy.toFixed(2), 6) + padL((mm.anchor * 100).toFixed(0) + '%', 6) + '  ' + (errs.length ? errs.join(', ') : 'ok'));
    }
  }
}
// Expert vs Master skeleton: per section, the share of Expert notes that Master repeats verbatim
// (same time, lane, width and type) must stay <= 40 % — Master is its own chart, not Expert + filler.
// Master flick share 5-9 %.
const OVERLAP_MAX = 0.4;
const ovRows = [];
for (const song of music.SONGS) {
  const g = music.getBeatGrid(song);
  const secs = (g && g.sections) || song.sections || [{ start: 0, end: song.duration }];
  const E = getChart(song, 'expert'), Mc = getChart(song, 'master');
  const key = (n) => n.time.toFixed(3) + ':' + n.lane + ':' + n.width + ':' + n.type;
  let worst = 0, worstAt = '';
  for (const sec of secs) {
    const inS = (n) => n.time >= sec.start && n.time < sec.end;
    const en = E.notes.filter(inS), mk = new Set(Mc.notes.filter(inS).map(key));
    if (en.length < 8) continue;
    const ov = en.filter((n) => mk.has(key(n))).length / en.length;
    if (ov > worst) { worst = ov; worstAt = (sec.kind || '') + '@' + sec.start.toFixed(1); }
  }
  const fl = Mc.notes.filter((n) => n.type === 'flick').length / Math.max(1, Mc.notes.length);
  const errs = [];
  if (worst > OVERLAP_MAX) errs.push('expert/master overlap ' + (worst * 100).toFixed(0) + '% @' + worstAt);
  if (mode === 'real' && (fl < 0.05 || fl > 0.09)) errs.push('master flick share ' + (fl * 100).toFixed(1) + '% (5-9)');
  totalViolations += errs.length;
  ovRows.push(pad((song.title || song.id).slice(0, 21), 22) + padL((worst * 100).toFixed(0) + '%', 8) + padL(worstAt, 14) + padL((fl * 100).toFixed(1) + '%', 8) + '  ' + (errs.length ? errs.join(', ') : 'ok'));
}
console.log('');
console.log(pad('song', 22) + padL('E/M ov', 8) + padL('worst sec', 14) + padL('M flk', 8) + '  skeleton');
for (const r of ovRows) console.log(r);
if (musicRows.length) {
  console.log('');
  console.log(pad('song', 22) + pad('diff', 8) + padL('lv', 3) + padL('onset', 7) + padL('run', 5) + padL('w2', 6) + padL('crit', 7) + padL('pk2s', 7) + padL('nps', 7) + padL('same', 5) + padL('ent', 6) + padL('anch', 6) + '  musicality');
  for (const r of musicRows) console.log(r);
}
// tier vocabulary: every difficulty above Easy must use >= 2 pattern ids (each >= 2 times) that the
// tier below does not use at all — difficulty grows by new building blocks, not only by density
console.log('');
console.log(pad('song', 22) + pad('diff', 8) + '  new pattern ids vs tier below');
for (const song of music.SONGS) {
  let prev = null;
  for (const d of DIFFICULTIES) {
    const p = getChart(song, d).stats.patterns || {};
    if (prev) {
      const fresh = Object.keys(p).filter((k) => p[k] >= 2 && !prev[k]).sort();
      const bad = fresh.length < 2;
      if (bad) totalViolations++;
      console.log(pad((song.title || song.id).slice(0, 21), 22) + pad(d, 8) + '  ' + (bad ? 'TOO FEW: ' : '') + fresh.join(', '));
    }
    prev = p;
  }
}
// determinism: regenerate in a fresh module instance
const fresh = await import(pathToFileURL(path.join(root, 'src/chart/charts.js')).href + '?fresh=' + Date.now());
let det = true;
for (const song of music.SONGS) for (const d of DIFFICULTIES) {
  if (JSON.stringify(fresh.getChart(song, d).notes) !== JSON.stringify(getChart(song, d).notes)) det = false;
}
console.log(`[chart-test] deterministic: ${det}`);
console.log(`[chart-test] total validation violations: ${totalViolations}`);
process.exit(totalViolations || !det ? 1 : 0);
