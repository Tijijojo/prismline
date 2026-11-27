// node tools/probe.mjs "<query>" "<js expression>" [waitMs] [WxH] — evaluates an expression in the page after __ready
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const [, , query = 'scene=title', expr = '1', waitMs = '500', size = '1600x900'] = process.argv;
const [W, H] = size.split('x').map(Number);
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new',
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage(); await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  page.on('console', m => console.log(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', e => console.log('[pageerror] ' + e.message));
  const [pg, q] = query.includes('@') ? query.split('@') : ['index.html', query];
  await page.goto(`http://localhost:${port}/${pg}?${q}`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction('window.__ready === true', { timeout: 60000 }).catch(() => console.log('never ready'));
  await new Promise(r => setTimeout(r, +waitMs));
  console.log(JSON.stringify(await page.evaluate(expr), null, 1));
} finally { await browser.close(); srv.close(); }
