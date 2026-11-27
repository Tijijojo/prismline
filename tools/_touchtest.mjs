// Touch smoke test: emulated iPad (touch), real play (no autoplay), taps every lane at the judge line for ~12 s.
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const port = 8999, srv = await startServer(port);
const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--autoplay-policy=no-user-gesture-required'] });
const p = await b.newPage(); const errs = [];
p.on('pageerror', e => errs.push(e.message));
await p.setViewport({ width: 1180, height: 820, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
await p.goto(`http://localhost:${port}/index.html?scene=play&song=3&diff=easy&mute=1`);
await p.waitForFunction('window.__ready === true', { timeout: 60000 });
const jy = await p.evaluate(() => { const g = window.__game; for (let y = innerHeight - 1; y > 0; y -= 4) { if (g.stage.screenToLane(innerWidth / 2, y) != null) return y - 8; } return innerHeight * 0.85; });
const t0 = Date.now(); let taps = 0;
while (Date.now() - t0 < 14000) {
  for (const fx of [0.3, 0.42, 0.5, 0.58, 0.7]) { await p.touchscreen.tap(1180 * fx, jy); taps++; }
  await new Promise(r => setTimeout(r, 60));
}
const st = await p.evaluate(() => { const s = window.__game.judge.stats; return JSON.stringify({ counts: s.counts || s, combo: s.maxCombo, score: s.score }); });
console.log('judge line y', jy, 'taps', taps, st, 'errors', errs);
await b.close(); srv.close();
