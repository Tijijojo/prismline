// PRISMLINE — title-screen attract stage (owner: ui). A real perspective lane trapezoid drawn on a 2D canvas:
// every note, hold band and light column is projected through the same lane geometry, so nothing floats.
// 6 lanes, 150 BPM house tempo, a 12-beat loop (4.8 s): taps, a wide tap, one hold, a flick, a critical.
// Hits fire v2 vertical light columns (additive, 0.9 white core, type-tinted falloff) + crisp sparkles.
// Zero per-frame allocation: gradients / column sprites are built on resize, hits + sparks are pooled.

const BEAT = 0.4, LOOP = 12 * BEAT, APP = 1.6; // approach time (s): a note crosses the floor in 4 beats
const LANES = 6, NZ = 0.04; // note thickness in normalised depth
// [beat, lane, width, kind, endBeat]  kind: 0 tap, 1 hold, 2 flick, 3 critical
const PAT = [[0, 1, 1, 0], [1, 4, 1, 0], [2, 2, 2, 0], [3, 3, 2, 1, 6], [4.5, 0, 1, 0], [7, 0, 2, 2], [8, 2, 2, 3], [9, 4, 1, 0], [10, 1, 1, 0], [10.5, 3, 1, 0]];
const STILL = LOOP + 1.95; // reduced-motion still frame: hold sustained, a tap column just fired, flick + critical approaching
const COL = [[62, 242, 255], [93, 255, 196], [255, 90, 122], [255, 207, 74]];
const FILL = ['#3ef2ff', '#5dffc4', '#ff5a7a', '#ffcf4a'];

function colSprite(c) {
  // 128 x 512: horizontal profile (18px-class core) x vertical fade, pre-multiplied for 'lighter'
  const w = 128, hgt = 512, cv = document.createElement('canvas'); cv.width = w; cv.height = hgt;
  const g = cv.getContext('2d');
  const hz = g.createLinearGradient(0, 0, w, 0), rgb = `${c[0]},${c[1]},${c[2]}`;
  // broad plateau (the column reads as wide as its note), a bright white core, soft tinted falloff
  hz.addColorStop(0, `rgba(${rgb},0)`); hz.addColorStop(.14, `rgba(${rgb},.08)`); hz.addColorStop(.28, `rgba(${rgb},.34)`);
  hz.addColorStop(.4, `rgba(${rgb},.72)`); hz.addColorStop(.47, 'rgba(255,255,255,.92)'); hz.addColorStop(.53, 'rgba(255,255,255,.92)');
  hz.addColorStop(.6, `rgba(${rgb},.72)`); hz.addColorStop(.72, `rgba(${rgb},.34)`); hz.addColorStop(.86, `rgba(${rgb},.08)`); hz.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = hz; g.fillRect(0, 0, w, hgt);
  const vt = g.createLinearGradient(0, hgt, 0, 0);
  vt.addColorStop(0, 'rgba(0,0,0,1)'); vt.addColorStop(.35, 'rgba(0,0,0,.8)'); vt.addColorStop(1, 'rgba(0,0,0,0)');
  g.globalCompositeOperation = 'destination-in'; g.fillStyle = vt; g.fillRect(0, 0, w, hgt);
  return cv;
}

