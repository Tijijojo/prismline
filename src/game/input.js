// PRISMLINE — input: pointer/touch (multi-touch) + keyboard -> Judge.
//
// Touch / mouse: every pointer is tracked by pointerId. Position is converted with
//   stage.screenToLane(clientX, clientY) -> edge-based laneFloat in [0, 12].
//   Flick = touch down, then a stroke > max(4% of screen height, 6 mm) at >= 0.45 px/ms within
//   200 ms (direction checked). Coalesced pointer samples are fed so fast strokes are measured.
//   Every event carries its timeStamp; the judge converts it to song time (lag-compensated).
//
// Keyboard — two layouts (?keys=8 or localStorage 'prismline.keys' = '8'; default 6):
//   6 keys: S D F | J K L       (alt row W E R | U I O)     — 2 sub-lanes per key (DEFAULT): matches
//           the chart geometry (narrow notes are 2-4 wide), so every note has one obvious key
//   8 keys: A S D F | J K L ;   (alt row Q W E R | U I O P) — 1.5 sub-lanes per key
//   Key zones are drawn ON the field: each key owns a band of sub-lanes, shown as alternating faint
//   tints with crisp separators in the near part of the field (just under the judgment line up to
//   ~15 % of the approach), so the key grouping is visible where notes are hit, whatever the field's
//   own lane dividers are. Labels sit in their zone under the line; a held key lights its zone.
//   The strip stays for the WHOLE song on devices with a fine pointer (not in autoplay): bright for
//   the first 8 s, then a calm (still legible) guide that brightens while keys are used (fades back
//   1.5 s after the last key). A touch hides it.
//   Hold a lane key            = hold / trace following (switch keys to follow a moving hold)
//   Double-tap a lane key (re-press within 120 ms) = flick on that key (any direction), unless another
//     note under that key follows the flick within 150 ms (jack / stream): then use Space / arrows.
//   Upcoming flicks (0.5 s ahead) show their arrow above the key that plays them.
//   Lane key, then Space/↑/←/→ within 200 ms (or while still holding the key) = flick
//     Space = any direction, ArrowUp/Left/Right = that direction (must match the note)
//   Hold Space (or Shift) + press a lane key = instant flick (any direction)
//   For a hold with a flick tail: keep the lane key down and press Space at the tail.

export const KEY_GROUPS = Object.freeze(['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon']);
export const KEY_GROUPS_ALT = Object.freeze(['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyU', 'KeyI', 'KeyO', 'KeyP']);
export const FLICK_KEYS = Object.freeze({ Space: 'any', ArrowUp: 'up', ArrowLeft: 'left', ArrowRight: 'right', ArrowDown: 'any' });
export const GROUP_SPAN = 12 / KEY_GROUPS.length; // 1.5 sub-lanes
export const KEY_LAYOUTS = Object.freeze({
  8: { keys: KEY_GROUPS, alt: KEY_GROUPS_ALT, labels: ['A', 'S', 'D', 'F', 'J', 'K', 'L', ';'] },
  6: { keys: Object.freeze(['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL']), alt: Object.freeze(['KeyW', 'KeyE', 'KeyR', 'KeyU', 'KeyI', 'KeyO']), labels: ['S', 'D', 'F', 'J', 'K', 'L'] },
});

/** Center laneFloat + half-span of keyboard group i (n groups across 12 sub-lanes). */
export function keyGroupLane(i, n = KEY_GROUPS.length) { const g = 12 / n; return { center: (i + 0.5) * g, span: g / 2 }; }

function pickLayout(opt) {
  let v = opt;
  try { if (v == null) v = new URLSearchParams(location.search).get('keys'); } catch (_) { /* no location */ }
  try { if (v == null) v = localStorage.getItem('prismline.keys'); } catch (_) { /* storage blocked */ }
  return String(v) === '8' ? 8 : 6;
}

