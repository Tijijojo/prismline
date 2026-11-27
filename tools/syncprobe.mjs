// node tools/syncprobe.mjs [seconds=30] [song=0] [diff=expert]
// Audio-visual sync probe for REAL playback (not muted, not frozen, autoplay): every animation frame it
// logs engine.songTime (the smoothed visual clock the notes are drawn with) minus engine.rawSongTime (the
// audio output position) and the frame-to-frame step of that difference. A drifting visual clock would put
// notes visibly off the beat while freeze / autoplay shots still look perfect.
// Asserts: p99 |songTime - rawSongTime| < 8 ms and no frame-to-frame step > 16 ms (excluding the first
// 0.5 s while the output timestamp settles). Exit code 1 on failure.
import puppeteer from 'puppeteer-core';
import { startServer } from './serve.mjs';

const [secs = '30', song = '0', diff = 'expert'] = process.argv.slice(2);
const DUR = Math.max(3, +secs) * 1000;
const port = 8200 + Math.floor(Math.random() * 700);
const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--autoplay-policy=no-user-gesture-required'] });
let failed = false;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(`http://localhost:${port}/index.html?scene=play&song=${song}&diff=${diff}&auto=1`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true && window.__game && window.__game.engine && window.__game.engine.isPlaying', { timeout: 120000 });
  const res = await page.evaluate((DUR) => new Promise((done) => {
    const e = window.__game.engine, d = new Float64Array(20000);
    let n = 0; const t0 = performance.now();
    const f = () => {
      const el = performance.now() - t0;
      if (e.isPlaying && el > 500 && n < d.length) d[n++] = (e.songTime - e.rawSongTime) * 1000;
      if (el < DUR) requestAnimationFrame(f); else done(Array.from(d.subarray(0, n)));
    };
    requestAnimationFrame(f);
  }), DUR);
  const abs = res.map(Math.abs).sort((a, b) => a - b);
  const q = (p) => abs.length ? abs[Math.min(abs.length - 1, Math.floor(p * abs.length))] : NaN;
  let maxStep = 0; for (let i = 1; i < res.length; i++) maxStep = Math.max(maxStep, Math.abs(res[i] - res[i - 1]));
  const mean = res.reduce((a, b) => a + b, 0) / Math.max(1, res.length);
  console.log(`[syncprobe] frames ${res.length}  mean ${mean.toFixed(2)} ms  p50 ${q(0.5).toFixed(2)}  p99 ${q(0.99).toFixed(2)}  max ${q(1).toFixed(2)}  max step ${maxStep.toFixed(2)} ms`);
  if (!(q(0.99) < 8)) { failed = true; console.log('[syncprobe] FAIL: p99 >= 8 ms'); }
  if (!(maxStep <= 16)) { failed = true; console.log('[syncprobe] FAIL: frame step > 16 ms'); }
  if (errs.length) { failed = true; console.log('[syncprobe] console errors:\n  ' + errs.join('\n  ')); }
  if (!failed) console.log('[syncprobe] ok');
} finally { await browser.close(); srv.close(); }
process.exit(failed ? 1 : 0);
