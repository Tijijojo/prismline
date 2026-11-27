// node tools/judge-test.mjs — unit tests for src/game/judge.js (synthetic chart + fake clock)
// package.json is type=commonjs, so load the ES module source via a data: URL (judge.js has no imports)
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../src/game/judge.js', import.meta.url), 'utf8');
const { Judge, gradeFor, countCombo, holdLaneAt } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('  FAIL:', msg); } };
const eq = (a, b, msg) => ok(a === b, `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
const section = (n) => console.log('- ' + n);

const engine = { songTime: 0, isPlaying: true, playSfx() {} };
const SH = 900; // screen height -> flick threshold 36px
const ev = (id, t, x = 500, y = 500) => ({ pointerId: id, songTime: t, clientX: x, clientY: y, screenH: SH });
const tap = (j, id, t, lane) => { j.handlePointerDown(ev(id, t), lane); j.handlePointerUp(ev(id, t + 0.03), lane); };

function mkChart(notes) { notes.forEach((n, i) => { n.id = i; n.width ??= 2; n.critical ??= false; }); return { songId: 'test', difficulty: 'expert', level: 30, notes, totalCombo: 0 }; }
function collect(j) {
  const log = [];
  for (const e of ['judge', 'holdStart', 'holdTick', 'holdEnd', 'holdBreak', 'miss', 'combo', 'fail', 'complete'])
    j.on(e, (p) => log.push([e, p]));
  return log;
}
// run clock from a to b in 60fps steps
function run(j, a, b, step = 1 / 60) { for (let t = a; t <= b + 1e-9; t += step) j.update(t); j.update(b); }

// ---------------------------------------------------------------- windows
section('timing windows');
{
  eq(gradeFor(0), 'perfect', 'grade 0'); eq(gradeFor(0.042), 'perfect', 'grade 42');
  eq(gradeFor(-0.06), 'great', 'grade -60'); eq(gradeFor(0.1), 'good', 'grade 100');
  eq(gradeFor(-0.12), 'bad', 'grade -120'); eq(gradeFor(0.13), 'miss', 'grade 130');
  const offs = [0, 0.03, -0.06, 0.07, 0.1, -0.105, 0.12, -0.124];
  const want = ['perfect', 'perfect', 'great', 'great', 'good', 'good', 'bad', 'miss']; // -124ms early = ignored press (no early bad), note then misses
  const notes = offs.map((o, i) => ({ type: 'tap', time: 1 + i, lane: 4 }));
  const j = new Judge(mkChart(notes), engine, {}); const log = collect(j);
  offs.forEach((o, i) => { j.update(1 + i + o - 0.001); tap(j, i, 1 + i + o, 5); j.update(1 + i + o + 0.05); });
  j.update(10);
  const grades = log.filter((e) => e[0] === 'judge').map((e) => e[1].grade);
  eq(grades.join(), want.join(), 'graded by offset');
  eq(j.stats.fast, 2, 'fast count'); eq(j.stats.late, 3, 'late count');
  // early press outside window does nothing; note then misses
  const j2 = new Judge(mkChart([{ type: 'tap', time: 1, lane: 4 }]), engine, {}); const l2 = collect(j2);
  j2.update(0.8); tap(j2, 1, 0.85, 5); eq(l2.filter((e) => e[0] === 'judge').length, 0, 'too-early press ignored');
  j2.update(1.124); eq(j2.stats.miss, 0, 'not missed inside window'); j2.update(1.126); eq(j2.stats.miss, 1, 'missed after +125ms');
  eq(j2.stats.combo, 0, 'combo 0 after miss');
}

section('lane reach + earliest + multitouch');
{
  const j = new Judge(mkChart([{ type: 'tap', time: 1, lane: 3, width: 2 }]), engine, {});
  j.update(0.99); tap(j, 1, 1, 5.6); eq(j.stats.judged, 0, 'outside reach (5.6 > 5.5)');
  tap(j, 2, 1, 5.4); eq(j.stats.perfect, 1, 'inside reach (5.4)');
  const j2 = new Judge(mkChart([{ type: 'tap', time: 1.0, lane: 4 }, { type: 'tap', time: 1.08, lane: 4 }]), engine, {}); const log = collect(j2);
  j2.update(1.03); tap(j2, 1, 1.04, 5);
  eq(log.find((e) => e[0] === 'judge')[1].note.time, 1.0, 'earliest note chosen');
  const j3 = new Judge(mkChart([{ type: 'tap', time: 1, lane: 0 }, { type: 'tap', time: 1, lane: 9, critical: true }]), engine, {});
  j3.update(0.99); j3.handlePointerDown(ev(7, 1.0), 1); j3.handlePointerDown(ev(8, 1.01), 10);
  eq(j3.stats.perfect, 2, 'two fingers hit two simultaneous notes'); eq(j3.stats.criticalPerfect, 1, 'critical counted');
  j3.handlePointerUp(ev(7, 1.05), 1); j3.handlePointerUp(ev(8, 1.05), 10);
}

section('combo rules');
{
  const notes = [0, 1, 2, 3].map((i) => ({ type: 'tap', time: 1 + i, lane: 4 }));
  const j = new Judge(mkChart(notes), engine, {});
  tap(j, 1, 1, 5); tap(j, 2, 2.1, 5); eq(j.stats.combo, 2, 'good keeps combo');
  tap(j, 3, 3.12, 5); eq(j.stats.combo, 0, 'bad breaks combo'); tap(j, 4, 4, 5);
  eq(j.stats.maxCombo, 2, 'maxCombo'); eq(j.stats.combo, 1, 'combo resumes');
}

// ---------------------------------------------------------------- holds
const holdNote = () => ({ type: 'hold', time: 1, lane: 2, width: 2, hold: [
  { time: 1, lane: 2, width: 2, ease: 'linear' }, { time: 1.5, lane: 2, width: 2, ease: 'out' },
  { time: 2, lane: 6, width: 2, ease: 'linear' }, { time: 2.5, lane: 6, width: 2 }] });
section('holds');
{
  const n = holdNote();
  eq(countCombo(mkChart([holdNote()])), 4, 'hold = head + 2 ticks + tail');
  const m = holdLaneAt(n, 1.75, {}); ok(m.lane > 4 && m.lane < 6, `eased lane mid-path (${m.lane.toFixed(2)}) > linear midpoint`);
  // follow the path perfectly
  const j = new Judge(mkChart([n]), engine, {}); const log = collect(j);
  j.update(0.99); j.handlePointerDown(ev(1, 1.0), 3);
  const tmp = {};
  for (let t = 1.0; t <= 2.5; t += 1 / 60) { holdLaneAt(n, t, tmp); j.handlePointerMove(ev(1, t, 500, 500), tmp.lane + 1); j.update(t); }
  j.update(2.52);
  eq(j.stats.perfect, 4, 'hold all perfect (head, ticks, tail auto)');
  ok(log.some((e) => e[0] === 'holdStart') && log.some((e) => e[0] === 'holdEnd' && e[1].ok), 'holdStart/holdEnd emitted');
  eq(log.filter((e) => e[0] === 'holdTick').length, 2, 'two holdTick events');
  j.handlePointerUp(ev(1, 2.6), 7);
  // release early -> tail miss
  const j2 = new Judge(mkChart([holdNote()]), engine, {}); const l2 = collect(j2);
  j2.update(0.99); j2.handlePointerDown(ev(1, 1.0), 3); run(j2, 1.0, 1.3); j2.handlePointerUp(ev(1, 1.3), 3);
  ok(!l2.some((e) => e[0] === 'holdEnd'), 'early release: tail not lost during the grace period');
  run(j2, 1.3, 1.5);
  const end = l2.find((e) => e[0] === 'holdEnd'); ok(end && end[1].grade === 'miss', 'early release (no re-grab within grace) -> tail miss');
  run(j2, 1.5, 2.7); eq(j2.stats.miss, 3, 'early release: tail + 2 ticks missed'); eq(j2.stats.perfect, 1, 'head perfect');
  // release in tail window (slightly early) -> graded
  const j3 = new Judge(mkChart([{ type: 'hold', time: 1, lane: 4, width: 2, hold: [{ time: 1, lane: 4, width: 2 }, { time: 2, lane: 4, width: 2 }] }]), engine, {}); const l3 = collect(j3);
  j3.update(0.99); j3.handlePointerDown(ev(1, 1.0), 5); run(j3, 1, 1.93); j3.handlePointerUp(ev(1, 1.94), 5); run(j3, 1.94, 2.3);
  const e3 = l3.find((e) => e[0] === 'holdEnd'); eq(e3 && e3[1].grade, 'perfect', 'release 60ms early (still on path) -> perfect tail');
  const j3b = new Judge(mkChart([{ type: 'hold', time: 1, lane: 4, width: 2, hold: [{ time: 1, lane: 4, width: 2 }, { time: 2, lane: 4, width: 2 }] }]), engine, {}); const l3b = collect(j3b);
  j3b.update(0.99); j3b.handlePointerDown(ev(1, 1.0), 5); run(j3b, 1, 1.89); j3b.handlePointerUp(ev(1, 1.895), 5); run(j3b, 1.9, 2.3);
  const e3b = l3b.find((e) => e[0] === 'holdEnd'); eq(e3b && e3b[1].grade, 'great', 'release 105ms early -> great tail');
  eq(j3b.stats.combo, 2, 'early-ish release keeps combo');
  // keyboard path: key up 60ms early
  const j3c = new Judge(mkChart([{ type: 'hold', time: 1, lane: 4, width: 2, hold: [{ time: 1, lane: 4, width: 2 }, { time: 2, lane: 4, width: 2 }] }]), engine, {}); const l3c = collect(j3c);
  j3c.update(0.99); j3c.handlePointerDown({ pointerId: 'key:KeyF', span: 1, keyboard: true, songTime: 1.0 }, 5); run(j3c, 1, 1.93);
  j3c.handlePointerUp({ pointerId: 'key:KeyF', span: 1, keyboard: true, songTime: 1.94 }, 5); run(j3c, 1.94, 2.3);
  const e3c = l3c.find((e) => e[0] === 'holdEnd'); eq(e3c && e3c[1].grade, 'perfect', 'keyboard release 60ms early -> perfect tail');
  // finger stays still while path moves away -> break, ticks missed; regrab later collects
  const j4 = new Judge(mkChart([holdNote()]), engine, {}); const l4 = collect(j4);
  j4.update(0.99); j4.handlePointerDown(ev(1, 1.0), 3); run(j4, 1, 2.15);
  ok(l4.some((e) => e[0] === 'holdBreak'), 'holdBreak when off path');
  j4.handlePointerMove(ev(1, 2.2), 7); run(j4, 2.15, 2.6);
  eq(j4.stats.perfect, 3, 'head + tick@1.5 + tail (regrabbed)'); eq(j4.stats.miss, 1, 'tick@2.0 missed while off path');
  // hold with flick tail
  const hf = { type: 'hold', time: 1, lane: 4, width: 2, tailFlick: true, dir: 'up', hold: [{ time: 1, lane: 4, width: 2 }, { time: 2, lane: 4, width: 2 }] };
  const j5 = new Judge(mkChart([hf]), engine, {}); const l5 = collect(j5);
  j5.update(0.99); j5.handlePointerDown(ev(1, 1.0, 500, 600), 5); run(j5, 1, 2.0);
  eq(j5.stats.judged, 1, 'flick tail not auto-judged while held');
  j5.handlePointerMove(ev(1, 2.01, 500, 590), 5); j5.handlePointerMove(ev(1, 2.03, 502, 550), 5);
  const e5 = l5.find((e) => e[0] === 'holdEnd'); eq(e5 && e5[1].grade, 'perfect', 'flick tail perfect on swipe');
  const j6 = new Judge(mkChart([{ ...hf, hold: hf.hold.map((p) => ({ ...p })) }]), engine, {});
  j6.update(0.99); j6.handlePointerDown(ev(1, 1.0), 5); run(j6, 1, 2.2); eq(j6.stats.miss, 1, 'flick tail without swipe -> miss');
}

// ---------------------------------------------------------------- flicks
section('flicks');
{
  const fl = (dir) => mkChart([{ type: 'flick', time: 1, lane: 4, dir }]);
  const j = new Judge(fl('up'), engine, {});
  j.update(0.99); j.handlePointerDown(ev(1, 1.02, 500, 600), 5); j.update(1.03);
  eq(j.stats.judged, 0, 'touch alone does not judge flick');
  j.handlePointerMove(ev(1, 1.06, 505, 580), 5); j.handlePointerMove(ev(1, 1.09, 510, 555), 5);
  eq(j.stats.perfect, 1, 'up swipe (45px>36px) judges flick at touch-down time (+20ms = perfect)');
  const j2 = new Judge(fl('up'), engine, {});
  j2.update(0.99); j2.handlePointerDown(ev(1, 1.0, 500, 500), 5); j2.handlePointerMove(ev(1, 1.05, 500, 560), 5);
  eq(j2.stats.judged, 0, 'wrong direction (down) rejected'); run(j2, 1.05, 1.3); eq(j2.stats.miss, 1, 'unflicked -> miss');
  const j3 = new Judge(fl('left'), engine, {});
  j3.update(0.99); j3.handlePointerDown(ev(1, 1.0, 500, 500), 5); j3.update(1.1);
  j3.handlePointerMove(ev(1, 1.25, 400, 500), 5); eq(j3.stats.judged, 0, 'swipe after 200ms + window does not count');
  const j4 = new Judge(fl('right'), engine, {});
  j4.update(0.99); j4.handlePointerDown(ev(1, 0.95, 500, 500), 5); j4.handlePointerMove(ev(1, 1.0, 560, 470), 5);
  eq(j4.stats.great, 1, 'right flick, down 50ms early -> great'); eq(j4.stats.fast, 1, 'counted fast');
  // keyboard style
  const j5 = new Judge(fl('up'), engine, {});
  j5.update(0.99); j5.handlePointerDown({ pointerId: 'key:KeyS', span: 0.75, songTime: 1.0 }, 5.25);
  j5.handleSwipe('key:KeyS', 'any', { songTime: 1.05 }); eq(j5.stats.perfect, 1, 'keyboard Space flick');
  // swipe-through with a finger already down
  const j6 = new Judge(fl('up'), engine, {});
  j6.update(0.5); j6.handlePointerDown(ev(1, 0.5, 500, 700), 5); run(j6, 0.5, 0.99);
  j6.handlePointerMove(ev(1, 0.99, 500, 690), 5); j6.handlePointerMove(ev(1, 1.01, 500, 640), 5);
  eq(j6.stats.perfect, 1, 'held finger swiping through flick');
}

section('traces');
{
  const j = new Judge(mkChart([{ type: 'trace', time: 1, lane: 4 }, { type: 'trace', time: 1.2, lane: 8 }]), engine, {});
  j.update(0.5); j.handlePointerDown(ev(1, 0.5), 5); run(j, 0.5, 1.5);
  eq(j.stats.perfect, 1, 'trace under finger auto-perfect'); eq(j.stats.miss, 1, 'trace elsewhere missed');
  // idle thumb parked on the field long before a trace chain does not farm it
  const j2 = new Judge(mkChart([{ type: 'trace', time: 2, lane: 4 }, { type: 'trace', time: 2.2, lane: 4 }]), engine, {});
  j2.update(0.5); j2.handlePointerDown(ev(1, 0.5), 5); run(j2, 0.5, 2.5);
  eq(j2.stats.perfect, 0, 'parked thumb (pressed 1.5s before) collects nothing'); eq(j2.stats.miss, 2, 'idle traces missed');
  // a chain: pressed at the head, then each collected trace keeps the chain alive
  const chain = []; for (let k = 0; k < 6; k++) chain.push({ type: 'trace', time: 1.2 + k * 0.2, lane: 4 });
  const j3 = new Judge(mkChart([{ type: 'tap', time: 1, lane: 4 }, ...chain]), engine, {});
  j3.update(0.95); j3.handlePointerDown(ev(1, 1.0), 5); run(j3, 1.0, 2.6);
  eq(j3.stats.perfect, 7, 'head tap + 6-trace chain collected by the live finger');
  // moving finger collects even when pressed long ago
  const j4 = new Judge(mkChart([{ type: 'trace', time: 2, lane: 8 }]), engine, {});
  j4.update(0.5); j4.handlePointerDown(ev(1, 0.5), 3); run(j4, 0.5, 1.8); j4.handlePointerMove(ev(1, 1.85), 9); run(j4, 1.85, 2.2);
  eq(j4.stats.perfect, 1, 'finger slid onto the trace collects it');
}

section('keyboard double-tap flick');
{
  const fl = mkChart([{ type: 'flick', time: 1, lane: 4, dir: 'right' }]);
  const kd = (t) => ({ pointerId: 'key:KeyF', span: 1, keyboard: true, songTime: t });
  const j = new Judge(fl, engine, {});
  j.update(0.99); j.handlePointerDown(kd(1.01), 5); j.handlePointerUp(kd(1.05), 5); j.update(1.06);
  eq(j.stats.judged, 0, 'single key tap does not judge a flick');
  j.handlePointerDown(kd(1.12), 5);
  eq(j.stats.perfect, 1, 'same key re-pressed within 120ms -> flick judged at the first press');
  const j2 = new Judge(mkChart([{ type: 'flick', time: 1, lane: 4, dir: 'up' }]), engine, {});
  j2.update(0.99); j2.handlePointerDown(kd(1.0), 5); j2.handlePointerUp(kd(1.04), 5); j2.update(1.1); j2.handlePointerDown(kd(1.2), 5);
  eq(j2.stats.perfect, 0, 'slow re-press (160ms after release) is not a flick'); run(j2, 1.2, 1.4); eq(j2.stats.miss, 1, 'flick then misses');
  // a flick followed by a real jack 86 ms later (1/16 at 174 BPM): the re-press is the jack, not the flick
  const j3 = new Judge(mkChart([{ type: 'flick', time: 1, lane: 4, dir: 'up' }, { type: 'tap', time: 1.086, lane: 4 }]), engine, {}); const l3 = collect(j3);
  j3.update(0.99); j3.handlePointerDown(kd(1.0), 5); j3.handlePointerUp(kd(1.04), 5); j3.update(1.08); j3.handlePointerDown(kd(1.086), 5);
  const jt = l3.filter((e) => e[0] === 'judge').map((e) => e[1]);
  ok(jt.length === 1 && jt[0].kind === 'tap' && jt[0].grade === 'perfect', 'double-tap guard: re-press before a jack hits the tap');
}

section('PRISM tier + offset statistics + pace');
{
  const offs = [0.01, -0.02, 0.03, -0.035, 0.06];
  const j = new Judge(mkChart(offs.map((o, i) => ({ type: 'tap', time: 1 + i, lane: 4 }))), engine, {}); const log = collect(j);
  offs.forEach((o, i) => { j.update(1 + i + o - 0.001); tap(j, i, 1 + i + o, 5); });
  j.update(7);
  const pr = log.filter((e) => e[0] === 'judge').map((e) => e[1].prism);
  eq(pr.join(), 'true,true,false,false,false', 'prism flag only within 25 ms');
  eq(j.stats.prism, 2, 'prism count'); eq(j.stats.perfect, 4, 'prism stays a perfect');
  eq(j.stats.exScore, 2 * 3 + 2 * 2 + 1, 'EX score'); eq(j.stats.exMax, 15, 'EX max');
  eq(j.stats.offsetN, 5, 'offset samples'); eq(j.stats.offsetMean, 9, 'mean offset ms');
  ok(j.stats.offsetSd > 30 && j.stats.offsetSd < 40, 'offset sd ' + j.stats.offsetSd);
  eq(j.stats.offsetHist.reduce((a, b) => a + b, 0), 5, 'histogram holds every timed hit');
  // consistently late player -> offset suggestion
  const n = []; for (let k = 0; k < 24; k++) n.push({ type: 'tap', time: 1 + k * 0.5, lane: 4 });
  const j2 = new Judge(mkChart(n), engine, {});
  n.forEach((x, k) => { j2.update(x.time + 0.02 - 0.001); tap(j2, k, x.time + 0.02, 5); });
  eq(j2.stats.suggestOffsetMs, 20, 'auto-offset suggestion for a +20 ms player');
  // pace: a flawless player reads S+ from the first note, the raw score still climbs
  const j3 = new Judge(mkChart(n.map((x) => ({ ...x }))), engine, {});
  j3.update(0.99); tap(j3, 1, 1, 5);
  eq(j3.stats.paceRank, 'S+', 'pace rank S+ after one perfect'); ok(j3.stats.score < 100000, 'raw score still low');
}

section('seek never starts at a penalty');
{
  const notes = []; for (let k = 0; k < 40; k++) notes.push({ type: 'tap', time: 1 + k * 0.1, lane: (k * 3) % 10 });
  const j = new Judge(mkChart(notes), engine, {});
  j.seek(2.0); j.update(2.0); j.update(2.02);
  eq(j.stats.life, 1000, 'life full after seek(t) + update(t)'); eq(j.stats.miss, 0, 'no miss right after seek'); eq(j.stats.judged, 0, 'nothing judged');
  const j2 = new Judge(mkChart(notes.map((n) => ({ ...n }))), engine, {});
  j2.update(2.5); j2.update(2.51); eq(j2.stats.life, 1000, 'first update mid-song (auto-seek) keeps life full');
}

// ---------------------------------------------------------------- autoplay + score
function bigChart() {
  const notes = []; let t = 1;
  for (let i = 0; i < 160; i++) {
    const k = i % 8, lane = (i * 5) % 11;
    if (k === 3) notes.push({ type: 'flick', time: t, lane, width: 2, dir: ['up', 'left', 'right'][i % 3], critical: i % 16 === 3 });
    else if (k === 5) notes.push({ type: 'hold', time: t, lane, width: 3, tailFlick: i % 3 === 0, dir: 'up', hold: [
      { time: t, lane, width: 3, ease: 'in' }, { time: t + 0.4, lane: Math.min(9, lane + 2), width: 3, ease: 'out' },
      { time: t + 0.8, lane: Math.max(0, lane - 1), width: 3 }] });
    else if (k === 6) notes.push({ type: 'trace', time: t, lane, width: 2 });
    else notes.push({ type: 'tap', time: t, lane, width: 2, critical: i % 7 === 0 });
    t += 0.25;
  }
  return mkChart(notes);
}
section('autoplay');
{
  const chart = bigChart(); const total = countCombo(chart);
  const j = new Judge(chart, engine, {}); j.autoplay = true; const log = collect(j);
  run(j, 0, 45);
  eq(j.stats.score, 1010000, 'autoplay AP score'); eq(j.stats.perfect, total, 'all perfect');
  eq(j.stats.maxCombo, total, 'maxCombo = total'); eq(j.stats.rank, 'S+', 'rank S+'); eq(j.stats.accuracy, 100, 'accuracy 100');
  ok(j.stats.allPerfect && j.stats.fullCombo, 'AP/FC flags'); ok(log.some((e) => e[0] === 'complete'), 'complete emitted');
  eq(log.filter((e) => e[0] === 'holdStart').length, chart.notes.filter((n) => n.type === 'hold').length, 'holdStart per hold');
  const ages = log.filter((e) => e[0] === 'judge').map((e) => e[1].age); ok(Math.max(...ages) < 0.02, 'autoplay events fire on time (age<1 frame)');
  let lastCombo = 0, mono = true; for (const e of log) if (e[0] === 'combo') { if (e[1] !== lastCombo + 1) mono = false; lastCombo = e[1]; }
  ok(mono, 'combo increments monotonically in time order');
}

section('seek robustness');
{
  const chart = bigChart(); const total = countCombo(chart);
  const j = new Judge(chart, engine, {}); j.autoplay = true;
  j.update(0); j.update(1e6); // one giant jump
  eq(j.stats.score, 1010000, 'single big jump autoplay still AP'); eq(j.stats.judged, total, 'all judged');
  const j2 = new Judge(chart, engine, {}); j2.autoplay = true; const log2 = collect(j2);
  j2.update(20); const t20 = log2.filter((e) => e[0] === 'judge').map((e) => e[1].time);
  ok(t20.every((x, i) => i === 0 || x >= t20[i - 1]), 'events in time order after jump');
  ok(log2.filter((e) => e[0] === 'judge').some((e) => e[1].age > 1), 'stale events carry age');
  j2.update(5); ok(j2.stats.judged < total && j2.stats.judged > 0, 'backward jump rewinds (autoplay replays)');
  run(j2, 5, 45); eq(j2.stats.score, 1010000, 'AP after rewind');
  // manual: no input + big jump -> everything missed, life fails, no crash
  const j3 = new Judge(chart, engine, {}); const log3 = collect(j3);
  j3.update(0); j3.update(100); eq(j3.stats.miss, total, 'manual jump -> all miss');
  eq(j3.stats.life, 0, 'life 0'); ok(j3.stats.failed && log3.some((e) => e[0] === 'fail'), 'failed flag + event'); eq(j3.stats.score, 0, 'score 0'); eq(j3.stats.rank, 'D', 'rank D');
  // seek() skips silently
  const j4 = new Judge(chart, engine, {}); j4.seek(20); eq(j4.stats.judged, 0, 'seek skips silently'); j4.autoplay = true; run(j4, 20, 45);
  ok(j4.stats.judged > 0 && j4.stats.miss === 0, 'after seek, autoplay continues cleanly');
  // NaN / garbage
  j4.update(NaN); j4.handlePointerDown(null, NaN); j4.handlePointerMove(null, 3); j4.handlePointerUp(null, 3); ok(true, 'garbage input tolerated');
  // toggling autoplay mid-hold
  const j5 = new Judge(mkChart([holdNote()]), engine, {}); j5.autoplay = true; run(j5, 0, 1.2); j5.autoplay = false; run(j5, 1.2, 3);
  eq(j5.stats.judged, 4, 'autoplay toggle mid-hold resolves all items');
}

// ---------------------------------------------------------------- r1 regressions (review findings)
section('keyboard roll + hand-off on moving holds');
{
  // hold sweeping L0 -> L9 over 1..3 s, followed with the 8 keyboard groups (span 0.75)
  const mv = () => ({ type: 'hold', time: 1, lane: 0, width: 2, hold: [
    { time: 1, lane: 0, width: 2 }, { time: 1.5, lane: 2, width: 2 }, { time: 2, lane: 5, width: 2 }, { time: 2.5, lane: 7, width: 2 }, { time: 3, lane: 9, width: 2 }] });
  const j = new Judge(mkChart([mv()]), engine, {}); const log = collect(j);
  const n = j.chart.notes[0], tmp = {};
  const grp = (lane) => Math.max(0, Math.min(7, Math.floor(lane / 1.5)));
  const kev = (g, t) => ({ pointerId: 'key:' + g, span: 0.75, songTime: t });
  let cur = grp(1), pendUp = null;
  j.update(0.99); j.handlePointerDown(kev(cur, 1.0), (cur + 0.5) * 1.5);
  for (let t = 1.0; t <= 3.0 + 1e-9; t += 1 / 120) {
    holdLaneAt(n, t, tmp);
    const g = grp(tmp.lane + tmp.width / 2);
    if (g !== cur) { j.handlePointerDown(kev(g, t), (g + 0.5) * 1.5); if (pendUp) j.handlePointerUp(kev(pendUp.g, t), (pendUp.g + 0.5) * 1.5); pendUp = { g: cur, at: t + 0.05 }; cur = g; }
    if (pendUp && t >= pendUp.at) { j.handlePointerUp(kev(pendUp.g, t), (pendUp.g + 0.5) * 1.5); pendUp = null; }
    j.update(t);
  }
  j.update(3.01);
  eq(j.stats.miss, 0, 'keyboard roll (press next, release previous 50ms later): no misses');
  const he = log.find((e) => e[0] === 'holdEnd'); eq(he && he[1].grade, 'perfect', 'keyboard roll: tail perfect');
  // two-finger hand-off: finger 2 lands on the path, finger 1 lifts
  const j2 = new Judge(mkChart([holdNote()]), engine, {}); const l2 = collect(j2);
  j2.update(0.99); j2.handlePointerDown(ev(1, 1.0), 3); run(j2, 1.0, 1.2);
  j2.handlePointerDown(ev(2, 1.2), 3.2); j2.handlePointerUp(ev(1, 1.22), 3);
  for (let t = 1.22; t <= 2.5; t += 1 / 60) { holdLaneAt(holdNote(), t, tmp); j2.handlePointerMove(ev(2, t), tmp.lane + 1); j2.update(t); }
  j2.update(2.52);
  eq(j2.stats.perfect, 4, 'two-finger hand-off keeps the hold'); ok(!l2.some((e) => e[0] === 'holdBreak'), 'hand-off: no holdBreak');
  // release then re-grab inside the grace period
  const j3 = new Judge(mkChart([holdNote()]), engine, {}); const l3 = collect(j3);
  j3.update(0.99); j3.handlePointerDown(ev(1, 1.0), 3); run(j3, 1.0, 1.3); j3.handlePointerUp(ev(1, 1.3), 3);
  run(j3, 1.3, 1.4); j3.handlePointerDown(ev(1, 1.4), 3);
  for (let t = 1.4; t <= 2.5; t += 1 / 60) { holdLaneAt(holdNote(), t, tmp); j3.handlePointerMove(ev(1, t), tmp.lane + 1); j3.update(t); }
  j3.update(2.52);
  eq(j3.stats.miss, 0, 're-grab 100ms after release: no miss'); eq(l3.find((e) => e[0] === 'holdEnd')[1].grade, 'perfect', 're-grab: tail perfect');
}

section('note-lock + stray presses');
{
  // 174 BPM 16ths in one lane: skip the first, hit the next two exactly on time
  const j = new Judge(mkChart([{ type: 'tap', time: 1.0, lane: 4 }, { type: 'tap', time: 1.086, lane: 4 }, { type: 'tap', time: 1.172, lane: 4 }]), engine, {}); const log = collect(j);
  run(j, 0.9, 1.086); tap(j, 1, 1.086, 5); run(j, 1.086, 1.172); tap(j, 2, 1.172, 5); run(j, 1.172, 1.6);
  const g = log.filter((e) => e[0] === 'judge').sort((a, b) => a[1].note.time - b[1].note.time).map((e) => e[1].grade);
  eq(g.join(), 'miss,perfect,perfect', 'skipped note does not steal the next hits');
  eq(j.stats.combo, 2, 'combo after the slip');
  // consistently late player in a stream keeps order (earlier note within great wins)
  const j2 = new Judge(mkChart([{ type: 'tap', time: 1.0, lane: 4 }, { type: 'tap', time: 1.086, lane: 4 }]), engine, {}); const l2 = collect(j2);
  run(j2, 0.9, 1.06); tap(j2, 1, 1.06, 5); run(j2, 1.06, 1.146); tap(j2, 2, 1.146, 5); run(j2, 1.146, 1.5);
  eq(l2.filter((e) => e[0] === 'judge').map((e) => e[1].grade).join(), 'great,great', '60ms-late stream: great, great in order');
  // stray press 110ms early: ignored (no bad, no combo break), the real hit still counts
  const j3 = new Judge(mkChart([{ type: 'tap', time: 0.5, lane: 0 }, { type: 'tap', time: 1, lane: 4 }]), engine, {});
  run(j3, 0.4, 0.5); tap(j3, 1, 0.5, 1); run(j3, 0.5, 0.89); tap(j3, 2, 0.89, 5);
  eq(j3.stats.judged, 1, 'press 110ms early is ignored'); eq(j3.stats.combo, 1, 'combo kept');
  run(j3, 0.89, 1.0); tap(j3, 3, 1.0, 5); eq(j3.stats.perfect, 2, 'then the on-time hit is perfect');
  // two contacts 10ms apart on the same spot = one hit (the next note in the lane stays)
  const j4 = new Judge(mkChart([{ type: 'tap', time: 1.0, lane: 4 }, { type: 'tap', time: 1.09, lane: 4 }]), engine, {});
  run(j4, 0.9, 1.0); j4.handlePointerDown(ev(1, 1.0), 5); j4.handlePointerDown(ev(2, 1.01), 5.3);
  eq(j4.stats.judged, 1, 'double contact does not consume the next note');
  j4.handlePointerUp(ev(1, 1.03), 5); j4.handlePointerUp(ev(2, 1.03), 5.3); run(j4, 1.03, 1.09); tap(j4, 3, 1.09, 5);
  eq(j4.stats.perfect, 2, 'next note still hittable');
}

section('timestamps, offsets, flick physics, HUD resync');
{
  const now = () => performance.now();
  const eng = { songTime: 2.0, isPlaying: true };
  const j = new Judge(mkChart([{ type: 'tap', time: 5, lane: 4 }]), eng, {});
  ok(Math.abs(j._now({ timeStamp: now() - 30 }) - 1.97) < 0.004, 'event timestamp lag (30ms) compensated');
  ok(Math.abs(j._now({ timeStamp: now() - 400 }) - 1.9) < 0.004, 'huge lag clamped to 100ms (not discarded)');
  // the smoothed (visual) clock lags the true audio clock by 30 ms: judgement must follow the raw clock
  {
    let smoothReads = 0;
    const eng2 = { get songTime() { smoothReads++; return 0.97; }, rawSongTime: 1.0, isPlaying: true };
    const jr = new Judge(mkChart([{ type: 'tap', time: 1.0, lane: 4 }]), eng2, {}); const lr = collect(jr);
    jr.update(0.95);
    jr.handlePointerDown({ pointerId: 9, timeStamp: now(), clientX: 500, clientY: 500, screenH: SH }, 5);
    const jj = lr.find((x) => x[0] === 'judge');
    ok(jj && Math.abs(jj[1].offsetMs) <= 2, `30 ms smoothing error does not leak into offsetMs (got ${jj && jj[1].offsetMs})`);
    eq(smoothReads, 0, 'input handler never reads (and so never advances) the smoothed clock');
  }
  const jo = new Judge(mkChart([{ type: 'tap', time: 5, lane: 4 }]), eng, { inputOffset: 20 });
  ok(Math.abs(jo._now({}) - 1.98) < 1e-9, 'inputOffset (judgement offset, ms) applied');
  // slow drift (40px over 180ms) is not a flick; a fast 40px stroke is
  const fl = mkChart([{ type: 'flick', time: 1, lane: 4, dir: 'up' }]);
  const j2 = new Judge(fl, engine, {});
  j2.update(0.9); j2.handlePointerDown(ev(1, 0.95, 500, 600), 5);
  for (let k = 1; k <= 18; k++) j2.handlePointerMove(ev(1, 0.95 + k * 0.01, 500, 600 - k * 2.3), 5);
  eq(j2.stats.judged, 0, 'slow drift is not a flick');
  const j3 = new Judge(mkChart([{ type: 'flick', time: 1, lane: 4, dir: 'up' }]), engine, {});
  j3.update(0.9); j3.handlePointerDown(ev(1, 1.0, 500, 600), 5); run(j3, 0.9, 1.1);
  j3.handlePointerMove(ev(1, 1.1, 500, 600), 5); j3.handlePointerMove(ev(1, 1.11, 500, 580), 5); j3.handlePointerMove(ev(1, 1.12, 500, 560), 5);
  eq(j3.stats.perfect, 1, 'rest then fast stroke = flick');
  // phone: 390px tall -> 6mm floor (~22.7px), 16px jitter is not a flick
  const j4 = new Judge(mkChart([{ type: 'flick', time: 1, lane: 4, dir: 'up' }]), engine, {});
  j4.update(0.9); j4.handlePointerDown({ ...ev(1, 1.0, 500, 300), screenH: 390 }, 5); j4.handlePointerMove({ ...ev(1, 1.01, 500, 284), screenH: 390 }, 5);
  eq(j4.stats.judged, 0, '16px jitter on a phone is not a flick');
  // swipe samples stay on one timebase: a sample without timeStamp in a real (timestamped) stroke
  // uses performance time, never song time (which would give a negative dt -> fake fast flick)
  {
    const T0 = now() - 300;
    const jm = new Judge(mkChart([{ type: 'flick', time: 1, lane: 4, dir: 'up' }]), engine, {});
    jm.update(0.9); jm.handlePointerDown({ pointerId: 1, songTime: 0.95, timeStamp: T0, clientX: 500, clientY: 600, screenH: SH }, 5);
    for (let k = 1; k <= 18; k++) jm.handlePointerMove({ pointerId: 1, songTime: 0.95 + k * 0.01, timeStamp: T0 + k * 10, clientX: 500, clientY: 600 - k * 2.3, screenH: SH }, 5);
    jm.handlePointerMove({ pointerId: 1, songTime: 1.14, clientX: 500, clientY: 600 - 19 * 2.3, screenH: SH }, 5);
    eq(jm.stats.judged, 0, 'mixed timestamped / untimestamped samples: slow drift stays no flick');
    const T1 = now() - 40;
    const jf = new Judge(mkChart([{ type: 'flick', time: 1, lane: 4, dir: 'up' }]), engine, {});
    run(jf, 0.9, 1.0); jf.handlePointerDown({ pointerId: 1, songTime: 1.0, timeStamp: T1, clientX: 500, clientY: 600, screenH: SH }, 5);
    jf.handlePointerMove({ pointerId: 1, songTime: 1.01, timeStamp: T1 + 10, clientX: 500, clientY: 580, screenH: SH }, 5);
    jf.handlePointerUp({ pointerId: 1, songTime: 1.04, clientX: 500, clientY: 550, screenH: SH }, 5);
    eq(jf.stats.perfect, 1, 'mixed samples: fast stroke ending in an untimestamped release is still a flick');
  }
  // seek / reset re-emit life + combo for the HUD; first mid-song update in manual mode seeks
  const j5 = new Judge(bigChart(), engine, {}); const lifes = []; j5.on('life', (e) => lifes.push(e.life));
  j5.seek(20); eq(lifes[lifes.length - 1], 1000, 'seek emits full life');
  const j6 = new Judge(bigChart(), engine, {}); j6.update(30); eq(j6.stats.miss, 0, 'first update mid-song (manual) skips instead of mass-missing');
}


section('relay holds (hand over hand)');
{
  // left hold 1.0-2.0, right hold starts at 1.6 while the left still sounds, ends 3.0
  const relay = () => mkChart([
    { type: 'hold', time: 1, lane: 1, width: 2, hold: [{ time: 1, lane: 1, width: 2 }, { time: 1.5, lane: 1, width: 2 }, { time: 2, lane: 2, width: 2 }] },
    { type: 'hold', time: 1.6, lane: 8, width: 2, hold: [{ time: 1.6, lane: 8, width: 2 }, { time: 2.3, lane: 8, width: 2 }, { time: 3, lane: 7, width: 2 }] },
  ]);
  const ref = relay().notes, tmp = {};
  const j = new Judge(relay(), engine, {}); const log = collect(j);
  j.update(0.99); j.handlePointerDown(ev(1, 1.0), 2);
  let down2 = false, up1 = false;
  for (let t = 1.0; t <= 3.0; t += 1 / 60) {
    if (t <= 2.0) { holdLaneAt(ref[0], t, tmp); j.handlePointerMove(ev(1, t), tmp.lane + 1); }
    else if (!up1) { j.handlePointerUp(ev(1, t), 3); up1 = true; }
    if (!down2 && t >= 1.6) { j.handlePointerDown(ev(2, 1.6, 900), 9); down2 = true; }
    if (down2) { holdLaneAt(ref[1], t, tmp); j.handlePointerMove(ev(2, t, 900), tmp.lane + 1); }
    j.update(t);
  }
  j.update(3.02); j.handlePointerUp(ev(2, 3.02, 900), 8); run(j, 3.02, 3.4);
  eq(j.stats.miss, 0, 'relay: both holds kept with two fingers'); eq(j.stats.perfect, 6, 'relay: heads, ticks and tails perfect');
  ok(!log.some((e) => e[0] === 'holdBreak'), 'relay: no holdBreak');
  const ja = new Judge(relay(), engine, {}); ja.autoplay = true; run(ja, 0.5, 3.4);
  eq(ja.stats.perfect, 6, 'relay: autoplay perfect'); eq(ja.stats.miss, 0, 'relay: autoplay no miss');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