// ---------- on-field key legend (DOM, pointer-events none; positioned under the judgment line) ----------
const LEGEND_CSS = `.pl-keys{position:fixed;left:0;top:0;width:100%;height:100%;z-index:6;pointer-events:none;opacity:0;
 transition:opacity .35s cubic-bezier(.16,1,.3,1);font-family:'Outfit','M PLUS Rounded 1c',system-ui,sans-serif}
.pl-keys.on{opacity:1}
.pl-keys svg{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible}
.pl-keys .z,.pl-keys .sp{opacity:.7;transition:opacity .4s cubic-bezier(.16,1,.3,1)}.pl-keys.hot .z,.pl-keys.hot .sp{opacity:1}
.pl-keys .zh{opacity:0;transition:opacity .18s cubic-bezier(.16,1,.3,1)}.pl-keys .zh.dn{opacity:1;transition:none}
.pl-keys b{position:absolute;transform:translate(-50%,0);min-width:1.5em;padding:.1em .38em;border:1px solid rgba(255,255,255,.25);
 border-radius:5px;font-weight:500;font-size:15px;line-height:1.25;letter-spacing:.08em;text-align:center;color:rgba(255,255,255,.5);
 background:rgba(9,7,28,.55);transition:color .3s,border-color .3s,background .12s}
.pl-keys.hot b{color:rgba(255,255,255,.92);border-color:rgba(190,235,255,.45)}
@media (max-height:480px){.pl-keys b{font-size:13px;padding:.04em .3em}}
.pl-keys b i{position:absolute;left:50%;bottom:100%;transform:translate(-50%,-3px) scale(.6);font-style:normal;font-weight:700;
 font-size:14px;line-height:1;color:#ff5a7a;text-shadow:0 0 6px rgba(255,90,122,.7);opacity:0;transition:opacity .12s,transform .2s cubic-bezier(.34,1.56,.64,1)}
.pl-keys b i.on{opacity:1;transform:translate(-50%,-3px) scale(1)}.pl-keys b i.c{color:#ffcf4a;text-shadow:0 0 6px rgba(255,207,74,.7)}
.pl-keys b.dn{color:#fff;border-color:rgba(62,242,255,.95);background:rgba(62,242,255,.22);transition:none}`;
const SVGNS = 'http://www.w3.org/2000/svg';
const ZONE_FAR = -4.8;   // world z of the key zones' far end (~15 % of the 32-unit approach)
const ZONE_NEAR = 0.8;   // world z just under the judgment line (where the labels sit)
function projectToScreen(cam, x, z, out) {
  // world (x, 0, z) -> CSS px via view + projection matrices (no three.js import needed here)
  const v = cam.matrixWorldInverse.elements, p = cam.projectionMatrix.elements;
  const vx = v[0] * x + v[8] * z + v[12], vy = v[1] * x + v[9] * z + v[13], vz = v[2] * x + v[10] * z + v[14], vw = v[3] * x + v[11] * z + v[15];
  const cx = p[0] * vx + p[4] * vy + p[8] * vz + p[12] * vw, cy = p[1] * vx + p[5] * vy + p[9] * vz + p[13] * vw, cw = p[3] * vx + p[7] * vy + p[11] * vz + p[15] * vw;
  out.x = (cx / cw * 0.5 + 0.5) * innerWidth; out.y = (0.5 - cy / cw * 0.5) * innerHeight;
  return out;
}

const PRESS_COLOR = 0x3ef2ff;

