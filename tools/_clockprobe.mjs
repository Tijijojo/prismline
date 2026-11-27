// node tools/_clockprobe.mjs — clock stress trace (audio engineer probe)
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('[pageerror] ' + e.message));
  await page.goto(`http://localhost:${port}/dev/audio.html?song=0`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 120000 });
  console.log('report stress', JSON.stringify(await page.evaluate(() => window.__report.clock.stress)));
  const tr = await page.evaluate(async () => {
    const engine = window.__engine; const buf = (await import('/src/audio/music.js')).SONGS[0].buffer;
    engine.play(buf, 10); const S = []; const t0 = performance.now(); let susp = false, n = 0;
    await new Promise((done) => { const f = () => { const el = performance.now() - t0;
      if (n % 9 === 4) { const b = performance.now(); while (performance.now() - b < 90) {} }
      if (!susp && el > 450) { susp = true; engine.ctx.suspend().then(() => setTimeout(() => engine.ctx.resume(), 250)); }
      n++; const st = engine.songTime, raw = engine.rawSongTime; S.push([Math.round(performance.now() - t0), +(st * 1000).toFixed(1), +((raw - st) * 1000).toFixed(1), engine.ctx.state[0], engine._stallAt >= 0 ? 'S' : '']);
      if (performance.now() - t0 < 1500) requestAnimationFrame(f); else done(); }; requestAnimationFrame(f); });
    engine.stop(); return S;
  });
  console.log(tr.map((x) => x.join(' ')).join('\n'));
} finally { await browser.close(); srv.close(); }
