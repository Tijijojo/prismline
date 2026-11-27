// PRISMLINE — in-play HUD (DOM overlay). Owner: ui. Art direction v2: minimal thin-line HUD.
// Budget: no per-hit allocations. Every hit animation (judgement, FAST/LATE, combo pulse, rule flash,
// tier lines, damage pulse) is a pre-built Animation that is rewound and replayed; the score counter
// runs one rAF loop only while it rolls and paints 7 fixed cells (only changed cells are touched).
// Layout (layout(), from the projected playfield; resize/show only). HARD RULE: the combo box never
// intersects the projected lane trapezoid between farY+5% and the judge line (checked in layout()).
//   combo      'side'  landscape with a wide gutter: large, in the gutter beside the far half of the field
//              'top'   otherwise: centred above the far end (the vanishing point), under the HUD band
//              'dim'   last resort (no room anywhere): above the far end at .55 opacity
//   judgement  in the apron BELOW the judge line when it is tall enough (never on the note path);
//              otherwise directly under the combo (one focal group: count + grade).
import { RANKS, rankFor, DIFF_META } from './theme.js';

const GRADE_TEXT = { perfect: 'PERFECT', great: 'GREAT', good: 'GOOD', bad: 'BAD', miss: 'MISS' };
const GRADE_COL = { perfect: '#ffffff', great: '#ff7bd5', good: '#5dffc4', bad: '#6aa8ff', miss: '#8a87a6' };
const ICON_PAUSE = '<svg viewBox="0 0 12 12"><path d="M3.6 1.2v9.6M8.4 1.2v9.6"/></svg>';
const LOW_LIFE = .25;
const TIERS = [100, 250, 500];      // combo tiers: cyan / mint / gold rule
const RANK_TOKEN = { D: 'd', C: 'cb', B: 'cb', A: 'a', S: 's', 'S+': 'sp' };
// rank ladder geometry: 0..700k fills the first quarter, 700k..1M the rest (C 25%, B 50%, A 75%, S 87.5%)
const ladderF = v => (v < 700000 ? v / 700000 * .25 : .25 + Math.min(1, (v - 700000) / 300000) * .75);
const TICK_IDS = ['C', 'B', 'A', 'S'];
const LADDER_TICKS = TICK_IDS.map(id => `<b class="hr-t" data-id="${id}" style="left:${(ladderF(RANKS.find(r => r.id === id).min) * 100).toFixed(2)}%">${id}</b>`).join('');

