// node tools/_longtask.mjs [query] — loads dev/audio.html, records long tasks + rAF gaps + music.js main-thread marks
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const [, , query = ''] = process.argv;
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => {
    window.__lt = []; window.__gaps = []; const t0 = performance.now();
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lt.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true });
    let last = performance.now(); (function f() { const n = performance.now(); if (n - last > 30) window.__gaps.push([Math.round(last), Math.round(n - last)]); last = n; requestAnimationFrame(f); })();
  });
  page.on('console', (m) => { const t = m.text(); if (t.startsWith('[mt]')) console.log(t); });
  await page.goto(`http://localhost:${port}/dev/audio.html?${query}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 180000 });
  const r = await page.evaluate(() => ({ lt: window.__lt, gaps: window.__gaps, mt: window.__report.mainThread, pv: window.__report.previews.map((p) => [p.id, p.ms, p.own]) }));
  console.log(JSON.stringify(r));
} finally { await browser.close(); srv.close(); }
