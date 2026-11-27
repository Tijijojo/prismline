import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const [, , query, expr] = process.argv;
const port = 8200 + Math.floor(Math.random() * 700); const srv = await startServer(port);
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist','--enable-unsafe-swiftshader'] });
try { const page = await browser.newPage(); await page.setViewport({ width: 1600, height: 900 });
 await page.goto(`http://localhost:${port}/index.html?${query}`, { waitUntil: 'load' });
 await page.waitForFunction('window.__ready === true', { timeout: 60000 }); await new Promise(r => setTimeout(r, 1000));
 console.log(await page.evaluate(expr));
} finally { await browser.close(); srv.close(); }
