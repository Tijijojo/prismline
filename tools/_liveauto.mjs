// node tools/_liveauto.mjs <song> [seconds] [WxH] — live (non-freeze) autoplay timing check
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const [, , song = '0', secs = '20', size = '1600x900'] = process.argv;
const [W, H] = size.split('x').map(Number);
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new',
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const errs = [];
try {
  const page = await browser.newPage(); await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) errs.push(m.text()); });
  page.on('pageerror', e => errs.push('[pageerror] ' + e.message));
  await page.goto(`http://localhost:${port}/index.html?scene=play&song=${song}&diff=expert&auto=1&mute=1`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 60000 });
  await page.evaluate(() => {
    const g = window.__game; window.__log = { judge: [], burst: [], frames: 0 };
    const sTime = () => g.engine.songTime;
    window.__tv = []; const nu = g.notes.update.bind(g.notes); g.notes.update = (tv) => { window.__tv.push(tv); return nu(tv); };
    g.judge.on('judge', e => window.__log.judge.push({ g: e.grade, off: e.offsetMs, t: e.time, now: sTime(), age: e.age, kind: e.kind, f: window.__tv.length }));
    const ob = g.effects.burst.bind(g.effects);
    g.effects.burst = (x, ...a) => { window.__log.burst.push({ x, now: sTime() }); return ob(x, ...a); };
  });
  const half = (+secs) * 500;
  await new Promise(r => setTimeout(r, half));
  await page.screenshot({ path: `shots/final2/live${song}-mid${W < 1000 ? '-m' : ''}.png` });
  await new Promise(r => setTimeout(r, half));
  const res = await page.evaluate(() => {
    const L = window.__log, j = L.judge;
    const grades = {}; j.forEach(e => grades[e.g] = (grades[e.g] || 0) + 1);
    const lag = j.map(e => (e.now - e.t) * 1000);
    const drawLag = j.map(e => (window.__tv[e.f] - e.t) * 1000).filter(v => !isNaN(v));
    const offs = j.map(e => e.off || 0);
    const st = a => a.length ? { min: Math.min(...a).toFixed(1), max: Math.max(...a).toFixed(1), mean: (a.reduce((s, v) => s + v, 0) / a.length).toFixed(1) } : null;
    return { n: j.length, grades, offsetMs: st(offs), fireLagMs: st(lag), drawnNoteTimeMinusNoteMs: st(drawLag), bursts: L.burst.length, songTime: window.__game.engine.songTime, errors: window.__errors };
  });
  console.log(JSON.stringify(res)); if (errs.length) console.log(errs.join('\n'));
} finally { await browser.close(); srv.close(); }
