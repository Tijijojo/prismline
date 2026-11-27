# PRISMLINE — architecture contract

An ORIGINAL lane-based 3D rhythm game in Three.js (genre: mobile perspective-lane rhythm
games). Original name, art, music and UI. NEVER use names, characters, songs, logos, UI
layouts or art of any existing game/franchise (no Project SEKAI, Hatsune Miku, Vocaloid
characters, Arcaea, Deemo, etc.). The quality bar is "flagship AAA mobile rhythm game".

Plain ES modules, no build step. `index.html` has an import map:
`three` -> `./vendor/three.module.js`, `three/addons/` -> `./vendor/jsm/`.
Run: `node tools/serve.mjs` (http://localhost:8137). Screenshot: see bottom.

## Art direction v2 (shared by everyone) — "quiet stage, loud notes"
Direction change requested by the user: the gameplay must read first. PRISMLINE keeps its own
identity (name, palette, prism/light motif) — do NOT copy any existing game's layout or elements.
- Background: much calmer and darker. The neon city/clouds/halo become a dim, low-contrast,
  slightly blurred deep-indigo backdrop (think dark stage with faint prism light shafts and soft
  bokeh). It may pulse gently with the music but must never compete with notes. Keep total
  background luminance low; no saturated large areas behind the field.
- Playfield: dark translucent lane surface, thin crisp divider lines, restrained side rails.
  The judgment line is clean and sharp (thin bright line with subtle glow), not a big bloom bar.
- Notes: FLAT and SHARP — matte crisp shapes with clean edges and a thin bright rim, minimal gloss,
  no heavy glow. Instantly readable at speed. Colors stay: tap cyan, hold mint, flick pink-red
  (with arrow), critical gold, trace small diamond.
- Holds: BOLD, wide, semi-transparent colorful bands (mint by default; critical holds gold) with
  bright edges and a soft internal gradient; clearly the most colorful thing on the field.
- Hit effects: big, gorgeous VERTICAL light columns rising from the hit point (tinted by note
  type/grade, prismatic sheen), plus crisp sparkles. Bloom only on effects/highlights, not on the
  whole scene.
- HUD: simple, minimal, thin-line design — thin outlines, light typography weights for labels,
  bold numerals only for score/combo; small footprint; no heavy glass panels during play.
- Palette tokens (src/ui/theme.js `THEME`): bg0 #07061a, bg1 #141033, accent cyan #3ef2ff,
  magenta #ff4fd8, gold #ffd36e, hold #5dffc4, flick #ff5a7a, critical #ffcf4a, white #ffffff.
- Font: "Outfit" + "M PLUS Rounded 1c". Motion: everything eases (expo/back), nothing pops linearly.
- Menus (title/select/result) keep the PRISMLINE identity but follow the same calmer, cleaner,
  thin-line language.

## Coordinates / playfield (src/render/stage.js owns)
- Lanes: 12 sub-lanes. A note has `lane` (0..11, left edge) and `width` (1..12).
- Judgment line at world z=0, notes spawn far at z=-LANE_LENGTH and travel to +z.
- Helper exports from stage.js: `laneToX(laneFloat)` (center x of a sub-lane position),
  `LANE_WIDTH`, `LANE_LENGTH`, `JUDGE_Z = 0`.
- Note position: z = -(note.time - songTime) * speed, speed = settings.noteSpeed (units/s).

## Data types
```js
// Chart note
{ id, type: 'tap'|'flick'|'hold'|'trace', time /*s*/, lane, width,
  critical: bool, dir /*flick: 'up'|'left' (= up-left diagonal)|'right' (= up-right diagonal)*/,
  // hold only: path of points, first = head, last = tail
  hold: [{ time, lane, width, ease:'linear'|'in'|'out' }], tailFlick: bool }
// Chart
{ songId, difficulty:'easy'|'normal'|'hard'|'expert'|'master', level:Number,
  notes:[...sorted by time], totalCombo }
// Song
{ id, title, artist /*fictional*/, bpm, offset /*s, first downbeat*/, duration,
  jacket /*{ hueA, hueB, motif }*/, buffer /*AudioBuffer, after render*/,
  sections:[{start,end,energy 0..1}] }
```

## Modules and ownership (one owner each; don't edit others' files)
| file | exports |
|---|---|
| src/audio/engine.js | `class AudioEngine { ctx; async init(); play(buffer, startAt=0); stop(); pause(); resume(); get songTime() /*s, latency-compensated*/; get isPlaying; setOffset(ms); scheduleHitSound(kind, when /*songTime*/); playSfx(kind) /* 'perfect','great','good','flick','hold','tick','ui-select','ui-confirm','ui-back','fullcombo' */; masterGain; analyser }` |
| src/audio/music.js | `SONGS` (array of metadata, >=3 original songs, different genres/bpm), `async renderSong(song, ctx)` -> AudioBuffer (procedural synth, OfflineAudioContext, polished mix: drums, bass, chords, lead, sidechain, reverb), `getBeatGrid(song)` |
| src/chart/charts.js | `getChart(song, difficulty)` -> Chart (deterministic, musical: aligned to beat grid & song energy, all note types, playable patterns) `DIFFICULTIES` |
| src/game/judge.js | `class Judge { constructor(chart, engine, settings); handlePointerDown/Move/Up(ev, laneFloat); update(songTime); autoplay=false; stats; on(event, cb) }` events: `'judge' {note, grade, offsetMs, lane, width}`, `'holdStart'`, `'holdTick'`, `'holdEnd'`, `'combo' n`, `'miss'`. Grades: perfect ±42ms, great ±83ms, good ±108ms, bad ±125ms; flick needs swipe. Score: 1,000,000 max scale + combo. Life gauge. |
| src/game/input.js | maps pointer/touch/keyboard (keys: S D F G H J K L cover lanes in 8 groups... any sane mapping) to laneFloat via raycast to lane plane; uses `stage.screenToLane(x,y)` |
| src/render/stage.js | `class Stage { constructor(renderer, scene, camera); update(songTime, dt, energy); screenToLane(x,y); flashLane(lane,width,color); laneToX }` — lane field, judgment line, side rails, sky backdrop, city/cloud environment, beat pulses, camera |
| src/render/notes.js | `class NoteRenderer { constructor(scene, stage, chart, settings); update(songTime); onJudge(note, grade); }` — meshes for all note types, hold ribbons (curved per path, scrolling texture glow), flick arrows, simultaneous-note connector lines, critical shimmer, approach fade-in |
| src/render/effects.js | `class Effects { constructor(renderer, scene, camera, stage); burst(x, grade, kind, width); holdSpark(x); update(dt); render(); resize(w,h) }` — owns post-processing (EffectComposer: RenderPass, UnrealBloom, color grade/vignette pass), particle systems, lane hit glows, judgement-line flare. `render()` replaces renderer.render. |
| src/ui/theme.js, src/ui/ui.css, src/ui/hud.js, src/ui/screens.js | DOM overlay. `hud`: score, combo (big animated center number), judgement text (PERFECT/GREAT/...), life bar, progress. `screens`: Title, SongSelect (jackets, difficulty pills, level, preview audio hook), Result (rank S/A/B..., counts, FULL COMBO / ALL PERFECT banners), Settings (note speed, offset, calibration). Exports `createUI(root, api)` with `api` callbacks. |
| src/main.js | owner: integrator. Scene state machine, wiring, render loop, debug params. |

## Debug / deterministic URL params (main.js implements; ALL modules must allow it)
- `?scene=title|select|play|result|settings` jump straight to a scene.
- `&song=<index>&diff=<difficulty>`
- `&t=<sec>` in play: seek to t, advance simulation to t (with `auto=1` hits happen),
  then if `&freeze=1` stop the clock so the frame is deterministic. Without freeze, plays on.
- `&auto=1` perfect autoplay bot.
- `&mute=1` no audio output.
- `window.__ready = true` once the requested scene's first full frame is drawn.
- `window.__errors` array of error strings (main.js installs onerror).
- `window.__game` exposes { engine, judge, stage, notes, effects, ui } for probing.

## Screenshots
`node tools/shot.mjs "<query>" <out.png> [waitMs=1500] [WxH=1600x900]`
e.g. `node tools/shot.mjs "scene=play&song=0&diff=expert&t=30&auto=1&freeze=1" shots/play.png`
Prints console errors. Also `WxH=900x1950`... game is landscape-first; test 1600x900 and 844x390.

Module-isolated test pages: builders may create `dev/<module>.html` and shoot it with
`node tools/shot.mjs "dev/stage.html@foo=1" shots/x.png`. Such pages must set `window.__ready=true`.
CSS split: `src/ui/ui.css` only `@import`s `hud.css` and `screens.css` (+ shared base). HUD owner edits
hud.js/hud.css; screens owner edits screens.js/screens.css.
