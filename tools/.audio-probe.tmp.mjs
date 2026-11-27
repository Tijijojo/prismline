import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 900 });
  page.on('console', m => { if (m.type() !== 'warn' || !m.text().startsWith('AUDIO_REPORT')) console.log(`[${m.type()}] ${m.text().slice(0, 400)}`); });
  page.on('pageerror', e => console.log('[pageerror] ' + e.message));
  await page.goto(`http://localhost:${port}/dev/audio.html?${process.argv[2] || ''}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 180000 }).catch(() => console.log('never ready'));
  const r = await page.evaluate(() => window.__report);
  for (const s of r.songs) console.log(s.id, JSON.stringify({ lufs: s.lufs, tp: s.truePeakDb, gr: s.maxGRdb, grPct: s.limitedPct, clip: s.clipPct, glue: s.glue.avgDb, sm: s.sideMidDb, ms: s.ms, main: s.mainMs, wstep: s.maxWorkerStepMs, worker: s.worker }), '\n  sec:', s.sections.map(x => x.name + ' ' + x.lu).join(', '), '\n  stems:', JSON.stringify(s.stemsDb), '\n  t:', JSON.stringify(s.timings), '\n  bands:', JSON.stringify(r.bands[s.id]));
  console.log('previews', JSON.stringify(r.previews)); console.log('main', JSON.stringify(r.mainThread));
  console.log('hit', JSON.stringify(r.hitSounds)); console.log('clock', JSON.stringify(r.clock)); console.log('sfx', JSON.stringify(r.sfx));
  console.log('selfCheck', r.selfCheck.ok, r.selfCheck.problems.length, r.selfCheck.warnings.length);
  await page.screenshot({ path: process.argv[3] || 'shots/work/audio/probe.png', fullPage: true });
} finally { await browser.close(); srv.close(); }
