// node tools/_crop_notes.mjs in.png out.png x y w h scale
import puppeteer from 'puppeteer-core'; import fs from 'fs';
const [, , inp, out, x, y, w, h, s = '3'] = process.argv;
const b = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new' });
const p = await b.newPage(); const S = +s;
await p.setViewport({ width: +w * S, height: +h * S });
const data = fs.readFileSync(inp).toString('base64');
await p.setContent(`<body style="margin:0;overflow:hidden"><div style="width:${w*S}px;height:${h*S}px;background:url(data:image/png;base64,${data}) -${x*S}px -${y*S}px / auto ${S*100}%;image-rendering:pixelated;background-size:auto;"></div><script>
const im=new Image();im.onload=()=>{const d=document.querySelector('div');d.style.backgroundSize=(im.width*${S})+'px '+(im.height*${S})+'px';window.ok=1};im.src='data:image/png;base64,${data}'</script></body>`);
await p.waitForFunction('window.ok===1'); await p.screenshot({ path: out }); await b.close();