export function createInput(canvas, stage, judge, opts = {}) {
  const target = opts.keyTarget || window;
  let enabled = true;
  const live = new Set();            // active pointerIds on canvas
  const layoutN = pickLayout(opts.keyLayout);
  const LAYOUT = KEY_LAYOUTS[layoutN];
  const SPAN = 12 / layoutN;
  const keyMap = new Map();          // code -> group index
  LAYOUT.keys.forEach((c, i) => keyMap.set(c, i));
  LAYOUT.alt.forEach((c, i) => keyMap.set(c, i));

  // key legend
  let legend = null, legendOn = false, hotTimer = 0, touched = false;
  const legendKeys = [];
  const glyphs = [], glyphState = [], glyphWant = new Array(8).fill('');   // upcoming-flick arrows per key
  const _pt = { x: 0, y: 0 };
  const zones = [], zoneHi = [], seps = [], lineStops = [];
  let gradZ = null, gradS = null, gradH = null;
  const quad = (cam, lx, a, b) => {
    // ground quad between lane edges a..b from ZONE_NEAR to ZONE_FAR, as an SVG points string
    let out = '';
    projectToScreen(cam, lx(a), ZONE_NEAR, _pt); out += _pt.x.toFixed(1) + ',' + _pt.y.toFixed(1) + ' ';
    projectToScreen(cam, lx(b), ZONE_NEAR, _pt); out += _pt.x.toFixed(1) + ',' + _pt.y.toFixed(1) + ' ';
    projectToScreen(cam, lx(b), ZONE_FAR, _pt); out += _pt.x.toFixed(1) + ',' + _pt.y.toFixed(1) + ' ';
    projectToScreen(cam, lx(a), ZONE_FAR, _pt); out += _pt.x.toFixed(1) + ',' + _pt.y.toFixed(1);
    return out;
  };
  const placeLegend = () => {
    const cam = stage && stage.camera; const lx = stage && typeof stage.laneToX === 'function' ? (l) => stage.laneToX(l) : null;
    if (!legend || !cam || !lx || !cam.matrixWorldInverse) return;
    try { cam.updateMatrixWorld(); } catch (_) { /* ok */ }
    projectToScreen(cam, 0, 0, _pt); const yLine = _pt.y;
    projectToScreen(cam, 0, ZONE_NEAR, _pt); const yNear = _pt.y;
    projectToScreen(cam, 0, ZONE_FAR, _pt); const yFar = _pt.y;
    // ground lines of constant z are horizontal on screen (no camera roll): one vertical gradient
    // in screen space serves every zone and separator; it peaks AT the judgment line
    for (const g of [gradZ, gradS, gradH]) { g.setAttribute('y1', yNear.toFixed(1)); g.setAttribute('y2', yFar.toFixed(1)); }
    const fLine = Math.max(0.02, Math.min(0.98, (yNear - yLine) / Math.max(1, yNear - yFar)));
    for (const st of lineStops) st.setAttribute('offset', fLine.toFixed(3));
    // separator half-width: ~0.7 px at the line, in lane units
    const pxPerLane = Math.abs(projectToScreen(cam, lx(1), 0, _pt).x - projectToScreen(cam, lx(0), 0, { x: 0, y: 0 }).x) || 60;
    const d = 0.7 / pxPerLane;
    for (let i = 0; i < layoutN; i++) {
      const q = quad(cam, lx, i * SPAN, (i + 1) * SPAN);
      zones[i].setAttribute('points', q); zoneHi[i].setAttribute('points', q);
      projectToScreen(cam, lx((i + 0.5) * SPAN), 0, _pt);
      legendKeys[i].style.left = _pt.x.toFixed(1) + 'px'; legendKeys[i].style.top = (yLine + 12).toFixed(1) + 'px';
      // separators are thin polygons (not lines) so the gradient stays valid on a vertical one
      if (i > 0) seps[i - 1].setAttribute('points', quad(cam, lx, i * SPAN - d, i * SPAN + d));
    }
  };
  const showLegend = (on) => {
    if (on === legendOn || typeof document === 'undefined') return;
    legendOn = on;
    if (on && !legend) {
      if (!document.getElementById('pl-keys-css')) { const st = document.createElement('style'); st.id = 'pl-keys-css'; st.textContent = LEGEND_CSS; document.head.appendChild(st); }
      legend = document.createElement('div'); legend.className = 'pl-keys';
      const svg = document.createElementNS(SVGNS, 'svg');
      const defs = document.createElementNS(SVGNS, 'defs');
      const mkGrad = (id, col, a0, a1) => {
        // 0 just under the line (a0) -> a1 at the line -> 0 up the approach
        const g = document.createElementNS(SVGNS, 'linearGradient');
        g.setAttribute('id', id); g.setAttribute('gradientUnits', 'userSpaceOnUse'); g.setAttribute('x1', '0'); g.setAttribute('x2', '0');
        [[0, a0], [0.2, a1], [1, 0]].forEach(([off, op], k) => {
          const st = document.createElementNS(SVGNS, 'stop');
          st.setAttribute('offset', String(off)); st.setAttribute('stop-color', col); st.setAttribute('stop-opacity', String(op));
          if (k === 1) lineStops.push(st);
          g.appendChild(st);
        });
        defs.appendChild(g); return g;
      };
      gradZ = mkGrad('plkZ', '#ffffff', 0.25, 1);
      gradS = mkGrad('plkS', '#d4f1ff', 0.3, 0.9);
      gradH = mkGrad('plkH', '#3ef2ff', 0.14, 0.3);   // held-key zone light
      svg.appendChild(defs);
      for (let i = 0; i < layoutN; i++) {
        const z = document.createElementNS(SVGNS, 'polygon');
        z.setAttribute('class', 'z'); z.setAttribute('fill', 'url(#plkZ)');
        z.setAttribute('fill-opacity', i % 2 ? '0.015' : '0.075');   // alternating key-zone tints
        svg.appendChild(z); zones.push(z);
        const h = document.createElementNS(SVGNS, 'polygon');      // held-key highlight
        h.setAttribute('class', 'zh'); h.setAttribute('fill', 'url(#plkH)');
        svg.appendChild(h); zoneHi.push(h);
      }
      for (let i = 1; i < layoutN; i++) {
        const sp = document.createElementNS(SVGNS, 'polygon');
        sp.setAttribute('class', 'sp'); sp.setAttribute('fill', 'url(#plkS)');
        svg.appendChild(sp); seps.push(sp);
      }
      legend.appendChild(svg);
      for (let i = 0; i < layoutN; i++) {
        const b = document.createElement('b'); b.textContent = LAYOUT.labels[i];
        const g = document.createElement('i'); b.appendChild(g); glyphs.push(g); glyphState.push('');
        legend.appendChild(b); legendKeys.push(b);
      }
      document.body.appendChild(legend);
    }
    if (on) placeLegend();
    if (legend) legend.classList.toggle('on', on);
  };
  // raise the legend to full strength, then let it settle back to the faint guide
  const heatLegend = (ms) => {
    if (!legend) return;
    legend.classList.add('hot');
    if (hotTimer) clearTimeout(hotTimer);
    hotTimer = ms > 0 ? setTimeout(() => { hotTimer = 0; if (legend && !keyDown.size) legend.classList.remove('hot'); }, ms) : 0;
  };
  const legendWanted = () => !touched && !(judge && judge.autoplay) && fine;
  let fine = false;
  try { fine = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches && !opts.noKeyIntro; } catch (_) { /* no matchMedia */ }
  // after main.js has re-fitted the camera for the new size (its own resize runs on the next frame)
  const onResize = () => { if (legendOn) requestAnimationFrame(() => requestAnimationFrame(placeLegend)); };
  const markKey = (i, dn) => {
    if (!legend || i == null) return;
    if (legendKeys[i]) legendKeys[i].classList.toggle('dn', dn);
    if (zoneHi[i]) zoneHi[i].classList.toggle('dn', dn);
  };
  // preallocated fake events per key code
  const keyEv = new Map();
  const keyDown = new Map();         // code -> true
  let modDown = 0;                   // count of Space/Shift keys held
  let usedKeys = false;

  if (canvas && canvas.style) { canvas.style.touchAction = 'none'; canvas.style.userSelect = 'none'; canvas.style.webkitUserSelect = 'none'; }

  const sh = () => (canvas && canvas.clientHeight) || window.innerHeight || 900;
  const toLane = (x, y) => {
    try { const l = stage && stage.screenToLane ? stage.screenToLane(x, y) : NaN; return Number.isFinite(l) ? l : NaN; }
    catch (e) { return NaN; }
  };
  const flash = (lane, width) => {
    if (!stage || typeof stage.flashLane !== 'function') return;
    try { stage.flashLane(lane, width, PRESS_COLOR); } catch (e) { /* visual only */ }
  };

  // ---------- pointer ----------
  const onDown = (e) => {
    if (!enabled) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    if (e.pointerType === 'touch' || e.pointerType === 'pen') { touched = true; if (legendOn) showLegend(false); }
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ok */ }
    const lane = toLane(e.clientX, e.clientY);
    if (!Number.isFinite(lane)) return;
    // touch on a small screen (portrait phone): a finger covers more than a sub-lane, so the contact
    // gets a half-span that keeps a width-2 note's hit zone (with the judge's reach) >= ~64 px
    if (e.pointerType === 'touch') {
      const l2 = toLane(e.clientX + (lane < 6 ? 12 : -12), e.clientY), d = Number.isFinite(l2) ? Math.abs(l2 - lane) : 0;
      if (d > 1e-3) { const ppl = 12 / d; e.span = Math.max(0, Math.min(0.5, (64 / ppl - 3) / 2)); }
    }
    live.add(e.pointerId);
    judge.screenHeight = sh();
    judge.handlePointerDown(e, lane);
    const start = Math.max(0, Math.min(10, Math.round(lane) - 1));
    flash(start, 2);
  };
  const onMove = (e) => {
    if (!live.has(e.pointerId) || !enabled) return;
    // feed every hardware sample (rAF-aligned pointermove hides most of a fast flick); only the
    // newest one needs the lane raycast
    const co = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
    if (co && co.length > 1) for (let i = 0; i < co.length - 1; i++) judge.handlePointerMove(co[i], NaN);
    judge.handlePointerMove(e, toLane(e.clientX, e.clientY));
  };
  const onUp = (e) => {
    if (!live.has(e.pointerId)) return;
    live.delete(e.pointerId);
    judge.handlePointerUp(e, toLane(e.clientX, e.clientY));
  };
  const onCtx = (e) => e.preventDefault();

  // ---------- keyboard ----------
  const evFor = (code, i) => {
    let ev = keyEv.get(code);
    if (!ev) { const g = keyGroupLane(i, layoutN); ev = { pointerId: 'key:' + code, span: g.span, lane: g.center, keyboard: true, timeStamp: 0 }; keyEv.set(code, ev); }
    return ev;
  };
  const isTyping = (e) => {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  };
  const onKeyDown = (e) => {
    if (!enabled || isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    const code = e.code;
    if (FLICK_KEYS[code] || code === 'ShiftLeft' || code === 'ShiftRight') {
      e.preventDefault();
      if (e.repeat) return;
      if (FLICK_KEYS[code]) {
        // flick with every lane key currently held (judge ignores those with nothing to flick)
        for (const c of keyDown.keys()) { const kev = evFor(c, keyMap.get(c)); kev.timeStamp = e.timeStamp; judge.handleSwipe(kev.pointerId, FLICK_KEYS[code], kev); }
      }
      if (code === 'Space' || code === 'ShiftLeft' || code === 'ShiftRight') modDown++;
      return;
    }
    const i = keyMap.get(code);
    if (i === undefined) return;
    e.preventDefault();
    if (e.repeat || keyDown.has(code)) return;
    keyDown.set(code, true);
    usedKeys = true;
    touched = false;
    if (!legendOn) showLegend(true);
    heatLegend(0);
    markKey(i, true);
    const ev = evFor(code, i);
    ev.timeStamp = e.timeStamp;          // judge maps it to song time (lag-compensated)
    judge.handlePointerDown(ev, ev.lane);
    if (modDown > 0) judge.handleSwipe(ev.pointerId, 'any', ev);
    const a = Math.floor(i * SPAN), b = Math.ceil((i + 1) * SPAN);
    flash(a, b - a);
  };
  const onKeyUp = (e) => {
    const code = e.code;
    if (code === 'Space' || code === 'ShiftLeft' || code === 'ShiftRight') { modDown = Math.max(0, modDown - 1); return; }
    if (!keyDown.has(code)) return;
    keyDown.delete(code);
    markKey(keyMap.get(code), false);
    if (!keyDown.size) heatLegend(1500);
    const ev = keyEv.get(code);
    ev.timeStamp = e.timeStamp;
    judge.handlePointerUp(ev, ev.lane);
  };

  const releaseAll = () => {
    for (const code of keyDown.keys()) { const ev = keyEv.get(code); ev.timeStamp = performance.now(); judge.handlePointerUp(ev, ev.lane); markKey(keyMap.get(code), false); }
    keyDown.clear(); modDown = 0;
    for (const id of live) judge.handlePointerUp({ pointerId: id }, NaN);
    live.clear();
  };
  const onVis = () => { if (document.hidden) releaseAll(); };

  canvas.addEventListener('pointerdown', onDown, { passive: false });
  canvas.addEventListener('pointermove', onMove, { passive: true });
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('lostpointercapture', onUp);
  canvas.addEventListener('contextmenu', onCtx);
  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', releaseAll);
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVis);

  try { if (new URLSearchParams(location.search).get('keylegend') === '1') requestAnimationFrame(() => showLegend(true)); } catch (_) { /* debug only */ }
  // keyboard/mouse devices: the key map stays on as a faint guide for the whole song; the first 8 s
  // of a song start it at full strength
  let introTimer = 0;
  let midSong = false;
  try { midSong = new URLSearchParams(location.search).has('t'); } catch (_) { /* no location */ }   // debug seek: not a song start
  if (legendWanted()) {
    requestAnimationFrame(() => {
      if (!enabled || !legendWanted()) return;
      showLegend(true);
      if (!midSong) heatLegend(8000);
    });
  }

  // Upcoming flicks (next 0.5 s) show their direction as a small arrow above the key that plays them,
  // so keyboard players know in advance which modifier to reach for (Space = any, arrows = that way).
  // Allocation-free: scans the judge's item list from its cursor; DOM only touched on change.
  const ARROW = { up: '↑', left: '←', right: '→' };
  const FLICK_LOOK = 0.5;
  function update(songTime) {
    if (!legendOn || !glyphs.length || !judge || !judge.items) return;
    for (let i = 0; i < layoutN; i++) glyphWant[i] = '';
    const items = judge.items;
    for (let i = judge._cursor || 0; i < items.length; i++) {
      const it = items[i];
      if (it.time > songTime + FLICK_LOOK) break;
      if (!it.flick || it.state === 2 || it.time < songTime - 0.12) continue;
      const g = Math.max(0, Math.min(layoutN - 1, Math.floor((it.lane + it.width / 2) / SPAN)));
      if (!glyphWant[g]) glyphWant[g] = (ARROW[it.dir] || '↑') + (it.critical ? 'c' : '');
    }
    for (let i = 0; i < layoutN; i++) {
      const w = glyphWant[i];
      if (w === glyphState[i]) continue;
      glyphState[i] = w;
      const el = glyphs[i];
      if (w) { el.textContent = w[0]; el.className = w.length > 1 ? 'on c' : 'on'; } else el.className = '';
    }
  }

  return {
    update,
    keyGroups: LAYOUT.keys,
    keyLayout: layoutN,
    showKeyLegend: (on = true) => showLegend(!!on),
    setEnabled(v) {
      enabled = !!v;
      if (!enabled) { releaseAll(); if (legendOn) showLegend(false); } else if (legendWanted() || usedKeys) showLegend(true);
    },
    get enabled() { return enabled; },
    releaseAll,
    dispose() {
      releaseAll();
      if (introTimer) { clearTimeout(introTimer); introTimer = 0; }
      if (hotTimer) { clearTimeout(hotTimer); hotTimer = 0; }
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('lostpointercapture', onUp);
      canvas.removeEventListener('contextmenu', onCtx);
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseAll);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVis);
      if (legend) { legend.remove(); legend = null; legendKeys.length = 0; glyphs.length = 0; glyphState.length = 0; zones.length = 0; zoneHi.length = 0; seps.length = 0; lineStops.length = 0; legendOn = false; }
      const st = typeof document !== 'undefined' && document.getElementById('pl-keys-css'); if (st) st.remove();
    },
  };
}

export default createInput;
