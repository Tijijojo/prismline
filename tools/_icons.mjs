import puppeteer from 'puppeteer-core'; import fs from 'node:fs';
const svg = fs.readFileSync('icon.svg', 'utf8');
const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });
const p = await b.newPage();
for (const s of [180, 512]) { await p.setViewport({ width: s, height: s }); await p.setContent(`<style>body{margin:0}</style>${svg.replace('<svg ', `<svg width="${s}" height="${s}" `)}`); await p.screenshot({ path: `icon-${s}.png` }); }
await b.close(); console.log('icons ok');
