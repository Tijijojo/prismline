import puppeteer from 'puppeteer-core'; import { startServer } from './serve.mjs';
const [, , query, expr, size = '1600x900', wait = '1500'] = process.argv; const [W, H] = size.split('x').map(Number);
const port = 8900 + Math.floor(Math.random() * 90); const srv = await startServer(port);
const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--use-angle=d3d11', '--enable-unsafe-swiftshader'] });
try { const p = await b.newPage(); await p.setViewport({ width: W, height: H }); await p.goto(`http://localhost:${port}/index.html?${query}`); await p.waitForFunction('window.__ready===true', { timeout: 60000 }); await new Promise(r => setTimeout(r, +wait));
  console.log(JSON.stringify(await p.evaluate(expr), null, 1)); } finally { await b.close(); srv.close(); }
