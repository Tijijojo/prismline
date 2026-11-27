// node tools/sheet.mjs out.png cols a.png b.png ...  — contact sheet of screenshots (labels = file names)
import puppeteer from 'puppeteer-core'; import fs from 'node:fs'; import path from 'node:path';
const [, , out, cols = '2', ...files] = process.argv;
const C = +cols, W = 1600, cw = Math.floor(W / C);
const cells = files.map(f => `<figure><img src="data:image/png;base64,${fs.readFileSync(f).toString('base64')}"><figcaption>${path.basename(f)}</figcaption></figure>`).join('');
const html = `<style>body{margin:0;background:#111;font:14px sans-serif;color:#ddd;display:grid;grid-template-columns:repeat(${C},${cw}px)}figure{margin:0;position:relative}img{width:100%;display:block}figcaption{position:absolute;left:4px;bottom:4px;background:#000a;padding:1px 6px}</style>${cells}`;
const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });
const page = await browser.newPage(); await page.setViewport({ width: W, height: 400 });
await page.setContent(html); await page.screenshot({ path: out, fullPage: true }); await browser.close(); console.log('saved', out);
