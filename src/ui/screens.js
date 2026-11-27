// PRISMLINE — menu screens + UI facade. Owner: ui.
// createUI(root, api) -> { showTitle, showLoading, showSelect, showPlay, showResult, showSettings, showPause, hideAll, hud, ... }
import { DIFFS, DIFF_META, rankFor, fmtTime, levelFor, renderJacket, jacketAccent, DEFAULT_SETTINGS, speedToUnits, speedToApproach, typeVars } from './theme.js';
import { createHUD } from './hud.js';
import { createTitleStage } from './title-stage.js';
import { getChart } from '../chart/charts.js';

const VERSION = 'VER 1.0.0';
const SVG = {
  back: '<svg viewBox="0 0 24 24"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.6M12 18.6v2.6M21.2 12h-2.6M5.4 12H2.8M18.5 5.5l-1.8 1.8M7.3 16.7l-1.8 1.8M18.5 18.5l-1.8-1.8M7.3 7.3 5.5 5.5"/><circle cx="12" cy="12" r="6.6"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.2v13.6L19 12z" fill="currentColor" stroke="none"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"/><path d="M4.5 4.5v4h4"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M5 12h13M13 6.5 18.5 12 13 17.5"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M9 18V5.5l10-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  // 14px section glyphs (1.5px line)
  lanes: '<svg viewBox="0 0 16 16"><path d="M3 2.5 1.5 13.5M8 2.5v11M13 2.5l1.5 11M1 11h14"/></svg>',
  clock: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8.5" r="5.5"/><path d="M8 5.5v3l2 1.5M6 1.5h4"/></svg>',
  prism: '<svg viewBox="0 0 16 16"><path d="M8 1.5 14.5 8 8 14.5 1.5 8Z"/><path d="M8 1.5v13"/></svg>',
  wave: '<svg viewBox="0 0 16 16"><path d="M2 6v4h2.5L8 13V3L4.5 6Z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5M13 3.5a6.5 6.5 0 0 1 0 9"/></svg>',
};
// Flat PRISMLINE mark: a dark diamond with a 1px white rim, four flat prism facets converging on one
// vanishing point, and the judgment hairline with the hit point. Crisp, no gradients, no glow.
const EMBLEM = `<svg class="emblem" viewBox="0 0 160 160" aria-hidden="true">
  <path class="e-bg" d="M80 4 156 80 80 156 4 80Z" fill="#141033"/>
  <path class="ol" pathLength="1" d="M80 4 156 80 80 156 4 80Z" fill="none" stroke="#fff" stroke-width="1.25"/>
  <path class="ol o2" pathLength="1" d="M80 16 144 80 80 144 16 80Z" fill="none" stroke="#fff" stroke-opacity=".16" stroke-width="1.2"/>
  <g class="e-fac" stroke="#141033" stroke-width="1.6" stroke-linejoin="round">
    <path d="M80 30 42 104H61Z" fill="#3ef2ff"/><path d="M80 30 61 104H80Z" fill="#5dffc4"/>
    <path d="M80 30 80 104H99Z" fill="#ffd36e"/><path d="M80 30 99 104H118Z" fill="#ff4fd8"/></g>
  <path class="ol o3" pathLength="1" d="M24 104H136" stroke="#fff" stroke-width="1.5"/>
  <circle class="e-pt" cx="80" cy="104" r="3.4" fill="#fff"/></svg>`;
const fmtScore = v => Math.round(v).toLocaleString('en-US');
const TIPS = [
  'Hold notes keep scoring while you stay on the ribbon.',
  'Flick notes need a quick swipe in the arrow direction.',
  'Gold notes are critical: they are worth extra score.',
  'Tune your timing in Settings with the tap calibration tool.',
  'Higher note speed spreads dense patterns apart.',
];

