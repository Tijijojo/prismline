// node tools/_clockstress.mjs — audio engineer probe: per-frame clock samples under main-thread stress
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('[pageerror] ' + e.message));
  await page.goto(`http://localhost:${port}/dev/audio.html?song=0`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 120000 });
  const r = await page.evaluate(async () => {
    const engine = window.__engine; const { SONGS, renderSong } = await import('../src/audio/music.js');
    const out = [];
    for (let rep = 0; rep < 3; rep++) {
      engine.play(SONGS[0].buffer, 10); engine.clockStats.stalls = 0; renderSong(SONGS[1 + rep], engine.ctx, { cache: false });
      const S = []; const t0 = performance.now(); let susp = false, n = 0;
      await new Promise((done) => { const f = () => { const el = performance.now() - t0;
        if (n % 9 === 4) { const b = performance.now(); while (performance.now() - b < 90) {} }
        if (!susp && el > 450) { susp = true; engine.ctx.suspend().then(() => setTimeout(() => engine.ctx.resume(), 250)); }
        n++; const st = engine.songTime, raw = engine.rawSongTime; S.push([+(performance.now() - t0).toFixed(1), +((st - raw) * 1000).toFixed(2), engine.ctx.state[0], +(st * 1000).toFixed(1)]);
        if (performance.now() - t0 < 1500) requestAnimationFrame(f); else done(); }; requestAnimationFrame(f); });
      engine.stop();
      const last = S[S.length - 1]; out.push({ worst: true ? S.filter((s, i) => Math.abs(s[1]) > 4).map((s, i, a) => [s[0], s[1], s[2], i ? +(s[3] - a[i - 1][3] - (s[0] - a[i - 1][0])).toFixed(1) : 0]) : [], rate: ((last[3] - S[0][3]) / (last[0] - S[0][0])).toFixed(4), stalls: engine.clockStats.stalls });
    }
    return out;
  });
  console.log(JSON.stringify(r, null, 0));
} finally { await browser.close(); srv.close(); }