export function createTitleStage(canvas) {
  const g = canvas.getContext('2d');
  const sprites = COL.map(colSprite);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let W = 0, H = 0, dpr = 1, cx = 0, hw = 0, yJ = 0, yH = 0, sF = 0, K = 3.2, colH = 0;
  let surf = null, railG = null, divG = null, judgeG = null, holdG = null;
  let raf = 0, t0 = 0, lastT = -1, running = false;
  // per-note state: previous signed time-to-hit (for crossing detection)
  const prev = new Float32Array(PAT.length * 2).fill(1e9);
  // pooled hits (light columns) and sparks
  const HN = 16, hits = { t: new Float64Array(HN), x: new Float32Array(HN), w: new Float32Array(HN), k: new Uint8Array(HN), on: new Uint8Array(HN), i: 0 };
  const SN = 96, sp = { x: new Float32Array(SN), y: new Float32Array(SN), vx: new Float32Array(SN), vy: new Float32Array(SN), t: new Float64Array(SN), k: new Uint8Array(SN), on: new Uint8Array(SN), i: 0 };

  // projection: lane x in [-1, 1], depth z in [0 (judge), 1 (far)]
  const sOf = z => 1 / (1 + K * z);
  const px = (x, z) => cx + x * hw * sOf(z);
  const py = z => yH + (yJ - yH) * sOf(z);
  const laneX = l => -1 + l * 2 / LANES;

  function resize() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(1.5, devicePixelRatio || 1);
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const portrait = W / H < .8, short = H < 500;
    cx = W / 2;
    hw = portrait ? W * .46 : Math.min(W * .3, H * .62);
    yJ = H * (short ? .95 : portrait ? .9 : .925);
    const yFar = H * (short ? .75 : portrait ? .71 : .735);
    sF = sOf(1); yH = (yFar - yJ * sF) / (1 - sF);
    colH = H * (short ? .5 : .46);
    surf = g.createLinearGradient(0, yFar, 0, yJ);
    surf.addColorStop(0, 'rgba(20,16,51,0)'); surf.addColorStop(.5, 'rgba(20,16,51,.45)'); surf.addColorStop(1, 'rgba(26,20,64,.72)');
    divG = g.createLinearGradient(0, yFar, 0, yJ);
    divG.addColorStop(0, 'rgba(255,255,255,0)'); divG.addColorStop(.6, 'rgba(255,255,255,.09)'); divG.addColorStop(1, 'rgba(255,255,255,.16)');
    railG = g.createLinearGradient(0, yFar, 0, yJ);
    railG.addColorStop(0, 'rgba(180,200,255,0)'); railG.addColorStop(.5, 'rgba(180,200,255,.28)'); railG.addColorStop(1, 'rgba(200,220,255,.6)');
    // hold band: translucent mint, .45 at the head (near) fading to .18 toward the tail (far)
    holdG = g.createLinearGradient(0, yJ, 0, yFar);
    holdG.addColorStop(0, 'rgba(93,255,196,.45)'); holdG.addColorStop(1, 'rgba(93,255,196,.18)');
    judgeG = g.createLinearGradient(cx - hw, 0, cx + hw, 0);
    judgeG.addColorStop(0, 'rgba(62,242,255,.5)'); judgeG.addColorStop(.5, '#ffffff'); judgeG.addColorStop(1, 'rgba(255,79,216,.5)');
    if (!running) { if (reduce.matches) still(); else draw(lastT < 0 ? 0 : lastT); }
  }

  function quad(x0, x1, z0, z1) {
    const s0 = sOf(z0), s1 = sOf(z1), y0 = yH + (yJ - yH) * s0, y1 = yH + (yJ - yH) * s1;
    g.beginPath(); g.moveTo(cx + x0 * hw * s0, y0); g.lineTo(cx + x1 * hw * s0, y0); g.lineTo(cx + x1 * hw * s1, y1); g.lineTo(cx + x0 * hw * s1, y1); g.closePath();
  }
  function spawnHit(t, lane, w, k) {
    const i = hits.i; hits.i = (i + 1) % HN;
    hits.t[i] = t; hits.x[i] = px(laneX(lane + w / 2), 0); hits.w[i] = w * 2 / LANES * hw; hits.k[i] = k; hits.on[i] = 1;
    // 6 crisp sparks thrown up from the hit point
    for (let n = 0; n < 6; n++) {
      const j = sp.i; sp.i = (j + 1) % SN;
      const a = -Math.PI / 2 + (n - 2.5) * .32 + Math.sin(t * 13.7 + n * 2.1) * .12, v = 160 + ((n * 53 + lane * 31) % 90) * 2.2;
      sp.x[j] = hits.x[i] + (n - 2.5) * hits.w[i] * .12; sp.y[j] = yJ; sp.vx[j] = Math.cos(a) * v * .55; sp.vy[j] = Math.sin(a) * v; sp.t[j] = t; sp.k[j] = k; sp.on[j] = 1;
    }
  }
  // signed seconds until a beat position is hit, wrapped to [-LOOP/2, LOOP/2)
  const until = (beat, tl) => { let d = beat * BEAT - tl; d -= Math.floor(d / LOOP + .5) * LOOP; return d; };

  function draw(t) {
    const tl = t % LOOP;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.globalCompositeOperation = 'source-over';
    // lane surface + dividers + rails
    quad(-1, 1, 0, 1); g.fillStyle = surf; g.fill();
    g.lineWidth = 1; g.strokeStyle = divG; g.beginPath();
    for (let l = 1; l < LANES; l++) { const x = laneX(l); g.moveTo(px(x, 0), yJ); g.lineTo(px(x, 1), py(1)); }
    g.stroke();
    g.lineWidth = 1.5; g.strokeStyle = railG; g.beginPath(); g.moveTo(px(-1, 0), yJ); g.lineTo(px(-1, 1), py(1)); g.moveTo(px(1, 0), yJ); g.lineTo(px(1, 1), py(1)); g.stroke();
    // beat lines sliding toward the judge line (very faint), every 2 beats
    g.lineWidth = 1;
    for (let b = 0; b < 3; b++) {
      const z = (((b * 2 * BEAT - tl) % (2 * BEAT * 3)) + 2 * BEAT * 3) % (2 * BEAT * 3) / APP;
      if (z <= 0 || z >= 1) continue;
      g.globalAlpha = .08 * (1 - z); g.strokeStyle = '#ffffff';
      g.beginPath(); g.moveTo(px(-1, z), py(z)); g.lineTo(px(1, z), py(z)); g.stroke();
    }
    g.globalAlpha = 1;
    // notes (back to front), fading in over the far 30% of the floor
    for (let n = PAT.length - 1; n >= 0; n--) {
      const p = PAT[n], k = p[3], x0 = laneX(p[1]) + .025, x1 = laneX(p[1] + p[2]) - .025;
      const d = until(p[0], tl), z = d / APP;
      g.globalAlpha = z > .7 ? Math.max(0, (1 - z) / .3) : 1;
      // crossing detection (skipped when the clock jumps)
      if (running && prev[n * 2] > 0 && d <= 0 && prev[n * 2] - d < .5) spawnHit(t, p[1], p[2], k);
      prev[n * 2] = d;
      if (k === 1) {
        const de = until(p[4], tl), ze = de / APP;
        if (running && prev[n * 2 + 1] > 0 && de <= 0 && prev[n * 2 + 1] - de < .5) spawnHit(t, p[1], p[2], 1);
        prev[n * 2 + 1] = de;
        const za = Math.max(0, z), zb = Math.min(1, ze);
        if (ze > 0 && z < 1 && za < zb) {
          // bold translucent band with bright edges
          // bold translucent band: vertical gradient body, a faint inner core, 2px bright edges
          quad(x0 + .01, x1 - .01, za, zb); g.fillStyle = holdG; g.fill();
          quad(x0 + .07, x1 - .07, za, zb); g.fillStyle = 'rgba(201,255,240,.07)'; g.fill();
          g.lineWidth = 2; g.strokeStyle = '#c9fff0'; g.beginPath();
          g.moveTo(px(x0 + .01, za), py(za)); g.lineTo(px(x0 + .01, zb), py(zb)); g.moveTo(px(x1 - .01, za), py(za)); g.lineTo(px(x1 - .01, zb), py(zb)); g.stroke();
          if (z <= 0) { // being held: a thin bright hairline where the band meets the judge line
            g.fillStyle = 'rgba(233,255,247,.85)'; g.fillRect(px(x0 + .01, 0), yJ - 3, px(x1 - .01, 0) - px(x0 + .01, 0), 2);
          }
        }
        if (z > 0 && z < 1) { quad(x0, x1, z, z + NZ); g.fillStyle = FILL[1]; g.fill(); g.lineWidth = 1; g.strokeStyle = 'rgba(255,255,255,.9)'; g.stroke(); }
        if (ze > 0 && ze < 1) { // tail: a thin translucent cap line, not a plate
          g.lineWidth = 2; g.strokeStyle = 'rgba(201,255,240,.7)'; g.beginPath(); g.moveTo(px(x0 + .01, ze), py(ze)); g.lineTo(px(x1 - .01, ze), py(ze)); g.stroke();
        }
        g.globalAlpha = 1; continue;
      }
      if (z <= 0 || z >= 1) continue;
      quad(x0, x1, z, z + NZ); g.fillStyle = FILL[k]; g.fill();
      g.lineWidth = 1; g.strokeStyle = 'rgba(255,255,255,.9)'; g.stroke();
      if (k === 2) { // flick arrow: a flat triangle standing above the note
        const s = sOf(z), xm = px((x0 + x1) / 2, z), yt = py(z + NZ), aw = hw * .07 * s, ah = hw * .075 * s;
        g.beginPath(); g.moveTo(xm, yt - ah - 2 * s); g.lineTo(xm + aw, yt - 2 * s); g.lineTo(xm - aw, yt - 2 * s); g.closePath(); g.fillStyle = FILL[2]; g.fill();
        g.strokeStyle = 'rgba(255,255,255,.9)'; g.stroke();
      }
    }
    g.globalAlpha = 1;
    // judge line: crisp 2px prism-white line with a thin cyan under-glow
    g.fillStyle = 'rgba(62,242,255,.18)'; g.fillRect(cx - hw - 6, yJ - 4, hw * 2 + 12, 8);
    g.fillStyle = judgeG; g.fillRect(cx - hw - 6, yJ - 1, hw * 2 + 12, 2);
    // additive light: columns, hold sustain, sparks
    g.globalCompositeOperation = 'lighter';
    for (let n = 0; n < PAT.length; n++) { // sustained hold column (breathing on the beat)
      const p = PAT[n]; if (p[3] !== 1) continue;
      const d = until(p[0], tl), de = until(p[4], tl);
      if (d <= 0 && de > 0) {
        const ph = (((tl / BEAT) % 1) + 1) % 1, a = .55 + .25 * Math.pow(1 - ph, 2), ww = Math.max(96, p[2] * 2 / LANES * hw * 1.2);
        g.globalAlpha = a; g.drawImage(sprites[1], px(laneX(p[1] + p[2] / 2), 0) - ww / 2, yJ - colH * .85, ww, colH * .85);
      }
    }
    for (let i = 0; i < HN; i++) {
      if (!hits.on[i]) continue;
      // big v2 light column: 1.2x the note width, rises over 500ms (expo-out), then decays over 700ms
      const age = t - hits.t[i]; if (age < 0 || age > 1.2) { hits.on[i] = 0; continue; }
      const r = Math.min(1, age / .5), grow = 1 - Math.pow(2, -10 * r), dk = age < .5 ? 0 : (age - .5) / .7;
      const a = (age < .04 ? age / .04 : 1) * (dk > 0 ? Math.pow(1 - dk, 1.8) * .85 + .15 * (1 - dk) : 1);
      const ww = Math.max(72, hits.w[i] * 1.2) * (1 - .3 * dk), hh = colH * (.3 + .7 * grow) * (1 + .04 * dk);
      g.globalAlpha = a; g.drawImage(sprites[hits.k[i]], hits.x[i] - ww / 2, yJ - hh, ww, hh);
      // flash on the judge line, the width of the note
      g.globalAlpha = a * .9 * (1 - r * .6); g.fillStyle = FILL[hits.k[i]]; g.fillRect(hits.x[i] - hits.w[i] / 2, yJ - 2, hits.w[i], 4);
    }
    for (let j = 0; j < SN; j++) {
      if (!sp.on[j]) continue;
      const age = t - sp.t[j]; if (age < 0 || age > .6) { sp.on[j] = 0; continue; }
      const x = sp.x[j] + sp.vx[j] * age, y = sp.y[j] + sp.vy[j] * age + 260 * age * age, r = 3.2 * (1 - age / .6) + .6;
      g.globalAlpha = 1 - age / .6; g.fillStyle = age < .12 ? '#ffffff' : FILL[sp.k[j]];
      g.beginPath(); g.moveTo(x, y - r * 1.6); g.lineTo(x + r, y); g.lineTo(x, y + r * 1.6); g.lineTo(x - r, y); g.closePath(); g.fill();
    }
    g.globalAlpha = 1; g.globalCompositeOperation = 'source-over';
  }

  // still frame: simulate the last 0.8 s so the columns / sparks of recent hits are present
  function still() {
    running = true; prev.fill(1e9); hits.on.fill(0); sp.on.fill(0);
    for (let t = STILL - .8; t < STILL; t += 1 / 60) draw(t);
    running = false; draw(STILL);
  }
  function frame(now) {
    if (!running) return;
    if (!t0) t0 = now;
    const t = (now - t0) / 1000;
    lastT = t; draw(t);
    raf = requestAnimationFrame(frame);
  }
  const onResize = () => resize();
  return {
    start() {
      addEventListener('resize', onResize);
      resize();
      if (reduce.matches) { running = false; still(); return; }
      if (running) return;
      running = true; t0 = 0; prev.fill(1e9); hits.on.fill(0); sp.on.fill(0);
      raf = requestAnimationFrame(frame);
    },
    stop() { running = false; cancelAnimationFrame(raf); raf = 0; removeEventListener('resize', onResize); },
  };
}
