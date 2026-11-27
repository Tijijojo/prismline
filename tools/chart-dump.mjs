// node tools/chart-dump.mjs <songIndex> <diff> <t0> <t1>   — prints notes of a chart in a time range
import { register } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
const HOOKS = String.raw`export async function load(url, ctx, next) { if (url.startsWith('file:') && /\/src\/.*\.js(\?.*)?$/.test(url)) { const r = await next(url, { ...ctx, format: 'module' }); return { ...r, format: 'module' }; } return next(url, ctx); }`;
register('data:text/javascript,' + encodeURIComponent(HOOKS));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const music = await import(pathToFileURL(path.join(root, 'src/audio/music.js')).href);
const { getChart } = await import(pathToFileURL(path.join(root, 'src/chart/charts.js')).href);
const [si = 0, diff = 'master', a = 0, b = 9999] = process.argv.slice(2);
const song = music.SONGS[+si], c = getChart(song, diff), g = music.getBeatGrid(song);
const kinds = ['kick', 'snare', 'lead', 'bass', 'chords', 'hat'];
const near = (t) => kinds.filter((k) => g.events[k].some((x) => Math.abs((typeof x === 'number' ? x : x.time) - t) < 0.013)).join('+');
console.log(song.title, diff, 'level', c.level, JSON.stringify(c.stats.features || {}));
for (const n of c.notes) if (n.time >= +a && n.time <= +b) {
  console.log(n.time.toFixed(3), n.type.padEnd(5), 'L' + n.lane, 'w' + n.width, n.critical ? 'CRIT' : '    ', n.dir || '', n.type === 'hold' ? '->' + n.hold.map((p) => p.lane).join(',') + ' @' + n.hold[n.hold.length - 1].time.toFixed(2) : '', ' [' + near(n.time) + ']');
}
if (process.argv.includes('--levels')) for (const s of music.SONGS) for (const d of ['easy','normal','hard','expert','master']) { const c = getChart(s, d); console.log(s.title.slice(0, 12).padEnd(13), d.padEnd(7), String(c.level).padStart(3), JSON.stringify(c.stats.features)); }
