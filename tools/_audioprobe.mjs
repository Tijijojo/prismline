// node tools/_audioprobe.mjs [query] [out.json] — loads dev/audio.html, dumps window.__report (audio engineer probe)
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs'; import { writeFileSync } from 'node:fs';
const [, , query = '', out = 'shots/work/audio/report.json'] = process.argv;
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage(); const errs = [];
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  page.on('pageerror', e => errs.push('[pageerror] ' + e.message));
  await page.goto(`http://localhost:${port}/dev/audio.html?${query}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 120000 });
  const r = await page.evaluate(() => window.__report);
  writeFileSync(out, JSON.stringify(r, null, 1));
  for (const s of r.songs) console.log(s.id, 'lufs', s.lufs, 'lim', s.maxGRdb, s.limitedPct + '%', 'secs', s.sections.map((x) => x.name + ' ' + x.lu).join(' | '), '\n  stems', JSON.stringify(s.stemsDb), 'ms', s.ms);
  console.log('bands', JSON.stringify(r.bands));
  console.log('previews', JSON.stringify(r.previews.map((p) => [p.id, p.ms, p.own, p.lufs])), 'main', JSON.stringify(r.mainThread));
  console.log('clock', JSON.stringify(r.clock));
  console.log("tiers", JSON.stringify(r.tiers), "hitLoud", JSON.stringify(r.hitLoudness)); console.log("hits", JSON.stringify(r.hitSounds), 'selfCheck', r.selfCheck.ok, r.selfCheck.problems.length, r.selfCheck.warnings.slice(0, 5));
  errs.forEach((e) => console.log('ERR', e));
} finally { await browser.close(); srv.close(); }
