// node tools/_metrics.mjs — reviewer-style chart metrics (simul, widths, holds, flick dirs, leaps)
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const HOOKS = String.raw`export async function load(url, ctx, next) { if (url.startsWith('file:') && /\/src\/.*\.js(\?.*)?$/.test(url)) { const r = await next(url, { ...ctx, format: 'module' }); return { ...r, format: 'module' }; } return next(url, ctx); }`;
register('data:text/javascript,' + encodeURIComponent(HOOKS));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const music = await import(pathToFileURL(path.join(root, 'src/audio/music.js')).href);
const { getChart, DIFFICULTIES } = await import(pathToFileURL(path.join(root, 'src/chart/charts.js')).href);
const ce = (n) => n.lane + n.width / 2;
for (const s of music.SONGS) for (const d of DIFFICULTIES) {
  const c = getChart(s, d), N = c.notes;
  const slots = []; for (const n of N) { const L = slots[slots.length - 1]; if (L && n.time - L.t < 0.005) L.n.push(n); else slots.push({ t: n.time, n: [n] }); }
  let s3 = 0; for (const S of slots) if (S.n.length >= 3) s3++;
  const wh = {}; let maxW = 0; for (const n of N) { wh[n.width] = (wh[n.width] || 0) + 1; maxW = Math.max(maxW, n.width); }
  const holds = N.filter((n) => n.type === 'hold'); const hl = holds.map((h) => h.hold[h.hold.length - 1].time - h.time).sort((a, b) => a - b);
  const med = hl.length ? hl[hl.length >> 1] : 0, mx = hl.length ? hl[hl.length - 1] : 0;
  const fd = { up: 0, left: 0, right: 0 }; for (const n of N) if (n.type === 'flick' || n.tailFlick) fd[n.dir]++;
  let leap = 0; for (let i = 1; i < slots.length; i++) { const g = slots[i].t - slots[i - 1].t; if (g >= 0.15) continue;
    for (const n of slots[i].n) { if (n.type === 'trace' || n.width >= 6) continue; let md = Infinity; for (const p of slots[i - 1].n) md = Math.min(md, Math.abs(ce(p) - ce(n))); if (md >= 6) leap++; } }
  console.log(s.title.slice(0, 10).padEnd(11), d.padEnd(7), 'lv' + String(c.level).padStart(3), 'nps', c.stats.nps, '3+slots', s3, 'maxW', maxW, 'w', JSON.stringify(wh),
    'hold%', (holds.length / N.length * 100).toFixed(0), 'holdMed', med.toFixed(2), 'max', mx.toFixed(1), 'flk', JSON.stringify(fd), 'leap<150', leap);
}
