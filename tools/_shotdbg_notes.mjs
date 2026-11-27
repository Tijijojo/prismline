// node tools/shot.mjs "<query>" out.png [waitMs] [WxH]   (query may be "dev/page.html@a=1" to load another page)
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const [, , query = 'scene=title', out = 'shots/out.png', waitMs = '1500', size = '1600x900'] = process.argv;
const [W, H] = size.split('x').map(Number);
let srv = null; const port = 8200 + Math.floor(Math.random() * 700);
srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new',
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const errs = [];
try {
  const page = await browser.newPage(); await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  page.on('console', async m => { if (['error', 'warning'].includes(m.type())) { const a = await Promise.all(m.args().map(x => x.evaluate(v => v instanceof Error ? v.stack : String(v)).catch(()=>'?'))); errs.push('[' + m.type() + '] ' + m.text() + ' :: ' + a.join(' | ').slice(0, 1500)); } });
  page.on('pageerror', e => errs.push('[pageerror] ' + e.message));
  const [pg, q] = query.includes('@') ? query.split('@') : ['index.html', query];
  await page.goto(`http://localhost:${port}/${pg}?${q}`, { waitUntil: 'load', timeout: 30000 });
  await page.waitForFunction('window.__ready === true', { timeout: 60000 }).catch(() => errs.push('[shot] __ready never became true'));
  await new Promise(r => setTimeout(r, +waitMs));
  const pageErrs = await page.evaluate(() => window.__errors || []).catch(() => []);
  await page.screenshot({ path: out });
  console.log('saved', out); [...errs, ...pageErrs.map(e => '[__errors] ' + e)].forEach(e => console.log(e));
} finally { await browser.close(); srv.close(); }