export function createHUD(api = {}) {
  const el = document.createElement('div');
  el.className = 'hud';
  el.innerHTML = `
    <div class="hud-band"></div>
    <div class="hud-vig"></div>
    <div class="hud-dim"></div>
    <div class="hud-flash"></div>
    <div class="hud-score">
      <div class="h-label">SCORE</div>
      <div class="hs-line"><div class="hs-num num">${'<span class="d">0</span>'.repeat(4)}${'<span class="d lo">0</span>'.repeat(3)}</div><span class="hs-badge" data-t="d">D</span></div>
      <div class="hs-rk"><div class="hr-track"><i></i></div><div class="hr-head"><u></u></div>${LADDER_TICKS}</div>
    </div>
    <div class="hud-song">
      <div class="hd-box"><div class="hd-row"><span class="hd-diff"></span><span class="hd-title"></span></div>
      <div class="hud-prog"><i></i><span class="hp-ticks"></span><div class="hp-head"><u></u></div></div></div>
    </div>
    <div class="hud-life">
      <div class="hl-row"><span class="h-label">LIFE</span><span class="hl-val num">100</span></div>
      <div class="hl-bar"><s></s><i></i><div class="hl-cap"><u></u></div></div>
    </div>
    <button class="hud-pause" aria-label="Pause">${ICON_PAUSE}</button>
    <div class="hud-cmb" data-state="ap" data-tier="0">
      <div class="hc-box"><div class="hc-num num">0</div><i class="hc-ml l"></i><i class="hc-ml r"></i></div>
      <div class="hc-rule"><i></i><b class="hc-sw"></b></div>
      <div class="hc-label">COMBO</div>
    </div>
    <div class="hud-judge" data-pos="below"><div class="hj-text" data-g="perfect"><span class="hj-g">PERFECT</span></div><span class="hj-fl"></span></div>
    <div class="hud-banner">
      <div class="hb-col"></div><div class="hb-flare"></div>
      <div class="hb-wrap"><i class="hb-line t"></i><div class="hb-text"></div><div class="hb-sweep" aria-hidden="true"></div><i class="hb-line b"></i></div>
      <div class="hb-sub"></div></div>`;

  const $ = s => el.querySelector(s);
  const progI = $('.hud-prog i'), progH = $('.hp-head'), progTicks = $('.hp-ticks');
  const digits = [...el.querySelectorAll('.hs-num .d')];
  const rkCur = $('.hs-badge'), rkFill = $('.hr-track i'), rkHead = $('.hr-head'), rkBox = $('.hs-rk');
  const rkTicks = [...el.querySelectorAll('.hr-t')];
  const lifeI = $('.hl-bar i'), lifeS = $('.hl-bar s'), lifeCap = $('.hl-cap'), lifeVal = $('.hl-val'), lifeBox = $('.hud-life');
  const combo = $('.hud-cmb'), comboNum = $('.hc-num'), comboLabel = $('.hc-label'), mileL = $('.hc-ml.l'), mileR = $('.hc-ml.r');
  const ruleFlash = $('.hc-rule i'), ruleSweep = $('.hc-sw'), scoreEl = $('.hud-score'), judgeEl = $('.hud-judge');
  const jText = $('.hj-text'), jG = $('.hj-g'), jFL = $('.hj-fl'), numEl = $('.hs-num');
  const banner = $('.hud-banner'), bText = $('.hb-text'), bSweep = $('.hb-sweep'), bSub = $('.hb-sub');
  const songTitle = $('.hd-title'), songDiff = $('.hd-diff'), songEl = $('.hud-song');
  const vig = $('.hud-vig');
  const pauseBtn = $('.hud-pause');
  pauseBtn.addEventListener('click', e => { e.stopPropagation(); api.onPause && api.onPause(); });
  pauseBtn.addEventListener('pointerdown', e => e.stopPropagation());

  const EO = 'cubic-bezier(.16,1,.3,1)', EI = 'cubic-bezier(.5,0,.75,0)', EB = 'cubic-bezier(.34,1.56,.64,1)';
  const canPool = typeof Animation === 'function' && typeof KeyframeEffect === 'function' && typeof document !== 'undefined';
  // pooled animation: built once, rewound + replayed on every trigger (no per-hit allocation)
  function mk(node, frames, opts) {
    if (!canPool) return { node, frames, opts, a: null, play() { if (this.a) this.a.cancel(); this.a = node.animate(frames, opts); }, cancel() { if (this.a) this.a.cancel(); }, seek() {} };
    const a = new Animation(new KeyframeEffect(node, frames, opts), document.timeline);
    return { a, play() { a.currentTime = 0; a.play(); }, cancel() { a.cancel(); }, seek(t) { a.currentTime = t; a.play(); } };
  }

  // ---------- score counter: 7 fixed-width cells, LEFT aligned under the SCORE label; leading zeros are
  // simply not drawn (display:none), so the first glyph always shares the label's left edge. A hairline
  // rank badge (current rank, token colour) sits on the digits' baseline to their right.
  // Rank ladder under the digits: one 2px track exactly as wide as the visible digits, ticks + light
  // letters at C / B / A / S, a cyan fill and a white diamond head at the current score.
  // Typography: thousands grouping without commas -- the last 3 cells (.lo) are .78 size / .7 opacity.
  // While the counter rolls, a cell that changes replays its own pooled 120ms tick (rise 12% + .6 -> 1),
  // rate-limited per cell so fast-cycling low digits tick instead of strobing.
  let target = 0, shown = 0, raf = 0, last = 0, rankId = '', rolling = false, nVis = -1;
  const dVal = new Int8Array(7).fill(-1), dHide = new Uint8Array(7).fill(2), dT = new Float64Array(7);
  const aCell = digits.map(c => mk(c, [{ transform: 'translateY(-12%)', opacity: .6, easing: EO }, { transform: 'none', opacity: 1 }], { duration: 120 }));
  // ladder spans exactly the visible digits (measured only when the visible count changes / on layout)
  function fitRank() { rkBox.style.width = Math.max(numEl.offsetWidth, (numEl.offsetHeight || 40) * 3.6).toFixed(1) + 'px'; }
  const aRank = mk(rkCur, [{ transform: 'scale(1.5)', opacity: .2, easing: EB }, { transform: 'none', opacity: 1 }], { duration: 460 });
  function paintScore(v) {
    const n = Math.round(v), now = rolling ? performance.now() : 0;
    let lead = true, vis = 0;
    for (let i = 0, p = 1000000; i < 7; i++, p /= 10) {
      const d = Math.floor(n / p) % 10;
      if (d !== 0 || i === 6) lead = false;
      const h = lead ? 1 : 0, c = digits[i];
      if (!h) vis++;
      if (dVal[i] !== d) {
        dVal[i] = d; c.textContent = d;
        if (rolling && !h && now - dT[i] > 110) { dT[i] = now; aCell[i].play(); }
      }
      if (dHide[i] !== h) { dHide[i] = h; c.classList.toggle('z', !!h); }
    }
    if (vis !== nVis) { nVis = vis; fitRank(); }
    const r = rankFor(v);
    if (r.id !== rankId) {
      const first = rankId === '';
      rankId = r.id;
      rkCur.textContent = r.id; rkCur.dataset.t = RANK_TOKEN[r.id] || 'cb';
      for (const t of rkTicks) t.classList.toggle('r', v >= RANKS.find(x => x.id === t.dataset.id).min);
      rkBox.classList.toggle('max', r.id === 'S+');
      if (!first) aRank.play();
    }
    const f = ladderF(v);
    rkFill.style.transform = `scaleX(${f.toFixed(4)})`;
    rkHead.style.transform = `translateX(${(f * 100).toFixed(2)}%)`;
  }
  function setRolling(on) { if (on !== rolling) { rolling = on; scoreEl.classList.toggle('roll', on); } }
  function tick(now) {
    const dt = Math.min(.05, (now - last) / 1000 || .016); last = now;
    shown += (target - shown) * Math.min(1, dt * 11);
    if (Math.abs(target - shown) < 1) shown = target;
    paintScore(shown);
    if (shown !== target) raf = requestAnimationFrame(tick);
    else { raf = 0; setRolling(false); }
  }
  function setScore(v) {
    target = Math.max(0, +v || 0);
    if (target > shown) setRolling(true);
    if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); }
  }

  // ---------- combo: per-hit pulse (1.07 -> 1, 140ms, overshoot curve), 100s punch, tier rule
  let comboVal = 0, fcAlive = true, apAlive = true, tier = 0;
  const EPULSE = 'cubic-bezier(.2,1.6,.4,1)';
  const aBump = mk(comboNum, [{ transform: 'scale(1.07)', easing: EPULSE }, { transform: 'none' }], { duration: 140 });
  const aMile = mk(comboNum, [{ transform: 'scale(1.24)', easing: EB }, { transform: 'none' }], { duration: 420 });
  const aFlash = mk(comboNum, [{ filter: 'brightness(1.6)' }, { filter: 'brightness(1.6)', offset: .5 }, { filter: 'none' }], { duration: 60 });
  const aSweep = mk(ruleSweep, [{ transform: 'translateX(-100%)', opacity: 1, easing: EO }, { transform: 'translateX(100%)', opacity: 1, offset: .8 }, { transform: 'translateX(100%)', opacity: 0 }], { duration: 520 });
  const M_LINE = [{ transform: 'scaleX(0)', opacity: 1, easing: EO }, { transform: 'scaleX(1.4)', opacity: 1, offset: .57, easing: EI }, { transform: 'scaleX(1.4)', opacity: 0 }];
  const aMl = mk(mileL, M_LINE, { duration: 700 }), aMr = mk(mileR, M_LINE, { duration: 700 });
  const aLabel = mk(comboLabel, [{ opacity: .4, letterSpacing: '.5em', easing: EO }, { opacity: 1, letterSpacing: '.26em' }], { duration: 640 });
  function comboState() { combo.dataset.state = apAlive ? 'ap' : fcAlive ? 'fc' : 'none'; }
  function setTier(n) {
    let t = 0; for (let i = 0; i < TIERS.length; i++) if (n >= TIERS[i]) t = i + 1;
    if (t === tier) return false;
    tier = t; combo.dataset.tier = t; return true;
  }
  function setCombo(n) {
    n = n | 0;
    if (n === comboVal) return;
    const up = n > comboVal; comboVal = n;
    const tierUp = setTier(n) && up;
    if (n < 2) { combo.classList.remove('on'); if (n === 0 && up === false) comboNum.textContent = '0'; return; }
    comboNum.textContent = n;
    combo.classList.add('on');
    if (!up) return;
    const big = n % 100 === 0;
    if (big || tierUp) { aBump.cancel(); aMile.play(); aLabel.play(); aMl.play(); aMr.play(); } else { aMile.cancel(); aBump.play(); }
    if (n % 50 === 0) { aFlash.play(); aSweep.play(); }
  }

  // ---------- judgement: fresh hit = 90ms 1 -> 1.1 -> 1 punch (flat type, no underline accents).
  // FAST/LATE sits centred UNDER the grade (the grade never shifts sideways) and drifts 6px in its own
  // direction: FAST rises, LATE sinks. Dense streams hold the label instead of re-punching.
  const POP = 90, J_DUR = 560;
  const jFrames = (o0, o1) => [
    { transform: 'translate(-50%,-50%) scale(1)', opacity: o0, easing: EB },
    { transform: 'translate(-50%,-50%) scale(1.1)', opacity: o1, offset: .08, easing: EO },
    { transform: 'translate(-50%,-50%) scale(1)', opacity: o1, offset: POP / J_DUR },
    { transform: 'translate(-50%,-50%)', opacity: o1, offset: .64, easing: EI },
    { transform: 'translate(-50%,calc(-50% - 4px))', opacity: 0 }];
  const J_MISS = [
    { transform: 'translate(-50%,-50%)', opacity: 0, easing: EO },
    { transform: 'translate(-50%,-50%)', opacity: .85, offset: .12, easing: EO },
    { transform: 'translate(-50%,calc(-50% + 6px))', opacity: .85, offset: .6, easing: EI },
    { transform: 'translate(-50%,calc(-50% + 8px))', opacity: 0 }];
  const JA = {
    perfect: mk(jText, jFrames(.5, 1), { duration: J_DUR, fill: 'forwards' }),
    great: mk(jText, jFrames(.4, 1), { duration: J_DUR, fill: 'forwards' }),
    good: mk(jText, jFrames(.3, .92), { duration: J_DUR, fill: 'forwards' }),
    bad: mk(jText, jFrames(.3, .92), { duration: J_DUR, fill: 'forwards' }),
    miss: mk(jText, J_MISS, { duration: 640, fill: 'forwards' }),
  };
  const aRF = mk(ruleFlash, [{ opacity: 1, transform: 'scaleX(1.25)', easing: EO }, { opacity: 0, transform: 'scaleX(1)' }], { duration: 160, fill: 'forwards' });
  const flFrames = dy => [
    { opacity: 0, transform: `translate(-50%,${dy}px)`, easing: EO },
    { opacity: 1, transform: 'translate(-50%,0)', offset: 180 / J_DUR },
    { opacity: 1, transform: 'translate(-50%,0)', offset: .66, easing: EI },
    { opacity: 0, transform: 'translate(-50%,0)' }];
  const aFast = mk(jFL, flFrames(6), { duration: J_DUR, fill: 'forwards' });   // rises into place
  const aLate = mk(jFL, flFrames(-6), { duration: J_DUR, fill: 'forwards' });  // sinks into place
  let curJ = null, lastGrade = '', lastPop = -1e9;
  function judge(grade, fastLate) {
    grade = GRADE_TEXT[grade] ? grade : 'miss';
    if (grade !== 'perfect') apAlive = false;
    if (grade === 'bad' || grade === 'miss') fcAlive = false;
    comboState();
    const now = performance.now(), a = JA[grade];
    if (grade === lastGrade && now - lastPop < 120 && curJ === a) {
      a.seek(POP); // streams: hold the label, no strobing re-punch
    } else {
      if (grade !== lastGrade) { jText.dataset.g = grade; jG.textContent = GRADE_TEXT[grade]; }
      if (curJ && curJ !== a) curJ.cancel();
      curJ = a; lastGrade = grade; lastPop = now;
      a.play();
    }
    if (grade !== 'miss' && comboVal >= 2) { ruleFlash.style.background = GRADE_COL[grade]; aRF.play(); }
    let fl = '';
    if (typeof fastLate === 'number') fl = Math.abs(fastLate) < 1 ? '' : fastLate < 0 ? 'fast' : 'late';
    else if (fastLate) fl = String(fastLate).toLowerCase();
    if (fl && grade !== 'perfect' && grade !== 'miss') {
      if (jFL.dataset.fl !== fl) { jFL.textContent = fl === 'fast' ? 'FAST' : 'LATE'; jFL.dataset.fl = fl; }
      if (fl === 'fast') { aLate.cancel(); aFast.play(); } else { aFast.cancel(); aLate.play(); }
    } else { aFast.cancel(); aLate.cancel(); }
  }

  // ---------- life / progress. Low life: the bar itself carries the persistent signal; the thin side
  // glow only pulses once per damage (no beat-long strobing).
  let lifeShown = -1, low = false;
  const aShake = mk(lifeBox, [{ transform: 'translateX(-4px)' }, { transform: 'translateX(3px)' }, { transform: 'translateX(-1.5px)' }, { transform: 'none' }], { duration: 260, easing: EB });
  const aHurt = mk(vig, [{ opacity: 1, easing: EO }, { opacity: .45 }], { duration: 400 });
  function setLife(v) {
    v = +v || 0; if (v > 1) v /= 1000; v = Math.max(0, Math.min(1, v));
    if (v === lifeShown) return;
    const drop = lifeShown >= 0 && v < lifeShown; lifeShown = v;
    lifeI.style.transform = `scaleX(${v})`;
    lifeS.style.transform = `scaleX(${v})`;
    lifeCap.style.transform = `translateX(${(v * 100).toFixed(2)}%)`;
    lifeVal.textContent = Math.round(v * 100);
    const lo = v < LOW_LIFE;
    if (lo !== low) { low = lo; el.classList.toggle('low', lo); }
    if (drop) { aShake.play(); if (lo) aHurt.play(); }
  }
  let progShown = -1;
  function setProgress(p) {
    p = Math.max(0, Math.min(1, +p || 0)); if (Math.abs(p - progShown) < .0005) return; progShown = p;
    progI.style.transform = `scaleX(${p})`;
    progH.style.transform = `translateX(${(p * 100).toFixed(2)}%)`;
  }

  // ---------- banners (after the last judgement). The WebGL field desaturates (body.hud-bn) under a deep
  // centre dim; a vertical light column (the v2 hit-effect motif) opens behind the word, a 2px light line
  // shoots to both edges, the word (ONE continuous gradient for AP, white for FC) lands with a scale
  // .92 -> 1 ease-back(1.4); diamond-capped hairline rules frame it. Exit ~2.6s: scale 1.04 + fade.
  let bannerTimer = 0;
  const bnOff = () => { banner.classList.remove('play'); el.classList.remove('bn'); document.body.classList.remove('hud-bn'); };
  function playBanner(kind, text, sub) {
    banner.dataset.kind = kind;
    bText.textContent = text; bSweep.textContent = text;
    bSub.textContent = comboVal > 0 ? `${sub}  ·  ${comboVal} COMBO` : sub;
    bnOff(); void banner.offsetWidth;
    banner.classList.add('play'); el.classList.add('bn'); document.body.classList.add('hud-bn');
    clearTimeout(bannerTimer); bannerTimer = setTimeout(bnOff, 3200);
  }
  const fullCombo = () => playBanner('fc', 'FULL COMBO', 'EVERY NOTE CONNECTED');
  const allPerfect = () => playBanner('ap', 'ALL PERFECT', 'FLAWLESS PRISM');

  function setInfo(info = {}) {
    const d = DIFF_META[info.difficulty] || null;
    songTitle.textContent = info.title || '';
    songDiff.textContent = d ? `${d.label} ${info.level ?? ''}`.trim() : '';
    songDiff.style.setProperty('--dc', d ? d.color : '#fff');
    songDiff.hidden = !d;
    // section ticks on the progress line: the start of every high-energy section (drops / choruses)
    const secs = Array.isArray(info.sections) ? info.sections : [];
    const len = +info.length || (secs.length ? +secs[secs.length - 1].end || 0 : 0);
    let ticks = '';
    if (len > 0) for (const sc of secs) {
      if (!(sc && (sc.energy >= .9 || /drop|chorus|hook/i.test(sc.name || '')))) continue;
      const f = (+sc.start || 0) / len; if (f > .01 && f < .99) ticks += `<b style="left:${(f * 100).toFixed(2)}%"></b>`;
    }
    progTicks.innerHTML = ticks;
    const bpm = +info.bpm || 120;
    el.style.setProperty('--beat', (60 / Math.max(40, Math.min(240, bpm))).toFixed(3) + 's');
  }

  // projected playfield (viewport fractions): judgeY/farY = y of judge line / far end, judgeR/farR =
  // x of the right rail there. Runs on resize/show only (DOM reads are fine here, never per frame).
  const lay = { judgeY: .82, farY: .33, judgeR: .85, farR: .6 };
  function layout(o) {
    if (o) for (const k in lay) if (o[k] > 0) lay[k] = o[k];
    const s = el.style, W = innerWidth || 1, H = innerHeight || 1, u = Math.min(H * .01, W * .005625);
    const portrait = W <= H;
    s.setProperty('--jy', (lay.judgeY * 100).toFixed(2) + '%');
    s.setProperty('--fy', (lay.farY * 100).toFixed(2) + '%');
    // portrait: song line goes under the measured score block, not a fixed offset
    if (portrait) s.setProperty('--songT', (scoreEl.offsetTop + scoreEl.offsetHeight + Math.max(8, u * 1.2)).toFixed(1) + 'px');
    else s.removeProperty('--songT');
    fitRank();
    // combo placement. Projected rails are straight lines, so the left rail x is linear in screen y.
    const fyPx = lay.farY * H, jyPx = lay.judgeY * H, span = Math.max(1, jyPx - fyPx);
    const railL = y => W * (1 - (lay.farR + (lay.judgeR - lay.farR) * Math.max(0, Math.min(1, (y - fyPx) / span))));
    // hard check: does a box intersect the lane trapezoid between farY+5% and the judge line? (convex,
    // widest at the bottom, so testing the lowest overlapping row is exact)
    const hits = (x0, x1, y0, y1) => {
      const ya = Math.max(y0, fyPx + span * .05), yb = Math.min(y1, jyPx);
      if (ya > yb) return false;
      const L = railL(yb); return x1 > L && x0 < W - L;
    };
    const scoreBottom = scoreEl.offsetTop + scoreEl.offsetHeight;
    const bandBottom = Math.max(songEl.offsetTop + songEl.offsetHeight, portrait ? scoreBottom : 0);
    const clear = Math.max(10, u * 1.6), padL = scoreEl.offsetLeft || 14;
    let ch = 80, cw = 160;
    const measure = pos => {
      combo.dataset.pos = pos;
      const fs = parseFloat(getComputedStyle(comboNum).fontSize) || 60;
      ch = combo.offsetHeight || fs * 1.7; cw = Math.max(combo.offsetWidth, fs * .62 * 4); // room for 4 digits
    };
    let pos = 'top', cx = W / 2, cy = 0;
    // 1) landscape: large combo in the left gutter beside the far half of the field, under the score block,
    //    when the gutter at the box's lowest row fits it with >= 24px clearance on both sides.
    // Side-gutter placement disabled: a huge combo beside the field competed with the notes.
    if (false && !portrait) {
      measure('side');
      const sy = Math.max(fyPx + span * .36, scoreBottom + clear * 2 + ch / 2), yb = sy + ch / 2;
      const gut = railL(yb) - padL;
      if (yb < jyPx - clear && gut >= Math.max(ch * 1.5, cw + 48)) {
        pos = 'side'; cy = sy; cx = padL + gut / 2;
        if (hits(cx - cw / 2, cx + cw / 2, cy - ch / 2, yb)) pos = 'top';
      }
    }
    // 2) otherwise centred above the far end (vanishing point), kept under the HUD band;
    // 3) if even that would reach into the lanes, it stays there but recedes to .55 ('dim').
    if (pos !== 'side') {
      measure('top'); cx = W / 2;
      cy = Math.max(fyPx - ch / 2 - Math.max(12, u * 2.4), bandBottom + clear + ch / 2);
      if (hits(cx - cw / 2, cx + cw / 2, cy - ch / 2, cy + ch / 2)) {
        measure('dim'); pos = 'dim';
        cy = Math.max(fyPx - ch * .6, bandBottom + clear + ch / 2);
      }
    }
    const side = pos === 'side';
    combo.dataset.pos = pos;
    s.setProperty('--cx', cx.toFixed(1) + 'px');
    s.setProperty('--cy', cy.toFixed(1) + 'px');
    // judgement: in the apron below the judge line (never on the note path). Full size when the apron
    // fits grade + FAST/LATE (~2.6 grade heights); a tight variant for short phone aprons (>= 44px);
    // otherwise under the (centred) combo as one focal group.
    const gf = Math.max(22, u * 3.6), apron = H - jyPx;
    if (apron >= Math.max(64, gf * 2.6)) { judgeEl.dataset.pos = 'below'; s.removeProperty('--jt'); }
    else if (apron >= 44 || side) {
      judgeEl.dataset.pos = 'tight';
      s.setProperty('--jt', (jyPx + Math.max(18, apron * .45)).toFixed(1) + 'px');
    } else {
      judgeEl.dataset.pos = 'combo';
      const gs = Math.max(18, u * 3);
      s.setProperty('--jt', (cy + ch / 2 + Math.max(8, u * 1.2) + gs * .6).toFixed(1) + 'px');
    }
  }

  function reset() {
    target = shown = 0; rankId = ''; nVis = -1; paintScore(0); setRolling(false);
    comboVal = 0; fcAlive = apAlive = true; comboState(); tier = -1; setTier(0);
    combo.classList.remove('on'); comboNum.textContent = '0';
    lifeShown = -1; setLife(1); progShown = -1; setProgress(0);
    for (const k in JA) JA[k].cancel(); aFast.cancel(); aLate.cancel(); aHurt.cancel();
    curJ = null; lastGrade = ''; jText.style.opacity = 0;
    clearTimeout(bannerTimer); bnOff();
  }
  reset();
  return {
    el, setScore, setCombo, judge, setLife, setProgress, fullCombo, allPerfect, setInfo, reset, layout,
    show() { el.classList.add('on'); layout(); }, hide() { el.classList.remove('on'); bnOff(); },
  };
}
