// node tools/flow.mjs [WxH] [query] — scripted full-flow smoke test: title→select→loading→countdown→play→pause→resume→result→retry
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const [, , size = '1600x900', query = 'mute=1&auto=1'] = process.argv;
const [W, H] = size.split('x').map(Number); const tag = W < 1000 ? '-m' : '';
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new',
  args: ['--autoplay-policy=no-user-gesture-required', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
const errs = []; const sleep = (ms) => new Promise(r => setTimeout(r, ms));
try {
  const page = await browser.newPage(); await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) errs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', e => errs.push('[pageerror] ' + e.message));
  await page.goto(`http://localhost:${port}/index.html?${query}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__ready === true', { timeout: 30000 });
  const shot = async (n) => { await page.screenshot({ path: `shots/flow-${n}${tag}.png` }); console.log('shot', n, await page.evaluate(() => __game.scene + ' t=' + (__game.play ? __game.play.t.toFixed(2) : '-'))); };
  await sleep(600); await page.mouse.click(W / 2, H / 2);
  // select must never show provisional numbers: pills / notes / level identical at t=0.5s and t=3s
  const selNums = () => page.evaluate(() => [...document.querySelectorAll('.scr-select .dpill b, .scr-select .m-notes, .scr-select .m-lv')].map(e => e.textContent).join(','));
  await sleep(500); const n05 = await selNums(); await sleep(2500); const n3 = await selNums();
  console.log(n05 === n3 && n05 ? 'select numbers stable OK' : `FLOW FAIL select numbers changed: [${n05}] -> [${n3}]`, n3);
  await shot('1-select');
  await page.keyboard.press('ArrowRight'); await sleep(900);
  await page.keyboard.press('Enter'); await sleep(700); await shot('2-loading');
  await page.waitForFunction('__game.scene === "play"', { timeout: 30000 });
  await page.waitForFunction('__game.play && __game.play.t > -__game.play.lead + __game.play.step * 2.3', { timeout: 30000 }); await shot('3-countdown');
  await page.waitForFunction('__game.play && __game.play.t > 8', { timeout: 30000 }); await shot('4-play');
  await page.keyboard.press('Escape'); await sleep(700); await shot('5-pause');
  await page.evaluate(() => document.querySelector('.pz-res').click()); await sleep(900); await shot('6-resume');
  await sleep(1500);
  const st = await page.evaluate(() => { const g = __game; return { playing: g.engine.isPlaying, t: g.play.t, end: g.play.endNote }; });
  console.log('after resume', st);
  await page.evaluate(() => { const g = __game; g.engine.seek(g.play.endNote - 3); });
  await page.waitForFunction('__game.scene === "result"', { timeout: 30000 }); await sleep(2500); await shot('7-result');
  await page.evaluate(() => document.querySelector('.scr-result .retry').click()); await sleep(1200); await shot('8-retry');
  await page.keyboard.press('Escape'); await sleep(600);
  await page.evaluate(() => document.querySelector('.pz-q').click()); await sleep(1200); await shot('9-quit');
  const pe = await page.evaluate(() => window.__errors);
  console.log('__errors', JSON.stringify(pe));
} catch (e) { console.log('FLOW FAIL', e.message); }
finally { errs.forEach(e => console.log(e)); await browser.close(); srv.close(); }
