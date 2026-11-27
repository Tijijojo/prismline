// node tools/_mtprofile.mjs [ms] — CPU-profiles the MAIN thread of dev/audio.html for the first [ms] ms (audio probe)
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const [, , ms = '2500'] = process.argv;
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage(); const cdp = await page.target().createCDPSession();
  await page.evaluateOnNewDocument(() => { window.__gaps = []; let last = performance.now(); (function f() { const n = performance.now(); if (n - last > 30) window.__gaps.push([Math.round(last), Math.round(n - last)]); last = n; requestAnimationFrame(f); })(); });
  await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start');
  await page.goto(`http://localhost:${port}/dev/audio.html`, { waitUntil: 'load' });
  await new Promise((r) => setTimeout(r, +ms));
  const { profile } = await cdp.send('Profiler.stop');
  const gaps = await page.evaluate(() => window.__gaps);
  console.log('gaps', JSON.stringify(gaps));
  // per-sample timeline: find the longest contiguous non-idle stretches and their top self functions
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const name = (n) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}`;
  let t = profile.startTime; const runs = []; let cur = null;
  profile.samples.forEach((id, i) => {
    t += profile.timeDeltas[i]; const n = byId.get(id); const idle = n.callFrame.functionName === '(idle)';
    if (!idle) { if (!cur) cur = { t0: t, t1: t, self: new Map() }; cur.t1 = t; const k = name(n); cur.self.set(k, (cur.self.get(k) || 0) + profile.timeDeltas[i]); }
    else if (cur && t - cur.t1 > 2000) { runs.push(cur); cur = null; }
  });
  if (cur) runs.push(cur);
  runs.sort((a, b) => (b.t1 - b.t0) - (a.t1 - a.t0));
  for (const r of runs.slice(0, 6)) {
    console.log(`run ${((r.t0 - profile.startTime) / 1000).toFixed(0)}ms +${((r.t1 - r.t0) / 1000).toFixed(1)}ms`);
    [...r.self].sort((a, b) => b[1] - a[1]).slice(0, 6).forEach(([k, v]) => console.log('   ', (v / 1000).toFixed(1), k));
  }
} finally { await browser.close(); srv.close(); }
