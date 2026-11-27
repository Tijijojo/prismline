// dev helper: freeze a play frame and show a countdown label at a given animation time
import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const [, , label = '2', ms = '200', out = 'shots/cd.png', size = '1600x900'] = process.argv;
const [W, H] = size.split('x').map(Number);
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--use-angle=d3d11', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage(); await page.setViewport({ width: W, height: H });
await page.goto(`http://localhost:${port}/index.html?scene=play&song=1&diff=expert&t=0.4&freeze=1&auto=1&mute=1`);
await page.waitForFunction('window.__ready === true');
await page.evaluate((l, m) => { __game.showCount(l, 480); document.querySelectorAll('.pl-cd *').forEach(e => e.getAnimations().forEach(a => { a.pause(); a.currentTime = m; })); }, label, +ms);
await new Promise(r => setTimeout(r, 300)); await page.screenshot({ path: out }); await browser.close(); srv.close(); console.log('saved', out);