const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createUI(root, api = {}) {
  const call = (name, ...a) => { const f = api[name]; if (typeof f === 'function') { try { return f(...a); } catch (e) { console.error(e); } } };
  root.classList.add('pl-ui');
  { const tv = typeVars(); for (const k in tv) root.style.setProperty(k, tv[k]); }
  const layer = h('div', 'pl-layer'); root.appendChild(layer);
  // Shared v2 menu backdrop: a calm deep-indigo stage that dims + blurs the 3D scene behind the
  // menus, with three faint prism light shafts and soft bokeh. Pure CSS, transform/opacity only.
  const mbg = h('div', 'mbg');
  {
    // 10 large, very soft discs in the palette tokens only (cyan / magenta / indigo), 6-10% alpha,
    // kept to the edges of the frame so the centre stays a calm dark stage
    const BOK = [[6, 18], [17, 78], [29, 8], [44, 92], [58, 6], [71, 86], [84, 22], [93, 64], [12, 48], [88, 44]];
    const bok = BOK.map(([x, y], i) => {
      const r = 70 + (i * 37) % 90, o = .06 + ((i * .41) % 1) * .04;
      const c = ['#3ef2ff', '#ff4fd8', '#6a5cff'][i % 3], d = 16 + (i * 1.9) % 10, del = -((i * 2.3) % 14);
      return `<i style="left:${x.toFixed(1)}%;top:${y.toFixed(1)}%;--r:${r.toFixed(0)}px;--o:${o.toFixed(3)};--c:${c};--d:${d.toFixed(1)}s;--del:${del.toFixed(1)}s"></i>`;
    }).join('');
    mbg.innerHTML = `<div class="mb-shafts"><b class="s1"></b><b class="s2"></b><b class="s3"></b></div><div class="mb-bokeh">${bok}</div><div class="mb-vig"></div>`;
  }
  layer.appendChild(mbg);
  const MENU = new Set(['title', 'select', 'result', 'settings']);
  const hud = createHUD({ onPause: () => call('onPause') });
  layer.appendChild(hud.el);
  // judgement log for the result timeline: grade codes in a preallocated buffer (no per-hit allocation)
  const GCODE = { perfect: 0, great: 1, good: 2, bad: 3, miss: 4 };
  const jlog = { g: new Uint8Array(8192), o: new Float32Array(8192), n: 0 };
  if (typeof hud.judge === 'function') {
    const hj = hud.judge;
    hud.judge = function (grade, off) { if (jlog.n < jlog.g.length) { jlog.o[jlog.n] = Number.isFinite(+off) ? +off : 0; jlog.g[jlog.n++] = GCODE[grade] ?? 4; } return hj.apply(this, arguments); };
  }

  const screens = {};
  let current = null, overlay = null, prevScene = null;
  function screen(name, build) {
    if (!screens[name]) { const s = build(); s.el.classList.add('scr', 'scr-' + name); layer.appendChild(s.el); screens[name] = s; }
    return screens[name];
  }
  function syncChrome() {
    mbg.classList.toggle('on', MENU.has(current));
    mbg.dataset.s = current || '';
    layer.classList.toggle('modal', !!overlay);
  }
  // Scene transitions: the incoming screen is revealed by a diagonal prism line sweeping left -> right
  // (clip-path polygon, 340ms expo-out); the loading interstitial leaves the same way, uncovering play.
  const reduceMQ = matchMedia('(prefers-reduced-motion: reduce)');
  const wipeLine = h('i', 'scr-wipe'); wipeLine.setAttribute('aria-hidden', 'true'); layer.appendChild(wipeLine);
  const WIPE = { duration: 340, easing: 'cubic-bezier(.16,1,.3,1)' };
  function sweepLine(out) {
    const ang = Math.atan(.3 * innerWidth / Math.max(1, innerHeight)) * 180 / Math.PI;
    wipeLine.animate([{ transform: `translateX(0) skewX(${-ang}deg)`, opacity: 1 }, { transform: `translateX(${innerWidth * 1.3}px) skewX(${-ang}deg)`, opacity: out ? .6 : 1 }], WIPE);
  }
  function wipeIn(el) {
    if (reduceMQ.matches) return;
    el.animate([{ clipPath: 'polygon(-30% 0, 0% 0, -30% 100%, -30% 100%)' }, { clipPath: 'polygon(-30% 0, 130% 0, 100% 100%, -30% 100%)' }], WIPE);
    sweepLine(false);
  }
  // Loading -> play: the interstitial is wiped off left -> right in 260ms (opaque the whole time, never a
  // translucent ghost) and then removed outright (display:none) long before the count-in's first beat.
  let ldOut = null;
  function wipeOut(el) {
    if (ldOut) { ldOut.cancel(); ldOut = null; }
    el.classList.add('leaving');
    const done = () => { ldOut = null; el.classList.remove('leaving'); if (!el.classList.contains('on')) el.style.display = 'none'; };
    if (reduceMQ.matches) { done(); return; }
    ldOut = el.animate([{ clipPath: 'polygon(-30% 0, 130% 0, 130% 100%, -30% 100%)', opacity: 1, visibility: 'visible' },
      { clipPath: 'polygon(130% 0, 160% 0, 130% 100%, 100% 100%)', opacity: 1, visibility: 'visible' }], { duration: 260, easing: 'cubic-bezier(.7,0,.2,1)', fill: 'forwards' });
    ldOut.onfinish = () => { const a = ldOut; done(); if (a) a.cancel(); };
    sweepLine(true);
  }
  function activate(name, asOverlay = false) {
    if (asOverlay) {
      if (overlay && overlay !== name) deactivate(overlay);
      overlay = name;
    } else {
      if (overlay) { deactivate(overlay); overlay = null; }
      for (const k in screens) if (k !== name && screens[k].el.classList.contains('on')) deactivate(k);
      if (name !== 'play') hud.hide();
      prevScene = current; current = name;
    }
    syncChrome();
    const s = screens[name]; if (!s) return;
    if (!s.el.classList.contains('on')) {
      if (name === 'loading') { if (ldOut) { ldOut.cancel(); ldOut = null; } s.el.classList.remove('leaving'); }
      s.el.style.display = '';
      s.el.classList.remove('off'); void s.el.offsetWidth; s.el.classList.add('on'); s.enter && s.enter();
      if (!asOverlay && prevScene && prevScene !== name) wipeIn(s.el);
    }
  }
  function deactivate(name) {
    const s = screens[name]; if (!s || !s.el.classList.contains('on')) return;
    s.el.classList.remove('on'); s.el.classList.add('off'); s.leave && s.leave();
  }
  const isActive = name => current === name && !overlay || overlay === name;

  // ------------------------------------------------------------------ TITLE
  function buildTitle() {
    const el = h('div', '');
    // Title stage: a real perspective lane floor (CSS 3D plane, 6 lanes) converging under the wordmark.
    // Sparse flat notes + one translucent hold band glide down it at the house tempo (150 BPM) and fire a
    // vertical light column at the judgement line on arrival: the v2 gameplay language as a slow, quiet
    // loop. Each note and its column share one 8s cycle + delay, so they stay in sync with zero JS.
    // The stage itself is a canvas (title-stage.js): real projected lane trapezoid + attract loop.
    el.innerHTML = `
      <canvas class="t-stage" aria-hidden="true"></canvas>
      <div class="t-beams" aria-hidden="true"><b></b><b></b><b></b><b></b></div>
      <svg width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="lgRim" x="-2%" y="-5%" width="104%" height="110%" color-interpolation-filters="sRGB">
        <feMorphology in="SourceAlpha" operator="erode" radius="1.2" result="e"/><feComposite in="SourceAlpha" in2="e" operator="out" result="r"/>
        <feFlood flood-color="#fff" flood-opacity=".4"/><feComposite in2="r" operator="in"/></filter></svg>
      <div class="t-center">
        <div class="t-emb" style="--i:0">${EMBLEM}</div>
        <h1 class="logo"><span class="lg-main">PRISMLINE</span><span class="lg-hi" aria-hidden="true">PRISMLINE</span><span class="lg-edge" aria-hidden="true">PRISMLINE</span><span class="lg-sweep" aria-hidden="true">PRISMLINE</span></h1>
        <div class="lg-ul stg" style="--i:2" aria-hidden="true"><i></i></div>
        <div class="t-kana stg" style="--i:2">プリズムライン</div>
        <div class="t-tag stg" style="--i:3"><span></span>Follow the light, strike the line<span></span></div>
      </div>
      <div class="t-start stg" style="--i:5"><div class="ts-in"><span class="ts-txt">TAP TO START</span></div><div class="ts-sub">Click or press Enter</div></div>
      <div class="t-foot stg" style="--i:6"><span>© 2026 Prismline Project</span><span class="t-ver">${VERSION}</span></div>
      <button class="ibtn t-set stg" style="--i:4" aria-label="Settings">${SVG.gear}</button>`;
    const go = e => { if (e.target.closest('.t-set')) return; call('onStart'); };
    el.addEventListener('click', go);
    el.querySelector('.t-set').addEventListener('click', e => { e.stopPropagation(); call('onSettings'); });
    // gentle parallax on the lockup (eased, stops when settled)
    let tx = 0, ty = 0, cx = 0, cy = 0, raf = 0;
    const onMove = e => { tx = e.clientX / innerWidth - .5; ty = e.clientY / innerHeight - .5; if (!raf) raf = requestAnimationFrame(step); };
    function step() {
      cx += (tx - cx) * .08; cy += (ty - cy) * .08;
      el.style.setProperty('--px', cx.toFixed(4)); el.style.setProperty('--py', cy.toFixed(4));
      raf = Math.abs(tx - cx) + Math.abs(ty - cy) > .0005 ? requestAnimationFrame(step) : 0;
    }
    const onKey = e => { if (isActive('title') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); call('onStart'); } };
    const stage = createTitleStage(el.querySelector('.t-stage'));
    return { el,
      enter() { addEventListener('pointermove', onMove); addEventListener('keydown', onKey); requestAnimationFrame(() => stage.start()); },
      leave() { removeEventListener('pointermove', onMove); removeEventListener('keydown', onKey); stage.stop(); } };
  }

  // ------------------------------------------------------------------ LOADING
  function buildLoading() {
    // Interstitial: the chosen track's jacket + title on a calm stage, a 1px progress hairline with a bright
    // head, and a prism sweep crossing the jacket. Falls back to the emblem when no song is known.
    const el = h('div', '');
    el.innerHTML = `<div class="ld-c">
        <div class="ld-jk stg" style="--i:0"><canvas width="320" height="320"></canvas><span class="ld-sweep" aria-hidden="true"></span><div class="ld-emb">${EMBLEM}</div></div>
        <div class="ld-info">
          <div class="ld-lbl stg" style="--i:1"><i></i>NOW LOADING<span class="ld-jp">ロード中</span></div>
          <div class="ld-song stg" style="--i:2"></div>
          <div class="ld-meta stg" style="--i:3"><span class="ld-artist"></span><span class="ld-diff"></span></div>
          <div class="ld-bar stg" style="--i:4"><i></i><b></b></div>
          <div class="ld-row stg" style="--i:4"><span class="ld-text"></span><span class="ld-pct num">0%</span></div>
        </div>
      </div>
      <div class="ld-tip stg" style="--i:5"><em>TIP</em><span></span></div>`;
    const $ = q => el.querySelector(q);
    const bar = $('.ld-bar i'), head = $('.ld-bar b'), pct = $('.ld-pct'), txt = $('.ld-text'), tip = $('.ld-tip span');
    const jk = $('.ld-jk canvas'), jctx = jk.getContext('2d');
    let tipI = 0, tipT = 0, lastSong = null;
    function setSong(song, diff) {
      el.classList.toggle('has-song', !!song);
      if (!song) { $('.ld-song').textContent = 'PRISMLINE'; $('.ld-artist').textContent = ''; $('.ld-diff').textContent = ''; return; }
      if (song !== lastSong) { lastSong = song; jctx.clearRect(0, 0, 320, 320); jctx.drawImage(renderJacket(song.jacket, 512), 0, 0, 320, 320); }
      $('.ld-song').textContent = song.title || '';
      $('.ld-artist').textContent = song.artist || '';
      const dm = DIFF_META[diff]; const dd = $('.ld-diff');
      if (dm) { let lv = null; try { lv = getChart(song, diff).level; } catch (e) { lv = levelFor(song, diff); } dd.innerHTML = `${dm.label}<b class="num">${esc(lv ?? '')}</b>`; dd.style.setProperty('--dc', dm.color); dd.hidden = false; } else dd.hidden = true;
      el.style.setProperty('--ja', jacketAccent(song.jacket));
    }
    return {
      el, setSong,
      set(p, t) { p = clamp(+p || 0, 0, 1); bar.style.transform = `scaleX(${p})`; head.style.left = (p * 100).toFixed(2) + '%'; pct.textContent = Math.round(p * 100) + '%'; if (t != null) txt.textContent = t; },
      enter() { tip.textContent = TIPS[tipI++ % TIPS.length]; tipT = setInterval(() => { tip.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250 }).onfinish = () => { tip.textContent = TIPS[tipI++ % TIPS.length]; tip.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 400, easing: 'cubic-bezier(.16,1,.3,1)' }); }; }, 4200); },
      leave() { clearInterval(tipT); },
    };
  }

  // ------------------------------------------------------------------ SONG SELECT
  function buildSelect() {
    const el = h('div', '');
    el.innerHTML = `
      <div class="sel-amb"><canvas class="a0" width="48" height="48"></canvas><canvas class="a1" width="48" height="48"></canvas></div><div class="sel-wash" aria-hidden="true"></div>
      <div class="sel-top stg" style="--i:0">
        <button class="ibtn sel-back" aria-label="Back">${SVG.back}</button>
        <div class="sel-head"><div class="sh-t">SONG SELECT</div><div class="sh-s"><span class="sh-count num"></span><span class="sh-jp">楽曲をえらぼう</span></div></div>
      </div>
      <button class="ibtn sel-set stg" style="--i:0" aria-label="Settings">${SVG.gear}</button>
      <div class="car stg" style="--i:1"><div class="car-stage"></div>
        <div class="car-nav"><button class="car-arr l" aria-label="Previous">${SVG.back}</button><div class="car-dots"></div><button class="car-arr r" aria-label="Next">${SVG.back}</button></div></div>
      <div class="sel-panel panel acc stg" style="--i:2">
        <div class="sp-info">
          <div class="sp-head"><span class="sp-idx num"></span><span class="sp-genre"></span></div>
          <div class="sp-title"></div>
          <div class="sp-artist">${SVG.note}<span></span></div>
          <div class="sp-prev"><span class="spv-l"><i></i>Preview</span><span class="spv-track"><span class="spv-win"><b></b></span></span><span class="spv-t num"></span></div>
        </div>
        <div class="sp-meta">
          <div><em>BPM</em><b class="num m-bpm"></b></div><div><em>LENGTH</em><b class="num m-dur"></b></div>
          <div><em>NOTES</em><b class="num m-notes"></b></div><div><em>LEVEL</em><b class="num m-lv"></b></div>
        </div>
        <div class="sp-diffs" role="radiogroup" aria-label="Difficulty">${DIFFS.map(d => `<button class="dpill" data-d="${d}" style="--dc:${DIFF_META[d].color}"><b class="num"></b><span>${DIFF_META[d].label}</span><i class="u"></i></button>`).join('')}</div>
        <div class="sp-best"><span class="bl">BEST</span><span class="br num">———</span><span class="bv"><span class="bs num"></span><span class="bf"></span></span><span class="bn">Not cleared yet</span></div>
        <button class="play-btn"><span class="pb-txt">PLAY</span><span class="pb-ico">${SVG.play}</span></button>
      </div>
      <div class="sel-strip stg" style="--i:3" role="listbox" aria-label="Tracks"></div>
      <div class="sel-hint stg" style="--i:4"><kbd>◀</kbd><kbd>▶</kbd> Track <kbd>▲</kbd><kbd>▼</kbd> Difficulty <kbd>Enter</kbd> Play</div>`;
    const $ = s => el.querySelector(s);
    const stage = $('.car-stage'), dots = $('.car-dots'), panel = $('.sel-panel'), info = $('.sp-info');
    const amb = [$('.sel-amb .a0'), $('.sel-amb .a1')]; let ambI = 0;
    const compactMQ = matchMedia('(max-height: 480px)');
    let songs = [], cards = [], cur = 0, pos = 0, diff = 'expert', previewT = 0;
    const strip = $('.sel-strip'); let minis = [];
    // Coverflow on VIRTUAL slots: 7 pooled cards, each bound to a virtual index v (song = v mod n), so
    // every track always has two neighbours per side (45% / 25% brightness) however short the list is.
    // A card is only rebound when it is off stage (|d| = 3), so rebinding never shows.
    const SLOTS = 7, mod = (v, n) => ((v % n) + n) % n;
    function bindCard(c, v) {
      const n = songs.length, i = mod(v, n); c._v = v;
      if (c._i === i) return; c._i = i;
      const sg = songs[i];
      c.style.setProperty('--ja', jacketAccent(sg.jacket));
      c.querySelector('.cap-l').textContent = `PRISMLINE RECORDS · ${String(i + 1).padStart(2, '0')}`;
      const g = c.querySelector('canvas').getContext('2d'); g.clearRect(0, 0, 384, 384); g.drawImage(renderJacket(sg.jacket, 512), 0, 0, 384, 384);
      c.setAttribute('aria-label', sg.title || 'Track ' + (i + 1));
    }
    function build(list) {
      songs = list || []; stage.innerHTML = ''; dots.innerHTML = ''; strip.innerHTML = ''; cards = []; minis = [];
      if (!songs.length) return;
      for (let k = 0; k < SLOTS; k++) {
        const c = h('div', 'card');
        // art only + the catalogue line: the title lives in the info panel (never printed twice)
        c.innerHTML = `<div class="card-in"><canvas width="384" height="384"></canvas><div class="cap"><span class="cap-l"></span></div><i class="cap-u"></i></div>`;
        c._v = null; c._i = -1;
        c.addEventListener('click', () => { if (dragMoved || c._v == null) return; if (c._v === Math.round(pos)) call('onPlay'); else goV(c._v, true); });
        stage.appendChild(c); cards.push(c);
      }
      songs.forEach((sg, i) => {
        const dt = h('button', 'car-dot', '<i></i>'); dt.setAttribute('aria-label', sg.title || 'Track ' + (i + 1));
        dt.addEventListener('click', () => setSong(i, true)); dots.appendChild(dt);
        // bottom track strip: 64px mini jacket, title, genre tag, BPM and the level for the chosen difficulty
        const m = h('button', 'sm-it');
        m.setAttribute('role', 'option');
        m.innerHTML = `<span class="sm-jk"><canvas width="128" height="128"></canvas></span><span class="sm-tx"><b class="sm-t"></b><span class="sm-g"><em></em><i class="num"></i></span></span><span class="sm-lv num"></span><i class="sm-u"></i>`;
        m.querySelector('canvas').getContext('2d').drawImage(renderJacket(sg.jacket, 512), 0, 0, 128, 128);
        m.querySelector('.sm-t').textContent = sg.title || '';
        m.querySelector('.sm-g em').textContent = (sg.genre || '').toUpperCase();
        m.querySelector('.sm-g i').textContent = sg.bpm ? sg.bpm + ' BPM' : '';
        m.style.setProperty('--ja', jacketAccent(sg.jacket));
        m.addEventListener('click', () => setSong(i, true));
        strip.appendChild(m); minis.push(m);
      });
      $('.sh-count').textContent = `${String(songs.length).padStart(2, '0')} tracks`;
    }
    function layout(instant) {
      const n = songs.length; if (!n) return;
      const compact = compactMQ.matches, base = Math.round(pos);
      for (let v = base - 3; v <= base + 3; v++) {
        const c = cards[mod(v, SLOTS)];
        const rebound = c._v !== v; if (rebound) bindCard(c, v);
        const d = v - pos, a = Math.abs(d), sg = Math.sign(d), m = Math.min(a, 1), far = clamp(a - 1, 0, 1);
        c.classList.toggle('nt', !!instant || rebound);
        // centre 1.0 | neighbours: 0.6 cs out, 0.82 scale, turned 28deg toward the centre, 45% bright + 4px blur |
        // third cards: 0.98 cs out, 0.66 scale, 25% bright. Beyond that they fade before being rebound.
        const x = sg * (m * .5 + far * .4), z = -(m * .3 + far * .2), ry = -sg * (m * 28 + far * 6), sc = 1 - m * .16 - far * .12;
        c.style.transform = `translate(-50%,-50%) translateX(calc(var(--cs) * ${x.toFixed(4)})) translateZ(calc(var(--cs) * ${z.toFixed(4)})) rotateY(${ry.toFixed(2)}deg) scale(${sc.toFixed(4)})`;
        const br = 1 - m * .55 - far * .2, bl = m * 4 + far * 1.5;
        c.style.filter = a < .02 ? 'none' : `blur(${bl.toFixed(2)}px) brightness(${br.toFixed(3)})`;
        const op = compact ? clamp(1 - a * 1.4, 0, 1) : clamp(1 - Math.max(0, a - 2) * 2, 0, 1);
        c.style.opacity = op.toFixed(3);
        c.style.zIndex = String(100 - Math.round(a * 10));
        c.style.pointerEvents = op > .1 ? '' : 'none';
        c.classList.toggle('act', v === base && a < .5);
      }
      if (instant || cards.some(c => c.classList.contains('nt'))) requestAnimationFrame(() => cards.forEach(c => c.classList.remove('nt')));
      [...dots.children].forEach((d, i) => d.classList.toggle('on', i === cur));
      minis.forEach((m, i) => { const on = i === cur; m.classList.toggle('on', on); m.setAttribute('aria-selected', String(on)); });
    }
    const diffsEl = $('.sp-diffs'), carEl = $('.car');
    if (compactMQ.addEventListener) compactMQ.addEventListener('change', () => layout(true));
    function setAmbient(s) {
      const next = amb[ambI ^ 1], prev = amb[ambI]; ambI ^= 1;
      next.getContext('2d').drawImage(renderJacket(s.jacket, 512), 0, 0, 48, 48);
      next.classList.add('on'); prev.classList.remove('on');
      // UI chrome (panel tab, preview scrubber, dots) follows the SONG accent; difficulty colours stay
      // reserved for the pills, the LEVEL numeral and the jacket underline
      const ja = jacketAccent(s.jacket); el.style.setProperty('--ha', ja); panel.style.setProperty('--pa', ja);
    }
    // Level + note count come from ONE source: the generated chart (getChart is deterministic and cached,
    // and it is exactly what the play/result screens use), so numbers never change after first paint.
    function chartOf(s, d) { try { return getChart(s, d); } catch (e) { return null; } }
    const levelOf = (s, d) => { const ch = chartOf(s, d); return ch && Number.isFinite(ch.level) ? ch.level : null; };
    const notesOf = (s, d) => { const ch = chartOf(s, d); return ch ? (ch.totalCombo ?? (ch.notes ? ch.notes.length : null)) : null; };
    // count tween (250ms expo-out) when values change between songs / difficulties; no per-frame allocation
    const tws = []; let twRaf = 0, twAnim = false;
    function twTick(now) {
      for (let i = tws.length - 1; i >= 0; i--) {
        const w = tws[i], t = Math.min(1, (now - w.t0) / 250), p = t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
        const v = Math.round(w.from + (w.to - w.from) * p);
        if (v !== w.shown) { w.shown = v; w.el.textContent = String(v); }
        if (t >= 1) { w.on = false; tws.splice(i, 1); }
      }
      twRaf = tws.length ? requestAnimationFrame(twTick) : 0;
    }
    function setNum(e, v) {
      const w = e._tw || (e._tw = { el: e, from: 0, to: null, shown: null, t0: 0, on: false });
      if (v == null) { w.to = w.shown = null; if (w.on) { w.on = false; tws.splice(tws.indexOf(w), 1); } e.textContent = '—'; return; }
      if (!twAnim || w.shown == null || w.to === v) { if (!w.on) { w.to = w.shown = v; e.textContent = String(v); } else w.to = v; return; }
      w.from = w.shown; w.to = v; w.t0 = performance.now();
      if (!w.on) { w.on = true; tws.push(w); }
      if (!twRaf) twRaf = requestAnimationFrame(twTick);
    }
    function fillMeta() {
      const s = songs[cur]; if (!s) return;
      setNum($('.m-notes'), notesOf(s, diff));
      setNum($('.m-lv'), levelOf(s, diff));
      minis.forEach((m, i) => { const lv = levelOf(songs[i], diff); m.querySelector('.sm-lv').textContent = lv == null ? '' : 'Lv ' + lv; });
    }
    function fillInfo(animate) {
      const s = songs[cur]; if (!s) return;
      $('.sp-title').textContent = s.title || 'Untitled';
      $('.sp-artist span').textContent = s.artist || '';
      $('.sp-genre').textContent = (s.genre || '').toUpperCase();
      $('.sp-idx').textContent = `${String(cur + 1).padStart(2, '0')} / ${String(songs.length).padStart(2, '0')}`;
      $('.m-bpm').textContent = s.bpm ?? '—';
      $('.m-dur').textContent = fmtTime(s.duration);
      el.querySelectorAll('.dpill').forEach(p => setNum(p.querySelector('b'), levelOf(s, p.dataset.d)));
      // preview window on the song timeline: 1px line, brighter segment = preview range, playhead dot loops over it
      const dur = s.duration || 120, ps = clamp(s.previewStart || 0, 0, dur), pd = Math.max(1, Math.min(s.previewDuration || 15, dur - ps));
      const win = $('.spv-win'); win.style.left = (ps / dur * 100).toFixed(2) + '%'; win.style.width = Math.max(2, pd / dur * 100).toFixed(2) + '%';
      win.style.setProperty('--pd', pd.toFixed(2) + 's');
      $('.spv-t').textContent = `${fmtTime(ps)}–${fmtTime(ps + pd)}`;
      const box = $('.sp-prev'); box.classList.remove('run'); void box.offsetWidth; box.classList.add('run');
      fillBest(); fillMeta();
      if (animate) panel.querySelectorAll(':scope > .sp-info > *, :scope > .sp-meta, :scope > .sp-diffs, :scope > .sp-best').forEach((f, k) =>
        f.animate([{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: k * 40, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' }));
      setAmbient(s);
    }
    function fillBest() {
      const s = songs[cur]; const b = s && s.best && s.best[diff];
      const box = $('.sp-best'); box.classList.toggle('has', !!b);
      if (!b) { $('.br').textContent = '———'; $('.br').style.color = ''; return; }
      const r = b.rank || rankFor(b.score).id;
      $('.bs').textContent = fmtScore(b.score);
      $('.br').textContent = r; $('.br').style.color = rankFor(b.score).color;
      $('.bf').textContent = b.ap ? 'ALL PERFECT' : b.fc ? 'FULL COMBO' : 'CLEAR';
      $('.bf').dataset.k = b.ap ? 'ap' : b.fc ? 'fc' : 'cl';
    }
    function setDiff(d, fromUser) {
      if (!DIFFS.includes(d)) return;
      diff = d;
      el.querySelectorAll('.dpill').forEach(p => { const on = p.dataset.d === d; p.classList.toggle('on', on); p.setAttribute('aria-checked', String(on)); });
      el.style.setProperty('--dc', DIFF_META[d].color);
      fillBest(); fillMeta();
      if (fromUser) call('onSelectDiff', d);
    }
    const anim = f => { twAnim = true; try { f(); } finally { twAnim = false; } };
    // shortest signed step between two song indices (ties go right)
    function wrapD(d) { const n = songs.length; d = mod(d, n); if (d > n / 2) d -= n; return d; }
    function goV(v, fromUser) { setSong(mod(v, songs.length), fromUser, v); }
    function setSong(i, fromUser, toV) {
      const n = songs.length; if (!n) return;
      i = mod(i, n); const changed = i !== cur || !fromUser;
      // move the virtual position by the shortest path so the carousel spins the right way
      const delta = toV != null ? toV - Math.round(pos) : wrapD(i - cur);
      cur = i; pos = Math.round(pos) + delta;
      layout(false); anim(() => fillInfo(fromUser && changed));
      if (fromUser && changed) {
        call('onSelectSong', i);
        clearTimeout(previewT); previewT = setTimeout(() => call('onPreview', cur), 380);
      }
    }
    // controls
    $('.sel-back').addEventListener('click', () => call('onBack'));
    $('.sel-set').addEventListener('click', () => call('onSettings'));
    $('.car-arr.l').addEventListener('click', () => setSong(cur - 1, true));
    $('.car-arr.r').addEventListener('click', () => setSong(cur + 1, true));
    el.querySelectorAll('.dpill').forEach(p => p.addEventListener('click', () => anim(() => setDiff(p.dataset.d, true))));
    $('.play-btn').addEventListener('click', () => call('onPlay'));
    let dragX = null, dragPos = 0, dragMoved = false, wheelT = 0;
    const car = $('.car');
    car.addEventListener('pointerdown', e => { if (e.target.closest('button')) return; dragX = e.clientX; dragPos = pos; dragMoved = false; });
    addEventListener('pointermove', e => {
      if (dragX == null) return; const dx = e.clientX - dragX;
      if (Math.abs(dx) > 6) { dragMoved = true; stage.classList.add('drag'); }
      if (dragMoved) { const cs = cards[0] ? cards[0].offsetWidth : 300; pos = dragPos - dx / (cs * .6); layout(false); }
    });
    addEventListener('pointerup', () => {
      if (dragX == null) return; dragX = null; stage.classList.remove('drag');
      if (dragMoved) { const n = songs.length; const target = Math.round(pos); const i = mod(target, n); pos = target; const ch = i !== cur; cur = i; layout(false); if (ch) { anim(() => fillInfo(true)); call('onSelectSong', i); clearTimeout(previewT); previewT = setTimeout(() => call('onPreview', cur), 380); } }
      setTimeout(() => { dragMoved = false; }, 0);
    });
    car.addEventListener('wheel', e => { e.preventDefault(); const now = performance.now(); if (now - wheelT < 180) return; wheelT = now; setSong(cur + (e.deltaY + e.deltaX > 0 ? 1 : -1), true); }, { passive: false });
    const onKey = e => {
      if (!isActive('select')) return;
      const k = e.key;
      if (k === 'ArrowLeft') setSong(cur - 1, true);
      else if (k === 'ArrowRight') setSong(cur + 1, true);
      else if (k === 'ArrowUp' || k === 'ArrowDown') { const j = clamp(DIFFS.indexOf(diff) + (k === 'ArrowUp' ? 1 : -1), 0, DIFFS.length - 1); anim(() => setDiff(DIFFS[j], true)); }
      else if (k === 'Enter' || k === ' ') call('onPlay');
      else if (k === 'Escape' || k === 'Backspace') call('onBack');
      else return;
      e.preventDefault();
    };
    return {
      el,
      show(list, sel = {}) {
        if (list !== songs || list.length !== cards.length) build(list);
        const i = sel.index ?? sel.song ?? sel.songIndex ?? cur;
        const d = sel.difficulty ?? sel.diff ?? diff;
        cur = clamp(i | 0, 0, Math.max(0, songs.length - 1)); pos = cur; cards.forEach(c => { c._v = null; });
        layout(true); setDiff(d, false); fillInfo(false);
      },
      enter() { addEventListener('keydown', onKey); },
      leave() { removeEventListener('keydown', onKey); clearTimeout(previewT); },
      get index() { return cur; }, get difficulty() { return diff; }, get song() { return songs[cur] || null; },
    };
  }

  // ------------------------------------------------------------------ RESULT
  // Reveal choreography (one timeline, ms after enter):
  //   150..1050  score / combo / accuracy count up from ONE ease-out-expo progress (900ms)
  //   300 + 80k  breakdown rows tick in one after another (80ms apart)
  //   350        rank settles (1.15 -> 1) while 5 light columns rise from its baseline (60ms stagger, expo-out)
  //   600        AP / FC: filled banner sweeps in from the centre + one 120-particle sparkle burst
  //   900        timing plot draws left -> right
  const R_T0 = 150, R_DUR = 900;
  function buildResult() {
    const el = h('div', '');
    const rows = ['perfect', 'great', 'good', 'bad', 'miss'];
    el.innerHTML = `
      <div class="res-vig"></div>
      <div class="res-top stg" style="--i:0"><div class="rt-t">RESULT</div><div class="rt-line"></div><div class="rt-jp">リザルト</div></div>
      <div class="res-grid">
        <div class="res-song stg" style="--i:1">
          <div class="rs-jk"><canvas width="384" height="384"></canvas></div>
          <div class="rs-title"></div><div class="rs-artist"></div>
          <div class="rs-diff"></div>
          <div class="res-tl">
            <div class="tl-h"><span class="tl-l">Timing</span><span class="tl-v"><em>MEAN</em><b class="num tl-mean"></b><em>SPREAD</em><b class="num tl-sd"></b></span></div>
            <div class="tl-box"><span class="tl-y e">EARLY</span><span class="tl-y l">LATE</span><canvas class="tl-c"></canvas></div>
            <div class="tl-ax num"><span>0:00</span><span class="tl-k"><span><i class="pf"></i>Perfect</span><span><i class="gr"></i>Great</span><span><i class="go"></i>Good</span><span><i class="mi"></i>Miss</span></span><span class="tl-end"></span></div>
          </div>
        </div>
        <div class="res-main">
          <div class="rk-st"><i></i><span></span><i></i></div>
          <div class="rank-wrap">
            <div class="rk-cols">${[-2, -1, 0, 1, 2].map(k => `<i style="--k:${Math.abs(k)}"></i>`).join('')}</div>
            <i class="rk-flash" aria-hidden="true"></i>
            <!-- the grade: one Outfit 800 letter + a bold '+' glyph (same face, 45% of the letter height, top-aligned),
                 a vertical gold gradient face, a 1.5px #fff8d8 INNER rim (a 3px stroke clipped to the glyphs) and a
                 slow prism sheen sweeping across every 3s. One prism hairline through the base. -->
            <svg class="rank" viewBox="0 0 360 250" aria-hidden="true">
              <defs>
                <clipPath id="rkClip"><text class="rk-g" x="180" y="206" text-anchor="middle"></text><path class="rk-pl" d=""/></clipPath>
                <mask id="rkMask" maskUnits="userSpaceOnUse" x="-40" y="-40" width="440" height="330"><text class="rk-g" x="180" y="206" text-anchor="middle"></text><path class="rk-pl" d=""/></mask>
                <linearGradient id="rkGrad" gradientUnits="userSpaceOnUse" x1="0" y1="36" x2="0" y2="210"><stop class="rk-s0" offset="0"/><stop class="rk-s1" offset="1"/></linearGradient>
                <linearGradient id="rkPrism" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#3ef2ff" stop-opacity="0"/><stop offset=".22" stop-color="#3ef2ff"/>
                  <stop offset=".42" stop-color="#fff3c4"/><stop offset=".58" stop-color="#ffd36e"/><stop offset=".78" stop-color="#ff4fd8"/><stop offset="1" stop-color="#ff4fd8" stop-opacity="0"/></linearGradient>
                <linearGradient id="rkSheen" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".3" stop-color="#3ef2ff" stop-opacity=".55"/>
                  <stop offset=".5" stop-color="#fff" stop-opacity=".9"/><stop offset=".7" stop-color="#ff4fd8" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
              </defs>
              <rect class="rk-base" x="-90" y="205.5" width="540" height="1" fill="url(#rkPrism)"/>
              <g class="rk-body"><text class="rk-g" x="180" y="206" text-anchor="middle"></text><path class="rk-pl" d=""/></g>
              <g class="rk-rim" clip-path="url(#rkClip)"><text class="rk-g" x="180" y="206" text-anchor="middle"></text><path class="rk-pl" d=""/></g>
              <g class="rk-in" mask="url(#rkMask)"><rect class="rk-sh" x="-70" y="0" width="54" height="250" fill="url(#rkSheen)"/></g>
            </svg><canvas class="rk-spark" aria-hidden="true"></canvas></div>
          <div class="res-banner"><i></i><span class="rb-t"></span><i></i></div>
          <div class="res-score"><div class="rsc-l">SCORE</div><div class="rsc-n num">0</div></div>
          <div class="res-best"><span class="rbe-l">PERSONAL BEST</span><b class="rbe-v num">—</b><span class="rbe-d num"></span></div>
        </div>
        <div class="res-stats panel acc stg" style="--i:2">
          ${rows.map(r => `<div class="rrow" data-g="${r}"><span class="rr-n">${r.toUpperCase()}</span><span class="rr-bar"><i></i></span><span class="rr-c num">0</span></div>`).join('')}
          <div class="rsep"></div>
          <div class="rkv"><span>Max combo</span><b class="num mc">0</b></div>
          <div class="rkv fl"><span>Fast / late</span><b class="num"><em class="f">0</em><i>/</i><em class="l">0</em></b></div>
          <div class="rkv"><span>Accuracy</span><b class="num racc">0.00%</b></div>
        </div>
      </div>
      <div class="res-bar stg" style="--i:5">
        <div class="rbar-k"><kbd>R</kbd> Retry <kbd>Enter</kbd> Next <kbd>Esc</kbd> Song select</div>
        <div class="res-btns">
          <button class="rbtn sec retry">${SVG.retry}<span>RETRY</span></button>
          <button class="rbtn pri next"><span>NEXT</span>${SVG.next}</button>
        </div>
      </div>`;
    const $ = s => el.querySelector(s);
    $('.retry').addEventListener('click', () => call('onRetry'));
    $('.next').addEventListener('click', () => (api.onNext ? call('onNext') : call('onBack')));
    const onKey = e => { if (!isActive('result')) return; if (e.key === 'Enter') call(api.onNext ? 'onNext' : 'onBack'); else if (e.key === 'r' || e.key === 'R') call('onRetry'); else if (e.key === 'Escape') call('onBack'); };
    // counters: preallocated slots, no allocation in the frame loop beyond the strings written
    const cnt = rows.map(g => { const row = el.querySelector(`.rrow[data-g="${g}"]`); return { el: row.querySelector('.rr-c'), bar: row.querySelector('.rr-bar i'), v: 0, w: 0, last: -1, lp: -1 }; });
    const ROW_DUR = 460, ROW_STAG = 80, ROW_T0 = 300;
    const scEl = $('.rsc-n'), mcEl = $('.mc'), fEl = $('.fl .f'), lEl = $('.fl .l'), accEl = $('.racc');
    const fin = { score: 0, maxCombo: 0, fast: 0, late: 0, acc: 0, tc: 0 };
    let raf = 0, t0 = 0, lastP = -1;
    // rank glyph: letter optically centred; the '+' sits 10 units right of the letter's advance, its ink
    // top aligned with the letter's cap top (Outfit: cap height .70em, '+' ink .42em centred on .33em)
    let hasPlus = false;
    function placeRank() {
      const g = el.querySelectorAll('.rank .rk-g'), pl = el.querySelectorAll('.rank .rk-pl');
      let lw = 130; try { lw = g[0].getComputedTextLength() || lw; } catch (e) { /* not laid out */ }
      // '+' as ONE contour (so the inner rim never draws overlapping strokes): 45% of the cap height, arms as
      // thick as the letter's stems (Outfit 800 at 236px: ~38u stem -> 0.3 of the plus height)
      const F = 236, ph = F * .7 * .45, t = ph * .3, cx = 180 - (hasPlus ? ph * .4 : 0);
      g.forEach(e => e.setAttribute('x', cx.toFixed(1)));
      const capTop = 206 - F * .7, x0 = cx + lw / 2 + 8, y0 = capTop, a = (ph - t) / 2, k = v => v.toFixed(1);
      const d = `M${k(x0 + a)} ${k(y0)}h${k(t)}v${k(a)}h${k(a)}v${k(t)}h${k(-a)}v${k(a)}h${k(-t)}v${k(-a)}h${k(-a)}v${k(-t)}h${k(a)}Z`;
      pl.forEach(e => { e.setAttribute('d', hasPlus ? d : ''); });
    }
    // Timing plot: every judgement as a 2px dot at (song time, signed offset). Y spans +-125ms (bad window),
    // a centre line, the +-42ms perfect window as a soft gold band and the +-83ms great window as hairlines;
    // dots coloured by grade (perfect gold, great magenta, good mint, bad blue), misses as grey ticks on the
    // floor. Drawn once per show(), never per frame.
    const tlC = $('.tl-c');
    function itemTimes(chart) {
      const out = []; const ns = (chart && chart.notes) || [];
      for (const n of ns) { out.push(+n.time || 0); if (n.hold && n.hold.length > 1) out.push(+n.hold[n.hold.length - 1].time || 0); }
      return out.sort((a, b) => a - b);
    }
    const DOT = ['#ffd36e', '#ff7bd5', '#5dff9a', '#5aa8ff', '#9a98b4'], YMAX = 125, WP = 42, WG = 83;
    function drawTimeline(st, song, chart) {
      const box = tlC.parentNode, dpr = Math.min(2, devicePixelRatio || 1);
      const Wd = Math.max(120, box.clientWidth || 300), Hd = Math.max(48, box.clientHeight || 90);
      tlC.width = Math.round(Wd * dpr); tlC.height = Math.round(Hd * dpr);
      const g = tlC.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, Wd, Hd);
      const times = itemTimes(chart), dur = Math.max(1, (times.length ? times[times.length - 1] : 0) + 1, +song.duration || 0);
      const mid = Hd / 2, ky = (Hd / 2 - 4) / YMAX, yOf = ms => mid + clamp(ms, -YMAX, YMAX) * ky;
      // no live log (debug / restored result): synthesise a plausible spread from the counted grades with a
      // seeded generator (grades scattered over the song, offsets inside each grade's window)
      const logged = jlog.n > 0 && jlog.n >= st.total * .6;
      if (!logged && st.total > 0) {
        const T = Math.min(st.total, jlog.g.length); jlog.g.fill(0, 0, T);
        const cnts = [0, st.great, st.good, st.bad, st.miss]; let seed = 1337;
        const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) / 16777216; };
        for (let gr = 4; gr >= 1; gr--) for (let c = 0; c < cnts[gr]; c++) {
          for (let tries = 0; tries < 8; tries++) { const k = Math.floor(Math.pow(rnd(), .85) * T); if (!jlog.g[k]) { jlog.g[k] = gr; break; } }
        }
        const lo = [0, WP, WG, 108, 0], hi = [WP, WG, 108, 125, 0], late = st.fast + st.late > 0 ? st.late / (st.fast + st.late) : .5;
        for (let k = 0; k < T; k++) {
          const gr = jlog.g[k];
          if (gr === 0) { const gs = (rnd() + rnd() + rnd() - 1.5) * 2; jlog.o[k] = clamp(gs * 7.5, -WP + 2, WP - 2); }
          else if (gr === 4) jlog.o[k] = 0;
          else jlog.o[k] = (rnd() < late ? 1 : -1) * (lo[gr] + rnd() * (hi[gr] - lo[gr]));
        }
        jlog.n = T;
      }
      const n = jlog.n, N = times.length;
      const xAt = k => (N ? times[Math.min(N - 1, Math.round(k / Math.max(1, n - 1) * (N - 1)))] / dur : k / Math.max(1, n - 1)) * (Wd - 2) + 1;
      // windows: perfect band, great hairlines, centre line
      g.fillStyle = 'rgba(255,211,110,.07)'; g.fillRect(0, yOf(-WP), Wd, yOf(WP) - yOf(-WP));
      g.fillStyle = 'rgba(255,211,110,.28)'; g.fillRect(0, Math.round(yOf(-WP)), Wd, 1); g.fillRect(0, Math.round(yOf(WP)), Wd, 1);
      g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(0, Math.round(yOf(-WG)), Wd, 1); g.fillRect(0, Math.round(yOf(WG)), Wd, 1);
      g.fillStyle = 'rgba(255,255,255,.4)'; g.fillRect(0, Math.round(mid), Wd, 1);
      let sum = 0, sq = 0, cntH = 0;
      for (let pass = 0; pass < 2; pass++) { // perfect first, everything else drawn on top
        for (let k = 0; k < n; k++) {
          const gr = jlog.g[k]; if ((gr === 0) !== (pass === 0)) continue;
          const x = xAt(k);
          if (gr === 4) { g.globalAlpha = .9; g.fillStyle = DOT[4]; g.fillRect(Math.round(x) - .5, Hd - 7, 1.5, 7); continue; }
          const o = jlog.o[k]; sum += o; sq += o * o; cntH++;
          g.globalAlpha = gr === 0 ? .75 : .95; g.fillStyle = DOT[gr]; g.fillRect(x - 1, yOf(o) - 1, 2, 2);
        }
      }
      g.globalAlpha = 1;
      const mean = cntH ? sum / cntH : 0, sd = cntH ? Math.sqrt(Math.max(0, sq / cntH - mean * mean)) : 0;
      $('.tl-mean').textContent = (mean > .05 ? '+' : mean < -.05 ? '−' : '±') + Math.abs(mean).toFixed(1) + 'ms';
      $('.tl-sd').textContent = '±' + sd.toFixed(1) + 'ms';
      $('.tl-end').textContent = fmtTime(dur);
    }
    function fillBestRow(st, song, chart) {
      const row = $('.res-best'), v = $('.rbe-v'), d = $('.rbe-d'), l = $('.rbe-l');
      const prev = st.prevBest; row.dataset.k = '';
      if (st.auto) { l.textContent = ''; v.textContent = 'AUTO'; d.textContent = ''; row.dataset.k = 'auto'; row.title = 'Auto play: score not recorded'; return; }
      row.title = '';
      if (prev == null) {
        const b = song && song.best && song.best[chart.difficulty];
        if (st.newRecord || !b) { l.textContent = 'FIRST CLEAR'; v.textContent = fmtScore(st.score); d.textContent = 'NEW RECORD'; row.dataset.k = 'new'; }
        else { l.textContent = 'PERSONAL BEST'; v.textContent = fmtScore(b.score); d.textContent = ''; }
        return;
      }
      const delta = st.score - prev;
      l.textContent = 'PERSONAL BEST'; v.textContent = fmtScore(Math.max(prev, st.score));
      d.textContent = delta > 0 ? `NEW RECORD  +${fmtScore(delta)}` : delta < 0 ? `−${fmtScore(-delta)}` : '±0';
      row.dataset.k = delta > 0 ? 'new' : 'under';
    }
    // judgement rows: each counts up over 700ms (expo-out) with a 60ms row stagger; ms = time since start
    function paintRows(ms) {
      for (let i = 0; i < cnt.length; i++) {
        const c = cnt[i], t = clamp((ms - ROW_T0 - i * ROW_STAG) / ROW_DUR, 0, 1), p = t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
        if (p === c.lp) continue; c.lp = p;
        const v = Math.round(c.v * p);
        if (v !== c.last) { c.last = v; c.el.textContent = String(v); }
        c.bar.style.transform = `scaleX(${p.toFixed(4)})`;
      }
    }
    function paintAt(p) {
      scEl.textContent = fmtScore(fin.score * p);
      mcEl.textContent = Math.round(fin.maxCombo * p) + (fin.tc ? ` / ${fin.tc}` : '');
      fEl.textContent = String(Math.round(fin.fast * p)); lEl.textContent = String(Math.round(fin.late * p));
      accEl.textContent = (fin.acc * p).toFixed(2) + '%';
    }
    // AP / FC celebration: ONE 120-particle sparkle burst from the rank baseline at 600ms. Particles live in
    // preallocated typed arrays; the canvas is only drawn while the burst is alive.
    const SPN = 120, spC = $('.rk-spark'), spark = { on: false, t: 0, W: 0, H: 0, x: new Float32Array(SPN), y: new Float32Array(SPN), vx: new Float32Array(SPN), vy: new Float32Array(SPN), s: new Float32Array(SPN), c: new Uint8Array(SPN), l: new Float32Array(SPN) };
    const SPC = ['#ffffff', '#ffd36e', '#3ef2ff', '#ff4fd8', '#fff3c4'];
    function sparkArm(kind) {
      spark.on = kind === 'ap' || kind === 'fc'; spark.t = -1;
      const r = spC.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
      spark.W = r.width; spark.H = r.height; spC.width = Math.max(1, Math.round(r.width * dpr)); spC.height = Math.max(1, Math.round(r.height * dpr));
      const g = spC.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, spark.W, spark.H);
      let seed = 4242; const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) / 16777216; };
      for (let i = 0; i < SPN; i++) {
        const a = -Math.PI / 2 + (rnd() - .5) * Math.PI * 1.3, v = (140 + rnd() * 520) * clamp(spark.W / 860, .45, 1.2);
        spark.x[i] = spark.W / 2 + (rnd() - .5) * spark.W * .3; spark.y[i] = spark.H * .8; spark.vx[i] = Math.cos(a) * v * .8; spark.vy[i] = Math.sin(a) * v;
        spark.s[i] = 1.4 + rnd() * 3.2; spark.l[i] = .7 + rnd() * .9; spark.c[i] = kind === 'fc' && rnd() < .5 ? 2 : Math.floor(rnd() * SPC.length);
      }
    }
    function sparkStep(now, still) {
      const ms = now - t0; if (ms < 600 && still == null) return true;
      if (spark.t < 0) spark.t = now;
      const t = still != null ? still : (now - spark.t) / 1000, g = spC.getContext('2d');
      g.clearRect(0, 0, spark.W, spark.H); g.globalCompositeOperation = 'lighter';
      let alive = false;
      for (let i = 0; i < SPN; i++) {
        const u = t / spark.l[i]; if (u >= 1) continue; alive = true;
        const dragT = (1 - Math.exp(-2.4 * t)) / 2.4, x = spark.x[i] + spark.vx[i] * dragT, y = spark.y[i] + spark.vy[i] * dragT + 110 * t * t;
        const r = spark.s[i] * (1 - u * .6);
        g.globalAlpha = u < .1 ? 1 : 1 - (u - .1) / .9; g.fillStyle = u < .08 ? '#fff' : SPC[spark.c[i]];
        g.beginPath(); g.moveTo(x, y - r * 1.8); g.lineTo(x + r * .7, y); g.lineTo(x, y + r * 1.8); g.lineTo(x - r * .7, y); g.closePath(); g.fill();
      }
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
      if (still != null) { spark.on = false; return false; }
      if (!alive) { spark.on = false; g.clearRect(0, 0, spark.W, spark.H); }
      return alive;
    }
    const tick = now => {
      if (!t0) t0 = now; // start on the first frame, in step with the CSS reveal animations
      const ms = now - t0 - R_T0, t = clamp(ms / R_DUR, 0, 1), p = t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
      if (p !== lastP) { lastP = p; paintAt(p); }
      paintRows(ms + R_T0);
      const sp = spark.on ? sparkStep(now) : false;
      raf = t < 1 || ms + R_T0 < ROW_T0 + ROW_DUR + ROW_STAG * cnt.length || sp ? requestAnimationFrame(tick) : 0;
    };
    return {
      el,
      show(stats = {}, song = {}, chart = {}) {
        const st = normStats(debugResult(stats, chart));
        const r = rankFor(st.score);
        el.style.setProperty('--rc', st.cleared ? r.color : '#8e8aa6');
        el.classList.toggle('failed', !st.cleared);
        const rk = $('.rank'); rk.dataset.r = r.id.replace('+', 'p'); $('.rank-wrap').dataset.r = r.id.replace('+', '');
        const letter = r.id.replace('+', ''), plus = r.id.includes('+');
        rk.querySelectorAll('.rk-g').forEach(t => { t.textContent = letter; }); hasPlus = plus; el.classList.toggle('plus', plus);
        placeRank(); if (document.fonts && document.fonts.ready) document.fonts.ready.then(placeRank);
        fillBestRow(st, song, chart);
        $('.rs-jk canvas').getContext('2d').drawImage(renderJacket(song.jacket, 512), 0, 0, 384, 384);
        $('.rs-title').textContent = song.title || ''; $('.rs-artist').textContent = song.artist || '';
        const dm = DIFF_META[chart.difficulty] || DIFF_META.expert;
        const rd = $('.rs-diff'); rd.innerHTML = `<span>${dm.label}</span><b class="num">${esc(chart.level ?? levelFor(song, chart.difficulty || 'expert'))}</b>`; rd.style.setProperty('--dc', dm.color);
        const kind = !st.cleared ? 'fail' : st.ap ? 'ap' : st.fc ? 'fc' : 'clr';
        el.dataset.k = kind;
        $('.rb-t').textContent = { ap: 'ALL PERFECT', fc: 'FULL COMBO', clr: 'TRACK CLEAR', fail: 'TRACK FAILED' }[kind];
        const stl = $('.rk-st'); stl.style.visibility = kind === 'ap' || kind === 'fc' ? 'visible' : 'hidden';
        stl.querySelector('span').textContent = 'TRACK CLEAR';
        const tot = Math.max(1, st.total);
        rows.forEach((g, k) => { const c = cnt[k]; c.v = st[g]; c.w = st[g] / tot; c.last = -1; c.lp = -1; c.bar.style.width = st[g] > 0 ? `max(4px, ${(c.w * 100).toFixed(3)}%)` : '0px'; });
        drawTimeline(st, song, chart);
        fin.score = st.score; fin.maxCombo = st.maxCombo; fin.fast = st.fast; fin.late = st.late; fin.acc = st.accuracy; fin.tc = chart.totalCombo || 0;
        lastP = -1; paintAt(0); paintRows(0);
      },
      enter() { addEventListener('keydown', onKey); cancelAnimationFrame(raf); t0 = 0; lastP = -1; paintAt(0); for (const c of cnt) c.lp = -1; paintRows(0);
        // reduced motion: the burst is frozen on one composed still frame instead of animating
        sparkArm(el.dataset.k); if (reduceMQ.matches && spark.on) sparkStep(0, .55);
        raf = requestAnimationFrame(tick); },
      leave() { removeEventListener('keydown', onKey); cancelAnimationFrame(raf); raf = 0; },
    };
  }

  // Debug (?scene=result&res=ap|fc|s|a|clear|b|c|fail): synthesise judgments so every rank / banner /
  // failed state can be reviewed without playing. Only active on the direct-to-result debug route.
  function debugResult(stats, chart) {
    let q = null; try { q = new URLSearchParams(location.search); } catch (e) { return stats; }
    const mode = q && q.get('scene') === 'result' ? (q.get('res') || '').toLowerCase() : '';
    const P = { ap: [1, 0, 0, 0, 0], fc: [.86, .11, .03, 0, 0], s: [.9, .07, .02, .005, .005], a: [.8, .13, .04, .01, .02],
      clear: [.7, .14, .06, .03, .07], b: [.7, .14, .06, .03, .07], c: [.62, .16, .08, .04, .1], fail: [.4, .15, .1, .08, .27] }[mode];
    if (!P) return stats;
    const total = normStats(stats).total || chart.totalCombo || 500;
    const n = P.map(f => Math.round(f * total)); n[0] = total - n[1] - n[2] - n[3] - n[4];
    const w = (n[0] + n[1] * .75 + n[2] * .45 + n[3] * .15) / total;
    const fc = n[3] + n[4] === 0, off = n[1] + n[2] + n[3], fast = Math.round(off * .56);
    return { perfect: n[0], great: n[1], good: n[2], bad: n[3], miss: n[4], score: Math.round(w * (n[0] === total ? 1010000 : 1000000)),
      maxCombo: fc ? total : Math.round(total * (mode === 'fail' ? .18 : .41)), fast, late: off - fast,
      accuracy: w * 100, fullCombo: fc, allPerfect: n[0] === total, cleared: mode !== 'fail', newRecord: mode === 'a' };
  }

  // ------------------------------------------------------------------ SETTINGS
  function buildSettings() {
    const el = h('div', '');
    let s = { ...DEFAULT_SETTINGS };
    const NT = 8; // calibration histogram shows the last 8 taps
    el.innerHTML = `
      <div class="set-dim"></div>
      <div class="set-panel panel">
        <div class="set-head stg" style="--i:0"><div class="st-t">SETTINGS</div><div class="st-s">環境設定</div>
          <nav class="set-pages" role="tablist" aria-label="Settings pages"><button class="spg on" data-p="a" role="tab" aria-selected="true">Gameplay<i>·</i>Timing</button><button class="spg" data-p="b" role="tab" aria-selected="false">Graphics<i>·</i>Audio</button><b class="spg-hl"></b></nav><button class="ibtn set-close" aria-label="Close">${SVG.close}</button></div>
        <nav class="set-tabs" role="tablist" aria-label="Settings sections">${[['gp', SVG.lanes, 'Gameplay'], ['tm', SVG.clock, 'Timing'], ['gx', SVG.prism, 'Graphics'], ['au', SVG.wave, 'Audio']].map(([k, ic, t], i) => `<button class="stab${i ? '' : ' on'}" data-t="${k}" role="tab">${ic}<span>${t}</span></button>`).join('')}</nav>
        <div class="set-body">
          <section class="sset gp cur stg" style="--i:1">
            <div class="sg-t">${SVG.lanes}GAMEPLAY<small>ゲームプレイ</small></div>
            <div class="srow speed">
              <div class="sr-l">Note speed<small>Approach <b class="appr num"></b></small></div>
              <div class="spd-wrap">
                <div class="spd"><button class="stp" data-k="speed" data-s="-0.1" aria-label="Slower">−</button><div class="spd-v num"></div><button class="stp" data-k="speed" data-s="0.1" aria-label="Faster">+</button></div>
              </div>
              <div class="spd-prev" aria-hidden="true"><i class="pv tap"></i><i class="pv hold"></i><i class="pv flick"></i><i class="pv tap t2"></i><b></b><span class="pv-cap">PREVIEW</span></div>
              <input type="range" data-k="speed" min="1" max="12" step="0.1" aria-label="Note speed">
              <div class="sr-hint">Each note is on screen for <b class="appr2 num"></b>. Faster speeds spread dense patterns apart; slower speeds give more reading time.</div>
            </div>
          </section>
          <section class="sset tm stg" style="--i:2">
            <div class="sg-t">${SVG.clock}TIMING<small>タイミング</small></div>
            <div class="srow"><div class="sr-l">Audio offset<span class="sr-v gold num" data-v="offset"></span></div>
              <div class="off-row"><button class="stp sm" data-k="offset" data-s="-1" aria-label="Earlier">−</button><input type="range" data-k="offset" min="-300" max="300" step="1" aria-label="Audio offset"><button class="stp sm" data-k="offset" data-s="1" aria-label="Later">+</button></div></div>
            <div class="calc">
              <div class="calc-h"><span class="calc-t">TAP CALIBRATION</span><span class="calc-d">Start the click, then tap the ring or Space on each beat.</span></div>
              <div class="calc-b">
                <button class="cal-pad" aria-label="Calibration pad"><span class="cp-ring"></span><span class="cp-core"></span><span class="cp-txt">Start</span></button>
                <div class="calc-hist">
                  <div class="ch-el"><span class="e">◂ Early</span><span class="l">Late ▸</span></div>
                  <div class="ch-axis"><span class="ch-grid">${[-150, -100, -50, 0, 50, 100, 150].map(v => `<i style="left:${(v + 150) / 3}%"${v === 0 ? ' class="z"' : ''}></i>`).join('')}</span><span class="ch-med"></span><span class="ch-ticks">${Array.from({ length: NT }, () => '<i></i>').join('')}</span></div>
                  <div class="ch-lbl num"><span class="w" style="left:0">−150</span><span class="w" style="left:33.333%">−50</span><span class="nw" style="left:16.667%">−100</span><span style="left:50%">0</span><span class="w" style="left:66.667%">+50</span><span class="nw" style="left:83.333%">+100</span><span class="w" style="left:100%">+150</span></div>
                </div>
                <div class="calc-r"><b class="cr-v num">—</b><span class="cr-n">No taps yet</span>
                  <button class="rbtn sec sm cal-ok" disabled><span>APPLY</span></button></div>
              </div>
            </div>
          </section>
          <section class="sset gx stg" style="--i:3">
            <div class="sg-t">${SVG.prism}GRAPHICS<small>グラフィック</small></div>
            <div class="srow"><div class="sr-l">Note size<span class="sr-v num" data-v="noteSize"></span></div><input type="range" data-k="noteSize" min="0.6" max="1.4" step="0.05" aria-label="Note size"></div>
            <div class="srow"><div class="sr-l">Effect quality</div>
              <div class="seg" data-k="quality"><button data-v="low">LOW</button><button data-v="medium">MEDIUM</button><button data-v="high">HIGH</button><i class="seg-hl"></i></div></div>
          </section>
          <section class="sset au stg" style="--i:4">
            <div class="sg-t">${SVG.wave}AUDIO<small>サウンド</small></div>
            <div class="srow"><div class="sr-l">Music<span class="sr-v num" data-v="musicVolume"></span></div><input type="range" data-k="musicVolume" min="0" max="1" step="0.01" aria-label="Music volume"></div>
            <div class="srow"><div class="sr-l">Effects<span class="sr-v num" data-v="sfxVolume"></span></div><input type="range" data-k="sfxVolume" min="0" max="1" step="0.01" aria-label="Effects volume"></div>
          </section>
        </div>
        <div class="set-foot stg" style="--i:5"><button class="rbtn sec reset"><span>RESET</span></button><button class="rbtn pri done"><span>DONE</span></button></div>
      </div>`;
    const $ = q => el.querySelector(q);
    const fmt = {
      noteSize: v => Math.round(v * 100) + '%', offset: v => (v > 0 ? '+' : '') + Math.round(v) + ' ms',
      musicVolume: v => Math.round(v * 100) + '%', sfxVolume: v => Math.round(v * 100) + '%',
    };
    function paint() {
      el.querySelectorAll('input[type=range]').forEach(inp => {
        const k = inp.dataset.k; inp.value = s[k];
        inp.style.setProperty('--p', ((s[k] - inp.min) / (inp.max - inp.min) * 100).toFixed(2) + '%');
      });
      el.querySelectorAll('[data-v]').forEach(e => { const k = e.dataset.v; if (fmt[k]) e.textContent = fmt[k](s[k]); });
      $('.spd-v').textContent = (+s.speed).toFixed(1);
      $('.appr').textContent = speedToApproach(s.speed).toFixed(2) + 's'; $('.appr2').textContent = speedToApproach(s.speed).toFixed(2) + ' s';
      $('.spd-prev').style.setProperty('--dur', speedToApproach(s.speed).toFixed(3) + 's');
      const seg = $('.seg'); const btns = [...seg.querySelectorAll('button')]; const qi = Math.max(0, btns.findIndex(b => b.dataset.v === s.quality));
      btns.forEach((b, i) => b.classList.toggle('on', i === qi)); seg.style.setProperty('--qi', qi);
    }
    function commit() { s.noteSpeed = speedToUnits(s.speed, api.laneLength || 60); paint(); call('onSettingsChange', { ...s }); }
    function setKey(k, v) {
      const inp = el.querySelector(`input[data-k="${k}"]`);
      if (inp) v = clamp(+v, +inp.min, +inp.max);
      if (k === 'speed') v = Math.round(v * 10) / 10;
      if (k === 'offset') v = Math.round(v);
      s[k] = v; commit();
    }
    el.querySelectorAll('input[type=range]').forEach(inp => inp.addEventListener('input', () => setKey(inp.dataset.k, +inp.value)));
    el.querySelectorAll('.stp').forEach(b => {
      let rep = 0, hold = 0;
      const stepOnce = () => setKey(b.dataset.k, s[b.dataset.k] + +b.dataset.s);
      b.addEventListener('pointerdown', e => { e.preventDefault(); stepOnce(); hold = setTimeout(() => { rep = setInterval(stepOnce, 55); }, 380); });
      const stop = () => { clearTimeout(hold); clearInterval(rep); };
      b.addEventListener('pointerup', stop); b.addEventListener('pointerleave', stop); b.addEventListener('pointercancel', stop);
    });
    // compact landscape: a tab rail shows one section at a time (desktop shows all four; rail hidden)
    const tabs = [...el.querySelectorAll('.stab')];
    tabs.forEach(t => t.addEventListener('click', () => {
      tabs.forEach(o => { const on = o === t; o.classList.toggle('on', on); o.setAttribute('aria-selected', String(on)); });
      el.querySelectorAll('.sset').forEach(sec => sec.classList.toggle('cur', sec.classList.contains(t.dataset.t)));
      $('.set-body').scrollTop = 0;
    }));
    // short landscape >= 800px: two pages of two sections each (Gameplay + Timing | Graphics + Audio)
    const pages = [...el.querySelectorAll('.spg')]; el.dataset.page = 'a';
    pages.forEach(b => b.addEventListener('click', () => {
      el.dataset.page = b.dataset.p; pages.forEach(o => { const on = o === b; o.classList.toggle('on', on); o.setAttribute('aria-selected', String(on)); });
      const body = $('.set-body'); body.scrollTop = 0;
      if (!reduceMQ.matches) body.animate([{ opacity: 0, transform: `translateX(${b.dataset.p === 'b' ? 16 : -16}px)` }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.16,1,.3,1)' });
    }));
    el.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => { s.quality = b.dataset.v; commit(); }));
    $('.reset').addEventListener('click', () => { s = { ...DEFAULT_SETTINGS }; commit(); });
    const close = () => { stopCal(); call('onBack'); };
    $('.done').addEventListener('click', close); $('.set-close').addEventListener('click', close); $('.set-dim').addEventListener('click', close);

    // --- inline tap calibration card: metronome ring, 8-tap early/late histogram, median, apply
    const calc = $('.calc'), pad = $('.cal-pad'), ring = $('.cp-ring'), ptxt = $('.cp-txt'), crv = $('.cr-v'), crn = $('.cr-n'), okBtn = $('.cal-ok');
    const ticks = [...el.querySelectorAll('.ch-ticks i')], medEl = $('.ch-med');
    const BEAT = 60 / 110; let actx = null, ownCtx = false, t0 = 0, nextBeat = 0, sched = 0, calRaf = 0, running = false, taps = [], med = 0;
    const xOf = ms => (50 + clamp(ms / 150, -1, 1) * 50).toFixed(2) + '%';
    function paintHist() {
      const n = taps.length, from = Math.max(0, n - NT);
      for (let i = 0; i < NT; i++) {
        const t = ticks[i], j = from + i;
        if (j >= n) { t.style.opacity = '0'; continue; }
        t.style.left = xOf(taps[j]); t.style.opacity = String(.35 + .65 * ((i + 1) / Math.min(NT, n)));
        t.classList.toggle('new', j === n - 1); t.classList.toggle('late', taps[j] > 0);
      }
      medEl.style.opacity = n ? '1' : '0'; if (n) medEl.style.left = xOf(med);
      crv.textContent = n ? (med > 0 ? '+' : med < 0 ? '−' : '') + Math.abs(Math.round(med)) + ' ms' : '';
      crn.textContent = n ? `Median  (${n} tap${n === 1 ? '' : 's'})` : 'No taps yet';
      okBtn.disabled = n < 6; calc.classList.toggle('has', n > 0);
    }
    function click(when, accent) {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'sine'; o.frequency.value = accent ? 1760 : 1320;
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(.35, when + .002); g.gain.exponentialRampToValueAtTime(.0001, when + .07);
      o.connect(g).connect(actx.destination); o.start(when); o.stop(when + .08);
    }
    const lat = () => (actx.outputLatency || actx.baseLatency || 0);
    function startCal() {
      try {
        actx = call('getAudioContext') || null; ownCtx = !actx;
        if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
        if (actx.state === 'suspended') actx.resume();
      } catch (e) { actx = null; }
      taps = []; med = 0; paintHist();
      running = true; calc.classList.add('run'); ptxt.textContent = 'Tap';
      if (!actx) return;
      t0 = actx.currentTime + .4; nextBeat = 0;
      sched = setInterval(() => { while (t0 + nextBeat * BEAT < actx.currentTime + .25) { click(t0 + nextBeat * BEAT, nextBeat % 4 === 0); nextBeat++; } }, 25);
      const loop = () => {
        const b = (actx.currentTime - t0 - lat()) / BEAT, ph = ((b % 1) + 1) % 1;
        // beat pulse: scale 1 -> 1.12 with back easing on each click, settling over the beat
        const u = Math.min(1, ph / .22), back = 1 + 2.70158 * Math.pow(u - 1, 3) + 1.70158 * Math.pow(u - 1, 2);
        const k = ph < .22 ? back : Math.pow(1 - (ph - .22) / .78, 2);
        ring.style.transform = `scale(${(1 + .12 * k).toFixed(4)})`; ring.style.opacity = (.35 + .65 * Math.min(1, k)).toFixed(3);
        calRaf = requestAnimationFrame(loop);
      };
      calRaf = requestAnimationFrame(loop);
    }
    function stopCal() {
      running = false; calc.classList.remove('run'); ptxt.textContent = 'Start';
      clearInterval(sched); cancelAnimationFrame(calRaf); ring.style.transform = ''; ring.style.opacity = '';
      if (actx && ownCtx) { actx.close().catch(() => {}); } actx = null;
    }
    function tap() {
      pad.animate([{ transform: 'scale(.92)' }, { transform: 'scale(1)' }], { duration: 220, easing: 'cubic-bezier(.34,1.56,.64,1)' });
      if (!running) { startCal(); return; }
      if (!actx) return;
      const t = actx.currentTime - t0 - lat(); if (t < -BEAT / 2) return;
      const n = Math.round(t / BEAT); const ms = (t - n * BEAT) * 1000;
      taps.push(ms); if (taps.length > 16) taps.shift();
      const use = taps.length > 3 ? taps.slice(2) : taps.slice(); use.sort((a, b) => a - b);
      med = use[use.length >> 1];
      okBtn._v = Math.round(med); paintHist();
    }
    pad.addEventListener('pointerdown', e => { e.preventDefault(); tap(); });
    okBtn.addEventListener('click', () => { if (okBtn.disabled) return; setKey('offset', okBtn._v); stopCal(); });
    const onKey = e => {
      if (!isActive('settings')) return;
      if (running) { if (e.code === 'Space' || e.key === 'Enter') { e.preventDefault(); if (!e.repeat) tap(); return; } if (e.key === 'Escape') { stopCal(); return; } }
      if (e.key === 'Escape') close();
    };
    paintHist();
    return {
      el,
      show(settings) { s = { ...DEFAULT_SETTINGS, ...(settings || {}) }; if (s.speed == null) s.speed = DEFAULT_SETTINGS.speed; paint(); },
      enter() { addEventListener('keydown', onKey); },
      leave() { removeEventListener('keydown', onKey); stopCal(); },
      get settings() { return { ...s }; },
    };
  }

  // ------------------------------------------------------------------ PAUSE
  function buildPause() {
    const el = h('div', '');
    el.innerHTML = `<div class="pz-dim"></div><div class="pz-card panel acc">
      <div class="pz-t">PAUSED</div><div class="pz-s"></div>
      <div class="pz-btns"><button class="rbtn pri pz-res">${SVG.play}<span>RESUME</span></button>
      <button class="rbtn sec pz-re">${SVG.retry}<span>RETRY</span></button><button class="rbtn sec pz-q">${SVG.back}<span>QUIT</span></button></div></div>`;
    el.querySelector('.pz-res').addEventListener('click', () => call('onResume'));
    el.querySelector('.pz-re').addEventListener('click', () => call('onRetry'));
    el.querySelector('.pz-q').addEventListener('click', () => call('onBack'));
    return { el };
  }

  function normStats(st) {
    const c = st.counts || st.grades || st.judgements || st;
    const g = k => +(c[k] ?? c[k.toUpperCase()] ?? 0) || 0;
    const o = { perfect: g('perfect'), great: g('great'), good: g('good'), bad: g('bad'), miss: g('miss') };
    o.total = o.perfect + o.great + o.good + o.bad + o.miss;
    o.score = Math.round(+st.score || 0);
    o.maxCombo = +(st.maxCombo ?? st.max_combo ?? st.bestCombo ?? 0) || 0;
    o.fast = +(st.fast ?? st.early ?? 0) || 0; o.late = +(st.late ?? 0) || 0;
    let acc = st.accuracy;
    if (acc == null) acc = o.total ? (o.perfect + o.great * .75 + o.good * .45 + o.bad * .15) / o.total * 100 : 0;
    else if (acc <= 1) acc *= 100;
    o.accuracy = acc;
    o.fc = st.fullCombo ?? (o.total > 0 && o.bad + o.miss === 0);
    o.ap = st.allPerfect ?? (o.total > 0 && o.perfect === o.total);
    o.cleared = st.cleared ?? st.clear ?? ((st.life ?? 1) > 0);
    o.newRecord = !!st.newRecord;
    o.prevBest = Number.isFinite(st.prevBest) ? st.prevBest : null;
    o.auto = !!st.auto;
    return o;
  }

  // ------------------------------------------------------------------ facade
  const ui = {
    hud,
    showTitle() { screen('title', buildTitle); activate('title'); },
    showLoading(progress = 0, text = '', song) {
      const s = screen('loading', buildLoading); s.set(progress, text);
      if (current !== 'loading' || overlay) { const sel = screens.select; s.setSong(song || (sel && sel.song) || null, sel ? sel.difficulty : null); activate('loading'); }
    },
    showSelect(songs = [], selection = {}) { const s = screen('select', buildSelect); s.show(songs, selection); activate('select'); },
    showPlay(chartInfo = {}) {
      if (overlay) { deactivate(overlay); overlay = null; }
      if (screens.loading && screens.loading.el.classList.contains('on')) wipeOut(screens.loading.el);
      for (const k in screens) deactivate(k);
      current = 'play'; syncChrome(); jlog.n = 0; hud.reset(); hud.setInfo(chartInfo); hud.show();
    },
    showResult(stats = {}, song = {}, chart = {}) { const s = screen('result', buildResult); s.show(stats, song, chart); activate('result'); },
    showSettings(settings) {
      const s = screen('settings', buildSettings); s.show(settings);
      // over the title / select / pause it acts as a modal; otherwise as a full screen
      if (current && current !== 'loading') activate('settings', true); else activate('settings');
    },
    showPause(info = {}) { const s = screen('pause', buildPause); s.el.querySelector('.pz-s').textContent = info.title || ''; activate('pause', true); },
    hidePause() { if (overlay === 'pause') { deactivate('pause'); overlay = null; syncChrome(); } },
    hideSettings() { if (overlay === 'settings') { deactivate('settings'); overlay = null; syncChrome(); } },
    hideAll() { if (overlay) { deactivate(overlay); overlay = null; } for (const k in screens) deactivate(k); hud.hide(); current = null; syncChrome(); },
    get current() { return overlay || current; },
    get selection() { const s = screens.select; return s ? { index: s.index, difficulty: s.difficulty } : null; },
  };
  return ui;
}
