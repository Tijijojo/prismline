// PRISMLINE — procedural ORIGINAL music.
// Every song is composed from hand-written chord voicings and melodies (see SPECS), arranged into
// a real song structure, synthesized sample-by-sample in JS (deterministic, seeded), then mixed through an
// OfflineAudioContext (convolution reverb + bus compression) and mastered (BS.1770 loudness + lookahead limiter).
//
// Exports: SONGS, renderSong(song, ctx), getBeatGrid(song), selfCheck(), noteNum(name)

let SR = 44100; // set per render from the playback context (no runtime resampling)
const TAU = Math.PI * 2;

// ---------------------------------------------------------------- theory helpers
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const PCN = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** 'C4' -> 60, 'F#5' -> 78, 'Bb1' -> 34 */
export function noteNum(s) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(s);
  if (!m) throw new Error('bad note ' + s);
  return PCN[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + (+m[3] + 1) * 12;
}
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const MODES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
function parseBar(str) {
  if (!str || !str.trim()) return [];
  return str.trim().split(/\s+/).map((tok) => {
    const [s, n, d] = tok.split(':');
    return { step: +s, midi: noteNum(n), dur: +d };
  });
}

// ---------------------------------------------------------------- song specs (all original material)
// chords: name -> [bass note, voicing]; progs: [[chord, steps(16ths)], ...]; phrases: bars of "step:note:dur"
const SPECS = [
  {
    id: 'glasswing', title: 'Glasswing Horizon', artist: 'Lumen Kite', genre: 'Future Bass',
    bpm: 150, key: 'D major', tonic: 2, mode: 'major', seed: 15011, offset: 0.25, lufs: -10.5, width: -4.5, widthCalm: -6, air: 3.0, lowMid: -4,
    jacket: { hueA: 188, hueB: 312, motif: 'wings' }, levelHint: 0.6,
    kit: 'fb', sc: { depth: 0.7, rel: 0.2, on: ['kick', 'snare'], half: ['snare'] }, swing: 0.05, exciter: 0.13, shelf9k: 2.5, reverb: 0.5, ir: 'plate',
    inst: { chord: 'saw', lead: 'pluck', bass: 'fb', arp: 'arp' }, vox: true, tapeStop: true,
    arpShape: [0, 2, 1, 3, 2, 4], counter: 'vox',
    chords: {
      'Em9': ['E2', 'B3 D4 F#4 G4'],
      'A9': ['A1', 'B3 C#4 E4 G4'],
      'F#m7': ['F#1', 'C#4 E4 F#4 A4'],
      'Bm7': ['B1', 'B3 D4 F#4 A4'],
      'Gmaj9': ['G1', 'B3 D4 F#4 A4'],
      'Dadd9': ['D2', 'D4 E4 F#4 A4'],
      'A/C#': ['C#2', 'C#4 E4 A4 B4'],
      'Cmaj7': ['C2', 'B3 E4 G4 C5'],
      'A7sus4': ['A1', 'D4 E4 G4 A4'],
      'A7': ['A1', 'C#4 E4 G4 A4'],
      'Aadd9': ['A1', 'C#4 E4 A4 B4'],
      'Em11': ['E1', 'D4 F#4 G4 A4'],
      'Bm9': ['B1', 'C#4 D4 F#4 A4'],
      'Gmaj7#11': ['G1', 'C#4 D4 F#4 B4'],
      'F#7b13': ['F#1', 'C#4 D4 E4 A#4'],
    },
    progs: {
      // verse: ii9 - V9 - iii7 - vi7
      A: [['Em9', 16], ['A9', 16], ['F#m7', 16], ['Bm7', 16]],
      // drop: vi - IV - ii11 - iii (the iii falls a 5th back into vi: no tonic, no dominant, the loop never "lands")
      //       | vi - IV - bVII (borrowed) - V7sus4 V7 (the only dominant, into the next phrase)
      B: [['Bm7', 16], ['Gmaj9', 16], ['Em11', 16], ['F#m7', 16], ['Bm7', 16], ['Gmaj9', 16], ['Cmaj7', 16], ['A7sus4', 8], ['A7', 8]],
      // final drop: reharmonised instead of a key change — the 2nd half darkens: vi9 - IVmaj7#11 (lydian) - ii11 -
      // V7(b13)/vi (the secondary dominant of B minor hangs over the outro)
      B3: [['Bm7', 16], ['Gmaj9', 16], ['Em11', 16], ['F#m7', 16], ['Bm9', 16], ['Gmaj7#11', 16], ['Em11', 16], ['F#7b13', 16]],
      // outro: a plagal vi - IV - I (no dominant anywhere in the ending)
      END: [['Bm7', 16], ['Gmaj9', 16], ['Dadd9', 32]],
      // bridge: IV - V - iii - vi | IV - V - vi - V7sus4 V7 (the only place the song leans on the IV -> V climb)
      BRG: [['Gmaj9', 16], ['A9', 16], ['F#m7', 16], ['Bm7', 16], ['Gmaj9', 16], ['A9', 16], ['Bm7', 16], ['A7sus4', 8], ['A7', 8]],
    },
    phrases: {
      verse: [
        '0:B4:4 4:D5:2 6:F#5:6 12:D5:4',
        '0:C#5:4 4:E5:2 6:A5:6 12:E5:4',
        '0:C#5:4 4:E5:2 6:F#5:4 10:E5:2 12:C#5:4',
        '0:D5:6 6:C#5:2 8:B4:8',
      ],
      // verse answer (bars 5-8): displaced off the downbeat, climbs higher, ends on a pickup into the build
      verse2: [
        '2:B4:2 4:D5:2 6:F#5:4 10:E5:2 12:G5:4',
        '2:C#5:2 4:E5:2 6:A5:4 10:B5:2 12:A5:4',
        '0:A5:4 4:F#5:2 6:E5:2 8:C#5:4 12:E5:2 14:F#5:2',
        '0:F#5:6 6:E5:2 8:D5:4 12:B4:2 14:A4:2',
      ],
      // build motif: a 2-bar rising sequence whose start note climbs a scale step every 2 bars (B4 C#5 D5 E5 -> D6)
      bld: [
        '0:B4:2 2:D5:2 4:E5:2 6:F#5:2 8:E5:2 10:D5:2 12:B4:4',
        '0:C#5:2 2:E5:2 4:A5:4 8:G5:2 10:E5:2 12:C#5:4',
        '0:C#5:2 2:E5:2 4:F#5:2 6:A5:2 8:F#5:2 10:E5:2 12:C#5:4',
        '0:D5:2 2:F#5:2 4:B5:4 8:A5:2 10:F#5:2 12:D5:4',
        '0:D5:2 2:E5:2 4:G5:2 6:A5:2 8:G5:2 10:F#5:2 12:E5:4',
        '0:E5:2 2:G5:2 4:B5:4 8:A5:2 10:G5:2 12:E5:4',
        '0:E5:2 2:F#5:2 4:A5:2 6:B5:2 8:A5:2 10:F#5:2 12:E5:2 14:F#5:2',
        '0:F#5:2 2:A5:2 4:B5:2 6:C#6:2 8:D6:4',
      ],
      // call (bars 1-4) / response (bars 5-8); every other bar anticipates the next chord on step 15
      // (tied over the bar line), the even bars answer off the downbeat, 16th pickups lead into the call
      hook: [
        '0:F#5:3 3:D5:3 6:B4:2 8:D5:2 10:E5:2 12:F#5:3 15:D5:3',
        '3:B4:1 4:D5:2 6:G4:2 8:B4:2 10:D5:2 12:F#5:2 14:A5:2',
        '0:A5:3 3:F#5:3 6:E5:2 8:D5:2 10:E5:2 12:F#5:2 14:A5:1 15:E5:3',
        '3:C#5:1 4:E5:2 6:C#5:2 8:A4:4 12:C#5:2 14:D5:1 15:E5:1',
        '0:F#5:3 3:D5:3 6:B4:2 8:D5:2 10:F#5:2 12:B5:3 15:A5:3',
        '3:G5:1 4:F#5:2 6:D5:2 8:B4:2 10:D5:2 12:G5:2 14:F#5:1 15:E5:3',
        '3:G5:3 6:B5:2 8:G5:2 10:E5:2 12:C5:3 15:D5:3',
        '3:E5:2 5:D5:1 6:E5:2 8:C#5:4 12:E5:2 14:F#5:1 15:A5:1',
      ],
      // second drop: new 2+2+3+3 cell, response jumps an octave up (bars 5-7)
      hook2: [
        '0:B4:2 2:D5:2 4:F#5:3 7:E5:3 10:D5:2 12:F#5:3 15:D5:3',
        '3:B4:1 4:D5:3 7:F#5:3 10:A5:2 12:G5:2 14:F#5:2',
        '0:A5:2 2:F#5:2 4:A5:3 7:B5:3 10:A5:2 12:F#5:3 15:E5:3',
        '3:C#5:1 4:E5:3 7:A5:3 10:E5:2 12:C#5:2 14:D5:1 15:E5:1',
        '0:B5:2 2:A5:2 4:F#5:3 7:D6:3 10:B5:2 12:A5:3 15:A5:3',
        '3:B5:1 4:A5:3 7:G5:3 10:F#5:2 12:D5:2 14:E5:2',
        '0:E6:3 3:C6:3 6:B5:2 8:G5:2 10:E5:2 12:G5:3 15:D5:3',
        '0:D5:2 2:E5:2 4:G5:2 6:E5:2 8:C#5:3 11:E5:3 14:A5:2',
      ],
      // final drop: drop 2's high response first, then the hook's answer over the darker reharmonisation, ending on
      // a falling F#7(b13) line that the outro resolves plagally
      hook3: [
        '0:B5:2 2:A5:2 4:F#5:3 7:D6:3 10:B5:2 12:A5:3 15:A5:3',
        '3:B5:1 4:A5:3 7:G5:3 10:F#5:2 12:D5:2 14:E5:2',
        '0:A5:2 2:F#5:2 4:A5:3 7:B5:3 10:A5:2 12:F#5:3 15:E5:3',
        '3:C#5:1 4:E5:3 7:A5:3 10:E5:2 12:C#5:2 14:D5:1 15:E5:1',
        '0:F#5:3 3:D5:3 6:B4:2 8:D5:2 10:F#5:2 12:B5:3 15:A5:3',
        '3:G5:1 4:F#5:2 6:D5:2 8:B4:2 10:D5:2 12:G5:2 14:F#5:1 15:E5:3',
        '3:G5:3 6:B5:2 8:A5:2 10:G5:2 12:F#5:3 15:E5:1',
        '0:F#5:2 2:E5:2 4:D5:2 6:C#5:2 8:A#4:4 12:C#5:2 14:E5:2',
      ],
      fin: ['0:B4:4 4:D5:4 8:F#5:8', '0:A5:8 8:F#5:8', '0:F#5:16', '0:D5:16'],
      // bridge melody: long notes falling from the chord's top, answered a register higher in bars 5-8
      brg: [
        '0:D5:6 6:B4:2 8:A4:4 12:B4:2 14:D5:2',
        '0:E5:6 6:C#5:2 8:B4:4 12:C#5:2 14:E5:2',
        '0:F#5:4 4:E5:2 6:C#5:2 8:A5:6 14:F#5:2',
        '0:F#5:8 8:D5:4 12:B4:4',
        '0:B5:6 6:A5:2 8:F#5:4 12:D5:2 14:F#5:2',
        '0:G5:4 4:E5:2 6:C#5:2 8:E5:4 12:A5:4',
        '0:B5:8 8:A5:4 12:F#5:4',
        '0:E5:4 4:D5:4 8:C#5:4 12:E5:2 14:A5:2',
      ],
    },
    sections: [
      { name: 'intro', bars: 4, energy: 0.28, prog: 'A', drums: 'fb_intro', chords: ['pad'], mono: true, padGain: 0.8, arp: 'soft', bright: 0.45 },
      { name: 'verse', bars: 8, energy: 0.45, prog: 'A', drums: 'fb_verse', bass: 'sub', chords: ['pad'], mono: true, padGain: 0.75, lead: ['verse', 'verse2'], leadGain: 0.9, bright: 0.62 },
      { name: 'build', bars: 8, energy: 0.65, prog: 'A', drums: 'build', bass: 'sub', chords: ['swell'], lead: ['bld'], leadGain: 0.85, arp: 'up', fx: ['riser'], bright: 0.8 },
      { name: 'drop', bars: 16, energy: 1.0, prog: 'B', drums: 'fb_drop', bass: 'fb_drop', chords: ['stab', 'pad'], lead: ['hook'], leadGain: 1.22, pickup: '14:D5:1 15:E5:1', arp: 'up', fx: ['impact'], bright: 1 },
      { name: 'bridge', bars: 8, energy: 0.5, prog: 'BRG', drums: 'fb_verse', bass: 'sub', chords: ['pad'], padGain: 0.85, lead: ['brg'], leadGain: 0.82, arp: 'soft', fx: ['downlifter'], bright: 0.6 },
      { name: 'build', bars: 4, energy: 0.7, prog: 'A', drums: 'build', bass: 'sub', chords: ['swell'], arp: 'up', fx: ['riser'], bright: 0.85 },
      { name: 'drop', bars: 16, energy: 1.0, prog: 'B', drums: 'fb_drop2', bass: 'fb_drop2', chords: ['stab', 'pad'], stab: 2, lead: ['hook2', 'hook'], leadGain: 1.22, pickup: '13:B4:1 14:C#5:1 15:A4:1', counter: true, arp: 'up', fx: ['impact'], bright: 1 },
      // final drop: no key change — a reharmonised 2nd half (B3), the vocal counter-line and the octave double from bar 1,
      // a 3rd stab rhythm and the busiest hat set
      { name: 'drop', bars: 8, energy: 1.0, prog: 'B3', lift: true, full: true, drums: 'fb_drop3', bass: 'fb_drop3', chords: ['stab', 'pad'], stab: 3, lead: ['hook3'], leadGain: 1.22, counter: true, arp: 'up', fx: ['impact'], bright: 1 },
      { name: 'outro', bars: 4, energy: 0.3, prog: 'END', drums: 'fb_outro', bass: 'sub', chords: ['pad'], lead: ['fin'], arp: 'soft', bright: 0.6 },
    ],
  },
  {
    id: 'velvet', title: 'Velvet Transit', artist: 'Tide Parlor', genre: 'Electro City-Pop',
    bpm: 124, key: 'F major', tonic: 5, mode: 'major', seed: 12404, offset: 0.25, lufs: -10.5, width: -4.5, widthCalm: -6, compGain: 0.56,
    jacket: { hueA: 28, hueB: 285, motif: 'city' }, levelHint: 0.45,
    kit: 'cp', sc: { depth: 0.38, rel: 0.22, on: ['kick'] }, swing: 0.10, leadSwing: 0.08, exciter: 0.1, shelf9k: 1.5, reverb: 0.5, ir: 'room',
    inst: { chord: 'ep', lead: 'synlead', bass: 'finger', arp: 'bell' }, arpShape: [1, 3, 0, 2], counter: 'bell',
    chords: {
      'Bbmaj9': ['Bb1', 'D4 F4 A4 C5'],
      'C9': ['C2', 'E4 G4 Bb4 D5'],
      'Am7': ['A1', 'E4 G4 A4 C5'],
      'Dm7': ['D2', 'D4 F4 A4 C5'],
      'Gm7': ['G1', 'D4 F4 G4 Bb4'],
      'C7sus': ['C2', 'C4 F4 G4 Bb4'],
      'C7': ['C2', 'C4 E4 G4 Bb4'],
      'Fmaj9': ['F1', 'C4 E4 G4 A4'],
      'F9': ['F1', 'C4 Eb4 G4 A4'],
      'Em7b5': ['E2', 'E4 G4 Bb4 D5'],
      'A7': ['A1', 'E4 G4 A4 C#5'],
      'Dm9': ['D2', 'E4 F4 A4 C5'],
      'C#7sus': ['C#2', 'C#4 F#4 G#4 B4'],
      'C#7': ['C#2', 'C#4 F4 G#4 B4'],
      'Bbm6': ['Bb1', 'Db4 F4 G4 Bb4'],
    },
    progs: {
      V: [['Bbmaj9', 16], ['C9', 16], ['Am7', 16], ['Dm7', 16]],
      P: [['Gm7', 16], ['Am7', 16], ['Bbmaj9', 16], ['C7sus', 8], ['C7', 8]],
      // pre-chorus 2 pivots to C#7 = V of the lifted (F#) final chorus
      P2: [['Gm7', 16], ['Am7', 16], ['Bbmaj9', 16], ['C#7sus', 8], ['C#7', 8]],
      // chorus: IV - V - (ii-V into the relative minor) - vi - ii - V - I
      C: [['Bbmaj9', 16], ['C9', 16], ['Em7b5', 8], ['A7', 8], ['Dm9', 16], ['Gm7', 16], ['C7sus', 8], ['C7', 8], ['Fmaj9', 16], ['F9', 16]],
      BR: [['Bbmaj9', 32], ['Am7', 32]],
      // outro: the city-pop minor-plagal close, IVmaj9 - iv6 - Imaj9 (the borrowed Db leans onto the tonic's C)
      END: [['Bbmaj9', 16], ['Bbm6', 16], ['Fmaj9', 32]],
      // bridge: vi - IV - ii - iv (borrowed minor iv) - iii - vi - ii - V
      BRG: [['Dm9', 16], ['Bbmaj9', 16], ['Gm7', 16], ['Bbm6', 16], ['Am7', 16], ['Dm9', 16], ['Gm7', 16], ['C7sus', 8], ['C7', 8]],
    },
    phrases: {
      verse: [
        '2:F4:2 4:A4:2 6:C5:4 12:A4:2 14:G4:2',
        '2:G4:2 4:Bb4:2 6:D5:4 12:C5:2 14:Bb4:2',
        '2:G4:2 4:A4:2 6:C5:4 12:E5:2 14:D5:2',
        '0:C5:4 4:A4:4 8:F4:8',
        // answer: an octave-shifted, re-phrased response (not a repeat of bars 1-3)
        '2:D5:2 4:F5:2 6:A5:4 12:F5:2 14:D5:2',
        '2:E5:2 4:G5:2 6:Bb5:4 12:G5:2 14:E5:2',
        '0:A5:3 3:G5:1 4:E5:2 6:C5:4 12:E5:2 14:D5:2',
        '0:C5:2 2:D5:2 4:F5:4 8:A5:6 14:G5:2',
      ],
      pre: [
        '0:Bb4:4 4:D5:4 8:F5:6 14:G5:2',
        '0:E5:4 4:G5:4 8:A5:6 14:G5:2',
        '0:F5:4 4:A5:4 8:C6:8',
        '0:Bb5:4 4:G5:4 8:E5:8',
      ],
      pre2: [
        '0:Bb4:4 4:D5:4 8:F5:6 14:G5:2',
        '0:E5:4 4:G5:4 8:A5:6 14:G5:2',
        '0:F5:4 4:A5:4 8:C6:8',
        '0:B5:4 4:G#5:4 8:F5:8',
      ],
      chorus: [
        '0:A4:2 2:C5:2 4:D5:3 7:F5:3 10:E5:2 12:D5:2 14:C5:2',
        '0:D5:2 2:E5:2 4:G5:4 8:E5:2 10:D5:2 12:C5:4',
        '0:D5:2 2:E5:2 4:G5:3 7:Bb5:1 8:A5:2 10:G5:2 12:E5:2 14:C#5:2',
        '0:F5:6 6:E5:2 8:D5:4 12:C5:2 14:A4:2',
        '0:Bb4:2 2:D5:2 4:F5:3 7:G5:3 10:F5:2 12:D5:4',
        '0:F5:4 4:G5:2 6:F5:2 8:E5:4 12:G5:2 14:Bb5:2',
        '0:A5:8 8:G5:2 10:F5:2 12:E5:4',
        '0:Eb5:4 4:F5:2 6:G5:2 8:A5:6',
      ],
      brk: ['0:F5:8 8:D5:8', '0:C5:16', '0:E5:8 8:C5:8', '0:A4:16'],
      fin: ['0:D5:4 4:F5:4 8:A5:8', '0:G5:8 8:F5:8', '0:A5:16', ''],
      brg: [
        '0:A5:6 6:G5:2 8:F5:4 12:E5:2 14:D5:2',
        '0:D5:4 4:F5:4 8:A5:6 14:C6:2',
        '0:Bb5:4 4:A5:1 5:G5:3 8:F5:4 12:D5:4',
        '0:Db5:6 6:F5:2 8:G5:4 12:F5:4',
        '0:E5:6 6:G5:2 8:A5:4 12:C6:4',
        '0:D6:4 4:C6:2 6:A5:2 8:F5:4 12:E5:4',
        '0:D5:4 4:F5:2 6:G5:2 8:Bb5:6 14:A5:2',
        '0:G5:4 4:F5:4 8:E5:4 12:C5:2 14:D5:2',
      ],
    },
    sections: [
      { name: 'intro', bars: 4, energy: 0.3, prog: 'V', drums: 'cp_intro', chords: ['comp'], compGain: 0.6, bright: 0.45 },
      { name: 'verse', bars: 8, energy: 0.5, prog: 'V', drums: 'cp_verse', bass: 'funk', chords: ['comp'], compGain: 0.85, lead: ['verse'], leadGain: 0.9, bright: 0.7 },
      { name: 'pre', bars: 4, energy: 0.65, prog: 'P', drums: 'cp_pre', bass: 'funk', chords: ['comp'], compGain: 0.45, lead: ['pre'], leadGain: 0.66, fx: ['riser'], bright: 0.8 },
      { name: 'chorus', bars: 8, energy: 0.95, prog: 'C', drums: 'cp_chorus', bass: 'funk', chords: ['comp', 'pad'], lead: ['chorus'], leadGain: 1.25, arp: 'bell8', fx: ['impact'], bright: 1 },
      { name: 'bridge', bars: 8, energy: 0.55, prog: 'BRG', drums: 'cp_verse', bass: 'funk', chords: ['comp', 'pad'], compGain: 0.7, padGain: 0.55, lead: ['brg'], leadGain: 0.85, fx: ['downlifter'], bright: 0.72 },
      { name: 'break', bars: 4, energy: 0.4, prog: 'BR', drums: 'cp_break', bass: 'sustain', chords: ['pad'], mono: true, padGain: 0.55, lead: ['brk'], leadGain: 0.58, bright: 0.55 },
      { name: 'pre', bars: 4, energy: 0.7, prog: 'P2', drums: 'cp_pre', bass: 'funk', chords: ['comp'], compGain: 0.45, lead: ['pre2'], leadGain: 0.66, fx: ['riser'], bright: 0.8 },
      { name: 'chorus', bars: 16, energy: 1.0, prog: 'C', transpose: 1, drums: 'cp_chorus2', bass: 'funk2', chords: ['comp', 'pad'], lead: ['chorus'], leadGain: 1.25, pickup: '13:A4:1 14:Bb4:1 15:C5:1', counter: true, arp: 'bell8', fx: ['impact'], bright: 1 },
      { name: 'outro', bars: 4, energy: 0.3, prog: 'END', transpose: 1, drums: 'cp_outro', bass: 'sustain', chords: ['comp', 'pad'], lead: ['fin'], bright: 0.6 },
    ],
  },
  {
    id: 'monsoon', title: 'Overclock Monsoon', artist: 'KSTRL-9', genre: 'Drum & Bass',
    bpm: 174, key: 'F minor', tonic: 5, mode: 'minor', seed: 17417, offset: 0.25, lufs: -10.5, width: -4.5, widthCalm: -6,
    jacket: { hueA: 205, hueB: 340, motif: 'storm' }, levelHint: 0.9,
    lowMid: -4, presence: 2.5, kit: 'dnb', sc: { depth: 0.5, rel: 0.16, on: ['kick', 'snare'] }, swing: 0, shakerSwing: 0.05, reverb: 0.45, ir: 'plate',
    inst: { chord: 'saw', lead: 'pluck', bass: 'reese', arp: 'arp' }, tapeStop: true, arpShape: [0, 1, 2, 4, 3, 1, 2, 3], counter: 'bell', exciter: 0.13, shelf9k: 2.5,
    chords: {
      'Fm9': ['F1', 'Ab3 C4 Eb4 G4'],
      'Dbmaj9': ['Db2', 'Ab3 C4 Eb4 F4'],
      'Abmaj7': ['Ab1', 'G3 C4 Eb4 Ab4'],
      'Ebadd9': ['Eb2', 'G3 Bb3 Eb4 F4'],
      'Gbmaj7': ['Gb1', 'Bb3 Db4 F4 Gb4'],
      'C11': ['C2', 'Bb3 C4 F4 G4'],
      'C7': ['C2', 'Bb3 C4 E4 G4'],
      'Bbm9': ['Bb1', 'Ab3 C4 Db4 F4'],
      'Eb7sus4': ['Eb2', 'Ab3 Bb3 Db4 Eb4'],
      'C7sus4': ['C2', 'G3 Bb3 C4 F4'],
      'Cm9': ['C2', 'G3 Bb3 D4 Eb4'],
    },
    progs: {
      D: [['Fm9', 32], ['Dbmaj9', 32], ['Abmaj7', 32], ['Ebadd9', 32]],
      // build: bVI - bVII - i - bII (Neapolitan) - V (harmonic-minor dominant pulls into the drop)
      BU: [['Dbmaj9', 32], ['Ebadd9', 32], ['Fm9', 32], ['Gbmaj7', 16], ['C11', 8], ['C7', 8]],
      // break: bVI - bIII - iv - bVII sus - V sus (left unresolved)
      BR: [['Dbmaj9', 32], ['Abmaj7', 32], ['Bbm9', 32], ['Eb7sus4', 16], ['C7sus4', 16]],
      END: [['Fm9', 32], ['Dbmaj9', 32], ['Fm9', 64]],
      // drop C: iv9 - bVImaj7 (Gb: the Neapolitan colour) - bIImaj9 - V7, a new 8-bar cycle under a new hook / bass motif
      DC: [['Bbm9', 32], ['Gbmaj7', 32], ['Dbmaj9', 32], ['C7', 32]],
      // outro: an aeolian descent i - bVII - bVI that never resolves (the song ends on the open Dbmaj9)
      END4: [['Fm9', 16], ['Ebadd9', 16], ['Dbmaj9', 32]],
      // bridge: the relative major's IV - V - iii - vi (bVI - bVII - v - i), then iv - bII - V
      BG: [['Dbmaj9', 16], ['Ebadd9', 16], ['Cm9', 16], ['Fm9', 16], ['Bbm9', 16], ['Gbmaj7', 16], ['C11', 16], ['C7', 16]],
    },
    phrases: {
      mot: [
        '0:C5:3 3:Eb5:3 6:G5:4 12:F5:4', '0:Eb5:16',
        '0:C5:3 3:Eb5:3 6:F5:4 12:Ab5:4', '0:F5:16',
        '0:C5:3 3:Eb5:3 6:G5:4 12:Ab5:4', '0:G5:16',
        '0:Bb4:3 3:Eb5:3 6:F5:4 12:G5:4', '0:F5:8 8:Eb5:8',
      ],
      bld: [
        '0:F5:4 4:Ab5:4 8:C6:8', '0:Eb5:8 8:F5:8',
        '0:G5:4 4:Bb5:4 8:G5:4 12:F5:4', '0:Eb5:16',
        '0:Ab5:4 4:C6:4 8:G5:4 12:Eb5:4', '0:F5:16',
        '0:F5:4 4:Gb5:4 8:Bb5:4 12:Db6:4', '0:C6:4 4:G5:4 8:E5:4',
      ],
      brk: ['0:F5:8 8:Eb5:8', '0:C5:16', '0:Eb5:8 8:G5:8', '0:C5:8 8:Eb5:8', '0:Db5:8 8:F5:8', '0:C5:16', '0:Bb4:8 8:Ab4:8', '0:G4:8 8:F4:8'],
      hook: [
        '0:C5:2 2:Eb5:2 4:F5:2 6:G5:2 8:Ab5:3 11:G5:3 14:F5:2',
        '0:Eb5:6 6:F5:2 8:G5:4 12:C6:4',
        '0:C6:3 3:Ab5:3 6:F5:2 8:Eb5:3 11:F5:3 14:Ab5:2',
        '0:F5:8 8:Eb5:2 10:Db5:2 12:C5:4',
        '0:Eb5:2 2:G5:2 4:Ab5:2 6:Bb5:2 8:C6:3 11:G5:3 14:Eb5:2',
        '0:Eb5:6 6:G5:2 8:Ab5:4 12:G5:4',
        '0:G5:3 3:F5:3 6:Eb5:2 8:Bb5:4 12:G5:2 14:F5:2',
        '0:G5:4 4:F5:4 8:Eb5:4 12:G5:2 14:Bb5:2',
      ],
      // second drop: displaced 3+3+2 cells, response (bars 5-8) climbs an octave; anticipations tie into each chord
      hook2: [
        '0:F5:3 3:Ab5:3 6:C6:2 8:G5:2 10:Ab5:2 12:C6:2 14:Eb6:2',
        '0:Eb6:4 4:C6:2 6:Ab5:2 8:G5:4 12:F5:2 14:Ab5:1 15:F5:3',
        '2:Ab5:1 3:Ab5:3 6:C6:2 8:Db6:2 10:C6:2 12:Ab5:2 14:F5:2',
        '0:Eb5:6 6:F5:2 8:Ab5:4 12:C6:2 14:Eb6:1 15:C6:3',
        '2:Eb6:1 3:Eb6:3 6:C6:2 8:G5:2 10:Ab5:2 12:C6:2 14:Eb6:2',
        '0:Eb6:4 4:C6:2 6:Bb5:2 8:Ab5:4 12:G5:2 14:Bb5:1 15:G5:3',
        '2:Bb5:1 3:Bb5:3 6:Eb6:2 8:Bb5:2 10:G5:2 12:F5:2 14:Eb5:2',
        '0:F5:4 4:G5:2 6:Bb5:2 8:G5:4 12:Bb5:2 14:Eb6:2',
      ],
      fin: ['0:C5:3 3:Eb5:3 6:G5:4 12:F5:4', '0:Eb5:16', '0:C5:3 3:Eb5:3 6:F5:4 12:Ab5:4', '0:F5:16', '0:C5:16', '', '', ''],
      fin4: ['0:C5:3 3:Eb5:3 6:G5:4 12:F5:4', '0:Eb5:16', '0:C5:16', ''],
      // drop C hook: long-short-short cells that climb through each 2-bar chord; the answer peaks on the V7's 3rd
      hook3: [
        '0:F5:3 3:Db6:3 6:C6:2 8:Bb5:4 12:Ab5:2 14:F5:2',
        '0:Ab5:6 6:Bb5:2 8:C6:4 12:Db6:4',
        '0:Db6:3 3:Bb5:3 6:F5:2 8:Gb5:4 12:Bb5:2 14:Db6:2',
        '0:F5:8 8:Db5:4 12:Bb4:4',
        '0:Ab5:3 3:F5:3 6:Eb5:2 8:F5:4 12:C6:4',
        '0:Eb6:6 6:Db6:2 8:C6:4 12:Ab5:4',
        '0:G5:3 3:E5:3 6:G5:2 8:Bb5:4 12:C6:4',
        '0:E6:4 4:C6:2 6:Bb5:2 8:G5:4 12:E5:2 14:G5:2',
      ],
      brg: [
        '0:F5:6 6:Eb5:2 8:C5:4 12:Db5:2 14:Eb5:2',
        '0:G5:6 6:F5:2 8:Eb5:4 12:Bb4:4',
        '0:G5:4 4:Bb5:4 8:G5:4 12:Eb5:4',
        '0:Ab5:8 8:G5:4 12:F5:4',
        '0:F5:4 4:Ab5:4 8:Db6:6 14:C6:2',
        '0:Bb5:6 6:Ab5:2 8:F5:4 12:Db5:4',
        '0:G5:4 4:F5:4 8:C5:4 12:Bb4:4',
        '0:E5:4 4:G5:4 8:Bb5:4 12:C6:4',
      ],
    },
    sections: [
      { name: 'intro', bars: 8, energy: 0.3, prog: 'D', drums: 'dnb_intro', chords: ['pad'], mono: true, padGain: 0.55, lead: ['mot'], leadGain: 0.85, bright: 0.45 },
      { name: 'build', bars: 8, energy: 0.6, prog: 'BU', drums: 'build', bass: 'sub', chords: ['swell'], lead: ['bld'], leadGain: 0.8, arp: 'up', fx: ['riser'], bright: 0.8 },
      { name: 'drop', bars: 16, energy: 1.0, prog: 'D', drums: 'dnb_drop', bass: 'reese', chords: ['pad'], lead: ['hook'], leadGain: 1.35, arp: 'up', fx: ['impact'], bright: 1 },
      { name: 'break', bars: 8, energy: 0.4, prog: 'BR', drums: 'dnb_break', bass: 'swell', chords: ['pad'], mono: true, padGain: 0.85, lead: ['brk'], leadGain: 0.75, fx: ['downlifter'], bright: 0.5 },
      { name: 'bridge', bars: 8, energy: 0.55, prog: 'BG', drums: 'dnb_bridge', bass: 'sub', chords: ['pad'], padGain: 0.8, lead: ['brg'], leadGain: 0.85, arp: 'soft', bright: 0.7 },
      { name: 'build', bars: 8, energy: 0.7, prog: 'BU', drums: 'build', bass: 'sub', chords: ['swell'], lead: ['bld'], leadGain: 0.8, arp: 'up', fx: ['riser'], bright: 0.85 },
      { name: 'drop', bars: 16, energy: 1.0, prog: 'D', drums: 'dnb_drop2', bass: 'reese2', chords: ['pad'], lead: ['hook', 'hook2'], leadGain: 1.35, pickup: '12:C5:1 13:Eb5:1 14:E5:1 15:G5:1', arp: 'up', fx: ['impact'], bright: 1 },
      // drop C (no key change): new progression, new hook, a new reese motif and a rolling 2-step with ride
      { name: 'drop', bars: 8, energy: 1.0, prog: 'DC', lift: true, full: true, drums: 'dnb_drop3', bass: 'reese3', chords: ['pad'], lead: ['hook3'], leadGain: 1.35, counter: true, arp: 'up', fx: ['impact'], bright: 1 },
      { name: 'outro', bars: 4, energy: 0.3, prog: 'END4', drums: 'dnb_outro', bass: 'sub', chords: ['pad'], lead: ['fin4'], bright: 0.5 },
    ],
  },
  {
    id: 'lanterns', title: 'Lanterns Over Rainglass', artist: 'mellow atlas', genre: 'Lo-fi Piano',
    bpm: 92, key: 'Eb major', tonic: 3, mode: 'major', seed: 9203, offset: 0.25, lufs: -11.0, width: -5.5, widthCalm: -6.5, clip: false, tape: 0.8,
    jacket: { hueA: 255, hueB: 40, motif: 'lantern' }, levelHint: 0.2,
    kit: 'lofi', sc: { depth: 0.25, rel: 0.25, on: ['kick'] }, swing: 0.16, swingAll: true, humanize: 0.006, reverb: 0.6, ir: 'room', wow: true, exciter: 0.35, air10k: 4, octDouble: true,
    inst: { chord: 'rhodes', lead: 'piano', bass: 'round', arp: 'bell' }, arpShape: [0, 2, 4, 1, 3, 2], counter: 'bell',
    chords: {
      'Fm9': ['F1', 'Ab3 C4 Eb4 G4'],
      'Bb13': ['Bb1', 'Ab3 C4 D4 G4'],
      'Ebmaj9': ['Eb2', 'G3 Bb3 D4 F4'],
      'Cm9': ['C2', 'G3 Bb3 D4 Eb4'],
      'Abmaj9': ['Ab1', 'G3 Bb3 C4 Eb4'],
      'Gm7': ['G1', 'F3 Bb3 D4 G4'],
      'Bb9sus': ['Bb1', 'Ab3 C4 Eb4 F4'],
      'Abm6': ['Ab1', 'F3 Ab3 B3 Eb4'],
      'C7': ['C2', 'E3 Bb3 C4 G4'],
      'Abadd9': ['Ab1', 'Ab3 Bb3 C4 Eb4'],
    },
    progs: {
      L: [['Fm9', 16], ['Bb13', 16], ['Ebmaj9', 16], ['Cm9', 16]],
      // chorus: IVmaj9 - iii7 - vi9 - V9sus
      CH: [['Abmaj9', 16], ['Gm7', 16], ['Cm9', 16], ['Bb9sus', 16]],
      // outro: ii - V13 - and then NOT the tonic: it hangs on IVadd9 (the rain does not stop)
      END: [['Fm9', 16], ['Bb13', 16], ['Abadd9', 32]],
      // bridge: IV - iv (borrowed) - iii - V/ii - ii - V13 - I - V9sus
      BRG: [['Abmaj9', 16], ['Abm6', 16], ['Gm7', 16], ['C7', 16], ['Fm9', 16], ['Bb13', 16], ['Ebmaj9', 16], ['Bb9sus', 16]],
    },
    phrases: {
      A: [
        '2:C5:2 4:Eb5:3 7:F5:1 8:G5:4 12:F5:2 14:Eb5:2',
        '0:D5:6 6:C5:2 8:Bb4:4 12:Ab4:4',
        '0:G4:3 3:Bb4:3 6:D5:2 8:F5:6 14:Eb5:2',
        '0:D5:8 8:Eb5:2 10:D5:2 12:Bb4:4',
      ],
      // verse answer: starts high and falls, then climbs to the 5th — the 2nd half of the verse is a reply, not a repeat
      A2: [
        '0:Ab5:2 2:G5:2 4:F5:2 6:Eb5:2 8:C5:6 14:Eb5:2',
        '0:D5:3 3:F5:1 4:G5:4 8:Ab5:4 12:G5:2 14:F5:2',
        '2:Bb4:2 4:D5:2 6:F5:2 8:G5:4 12:Bb5:4',
        '0:G5:4 4:Eb5:2 6:D5:2 8:C5:8',
      ],
      B: [
        '0:Ab5:4 4:G5:2 6:F5:2 8:Eb5:4 12:C5:4',
        '0:D5:4 4:G5:2 6:F5:2 8:Bb5:6 14:G5:2',
        '0:G5:6 6:F5:2 8:D5:4 12:Bb4:4',
        '0:C5:4 4:Eb5:2 6:D5:2 8:F5:8',
      ],
      B2: [
        '0:C6:4 4:G5:2 6:Ab5:2 8:Eb5:4 12:C5:4',
        '0:Bb5:4 4:D6:2 6:C6:2 8:Bb5:4 12:G5:4',
        '0:G5:4 4:Eb5:2 6:D5:2 8:C5:4 12:D5:2 14:Eb5:2',
        '0:F5:6 6:Eb5:2 8:C5:8',
      ],
      fin: ['0:C5:4 4:Eb5:4 8:G5:8', '0:Ab5:8 8:G5:8', '0:Bb5:16', ''],
      brg: [
        '0:Eb5:6 6:F5:2 8:G5:4 12:Ab5:2 14:G5:2',
        '0:F5:6 6:Eb5:2 8:B4:6 14:Eb5:2',
        '0:D5:4 4:F5:2 6:G5:2 8:Bb5:6 14:G5:2',
        '0:G5:6 6:F5:2 8:E5:4 12:C5:4',
        '0:Ab5:6 6:G5:2 8:F5:4 12:Eb5:2 14:C5:2',
        '0:D5:4 4:F5:1 5:G5:3 8:Ab5:4 12:G5:4',
        '0:G5:4 4:Bb5:4 8:D6:4 12:Bb5:4',
        '0:C6:6 6:Bb5:2 8:Ab5:4 12:F5:4',
      ],
    },
    sections: [
      { name: 'intro', bars: 4, energy: 0.2, prog: 'L', drums: 'none', chords: ['rolled', 'pad'], padGain: 0.55, compGain: 0.7, bright: 0.45 },
      { name: 'verse', bars: 8, energy: 0.45, prog: 'L', drums: 'lofi', bass: 'walk', chords: ['rolled'], compGain: 0.66, lead: ['A', 'A2'], leadGain: 0.72, bright: 0.75 },
      { name: 'chorus', bars: 8, energy: 0.65, prog: 'CH', drums: 'lofi_full', bass: 'walk', chords: ['rolled', 'pad'], lead: ['B', 'B2'], leadGain: 1.15, arp: 'soft', bright: 0.9 },
      { name: 'bridge', bars: 8, energy: 0.5, prog: 'BRG', drums: 'lofi', bass: 'walk', chords: ['rolled', 'pad'], padGain: 0.5, compGain: 0.7, lead: ['brg'], leadGain: 0.9, arp: 'soft', bright: 0.72 },
      { name: 'break', bars: 4, energy: 0.3, prog: 'L', drums: 'lofi_light', chords: ['rolled'], compGain: 0.7, lead: ['A'], leadGain: 0.7, bright: 0.5 },
      { name: 'chorus', bars: 8, energy: 0.75, prog: 'CH', full: true, drums: 'lofi_full2', bass: 'walk2', chords: ['rolled', 'pad'], lead: ['B2', 'B'], leadGain: 1.15, counter: true, arp: 'soft', bright: 1 },
      { name: 'outro', bars: 4, energy: 0.2, prog: 'END', drums: 'lofi_light', bass: 'sustain', chords: ['rolled'], lead: ['fin'], bright: 0.55 },
    ],
  },
];
const SPEC_BY_ID = new Map(SPECS.map((s) => [s.id, s]));

// ---------------------------------------------------------------- metadata
function buildMeta(spec) {
  const beat = 60 / spec.bpm, bar = beat * 4;
  let b = 0;
  const sections = spec.sections.map((s) => {
    const o = { name: s.name, startBar: b, bars: s.bars, start: r4(spec.offset + b * bar), end: r4(spec.offset + (b + s.bars) * bar), energy: s.energy };
    b += s.bars;
    return o;
  });
  const musicEnd = spec.offset + b * bar;
  const duration = r4(musicEnd + 2.6);
  const peakSec = sections.find((s) => s.energy >= 0.9) || sections[1];
  // key timeline (for in-key hit sounds); a section `transpose` is a key lift
  const keys = [];
  spec.sections.forEach((s, i) => {
    const tonic = (spec.tonic + (s.transpose || 0) + 12) % 12;
    if (!keys.length || keys[keys.length - 1].tonic !== tonic) keys.push({ time: i === 0 ? 0 : sections[i].start, tonic, mode: spec.mode });
  });
  return {
    id: spec.id, title: spec.title, artist: spec.artist, genre: spec.genre, bpm: spec.bpm, key: spec.key,
    tonic: spec.tonic, mode: spec.mode, keys,
    offset: spec.offset, duration, musicEnd: r4(musicEnd), totalBars: b,
    jacket: { ...spec.jacket }, sections, levelHint: spec.levelHint,
    previewStart: peakSec.start, previewDuration: 12,
    buffer: null,
  };
}
function r4(x) { return Math.round(x * 10000) / 10000; }

export const SONGS = SPECS.map(buildMeta);
// chord timeline for chord-following hit sounds: [{time, dur, name, root (pc), pcs: [pc...]}] (composed lazily)
for (const meta of SONGS) {
  let h = null;
  Object.defineProperty(meta, 'harmony', {
    enumerable: false,
    get() { if (!h) h = compose(SPEC_BY_ID.get(meta.id)).harmony.map((x) => ({ time: r4(x.time), dur: r4(x.dur), name: x.name, root: x.root, pcs: [...x.chord.pcs] })); return h; },
  });
}

// ---------------------------------------------------------------- composition (events only, no audio)
function timeline(prog, total) {
  const out = []; let s = 0, i = 0;
  while (s < total) { const [name, len] = prog[i % prog.length]; out.push({ name, start: s, len: Math.min(len, total - s) }); s += len; i++; }
  return out;
}
function segAt(tl, st) {
  for (let i = 0; i < tl.length; i++) if (st >= tl[i].start && st < tl[i].start + tl[i].len) return tl[i];
  return tl[tl.length - 1];
}

// fills: 6 variants per kit, rotated by phrase index, played on the last bar of 8-bar phrases inside drops / choruses
function pushFill(push, v, kit) {
  const lo = kit === 'lofi';
  switch (((v % 6) + 6) % 6) {
    case 0: { // tom run down
      const r = lo ? [1.25, 1.1, 0.95, 0.82] : [1.45, 1.3, 1.12, 0.95];
      push('tom', 12, 0.75, r[0]); push('tom', 13, 0.7, r[1]); push('tom', 14, 0.8, r[2]); push('tom', 15, 0.85, r[3]);
      break;
    }
    case 1: // snare flams
      push('snare', 11.75, 0.28, 1.18); push('snare', 12, 0.75, 1.0);
      push('snare', 13.75, 0.3, 1.22); push('snare', 14, 0.8, 1.06); push('tom', 15, 0.7, 1.0);
      break;
    case 2: // rising 16th roll + pitch
      for (let s = 12; s < 16; s++) push('snare', s, 0.45 + (s - 12) * 0.13, 1.0 + (s - 12) * 0.1);
      break;
    case 3: // 32nd ghost roll crescendo into a snare + open hat
      for (let s = 12; s < 15.5; s += 0.5) push('ghost', s, 0.15 + (s - 12) * 0.06, 1 + (s - 12) * 0.03);
      push('snare', 15, 0.8, 1.08); push('hatO', 15.5, 0.3);
      break;
    case 4: // syncopated kick/snare answer (dotted 8ths)
      push('snare', 10, 0.6); push('kick', 12, 0.8); push('snare', 13, 0.7, 1.05); push('ghost', 14.5, 0.25); push('snare', 15, 0.85, 1.12);
      break;
    default: // tom-snare call and response, high to low
      push('tom', 12, 0.7, lo ? 1.2 : 1.5); push('snare', 13, 0.6, 1.1); push('tom', 14, 0.75, lo ? 1.0 : 1.2); push('ghost', 14.5, 0.25); push('tom', 15, 0.8, lo ? 0.85 : 0.98);
  }
}

// DnB sliced-break bars (2-bar cells, all original): backbone kick/snare + ghost-snare "slices" with rolled 32nds
const DNB_CELLS = [
  // [bar A ghosts], [bar B ghosts] — [step, vel] ; 32nd rolls are written as x.5 steps
  [[[2, 0.2], [7, 0.24], [9, 0.17], [14, 0.19], [14.5, 0.15], [15, 0.22], [15.5, 0.27]], [[2, 0.16], [6, 0.22], [6.5, 0.15], [9, 0.2], [13.5, 0.18], [14, 0.24], [15, 0.2]]],
  [[[1, 0.15], [3, 0.22], [7, 0.2], [7.5, 0.16], [10.5, 0.18], [14, 0.22]], [[2, 0.18], [5, 0.15], [9, 0.24], [9.5, 0.18], [11, 0.2], [14, 0.16], [14.5, 0.2], [15, 0.24], [15.5, 0.3]]],
  [[[2, 0.22], [2.5, 0.15], [6, 0.18], [9, 0.22], [11, 0.15], [15, 0.24]], [[3, 0.2], [7, 0.22], [8.5, 0.15], [9, 0.2], [13, 0.18], [13.5, 0.22], [14, 0.26], [14.5, 0.29]]],
];

// rotating 2-bar hat patterns (4 per drop style; the set advances every 4 bars and by section, so no two adjacent
// 4-bar blocks of a drop share their hat groove). One char per 16th: '.' rest, 'g' ghost, 'c' mid, 'x' accent,
// 'o' open hat (accent), 'r' ride
const HAT_V = { g: 0.11, c: 0.2, x: 0.31, o: 0.3, r: 0.22 };
const HATS = {
  fb: [
    ['xgcgxgcgxgcgxgog', 'xgcgxgcoxgcgxgcg'],
    ['x.c.x.cgx.c.x.cg', 'x.c.x.o.x.c.xgxg'],
    ['xgcgogcgxgcgogcg', 'xgcgogcgxgxgogcx'],
    ['xg.cxg.cxg.cx.og', 'xg.cxg.cxgxgxgog'],
  ],
  dnb: [
    ['g.x.g.x.g.x.g.x.', 'g.x.g.x.g.x.g.xg'],
    ['g.x.g.xgg.x.g.xg', 'g.xgg.x.g.x.gcxg'],
    ['r.x.r.x.r.x.r.x.', 'r.x.r.xgr.x.r.xx'],
    ['g.xgg.x.g.xgg.xx', 'gcx.g.xgg.x.gcxo'],
  ],
  // city-pop chorus, bars 5-8 of each 8 (bars 1-4 play the sparser quarter-note closed hat under the open hats)
  cp: [
    ['xg.gxg.gxg.gxg.g', 'xg.gxg.gxg.gxgxg'],
    ['x..gx..gx..gx.cg', 'x..gx..gxg.gx..g'],
    ['xc.cxg.gxc.cxg.g', 'xg.cxg.cxg.cxcxg'],
    ['x.cgx.cgx.cgx.cg', 'x.cgx.cgxgcgxgxg'],
  ],
};
function hatLine(push, str, mul = 1, skip = null) {
  for (let s = 0; s < 16; s++) {
    const ch = str[s]; if (ch === '.' || (skip && skip(s))) continue;
    push(ch === 'o' ? 'hatO' : ch === 'r' ? 'ride' : 'hatC', s, HAT_V[ch] * mul);
  }
}
// deterministic per-bar variation in [0, 1)
const vary = (b, k) => { const x = Math.sin(b * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };

function drumBar(style, b, n, nextE, E, fv, kit) {
  const H = []; const last = b === n - 1;
  const push = (k, s, v, x) => H.push([k, s, v, x || 1]);
  const hatSet = (k) => HATS[k][((b >> 2) + fv) & 3][b & 1];
  const riseFill = () => { if (last && nextE > E + 0.05) for (let s = 12; s < 16; s++) push('snare', s, 0.45 + (s - 12) * 0.12, 1 + (s - 12) * 0.06); };
  const phraseFill = (len = 8) => b % len === len - 1 && !last;
  const fillV = fv + (b >> 3) * 2; // rotate through the 6 fills by section + phrase
  switch (style) {
    case 'none': break;
    case 'fb_intro':
      // just a shaker bed and a soft off-beat hat; kick only in the last 2 bars
      for (let s = 2; s < 16; s += 4) push('hatC', s, 0.22 + 0.1 * (b / n));
      for (let s = 0; s < 16; s += 2) push('shaker', s, s % 4 ? 0.1 : 0.16);
      if (b >= n - 2) push('kick', 0, 0.7);
      if (last) { push('snare', 8, 0.35); push('snare', 12, 0.45); push('snare', 14, 0.55, 1.1); push('snare', 15, 0.65, 1.2); }
      break;
    case 'fb_verse':
      // half the drop's density: 8th hats, no clap, rim instead of the open hats
      push('kick', 0, 0.95); push('kick', 10, 0.72); if (b % 4 === 3) push('kick', 14, 0.5);
      push('snare', 8, 0.78);
      for (let s = 0; s < 16; s += 2) push('hatC', s, s % 4 === 2 ? 0.34 : 0.2);
      if (b % 2 === 1) push('rim', 14, 0.25);
      riseFill();
      break;
    case 'build': {
      const p = b / n, lim = last ? 12 : 16;
      for (let s = 0; s < lim; s += 4) push('kick', s, 0.62 + 0.33 * p);
      const div = last ? 0.5 : p < 0.5 ? 4 : p < 0.75 ? 2 : 1;
      for (let s = 0; s < 16; s += div) { const pp = (b + s / 16) / n; push('snare', s, 0.18 + 0.72 * pp * pp, 1 + 0.32 * pp); }
      for (let s = 2; s < lim; s += 4) push('hatC', s, 0.18 + 0.16 * p);
      break;
    }
    case 'fb_drop':
    case 'fb_drop2':
    case 'fb_drop3': {
      const two = style !== 'fb_drop', three = style === 'fb_drop3';
      // drop 2: bars 12-13 switch to half-time (kick 0, snare 8 only, 8th hats), bars 14-15 double-time finish
      const half = two && (b === 12 || b === 13), dbl = two && b >= 14;
      if (b === 0 || b === 8) push('crash', 0, 0.9);
      if (half) {
        push('kick', 0, 1); push('snare', 8, 0.95); push('clap', 8, 0.6);
        for (let s = 0; s < 16; s += 2) push('hatC', s, s % 4 === 0 ? 0.36 : 0.18);
        if (b === 13) { push('ghost', 13, 0.2); push('ghost', 14, 0.26); push('ghost', 15, 0.32); }
        break;
      }
      if (dbl) {
        if (b === 14) push('crash', 0, 0.8);
        push('kick', 0, 1); push('kick', 6, 0.7); push('kick', 10, 0.85);
        push('snare', 4, 0.9); push('clap', 4, 0.6); push('snare', 12, 0.95); push('clap', 12, 0.7);
        hatLine(push, HATS.fb[(b + fv) & 3][b & 1]);
        for (let s = 2; s < 16; s += 4) push('hatO', s, 0.26);
        if (last) for (let s = 12; s < 16; s += 0.5) push('ghost', s, 0.2 + (s - 12) * 0.08);
        break;
      }
      push('kick', 0, 1); push('kick', 10, 0.85);
      if (three) { if (b % 2 === 1) push('kick', 6, 0.6); else push('kick', 13, 0.5); }
      else if (two) { if (b % 2 === 1) { push('kick', 7, 0.55); push('kick', 8, 0.45); } } else if (b % 2 === 1) push('kick', 3, 0.5);
      push('snare', 8, 1); push('clap', 8, 0.8);
      if (three) { push('ghost', 3, 0.14 + 0.1 * vary(b, 1)); push('ghost', 13, 0.16 + 0.1 * vary(b, 2)); }
      if (two) { push('ride', 2, 0.22); push('ride', 6, 0.22); push('ride', 10, 0.22); push('ride', 14, 0.22); }
      // (the backbeat leads, the hats sit under it; the hat groove rotates every 4 bars)
      hatLine(push, hatSet('fb'), two ? 0.95 : 1);
      if (last) for (let s = 12; s < 16; s++) push('snare', s, 0.5 + (s - 12) * 0.12);
      else if (phraseFill()) pushFill(push, fillV, kit);
      else if (b % 4 === 3) { push('snare', 14, 0.4, 1.1); push('snare', 15, 0.55, 1.2); }
      break;
    }
    case 'fb_break':
      // no hats: a rim every other bar and a soft kick on the phrase turn
      if (b % 2 === 1) push('rim', 12, 0.3);
      if (b === n - 1) push('kick', 0, 0.5);
      break;
    case 'fb_outro': {
      const f = 1 - b / n;
      push('kick', 0, 0.9 * f + 0.1); push('snare', 8, 0.7 * f + 0.15);
      for (let s = 2; s < 16; s += 4) push('hatC', s, 0.3 * f + 0.05);
      break;
    }
    case 'cp_intro':
      // kick + off-beat hat only; the backbeat enters with the verse
      for (let s = 0; s < 16; s += 4) push('kick', s, 0.68);
      for (let s = 2; s < 16; s += 4) push('hatC', s, 0.3);
      if (last) { push('snare', 12, 0.45); push('snare', 14, 0.5); push('snare', 15, 0.55); }
      break;
    case 'cp_verse':
      for (let s = 0; s < 16; s += 4) push('kick', s, 0.9);
      push('snare', 4, 0.8); push('snare', 12, 0.8);
      push('ghost', 7, 0.16); push('ghost', 15, 0.13);
      for (let s = 0; s < 16; s += 2) push('hatC', s, s % 4 === 2 ? 0.34 : 0.22);
      if (b % 2 === 1) push('hatO', 14, 0.26);
      riseFill();
      break;
    case 'cp_pre':
      for (let s = 0; s < (last ? 12 : 16); s += 4) push('kick', s, 0.95);
      push('snare', 4, 0.85); push('clap', 4, 0.5); push('snare', 12, 0.85); push('clap', 12, 0.5);
      for (let s = 0; s < 16; s++) { push('hatC', s, [0.38, 0.14, 0.28, 0.16][s % 4]); push('shaker', s, s % 2 ? 0.1 : 0.18); }
      if (last) for (let s = 8; s < 16; s++) push('snare', s, 0.35 + (s - 8) * 0.07, 1 + (s - 8) * 0.03);
      break;
    case 'cp_chorus':
    case 'cp_chorus2': {
      const two = style === 'cp_chorus2';
      if (b === 0) push('crash', 0, 0.85);
      for (let s = 0; s < 16; s += 4) push('kick', s, 1);
      if (two && b % 2 === 1) push('kick', 14, 0.55);
      push('snare', 4, 0.95); push('clap', 4, 0.7); push('snare', 12, 0.95); push('clap', 12, 0.7);
      push('ghost', 7, 0.14); push('ghost', 10, 0.12); if (two) push('ghost', 15, 0.16);
      for (let s = 2; s < 16; s += 4) push('hatO', s, 0.36);
      // top end thinned so the lead's 1-4 kHz is not masked: bars 1-4 of each 8 play the closed hat on the beats only
      // (disco: closed on the beat, open on the off-beat), bars 5-8 a rotating 16th pattern; the shaker only fills the
      // odd 16ths
      if (b % 8 < 4) for (let s = 0; s < 16; s += 4) push('hatC', s, 0.3);
      else hatLine(push, hatSet('cp'), 1, (s) => s % 4 === 2);
      for (let s = 1; s < 16; s += 2) push('shaker', s, b % 8 < 4 ? 0.1 : 0.12);
      if (two) for (let s = 2; s < 16; s += 4) push('ride', s, 0.18);
      if (phraseFill()) pushFill(push, fillV + (two ? 3 : 0), kit);
      else if (b % 4 === 3) { push('snare', 14, 0.35); push('snare', 15, 0.45, 1.1); }
      break;
    }
    case 'cp_break':
      // no hats: half-time rim + soft kick
      push('kick', 0, 0.6); if (b % 2 === 1) push('kick', 10, 0.45);
      push('rim', 12, 0.36);
      if (last) for (let s = 8; s < 16; s += 1) push('snare', s, 0.25 + (s - 8) * 0.06);
      break;
    case 'cp_outro': {
      const f = 1 - b / n;
      for (let s = 0; s < 16; s += 4) push('kick', s, 0.85 * f + 0.1);
      push('snare', 4, 0.7 * f + 0.1); push('snare', 12, 0.7 * f + 0.1);
      for (let s = 2; s < 16; s += 4) push('hatO', s, 0.25 * f + 0.05);
      break;
    }
    case 'dnb_intro':
      for (let s = 0; s < 16; s += 2) push('hatC', s, s % 4 === 2 ? 0.28 : 0.16);
      if (b >= n / 2) for (let s = 2; s < 16; s += 4) push('ride', s, 0.2);
      if (b >= n - 2) { push('kick', 0, 0.8); push('snare', 12, 0.5); }
      if (last) { push('snare', 13, 0.4); push('snare', 14, 0.55, 1.1); push('snare', 15, 0.7, 1.2); }
      break;
    case 'dnb_drop':
    case 'dnb_drop2':
    case 'dnb_drop3': {
      const two = style !== 'dnb_drop', three = style === 'dnb_drop3';
      // drop 2: bars 8-11 switch to a half-time groove, bars 12-15 come back double-busy (rolls every bar)
      const half = two && b >= 8 && b < 12, busy = two && b >= 12;
      if (b % 8 === 0) push('crash', 0, 0.85);
      if (half) {
        push('kick', 0, 1); push('kick', 11, 0.7); push('snare', 8, 1);
        push('ghost', 3, 0.18); push('ghost', 13, 0.2); push('ghost', 14.5, 0.16);
        for (let s = 0; s < 16; s += 4) push('hatC', s, 0.3);
        for (let s = 2; s < 16; s += 4) push('ride', s, 0.26);
        if (b === 11) for (let s = 12; s < 16; s += 0.5) push('ghost', s, 0.18 + (s - 12) * 0.05, 1 + (s - 12) * 0.04);
        break;
      }
      push('kick', 0, 1); push('snare', 4, 1); push('snare', 12, 1);
      const cell = DNB_CELLS[((b >> 1) + (two ? 1 : 0) + (three ? 1 : 0) + (b >> 3)) % DNB_CELLS.length][b & 1];
      if (three) { if (b % 2 === 0) { push('kick', 10, 0.92); push('kick', 7, 0.5); } else { push('kick', 9, 0.8); push('kick', 11, 0.6); } }
      else if (b % 2 === 0) push('kick', 10, 0.92); else { push('kick', 10, 0.9); push('kick', 11, 0.55); }
      for (const [st, v] of cell) push('ghost', st, v, st % 1 ? 1.06 : 1);
      // ghost snares on the 'a' of 2 and 4 (steps 7 / 15), a different weight every bar
      for (const [st, k] of [[7, 3], [15, 4]]) if (!cell.some((c) => c[0] === st)) push('ghost', st, 0.15 + 0.1 * vary(b, k));
      // hats / shaker kept at 0.1-0.26 so the 2 and 4 snare is the loudest thing in the bar; hat set rotates per 4 bars
      hatLine(push, hatSet('dnb'), 0.85);
      const sh = ((b >> 2) + fv) & 1; // shaker: 16ths, or off-8ths only on alternate 4-bar blocks
      for (let s = 0; s < 16; s++) if (sh === 0 || s % 2 === 1) push('shaker', s, s % 2 ? 0.1 : 0.16);
      if (two) { for (let s = 2; s < 16; s += 4) push('ride', s, 0.22); if (b % 4 === 1) push('hatO', 14, 0.3); }
      if (three && b % 2 === 1) push('hatO', 6, 0.26);
      if (busy && !last) for (let s = 14; s < 16; s += 0.5) push('ghost', s, 0.16 + (s - 14) * 0.07);
      if (last) for (let s = 12; s < 16; s++) push('snare', s, 0.5 + (s - 12) * 0.12, 1 + (s - 12) * 0.08);
      else if (phraseFill()) pushFill(push, fillV + (two ? 3 : 0), kit);
      break;
    }
    case 'dnb_bridge': {
      // half-time bridge: kick 1 (+ the "and" of 3), snare on 3, 8th hats + ride; the 2nd half adds ghost notes and
      // a shaker so the bridge leans into the build without the full two-step
      const p2 = b >= n / 2;
      push('kick', 0, 0.9); push('kick', 10, 0.62); if (b % 4 === 3) push('kick', 14, 0.45);
      push('snare', 8, 0.92);
      for (let s = 0; s < 16; s += 2) push('hatC', s, s % 4 === 0 ? 0.26 : 0.16);
      for (let s = 2; s < 16; s += 4) push('ride', s, 0.18);
      if (p2) { push('ghost', 5, 0.16); push('ghost', 13, 0.2); for (let s = 1; s < 16; s += 2) push('shaker', s, 0.1); }
      if (last) for (let s = 12; s < 16; s += 0.5) push('ghost', s, 0.18 + (s - 12) * 0.06, 1 + (s - 12) * 0.04);
      else if (b % 4 === 3) { push('snare', 14, 0.38, 1.08); push('snare', 15, 0.5, 1.16); }
      break;
    }
    case 'dnb_break':
      // no hats: a distant rim on the backbeat and a ghost answer — space for the pads and the sub swell
      if (b % 2 === 1) { push('rim', 12, 0.24); push('ghost', 14.5, 0.12); }
      break;
    case 'dnb_outro': {
      const f = 1 - b / n;
      if (b < n / 2) { push('kick', 0, 0.9); push('kick', 10, 0.8); push('snare', 4, 0.85); push('snare', 12, 0.85); push('ghost', 7, 0.18); }
      for (let s = 0; s < 16; s += 2) push('hatC', s, (s % 4 === 2 ? 0.34 : 0.22) * f + 0.04);
      break;
    }
    case 'lofi':
    case 'lofi_full':
    case 'lofi_full2': {
      const full = style !== 'lofi', two = style === 'lofi_full2';
      push('kick', 0, 0.95); push('kick', 10, 0.75); if (b % 2 === 1) push('kick', 7, 0.45);
      if (two && b % 4 === 2) push('kick', 13, 0.4);
      push('snare', 4, 0.8); push('snare', 12, 0.8);
      if (style === 'lofi') for (let s = 0; s < 16; s += 2) push('hatC', s, s % 4 === 2 ? 0.32 : 0.22);
      else for (let s = 0; s < 16; s++) push('hatC', s, s % 2 ? 0.14 : (s % 4 === 2 ? 0.36 : 0.26));
      if (full) { if (b % 2 === 1) push('hatO', 14, 0.22); push('shaker', 6, 0.15); push('shaker', 14, 0.15); }
      if (two) { push('rim', 7, 0.22); push('ghost', 9, 0.18); }
      if (last && full) pushFill(push, fv + (two ? 3 : 0), kit);
      else if (b % 4 === 3) push('ghost', 15, 0.22);
      break;
    }
    case 'lofi_light':
      for (let s = 2; s < 16; s += 4) push('hatC', s, 0.22);
      push('rim', 12, 0.3);
      if (b === 0) push('kick', 0, 0.55);
      break;
  }
  return H;
}
const SWINGABLE = { hatC: 1, hatO: 1, shaker: 1, rim: 1, ride: 1 };
const DRUM_PAN = { kick: 0, snare: 0.02, ghost: -0.08, clap: -0.05, hatC: 0.3, hatO: 0.24, ride: -0.34, crash: -0.14, shaker: -0.4, rim: -0.2, tom: 0 };

const FB_STAB = [[0, 3], [3, 3], [6, 4], [10, 2], [12, 4]];
// drop 2 stab rhythm: pushed 3-3-2 then an off-beat answer (displaced against drop 1)
const FB_STAB2 = [[0, 2], [2, 2], [4, 3], [8, 2], [11, 3], [14, 2]];
// second halves of the drops swap to a variant rhythm (B), the final drop has its own (3)
const FB_STAB_B = [[0, 3], [3, 2], [6, 2], [8, 3], [12, 2], [14, 2]];
const FB_STAB2B = [[0, 2], [3, 3], [6, 2], [8, 2], [10, 2], [12, 4]];
const FB_STAB3 = [[0, 2], [2, 1], [3, 3], [6, 2], [8, 3], [11, 2], [13, 3]];
const stabPat = (kind, b) => (kind === 3 ? FB_STAB3 : kind === 2 ? (b >= 8 ? FB_STAB2B : FB_STAB2) : b >= 8 ? FB_STAB_B : FB_STAB);
const COMP = [[0, 4], [6, 2], [10, 4]];
const VOWELS = [[730, 1090, 2440], [530, 1840, 2480], [570, 840, 2410], [660, 1720, 2410], [440, 1020, 2240], [300, 2200, 2950], [340, 870, 2250]]; // ah eh oh ae uh ee oo
// counter-lines (second drop / last chorus): off-beat chops (vox) or answering bells, on upper chord tones
const COUNTER_VOX = [[2, 1, 0], [3, 1, 1], [6, 2, 2], [10, 1, 1], [11, 1, 0], [14, 2, 2]];
const COUNTER_BELL = [[6, 2, 2], [8, 4, 1], [14, 2, 0]];
const DEFAULT_ARP = [0, 1, 2, 3, 4, 3, 2, 1];
const PCN_ROOT = (name) => { const m = /^([A-G])(#|b)?/.exec(name); return m ? (PCN[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12 : 0; };

const _scoreCache = new Map();
function compose(spec) {
  if (_scoreCache.has(spec.id)) return _scoreCache.get(spec.id);
  const rng = mulberry32(spec.seed);
  const beat = 60 / spec.bpm, stepLen = beat / 4, bar = beat * 4;
  const meta = SONGS.find((s) => s.id === spec.id);
  const S = { drums: [], bass: [], chords: [], lead: [], dbl: [], pickups: [], arp: [], fx: [], sc: [], harmony: [], vox: [], auto: [], candy: [], stepLen };
  // performance humanisation has its own stream, so it never changes the composed (seeded) choices
  const hrng = mulberry32(spec.seed ^ 0x5eed);
  const crng = mulberry32(spec.seed ^ 0xc4a7d1); // ear-candy choices (own stream: never shifts the composed parts)
  const jit = (ms) => (hrng() - 0.5) * 2 * ms / 1000;
  const infoCache = new Map();
  const chordOf = (name, tr) => {
    const key = name + '|' + tr; let c = infoCache.get(key);
    if (!c) {
      const [bass, voic] = spec.chords[name];
      const notes = voic.split(' ').map((x) => noteNum(x) + tr), b = noteNum(bass) + tr;
      c = { name: tr ? `${name}(+${tr})` : name, root: (PCN_ROOT(name) + tr) % 12, bass: b, notes, pcs: new Set([b % 12, ...notes.map((x) => x % 12)]) };
      infoCache.set(key, c);
    }
    return c;
  };
  const swingT = (absStep, swingable) => {
    let t = spec.offset + absStep * stepLen;
    if (swingable && spec.swing && Math.abs(absStep - Math.round(absStep)) < 1e-6 && Math.round(absStep) % 2 === 1) t += spec.swing * stepLen;
    return t;
  };
  // swung melodic parts (city-pop): odd 16ths of lead / bass / counter-lines sit leadSwing late
  const swingL = (absStep) => swingT(absStep, spec.swingAll) + (spec.leadSwing && !spec.swingAll && Math.abs(absStep - Math.round(absStep)) < 1e-6 && Math.round(absStep) % 2 === 1 ? spec.leadSwing * stepLen : 0);
  const human = () => (spec.humanize ? (rng() - 0.5) * 2 * spec.humanize : 0);
  const lastSi = spec.sections.length - 1;
  const arpShape = spec.arpShape || DEFAULT_ARP;

  spec.sections.forEach((sec, si) => {
    const m = meta.sections[si];
    const base = m.startBar * 16;
    const total = sec.bars * 16;
    const tr = sec.transpose || 0;
    const tl = timeline(spec.progs[sec.prog], total);
    const nextSec = spec.sections[si + 1];
    const nextTl = nextSec ? timeline(spec.progs[nextSec.prog], 16) : null;
    const nextE = nextSec ? nextSec.energy : 0;
    const bright = sec.bright == null ? 1 : sec.bright;
    const E = sec.energy;
    const isDrop = (sec.fx || []).includes('impact');
    // ---- per-phrase arrangement inside drops / choruses: phrase 1 = hook + chords, a 1-bar drop-out (kick, sub, lead
    // + fill) closes it, phrase 2 adds the counter-line and an octave-up lead double; the chord filter opens per phrase
    const hot = sec.name === 'drop' || sec.name === 'chorus';
    const ph = hot ? (sec.bars >= 16 ? 8 : 4) : 0;
    const doBar = hot && sec.bars >= 16 ? ph - 1 : -1;
    const doT0 = doBar >= 0 ? swingT(base + doBar * 16) - 1e-4 : Infinity, doT1 = doBar >= 0 ? swingT(base + (doBar + 1) * 16) - 1e-4 : -Infinity;
    // second arrangement event of a 16-bar drop: a 2-beat "stop" on the downbeat of bar 13 — only the melody (lead /
    // vocal chops), the sub and the hats keep playing, then everything slams back in on beat 3 with a kick + crash
    const brBar = hot && sec.bars >= 16 ? 12 : -1;
    const brT0 = brBar >= 0 ? swingT(base + brBar * 16) - 1e-4 : Infinity, brT1 = brBar >= 0 ? swingT(base + brBar * 16 + 8) - 1e-4 : -Infinity;
    const inBR = (t) => t >= brT0 && t < brT1;
    const inDO = (t) => (t >= doT0 && t < doT1) || inBR(t);
    const clipDO = (t, d) => (t < doT0 && t + d > doT0 ? doT0 - t : t < brT0 && t + d > brT0 ? brT0 - t : d);
    // chord-bus low-pass automation inside a 16-bar drop: one octave of opening across bars 1-8 (x0.5 -> x1 cutoff,
    // ~6 kHz -> ~12 kHz on the stabs), fully open for phrase 2
    const lpTilt = (st) => (hot && sec.bars >= 16 ? 0.5 + 0.5 * Math.min(1, Math.pow(Math.max(0, st) / (8 * 16), 1.15)) : 1);
    const late = (b) => ph > 0 && (b >= ph || !!sec.full);
    // ---- phrase turns inside drops / choruses (every 4 bars that is not already the drop-out bar, the bar-13 stop's
    // run-in or the section's last bar): the kick, the whole bass (sub included) and the chords sit out the 2nd half
    // of the bar (the lead, the hats and the pickup snares carry it) and the music bus dips through a low-pass
    // (20 kHz -> 900 Hz -> open over those 2 beats), so every 4-bar phrase ends on an audible breath the chart's
    // highlight moments can sync to
    const turnBars = [];
    if (hot) for (let b = 3; b < sec.bars - 1; b += 4) if (b !== doBar) turnBars.push(b);
    const turnMute = (b) => turnBars.includes(b) && b + 1 !== brBar;
    const turnWin = turnBars.filter(turnMute).map((b) => [swingT(base + b * 16 + 8) - 1e-4, swingT(base + (b + 1) * 16) - 1e-4]);
    const inTurn = (t) => turnWin.some(([a, z]) => t >= a && t < z);
    const clipTurn = (t, d) => { for (const [a] of turnWin) if (t < a && t + d > a) return a - t; return d; };
    for (const seg of tl) { const c = chordOf(seg.name, tr); S.harmony.push({ time: swingT(base + seg.start), dur: seg.len * stepLen, name: c.name, root: c.root, sec: si, chord: c }); }
    const chordAtStep = (st) => (st < total ? chordOf(segAt(tl, st).name, tr) : nextTl ? chordOf(nextTl[0].name, nextSec.transpose || 0) : chordOf(tl[0].name, tr));

    // ---- arrangement windows: pre-drop gap (everything but the riser stops) and the composed final hit
    const intoDrop = nextSec && (nextSec.fx || []).includes('impact');
    // (into the final whole-step lift: only an 8th-note breath + a reverse crash, the drop keeps its full band)
    const intoLift = intoDrop && !!nextSec.lift;
    const gapSteps = intoDrop ? (spec.kit === 'lofi' ? 0 : intoLift ? 2 : 4) : 0;
    const gapT = gapSteps ? swingT(base + total - gapSteps) - 1e-4 : Infinity;
    const finalT = si === lastSi ? swingT(base + total - 16) - 1e-4 : Infinity;
    const cutT = Math.min(gapT, finalT);
    const clip = (t, dur) => (t >= cutT ? -1 : Math.min(dur, cutT - t));
    // builds / pre-choruses into a drop are thinned in the ARRANGEMENT (not by riding the master): the band plays a
    // crescendo from ~-10 dB up to ~-2 dB (the drop is the first time everything plays full), the sub and the arp only
    // enter halfway, and the whole bass drops out for the last bar
    const isBuild = (sec.name === 'build' || sec.name === 'pre') && intoDrop;
    const cresc = isBuild ? (t) => 0.3 + 0.48 * Math.pow(Math.min(1, Math.max(0, (t - m.start) / (m.end - m.start))), 1.5) : () => 1;
    const halfT = isBuild ? swingT(base + Math.floor(sec.bars / 2) * 16) - 1e-4 : -Infinity;
    const lastBarT = isBuild ? swingT(base + total - 16) - 1e-4 : Infinity;

    // drums (per-bar accent drift so repeated bars never have identical dynamics)
    for (let b = 0; b < sec.bars; b++) {
      if (si === lastSi && b === sec.bars - 1) break; // replaced by the final hit
      const drift = 1 + 0.045 * Math.sin(b * 2.39 + si * 1.3);
      for (const [kind, step, vel, rate] of drumBar(sec.drums || 'none', b, sec.bars, nextE, E, si, spec.kit)) {
        const abs = base + b * 16 + step;
        const sw = SWINGABLE[kind] || spec.swingAll;
        let t = swingT(abs, sw) + (kind === 'kick' ? 0 : human());
        if (kind === 'shaker' && spec.shakerSwing && step % 2 === 1) t += spec.shakerSwing * stepLen;
        if (t >= gapT) continue;
        if (b === doBar && kind !== 'kick' && step < 12) continue;
        // (future bass: the beat-3 backbeat sits out too -> a stop-time breath; the hats and the pickup snares carry it)
        if (turnMute(b) && step >= 8 && (kind === 'kick' || (spec.kit === 'fb' && step === 8 && (kind === 'snare' || kind === 'clap')))) continue;
        if (inBR(t) && !(kind === 'hatC' || kind === 'shaker' || kind === 'ride')) continue;
        const acc = kind === 'hatC' || kind === 'shaker' ? drift * (1 + (rng() - 0.5) * 0.16) : 1 + (rng() - 0.5) * (spec.humanize ? 0.25 : 0.08);
        // (g: render-only gain — the hats / shakers / ghosts join the build's crescendo; vel stays the composed one)
        // cymbals: +-4 ms / +-6 % performance humanisation (render only, own stream); kick / snare stay on the grid
        const cym = !spec.humanize && (kind === 'hatC' || kind === 'hatO' || kind === 'shaker' || kind === 'ride');
        const hj = cym ? jit(4) : 0, hv = cym ? 1 + (hrng() - 0.5) * 0.12 : 1;
        S.drums.push({ t, kind, vel: vel * acc * hv, rate, pan: DRUM_PAN[kind] || 0, jit: hj, g: kind === 'kick' || kind === 'clap' ? 1 : kind === 'snare' ? (sec.drums === 'build' ? 0.3 + 0.45 * cresc(t) : 1) : cresc(t) });
        // sidechain triggers [time, depth]: the kick ducks fully, the snare (where listed in sc.half) at half depth
        if (spec.sc.on.includes(kind) && vel > 0.45) S.sc.push([t, spec.sc.half && spec.sc.half.includes(kind) ? 0.5 : 1]);
      }
    }
    if (brBar >= 0) { // re-entry after the bar-13 stop: kick + crash on beat 3
      const tr = brT1 + 1e-4;
      S.drums.push({ t: tr, kind: 'kick', vel: 1, rate: 1, pan: 0, g: 1 }, { t: tr, kind: 'crash', vel: 0.62, rate: 1.04, pan: 0.2, g: 1 });
      S.sc.push([tr, 1]);
      S.fx.push({ t: brT1 - Math.min(0.5, beat), dur: Math.min(0.5, beat), kind: 'revcrash', soft: true });
    }
    // bass
    const bassStyle = sec.bass;
    const pushBass = (ev) => {
      if (ev.kind !== 'sub' && ev.kind !== '808') { if (inDO(ev.t)) return; ev.dur = clipDO(ev.t, ev.dur); }
      if (inTurn(ev.t)) return; ev.dur = clipTurn(ev.t, ev.dur);
      if (isBuild) {
        if (ev.kind === 'sub' && ev.t < halfT) { const e = ev.t + ev.dur; ev.t = halfT; ev.dur = e - halfT; }
        // last bar: no bass (a finger bass keeps only its stop-time downbeat)
        if (ev.t >= lastBarT && !(ev.kind === 'finger' && ev.t - lastBarT < 0.01)) return;
        if (ev.kind === 'sub' && ev.t + ev.dur > lastBarT) ev.dur = lastBarT - ev.t;
        ev.vel *= cresc(ev.t);
      }
      const d = clip(ev.t, ev.dur); if (d > 0.01) { ev.dur = d; S.bass.push(ev); }
    };
    if (bassStyle) {
      if (['sub', 'sustain', 'fb_drop', 'fb_drop2', 'fb_drop3', 'reese', 'reese2', 'reese3', 'swell'].includes(bassStyle)) {
        for (const seg of tl) {
          const c = chordOf(seg.name, tr);
          const kind = bassStyle === 'sustain' ? 'mid' : bassStyle === 'swell' ? 'swell' : bassStyle.startsWith('fb_drop') ? '808' : 'sub';
          // (the drop 808 sits +3 dB over r2: future bass wants the sub level with the low-mids, not 4 dB under them)
          const t0 = swingT(base + seg.start), d0 = seg.len * stepLen;
          const v0 = bassStyle === 'sustain' ? 0.55 : bassStyle === 'swell' ? 0.75 : kind === '808' ? 2.1 : 0.9;
          // a sustained 808 / sub is re-struck after a turn mute, so the 2nd half of a long chord is not left bass-less
          const cut = turnWin.find(([a, z]) => a > t0 && a < t0 + d0);
          pushBass({ t: t0, dur: d0, midi: c.bass, vel: v0, kind });
          if (cut && cut[1] < t0 + d0 - 0.05) pushBass({ t: cut[1] + 1e-4, dur: t0 + d0 - cut[1] - 1e-4, midi: c.bass, vel: v0, kind });
        }
      }
      for (let b = 0; b < sec.bars; b++) {
        const bs = b * 16;
        if (bassStyle.startsWith('fb_drop')) {
          const pat = stabPat(bassStyle === 'fb_drop3' ? 3 : bassStyle === 'fb_drop2' ? 2 : 1, b);
          for (const [st, len] of pat) { const c = chordAtStep(bs + st); pushBass({ t: swingT(base + bs + st), dur: len * stepLen * 0.92, midi: c.bass + 12 + (bassStyle !== 'fb_drop' && (st === 11 || st === 13) ? 12 : 0), vel: st === 0 ? 1 : 0.8, kind: 'growl' }); }
        } else if (bassStyle.startsWith('reese')) {
          const R = chordAtStep(bs).bass + 12;
          // reese3 (drop C): a new motif — octave pops on the off-16ths and a 5th that walks up into each 2nd bar
          const pat = bassStyle === 'reese3'
            ? (b % 2 === 0 ? [[0, 0, 3], [3, 12, 1], [4, 0, 2], [6, 7, 2], [8, 12, 3], [11, 0, 2], [14, 7, 2]] : [[0, 0, 2], [2, 0, 2], [4, 12, 2], [6, 0, 4], [10, 7, 1], [11, 12, 2], [13, 0, 3]])
            : bassStyle === 'reese2'
            ? (b % 2 === 0 ? [[0, 0, 3], [3, 0, 3], [6, 12, 2], [8, 0, 4], [12, 7, 2], [14, 0, 2]] : [[0, 0, 4], [4, 12, 2], [6, 0, 3], [10, 0, 2], [12, 10, 2], [14, 12, 2]])
            : (b % 2 === 0 ? [[0, 0, 10], [10, 0, 6]] : [[0, 0, 6], [6, 0, 4], [10, 12, 3], [13, 0, 3]]);
          for (const [st, iv, len] of pat) pushBass({ t: swingT(base + bs + st), dur: len * stepLen * 0.96, midi: R + iv, vel: 0.9, kind: 'reese' });
        } else if (bassStyle === 'funk' || bassStyle === 'funk2') {
          const pat = bassStyle === 'funk2'
            ? [[0, 'R', 2, 1], [2, 'O', 1, 0.65], [3, 'R', 1, 0.75], [6, '5', 2, 0.85], [8, 'R', 2, 0.9], [10, 'O', 1, 0.7], [11, '5', 1, 0.7], [12, 'R', 2, 0.85], [14, 'O', 1, 0.6], [15, 'A', 1, 0.75]]
            : [[0, 'R', 3, 1], [3, 'O', 1, 0.7], [6, 'R', 1, 0.8], [8, '5', 2, 0.9], [10, 'O', 1, 0.7], [11, 'R', 2, 0.85], [14, 'O', 1, 0.6], [15, 'A', 1, 0.75]];
          for (const [st, iv, len, v] of pat) {
            const c = chordAtStep(bs + st); let midi = c.bass + 12;
            if (iv === 'O') midi += 12; else if (iv === '5') midi += 7; else if (iv === 'A') midi = chordAtStep(bs + 16).bass + 12 - 1;
            pushBass({ t: swingL(base + bs + st), dur: len * stepLen * 0.85, midi, vel: v * (1 + (hrng() - 0.5) * 0.12), kind: 'finger', jit: jit(3), sub: hot && iv === 'R' ? 0.85 : 0 });
          }
        } else if (bassStyle === 'walk' || bassStyle === 'walk2') {
          const c = chordAtStep(bs), nx = chordAtStep(bs + 16);
          const R = c.bass + 12;
          const pat = bassStyle === 'walk2'
            ? [[0, R, 4, 1], [6, R + 7, 2, 0.7], [8, R + 12, 2, 0.72], [10, R + 10, 3, 0.7], [14, nx.bass + 12 - 1, 2, 0.7]]
            : [[0, R, 6, 1], [10, R + 7, 3, 0.75], [14, nx.bass + 12 - 1, 2, 0.7]];
          for (const [st, midi, len, v] of pat) {
            if (bassStyle === 'walk2' && midi === R + 10 && !c.pcs.has(midi % 12)) continue; // walk2 b7 only where the chord has it
            pushBass({ t: swingT(base + bs + st, true) + human(), dur: len * stepLen * 0.9, midi, vel: v, kind: 'round' });
          }
        }
      }
    }
    // chords
    const pushChord = (ev) => { if (inDO(ev.t) || inTurn(ev.t)) return; ev.vel *= cresc(ev.t); const d = clip(ev.t, clipTurn(ev.t, clipDO(ev.t, ev.dur))); if (d > 0.01) { ev.dur = d; S.chords.push(ev); } };
    const cg = sec.compGain || 1;
    for (const layer of sec.chords || []) {
      if (layer === 'pad' || layer === 'swell') {
        for (const seg of tl) {
          const c = chordOf(seg.name, tr);
          let t = swingT(base + seg.start), len = seg.len * stepLen;
          if (inBR(t)) { len -= brT1 + 1e-4 - t; t = brT1 + 1e-4; } // (re-enters on beat 3 after the bar-13 stop)
          // pads keep ringing through the final hit (they are the tail); only the pre-drop gap cuts them
          const d = t >= gapT || inDO(t) || inTurn(t) ? -1 : clipTurn(t, clipDO(t, Math.min(len, gapT - t)));
          if (d > 0.01) S.chords.push({ t, dur: d, notes: c.notes, vel: (0.5 + 0.4 * E) * (sec.padGain || 1) * cresc(t), layer, bright, mono: !!sec.mono, wide: isDrop || hot, tilt: [lpTilt(seg.start), lpTilt(seg.start + seg.len)], sweep: layer === 'swell' ? [seg.start / total, (seg.start + seg.len) / total] : null });
        }
      } else if (layer === 'stab') {
        for (let b = 0; b < sec.bars; b++) {
          const pat = stabPat(sec.stab || 1, b);
          // chord-bus low-pass opens across each phrase (~3 kHz -> ~8 kHz sustain cutoff)
          const lpMul = ph ? 1 + 1.6 * Math.pow((b % ph) / (ph - 1), 1.3) : 1;
          if (b % 2 === 1 && b % 8 !== 7 && !(sec.stab === 2 && b >= 12)) {
            // wobble bar: sustained supersaw chord chopped by a gain LFO (1/16 in drop 1, dotted-1/8 triplet feel in drop 2)
            for (const seg of tl) {
              const s0 = Math.max(seg.start, b * 16), s1 = Math.min(seg.start + seg.len, b * 16 + 16);
              if (s1 <= s0) continue;
              const c = chordOf(seg.name, tr);
              pushChord({ t: swingT(base + s0), dur: (s1 - s0) * stepLen * 0.97, notes: [...c.notes, c.notes[0] + 12], vel: 0.95, layer, bright, lpMul, bend: -2, chop: sec.stab === 2 ? stepLen * 1.5 : stepLen, wide: true, tilt: [lpTilt(s0), lpTilt(s1)] });
            }
          } else {
            for (const [st, len] of pat) {
              const c = chordAtStep(b * 16 + st);
              const tt = b * 16 + st;
              pushChord({ t: swingT(base + tt), dur: len * stepLen * 0.9, notes: [...c.notes, c.notes[0] + 12], vel: st === 0 ? 1 : 0.85, layer, bright, lpMul, bend: st === 0 ? -2 : -1, wide: true, tilt: [lpTilt(tt), lpTilt(tt + len)] });
            }
          }
        }
      } else if (layer === 'comp') {
        for (let b = 0; b < sec.bars; b++) for (const [st, len] of COMP) {
          const c = chordAtStep(b * 16 + st);
          pushChord({ t: swingT(base + b * 16 + st), dur: len * stepLen * 0.92, notes: c.notes, vel: (st === 0 ? 0.9 : 0.7) * cg * (1 + (hrng() - 0.5) * 0.12), layer, bright, jit: jit(4) });
        }
      } else if (layer === 'rolled') {
        for (const seg of tl) {
          const c = chordOf(seg.name, tr);
          for (let k = 0; k < seg.len; k += 16) {
            const t0 = swingT(base + seg.start + k) + human();
            const dur = Math.min(16, seg.len - k) * stepLen;
            pushChord({ t: t0, dur, notes: c.notes, vel: 0.75 * cg, layer, bright, roll: 0.022 });
            if (dur >= 16 * stepLen - 1e-6) pushChord({ t: swingT(base + seg.start + k + 10, true) + human(), dur: 5 * stepLen, notes: c.notes.slice(1), vel: 0.42 * cg, layer, bright, roll: 0.012 });
          }
        }
      }
    }
    // lead (+ formant "vocal chop" double on future-bass drops)
    const counterVox = sec.counter && spec.counter === 'vox';
    if (sec.lead) {
      const bars = sec.lead.flatMap((p) => spec.phrases[p]);
      const lg = sec.leadGain || 1;
      for (let b = 0; b < sec.bars; b++) {
        for (const n of parseBar(bars[b % bars.length])) {
          const st = b * 16 + n.step;
          const t = swingL(base + st) + human();
          const isFinal = t >= finalT;
          const d = isFinal ? n.dur * stepLen : clip(t, n.dur * stepLen);
          if (d <= 0.01) continue;
          const midi = n.midi + tr;
          // velocity accents: beats 1.0, 8ths 0.86, 16ths 0.75, +-8 % random; +-4 ms performance timing (render only)
          const acc = (n.step % 4 === 0 ? 1 : n.step % 2 === 0 ? 0.86 : 0.75) * (1 + (hrng() - 0.5) * 0.16);
          const ev = { t, dur: d, midi, vel: acc * (0.75 + 0.25 * E) * lg * cresc(t), bright, sec: si, step: n.step, nDur: n.dur, chord: chordAtStep(st), jit: jit(4), wide: hot };
          S.lead.push(ev);
          // second phrase of a drop / chorus: octave-up double at -6 dB (stays out of the top register)
          if (late(b) && midi + 12 <= 93 && (spec.inst.lead !== 'piano' || spec.octDouble)) S.dbl.push({ ...ev, midi: midi + 12, vel: ev.vel * 0.5, jit: ev.jit + 0.002 });
          const voxCounterBar = late(b) && spec.counter === 'vox';
          if (spec.vox && isDrop && !counterVox && !voxCounterBar && (!inDO(t) || inBR(t)) && (b % 8 >= 4 || n.step % 4 !== 0)) {
            S.vox.push({ t, dur: Math.min(d, 2.6 * stepLen), midi, vel: 0.8 + 0.2 * rng(), vowel: VOWELS[(rng() * VOWELS.length) | 0], pan: (rng() - 0.5) * 0.8 });
          }
        }
      }
    }
    // pickup into this section: lead notes in the last bar of the previous section (they ring through the pre-drop gap)
    if (sec.pickup && si > 0) {
      for (const n of parseBar(sec.pickup)) {
        const t = swingT(base - 16 + n.step, spec.swingAll);
        S.pickups.push({ t, dur: n.dur * stepLen * 0.95, midi: n.midi + tr, vel: 0.85 * (sec.leadGain || 1), bright: 1, sec: si, step: n.step, nDur: n.dur, pickup: true });
      }
    }
    // counter-line (second drop / last chorus): off-beat vocal chops or answering bells on the upper chord tones
    if (spec.counter && (sec.counter || ph)) {
      const vox = spec.counter === 'vox';
      for (let b = 0; b < sec.bars; b++) {
        if (!sec.counter && !late(b)) continue;
        if (!vox && b % 2 === 0) continue; // bells answer every other bar (call = lead, response = counter)
        for (const [st, len, deg] of vox ? COUNTER_VOX : COUNTER_BELL) {
          const s = b * 16 + st; const c = chordAtStep(s);
          const top = [...c.notes].sort((a, z) => a - z).slice(-3); // upper 3 voicing notes
          const midi = top[deg % top.length] + 12;
          const t = spec.leadSwing ? swingL(base + s) : swingT(base + s, true);
          const d = clip(t, len * stepLen * 0.9); if (d <= 0.01 || (inDO(t) && !(vox && inBR(t)))) continue;
          if (vox) S.vox.push({ t, dur: d, midi, vel: 0.62 + 0.15 * rng(), vowel: VOWELS[(b + st) % VOWELS.length], pan: st % 4 === 2 ? -0.35 : 0.35 });
          else S.arp.push({ t, dur: d, midi: midi + 12, vel: 0.55, pan: st === 8 ? 0.25 : -0.25, kind: 'counter' });
        }
      }
    }
    // ear candy: one turnaround event per 8 bars (choice seeded per song) so long sections never loop audibly —
    // a reverse-reverb swell into the next phrase's first note, a dotted-8th delay throw on the phrase's last lead
    // note, a snare roll ramping +7 semitones, or a 1-bar low-pass dip on the drums. (Render-only: not in the grid.)
    if (sec.bars >= 8 && sec.name !== 'intro' && sec.name !== 'outro' && !isBuild) {
      for (let blk = 0; blk * 8 < sec.bars; blk++) {
        const cands = [blk * 8 + 3, blk * 8 + 7].filter((b) => b < sec.bars - 1 && b !== doBar);
        if (!cands.length) continue;
        const b = cands[crng() < 0.5 ? 0 : cands.length - 1];
        const t0 = swingT(base + b * 16), t1 = swingT(base + (b + 1) * 16);
        const inBar = S.lead.filter((n) => n.sec === si && n.t >= t0 - 0.01 && n.t < t1 - 0.01);
        const nextN = S.lead.find((n) => n.sec === si && n.t >= t1 - 0.01 && n.t < t1 + 2 * stepLen);
        const drums = sec.drums && !/none|break|light/.test(sec.drums);
        const opts = [];
        if (inBar.length) opts.push('throw');
        if (nextN) opts.push('revswell');
        if (drums && !(hot && b % 8 === 7)) opts.push('roll');
        if (drums) opts.push('lpdip');
        if (!opts.length) continue;
        const kind = opts[(crng() * opts.length) | 0];
        if (kind === 'throw') { const n = inBar[inBar.length - 1]; S.candy.push({ kind, t: n.t, dur: n.dur, midi: n.midi, vel: n.vel, bright: n.bright, nDur: n.nDur }); }
        else if (kind === 'revswell') S.candy.push({ kind, t: t1 - Math.min(0.4, 2 * beat), dur: Math.min(0.4, 2 * beat), midi: nextN.midi });
        else if (kind === 'roll') { const tr0 = swingT(base + b * 16 + 12); S.candy.push({ kind, t: tr0, dur: t1 - tr0 }); }
        else S.candy.push({ kind, t: t0, dur: t1 - t0 });
      }
    }
    // arp: per-song contour, gentle 0.25 Hz auto-pan (+-0.3) instead of 16th ping-pong
    if (sec.arp) {
      const div = sec.arp === 'up' ? 1 : 2;
      let k = 0;
      for (let st = 0; st < total; st += div, k++) {
        const c = chordAtStep(st);
        const pool = [...c.notes.map((x) => x + 12), c.notes[0] + 24];
        const midi = pool[arpShape[k % arpShape.length] % pool.length] + (sec.arp === 'bell8' ? 12 : 0);
        const t = swingT(base + st, div === 1 ? false : true);
        const d = clip(t, stepLen * div * 0.9);
        if (d <= 0.005 || inDO(t) || t < halfT) continue; // (builds: the arp only enters halfway)
        const lofi = spec.kit === 'lofi';
        S.arp.push({ t, dur: d, midi, vel: (st % 4 === 0 ? 0.9 : 0.65) * (1 + (hrng() - 0.5) * 0.14) * (sec.arp === 'soft' ? (lofi ? 1.4 : 0.6) : 1) * cresc(t), pan: (lofi ? 0.45 : 0.3) * Math.sin(TAU * 0.25 * t), kind: sec.arp, jit: jit(3) });
      }
    }
    // fx + bus automation
    for (const f of sec.fx || []) {
      if (f === 'riser') S.fx.push({ t: m.start, dur: m.end - m.start, kind: 'riser' });
      else if (f === 'impact') S.fx.push({ t: m.start, dur: 3, kind: 'impact' });
      else if (f === 'downlifter') S.fx.push({ t: m.start, dur: Math.min(m.end - m.start, 8 * beat), kind: 'downlifter' });
    }
    for (const b of turnBars) {
      const a = swingT(base + b * 16 + 8), z = swingT(base + (b + 1) * 16);
      S.auto.push({ kind: 'dip', t0: a, t1: z, lo: spec.kit === 'lofi' ? 1400 : 900 });
    }
    if (doBar >= 0) {
      S.fx.push({ t: doT0, dur: doT1 - doT0, kind: 'riser', short: true });
      const rl = Math.min(1, 2 * beat); S.fx.push({ t: doT1 - rl, dur: rl, kind: 'revcrash' });
    } else if (ph && sec.bars > ph) {
      const tp = swingT(base + ph * 16); S.fx.push({ t: tp - beat, dur: beat, kind: 'revcrash', soft: true });
    }
    if (intoDrop) {
      // reverse crash swelling into the downbeat, filter-close across the last 2 bars, tape-stop on the final 1/8
      const rl = Math.min(1, Math.max(0.5, 2 * beat));
      S.fx.push({ t: m.end - rl, dur: rl, kind: 'revcrash' });
      // pre-drop suck-out: across the last 2 bars a 2-pole high-pass climbs 20 -> 400 Hz (kick + sub leave), the top
      // closes, and the band dips 3 dB, so the last bar of the build sits >= 6 LU under the drop it sets up
      const sweepBars = Math.min(2, sec.bars);
      if (!intoLift) S.auto.push({ kind: 'lp', t0: m.end - sweepBars * bar, t1: Math.min(gapT, m.end), t2: m.end, lo: spec.kit === 'cp' ? 1400 : spec.kit === 'lofi' ? 1800 : 800, dip: 3 });
      if (spec.tapeStop && gapSteps && !intoLift) S.auto.push({ kind: 'tape', t0: gapT - 2 * stepLen, t1: gapT });
      if (gapSteps) S.auto.push({ kind: 'gap', t0: gapT, t1: m.end });
    }
    // intro: the whole band sits behind a 250 Hz high-pass (180 Hz on the piano song) until the last bar, which
    // sweeps it open into the first section -> the intro sets up the payoff instead of competing with it
    if (si === 0 && sec.name === 'intro' && sec.bars >= 2) S.auto.push({ kind: 'hp', t0: m.start - spec.offset, t1: m.end - bar, t2: m.end, f: spec.kit === 'lofi' ? 180 : 250 });
    if (si === lastSi) {
      // composed ending: chord stab + kick + crash (+ sub) on the downbeat of the last bar; reverb rings out
      const c = chordOf(tl[tl.length - 1].name, tr);
      const tF = finalT + 1e-4;
      S.drums.push({ t: tF, kind: 'kick', vel: 1, rate: 1, pan: 0 });
      S.drums.push({ t: tF, kind: 'crash', vel: 0.95, rate: 1, pan: -0.1 });
      S.drums.push({ t: tF + 0.004, kind: 'crash', vel: 0.6, rate: 0.92, pan: 0.35 });
      S.chords.push({ t: tF, dur: bar * 0.75, notes: [c.notes[0] - 12, ...c.notes, c.notes[0] + 12], vel: 1, layer: 'final', bright: 1 });
      S.bass.push({ t: tF, dur: bar * 0.85, midi: c.bass, vel: 0.95, kind: spec.kit === 'fb' ? '808' : 'sub' });
      S.fx.push({ t: tF, dur: 3, kind: 'impact', soft: true });
    }
  });
  // pickups take the harmony that is sounding under them (the previous section's last chord)
  for (const p of S.pickups) { const h = S.harmony.find((x) => p.t >= x.time - 1e-6 && p.t < x.time + x.dur) || S.harmony[0]; p.chord = h.chord; }
  S.sc.sort((a, b) => a[0] - b[0]);
  S.drums.sort((a, b) => a.t - b.t);
  S.lead.sort((a, b) => a.t - b.t);
  S.dbl.sort((a, b) => a.t - b.t);
  S.vox.sort((a, b) => a.t - b.t);
  _scoreCache.set(spec.id, S);
  return S;
}

// ---------------------------------------------------------------- beat grid (for charting / visuals)
const _gridCache = new Map();
export function getBeatGrid(song) {
  const id = typeof song === 'string' ? song : song.id;
  if (_gridCache.has(id)) return _gridCache.get(id);
  const spec = SPEC_BY_ID.get(id); const meta = SONGS.find((s) => s.id === id);
  const sc = compose(spec);
  const beatLen = 60 / spec.bpm, barLen = beatLen * 4;
  const beats = [], downbeats = [];
  for (let i = 0; i < meta.totalBars * 4; i++) { const t = r4(spec.offset + i * beatLen); beats.push(t); if (i % 4 === 0) downbeats.push(t); }
  const pick = (k) => sc.drums.filter((d) => d.kind === k && d.vel > 0.4).map((d) => r4(d.t));
  const g = {
    songId: id, bpm: spec.bpm, offset: spec.offset, beatLen, barLen, stepLen: beatLen / 4, beatsPerBar: 4,
    duration: meta.duration, musicEnd: meta.musicEnd,
    beats, downbeats,
    sections: meta.sections.map((s, i) => ({ ...s, kind: spec.sections[i].name })),
    events: {
      kick: pick('kick'), snare: pick('snare'), hat: pick('hatC'),
      lead: [...sc.lead, ...sc.pickups].sort((a, b) => a.t - b.t).map((n) => ({ time: r4(n.t), dur: r4(n.dur), midi: n.midi })),
      bass: sc.bass.filter((n) => n.kind !== 'sub').map((n) => ({ time: r4(n.t), dur: r4(n.dur), midi: n.midi })),
      chords: sc.harmony.map((h) => ({ time: r4(h.time), dur: r4(h.dur), name: h.name })),
      fx: sc.fx.map((f) => ({ time: r4(f.t), dur: r4(f.dur), kind: f.kind })),
    },
  };
  _gridCache.set(id, g);
  return g;
}

// ---------------------------------------------------------------- self check (pure, runs anywhere)
export function selfCheck() {
  const problems = [], warnings = [], info = [];
  for (const spec of SPECS) {
    const meta = SONGS.find((s) => s.id === spec.id);
    const sc = compose(spec);
    const scalePcs = new Set(MODES[spec.mode].map((iv) => (iv + spec.tonic) % 12));
    if (meta.duration < 100 || meta.duration > 130) problems.push(`${spec.id}: duration ${meta.duration}s out of 100-130`);
    for (let i = 1; i < meta.sections.length; i++) if (Math.abs(meta.sections[i].start - meta.sections[i - 1].end) > 1e-3) problems.push(`${spec.id}: sections not contiguous at ${i}`);
    // progression totals vs bars
    for (const sec of spec.sections) {
      const tot = spec.progs[sec.prog].reduce((a, p) => a + p[1], 0);
      if ((sec.bars * 16) % tot !== 0 && sec.prog !== 'END') warnings.push(`${spec.id}/${sec.name}: ${sec.bars} bars not a multiple of progression ${sec.prog}`);
      if (sec.lead) { const nb = sec.lead.reduce((a, p) => a + spec.phrases[p].length, 0); if (sec.bars % nb !== 0) warnings.push(`${spec.id}/${sec.name}: lead phrase length ${nb} vs ${sec.bars} bars`); }
    }
    // voicings: chord tone sanity, range, voice leading
    for (const [name, [bass, voic]] of Object.entries(spec.chords)) {
      const ns = voic.split(' ').map(noteNum);
      for (const x of ns) if (x < 50 || x > 80) warnings.push(`${spec.id}: ${name} voicing note ${x} out of range`);
      if (noteNum(bass) > 40 || noteNum(bass) < 28) warnings.push(`${spec.id}: ${name} bass ${bass} out of sub range`);
      for (let i = 1; i < ns.length; i++) if (ns[i] <= ns[i - 1]) problems.push(`${spec.id}: ${name} voicing not ascending`);
    }
    for (const prog of Object.values(spec.progs)) for (let i = 0; i < prog.length; i++) {
      const a = noteNumList(spec.chords[prog[i][0]][1]), b = noteNumList(spec.chords[prog[(i + 1) % prog.length][0]][1]);
      const move = a.reduce((s, x, k) => s + Math.abs(x - b[k]), 0);
      if (move > 9) warnings.push(`${spec.id}: voice-leading jump ${prog[i][0]}->${prog[(i + 1) % prog.length][0]} = ${move} semitones`);
    }
    // melody: in key or chord tone; strong beats must be chord tones
    let nNotes = 0, strong = 0;
    for (const n of [...sc.lead, ...sc.pickups]) {
      nNotes++;
      const pc = n.midi % 12, trn = spec.sections[n.sec].transpose || 0;
      if (!scalePcs.has((pc - trn + 12) % 12) && !n.chord.pcs.has(pc)) problems.push(`${spec.id}: lead note ${n.midi} at ${n.t.toFixed(2)}s out of key`);
      if (n.step % 4 === 0 && n.nDur >= 2) { strong++; if (!n.chord.pcs.has(pc)) problems.push(`${spec.id}: strong-beat non-chord tone ${n.midi} over ${n.chord.name} at ${n.t.toFixed(2)}s`); }
      if (n.midi < 60 || n.midi > 88) warnings.push(`${spec.id}: lead note ${n.midi} out of range`);
    }
    // grid alignment
    const st = sc.stepLen;
    for (const d of sc.drums) if (d.kind === 'kick') {
      const k = (d.t - spec.offset) / st, fr = k - Math.floor(k + 1e-6);
      const onGrid = Math.abs(k - Math.round(k)) < 1e-4 || (spec.swingAll && Math.abs(fr - spec.swing) < 1e-4); // swung odd 16th
      if (!onGrid) problems.push(`${spec.id}: kick off grid at ${d.t}`);
    }
    for (const e of [...sc.lead, ...sc.bass, ...sc.drums, ...sc.chords]) if (e.t < 0 || e.t > meta.musicEnd + 0.01) problems.push(`${spec.id}: event outside song at ${e.t}`);
    info.push({ id: spec.id, duration: meta.duration, bars: meta.totalBars, leadNotes: nNotes, strongBeats: strong, drums: sc.drums.length, chords: sc.chords.length, bass: sc.bass.length, arp: sc.arp.length });
  }
  const res = { ok: problems.length === 0, problems, warnings, info, _seen: new Set() };
  Object.defineProperty(res, '_seen', { enumerable: false });
  _lastCheck = res;
  for (const m of SONGS) gateRender(m);
  return res;
}
// render-time gates, appended to the most recent selfCheck() result as songs / previews finish rendering:
//  master within 0.5 LU of its loudness target, preview within 1 LU of the full song, phase correlation > 0.3,
//  backbeat within 4 dB (RMS) of the kick
let _lastCheck = null;
function gateRender(meta) {
  const c = _lastCheck; if (!c) return;
  const spec = SPEC_BY_ID.get(meta.id), ri = meta.renderInfo, pi = meta.previewInfo;
  const add = (list, key, msg) => { if (c._seen.has(key)) return; c._seen.add(key); list.push(msg); c.ok = c.problems.length === 0; };
  if (ri) {
    if (Math.abs(ri.lufs - spec.lufs) > 0.5) add(c.problems, meta.id + 'lufs', `${meta.id}: master ${ri.lufs} LUFS, target ${spec.lufs} (+-0.5)`);
    if (ri.truePeakDb > -0.9) add(c.problems, meta.id + 'tp', `${meta.id}: true peak ${ri.truePeakDb} dBTP over -1.0`);
    if (ri.corr != null && ri.corr < 0.3) add(c.problems, meta.id + 'corr', `${meta.id}: phase correlation ${ri.corr} < 0.3`);
    const st = ri.stemsDb || {};
    if (st.kick != null && st.snare != null && st.kick - st.snare > 4) add(c.warnings, meta.id + 'bb', `${meta.id}: snare ${st.snare} dB vs kick ${st.kick} dB (backbeat > 4 dB under)`);
    // master budget: the clipper may touch <= 0.3 % of the samples, the glue average <= 1.2 dB
    if (ri.clipPct > 0.3) add(c.warnings, meta.id + 'clip', `${meta.id}: soft clipper active on ${ri.clipPct} % of samples (> 0.3 %)`);
    if (ri.glue && ri.glue.avgDb > 1.2) add(c.warnings, meta.id + 'glue', `${meta.id}: glue average ${ri.glue.avgDb} dB (> 1.2 dB)`);
    // mono compatibility: one phone speaker must not lose more than 1 LU, the arp stem not more than 2 dB
    if (ri.monoLossLU != null && ri.monoLossLU < -1.8) add(c.problems, meta.id + 'mono', `${meta.id}: mono fold-down ${ri.monoLossLU} LU (< -1.8)`);
    if (ri.arpMonoLossDb != null && ri.arpMonoLossDb < -2) add(c.problems, meta.id + 'arpmono', `${meta.id}: arp stem mono loss ${ri.arpMonoLossDb} dB (< -2)`);
    for (const p of ri.preDrop || []) if (p.lu > -6) add(c.warnings, meta.id + 'pd' + p.at, `${meta.id}: last bar before the drop at ${p.at}s is ${p.lu} LU (needs <= -6)`);
  }
  if (ri && pi && Math.abs(pi.lufs - ri.lufs) > 1.0) add(c.problems, meta.id + 'pv', `${meta.id}: preview ${pi.lufs} LUFS vs song ${ri.lufs} LUFS (> 1 LU apart)`);
}
function noteNumList(v) { return v.split(' ').map(noteNum); }

// ================================================================ DSP
class SVF {
  constructor() { this.ic1 = 0; this.ic2 = 0; this.a1 = 0; this.a2 = 0; this.a3 = 0; this.k = 1; this.lp = 0; this.bp = 0; this.hp = 0; }
  set(fc, q) {
    if (fc > SR * 0.45) fc = SR * 0.45; if (fc < 10) fc = 10;
    const g = Math.tan(Math.PI * fc / SR); this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
  }
  copy(o) { this.a1 = o.a1; this.a2 = o.a2; this.a3 = o.a3; this.k = o.k; }
  run(x) {
    const v3 = x - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2;
    this.lp = v2; this.bp = v1; this.hp = x - this.k * v1 - v2;
    return v2;
  }
}
function panGains(p) { const a = (p + 1) * Math.PI / 4; return [Math.cos(a) * Math.SQRT2, Math.sin(a) * Math.SQRT2]; }
function blep(ph, dt) {
  if (ph < dt) { const x = ph / dt; return x + x - x * x - 1; }
  if (ph > 1 - dt) { const x = (ph - 1) / dt; return x * x + x + x + 1; }
  return 0;
}

// -------------------------------------------------- drum kit: layered one-shots, round-robin variations
// Each voice is built like a produced sample: separate transient / body / tail layers with their own envelopes and
// saturation (and a short early-reflection room on snare / clap / tom), then peak-normalised. Every voice has 4
// takes (own noise seed, +-15 cents, +-0.5 dB); the player picks them by hash so repeats never machine-gun.
const KIT_P = {
  fb: { kick: { sub: 52, f0: 180, pt: 0.04, dec: 0.28, knock: 0.5, kf: 118, click: 0.75, cf: 2200, drive: 2.3, len: 0.6 }, snare: { f: 182, td: 0.075, nd: 0.17, tone: 0.62, noise: 0.95, bpf: 3000, room: 0.2, len: 0.5 } },
  cp: { kick: { sub: 54, f0: 150, pt: 0.034, dec: 0.27, knock: 0.45, kf: 108, click: 0.55, cf: 1900, drive: 1.7, len: 0.46 }, snare: { f: 196, td: 0.06, nd: 0.14, tone: 0.52, noise: 0.82, bpf: 3200, room: 0.26, len: 0.44 } },
  dnb: { kick: { sub: 55, f0: 210, pt: 0.028, dec: 0.21, knock: 0.65, kf: 132, click: 0.95, cf: 3000, drive: 2.7, len: 0.42 }, snare: { f: 205, td: 0.055, nd: 0.16, tone: 0.64, noise: 1.0, bpf: 3400, room: 0.22, len: 0.46 } },
  lofi: { kick: { sub: 50, f0: 125, pt: 0.032, dec: 0.28, knock: 0.35, kf: 92, click: 0.28, cf: 1200, drive: 1.4, len: 0.46 }, snare: { f: 178, td: 0.055, nd: 0.2, tone: 0.42, noise: 0.72, bpf: 2600, room: 0.34, len: 0.46 } },
};
const RR = 4;
function peakNorm(a, g = 1) { let m = 0; for (let i = 0; i < a.length; i++) { const v = a[i] < 0 ? -a[i] : a[i]; if (v > m) m = v; } const k = m > 0 ? g / m : g; for (let i = 0; i < a.length; i++) a[i] *= k; return a; }
function tailFade(env, i, n, frac) { const s = n * (1 - frac); return i > s ? env * (n - i) / (n - s) : env; }
// short early-reflection "room" (6 low-passed taps, 7-30 ms) mixed under a one-shot, in place
const ROOM_TAPS = [[0.0071, 0.62], [0.0109, 0.5], [0.0143, 0.44], [0.0181, 0.34], [0.0234, 0.27], [0.0297, 0.2]];
function addRoom(a, amt, lpC) {
  const lpd = new Float32Array(a.length); let lp = 0;
  for (let i = 0; i < a.length; i++) { lp += (a[i] - lp) * lpC; lpd[i] = lp; }
  ROOM_TAPS.forEach(([d, g], q) => { const k = Math.round(d * SR), gg = g * amt * (q & 1 ? -1 : 1); for (let i = a.length - 1; i >= k; i--) a[i] += lpd[i - k] * gg; });
}
function kickV(o, rnd, cents) {
  const n = (o.len * SR) | 0, a = new Float32Array(n), tune = Math.pow(2, cents / 1200);
  const bp = new SVF(); bp.set(o.cf * 1.15, 1.3);
  const sub = o.sub * tune, f0 = o.f0 * tune, kf = o.kf * tune; let ph = 0, pk = 0, dc = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    // body: sine swept f0 -> sub (pitch envelope ~pt), 12 ms hold, then exponential decay
    const f = sub + (f0 - sub) * Math.exp(-t / (o.pt * 0.4)); ph += f / SR; if (ph >= 1) ph -= 1;
    let env = t < 0.0006 ? t / 0.0006 : t < 0.012 ? 1 : Math.exp(-(t - 0.012) / o.dec);
    env = tailFade(env, i, n, 0.25);
    const body = Math.sin(TAU * ph) * env;
    // knock: 90-130 Hz punch layer (what phone speakers actually reproduce), 45 ms
    pk += kf / SR; if (pk >= 1) pk -= 1;
    const knock = Math.sin(TAU * pk) * Math.exp(-t / 0.045) * o.knock * (t < 0.001 ? t / 0.001 : 1);
    // saturated tail: drive grows after the transient (clean attack, harmonics on the tail); asymmetric -> 2nd harmonic
    const x = body + knock * 0.55, d = o.drive * (0.55 + 0.45 * Math.min(1, t / 0.04));
    let y = Math.tanh(d * (x + 0.18 * x * x)) / Math.tanh(d);
    dc += (y - dc) * 0.0015; y -= dc;
    // click: 0.5 ms band-passed noise burst + a 2.5 ms beater tone
    bp.run(rnd() * 2 - 1);
    const click = (bp.bp * bp.k * Math.exp(-t / 0.0005) * 1.3 + Math.sin(TAU * o.cf * t) * Math.exp(-t / 0.0025) * 0.3) * o.click;
    a[i] = y + click;
  }
  return a;
}
function snareV(o, rnd, cents) {
  const n = (o.len * SR) | 0, a = new Float32Array(n), tune = Math.pow(2, cents / 1200);
  const bpf = new SVF(); bpf.set(o.bpf, 0.9); const wires = new SVF(); wires.set(5200, 0.7); const wLP = new SVF(); wLP.set(9500, 0.7); const crackF = new SVF(); crackF.set(1800, 0.8);
  let p1 = 0, p2 = 0, p3 = 0, pB = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, drop = 1 + 0.32 * Math.exp(-t / 0.006);
    // body: two membrane modes (~180 / ~330 Hz) + a faint 3rd, each with its own decay
    p1 += o.f * tune * drop / SR; p2 += o.f * 1.8 * tune * drop / SR; p3 += o.f * 2.65 * tune / SR;
    const body = (Math.sin(TAU * p1) * Math.exp(-t / o.td) + 0.55 * Math.sin(TAU * p2) * Math.exp(-t / (o.td * 0.62)) + 0.18 * Math.sin(TAU * p3) * Math.exp(-t / 0.018)) * o.tone;
    // wires: noise through a ~3 kHz band-pass + a 5 kHz high-passed sizzle; stick crack on top
    const x = rnd() * 2 - 1; bpf.run(x); wires.run(x); crackF.run(x);
    let env = t < 0.0006 ? t / 0.0006 : Math.exp(-t / o.nd); env = tailFade(env, i, n, 0.2);
    const noise = (bpf.bp * bpf.k * 0.9 + wLP.run(wires.hp) * 0.75) * env * o.noise; // wires band 5-10 kHz
    const crack = crackF.bp * crackF.k * Math.exp(-t / 0.0035) * 0.9;
    // body layer: a ~200 Hz sine (pitch-dropping 8 %) with a 40 ms decay -> the "thwack" weight phone speakers keep
    pB += o.f * 1.08 * tune * (1 + 0.08 * Math.exp(-t / 0.01)) / SR;
    const bodyL = Math.sin(TAU * pB) * Math.exp(-t / 0.04) * (t < 0.0008 ? t / 0.0008 : 1) * 0.55;
    a[i] = Math.tanh(1.35 * (body + noise + crack + bodyL));
  }
  addRoom(a, o.room, 0.35);
  // parallel ("NY") compression on the snare itself: 4:1, 10 ms attack, 80 ms release, threshold 20 dB under the
  // peak, level-matched and blended 30 % -> the wires' sustain comes up, the crack stays
  {
    let pk = 0; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(a[i]));
    const th = pk * 0.1, at = 1 - Math.exp(-1 / (0.01 * SR)), rl = 1 - Math.exp(-1 / (0.08 * SR));
    const w = new Float32Array(n); let env = 0, dE = 0, wE = 0;
    for (let i = 0; i < n; i++) { const x = Math.abs(a[i]); env += (x - env) * (x > env ? at : rl); const g = env > th ? Math.pow(env / th, -0.75) : 1; w[i] = a[i] * g; dE += a[i] * a[i]; wE += w[i] * w[i]; }
    const m = Math.sqrt(dE / (wE + 1e-12)) * 0.3; for (let i = 0; i < n; i++) a[i] += w[i] * m;
  }
  return a;
}
function makeKit(kind, rnd) {
  const nz = () => rnd() * 2 - 1;
  const P = KIT_P[kind];
  const out = {};
  const cents = [-11, 6, -4, 14], gains = [1, 0.95, 1.05, 0.97]; // takes: +-15 cents, +-0.5 dB
  const variants = (fn) => { const v = []; for (let r = 0; r < RR; r++) v.push(peakNorm(fn(r, cents[r]), gains[r])); return v; };
  const tn = (c) => Math.pow(2, c / 1200);
  out.kick = variants((r, c) => kickV(P.kick, rnd, c * 0.5));
  out.snare = variants((r, c) => snareV(P.snare, rnd, c));
  // ghost: the same drum played softly -> darker, tighter (derived from each snare take)
  out.ghost = out.snare.map((s) => { const g = new Float32Array((0.16 * SR) | 0); let lp = 0; for (let i = 0; i < g.length; i++) { lp += (s[i] - lp) * 0.5; g[i] = lp * tailFade(Math.exp(-i / (0.045 * SR)), i, g.length, 0.2); } return peakNorm(g, 0.9); });
  out.tom = variants((r, c) => { // pitched membrane (pitch via playback rate in fills) + stick + short room
    const n = (0.42 * SR) | 0, a = new Float32Array(n); let ph = 0; const bp = new SVF(); bp.set(900, 1.2); const k = tn(c);
    for (let i = 0; i < n; i++) {
      const t = i / SR; ph += TAU * (118 + 70 * Math.exp(-t / 0.03)) * k / SR;
      let env = t < 0.001 ? t / 0.001 : Math.exp(-t / 0.2); env = tailFade(env, i, n, 0.2);
      a[i] = Math.tanh(1.5 * (Math.sin(ph) * env + bp.run(nz()) * Math.exp(-t / 0.012) * 0.5));
    }
    addRoom(a, 0.18, 0.3); return a;
  });
  out.clap = variants((r) => { // 3-4 hand bursts (spacing varies per take) + diffuse tail + room
    const n = (0.42 * SR) | 0, a = new Float32Array(n); const bp = new SVF(); bp.set(1250 + r * 60, 1.3); const bp2 = new SVF(); bp2.set(2400, 1.5);
    const nb = 3 + (r & 1), sp = [0.0085, 0.0102, 0.0093, 0.011][r];
    for (let i = 0; i < n; i++) {
      const t = i / SR; let env = 0;
      for (let q = 0; q < nb; q++) { const d = t - q * sp * (1 + 0.15 * Math.sin(q * 2.1 + r)); if (d >= 0 && d < sp) env = Math.max(env, Math.exp(-d / 0.0024) * (1 - 0.12 * q)); }
      const d = t - nb * sp; if (d >= 0) env = Math.max(env, Math.exp(-d / 0.1));
      const x = nz(); bp.run(x); bp2.run(x); a[i] = (bp.bp * 2.2 + bp2.bp * 0.7) * tailFade(env, i, n, 0.2);
    }
    addRoom(a, 0.3, 0.4); return a;
  });
  const metal = (len, dec, hpF, mul, noiseAmt, attack) => {
    const fr = [205.3, 304.4, 369.6, 522.7, 540, 800].map((x) => x * mul);
    const n = (len * SR) | 0, a = new Float32Array(n), ph = new Float64Array(6);
    for (let q = 0; q < 6; q++) ph[q] = rnd();
    const hp = new SVF(); hp.set(hpF, 0.8); const hp2 = new SVF(); hp2.set(hpF * 0.8, 0.7);
    for (let i = 0; i < n; i++) {
      const t = i / SR; let s = 0;
      for (let q = 0; q < 6; q++) { ph[q] += fr[q] / SR; if (ph[q] >= 1) ph[q] -= 1; s += ph[q] < 0.5 ? 1 : -1; }
      s = s / 6 * (1 - noiseAmt) + nz() * noiseAmt;
      hp.run(s); hp2.run(hp.hp);
      let env = Math.exp(-t / dec); if (t < attack) env *= t / attack; env = tailFade(env, i, n, 0.3);
      a[i] = hp2.hp * env * 1.6;
    }
    return a;
  };
  out.hatC = variants((r, c) => metal(0.12, 0.026 + r * 0.002, 7200, tn(c), 0.45, 0.0012));
  out.hatO = variants((r, c) => metal(0.5, 0.15 + r * 0.012, 6800, tn(c), 0.45, 0.001));
  out.ride = [0, 1].map((r) => { const a = metal(1.6, 0.55, 5200, 1.48 * tn(r ? 9 : -5), 0.3, 0.0008); let p = 0; for (let i = 0; i < a.length; i++) { const t = i / SR; p += TAU * (3350 + r * 40) / SR; a[i] += Math.sin(p) * Math.exp(-t / 0.3) * 0.12; } return peakNorm(a, gains[r]); });
  const crash = (len, dec, hpF, mul, noiseAmt, att, hp2F, ed, mg, ng) => {
    const n = (len * SR) | 0, a = new Float32Array(n); const m = metal(len, dec, hpF, mul, noiseAmt, att);
    const hp = new SVF(); hp.set(hp2F, 0.7);
    for (let i = 0; i < n; i++) { const t = i / SR; hp.run(nz()); let env = Math.exp(-t / ed); if (t < att) env *= t / att; env = tailFade(env, i, n, 0.4); a[i] = m[i] * mg + hp.hp * env * ng; }
    return peakNorm(a);
  };
  // two crashes (bright / darker-shorter) so consecutive crashes are never the identical sample
  out.crash = [crash(2.6, 1.0, 3600, 1.9, 0.6, 0.0015, 3200, 0.9, 0.6, 0.7), crash(2.2, 0.75, 3000, 2.3, 0.55, 0.0025, 2600, 0.7, 0.65, 0.6)];
  out.shaker = variants((r) => { const n = (0.09 * SR) | 0, a = new Float32Array(n); const bp = new SVF(); bp.set(7200 + r * 250, 1.2); const at = 0.005 + r * 0.0008; for (let i = 0; i < n; i++) { const t = i / SR; const env = t < at ? t / at : Math.exp(-(t - at) / 0.025); a[i] = bp.run(nz()) * env * 1.8; } return a; });
  out.rim = variants((r, c) => { const n = (0.08 * SR) | 0, a = new Float32Array(n); let p1 = 0, p2 = 0; const k = tn(c); for (let i = 0; i < n; i++) { const t = i / SR; p1 += TAU * 1720 * k / SR; p2 += TAU * 830 * k / SR; a[i] = Math.sin(p1) * Math.exp(-t / 0.008) * 0.6 + Math.sin(p2) * Math.exp(-t / 0.018) * 0.5 + nz() * Math.exp(-t / 0.002) * 0.4; } return a; });
  if (kind === 'lofi') { // dusty: low-pass everything (kick hardest)
    for (const k of Object.keys(out)) for (const a of out[k]) { let y = 0; const c = k === 'kick' ? 0.25 : 0.42; for (let i = 0; i < a.length; i++) { y += (a[i] - y) * c; a[i] = y; } peakNorm(a, k === 'kick' ? 1 : 0.98); }
  }
  return out;
}
// deterministic round-robin pick: each hit advances 1 or 2 takes (hash of time + kind) -> never the same take twice
function hash32(x) { x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return (x ^ (x >>> 16)) >>> 0; }

// -------------------------------------------------- render context
let R = null; // current render state (module-level for speed)
function stat(cat, v) { R.stats[cat] = (R.stats[cat] || 0) + v; }

function mixOneShot(smp, t, vel, pan, send, toS, rate, cat) {
  const i0 = Math.round(t * SR); if (i0 >= R.N) return;
  const [gl0, gr0] = panGains(pan); const gl = gl0 * vel, gr = gr0 * vel;
  const L = toS ? R.SL : R.AL, Rr = toS ? R.SR : R.AR, VL = R.VL, VR = R.VR;
  const n = Math.min(Math.floor((smp.length - 1) / rate), R.N - i0);
  let e = 0;
  if (rate === 1) {
    for (let i = 0; i < n; i++) { const x = smp[i]; const j = i0 + i; L[j] += x * gl; Rr[j] += x * gr; if (send) { VL[j] += x * gl * send; VR[j] += x * gr * send; } e += x * x; }
  } else {
    for (let i = 0; i < n; i++) { const p = i * rate, k = p | 0, f = p - k; const x = smp[k] + (smp[k + 1] - smp[k]) * f; const j = i0 + i; L[j] += x * gl; Rr[j] += x * gr; if (send) { VL[j] += x * gl * send; VR[j] += x * gr * send; } e += x * x; }
  }
  stat(cat, e * vel * vel);
}

// drum bus (rendered into the S bus, which the bass uses afterwards): parallel "NY" compression — a 4:1, 3 ms / 70 ms
// compressed copy, level-matched, blended 30 % under the dry kit for body and room; then summed into A and cleared
function drumBus(wet, dips) {
  const N = R.N, SL = R.SL, SRr = R.SR, AL = R.AL, AR = R.AR;
  // ear candy: 1-bar low-pass dips on the kit (18 kHz -> 2 kHz in 1/8 bar, hold, back open over the last 1/4)
  for (const d of dips || []) {
    const i0 = Math.max(0, Math.round(d.t * SR)), n = Math.round(d.dur * SR), i1 = Math.min(N, i0 + n + Math.round(0.05 * SR));
    const fl = R.f1, fr = R.f2; fl.ic1 = fl.ic2 = fr.ic1 = fr.ic2 = 0;
    for (let i = i0; i < i1; i++) {
      if (((i - i0) & 15) === 0) { const p = (i - i0) / n; const dn = Math.min(1, p * 8), up = Math.max(0, (p - 0.75) * 4); const x = Math.min(1, Math.max(0, dn - up)); fl.set(18000 * Math.pow(2000 / 18000, x * (2 - x)), 0.9); fr.copy(fl); }
      SL[i] = fl.run(SL[i]); SRr[i] = fr.run(SRr[i]);
    }
  }
  const at = 1 - Math.exp(-1 / (0.003 * SR)), rl = 1 - Math.exp(-1 / (0.07 * SR));
  let pk = 0; for (let i = 0; i < N; i += 7) { const a = Math.abs(SL[i]) + Math.abs(SRr[i]); if (a > pk) pk = a; }
  const th = Math.max(1e-4, pk * 0.5 * 0.18); // ~-15 dB under the loudest hit
  // drum clipper: the loudest kick / snare peaks are soft-clipped ~2 dB on their own bus (knee 4.7 dB under the
  // loudest hit), so the master limiter does not have to duck the whole mix for them
  const cth = Math.max(1e-4, pk * 0.5 * 0.58), cspan = cth * 0.35;
  let env = 0, dE = 0, wE = 0;
  for (let i = 0; i < N; i++) {
    let l = SL[i], r = SRr[i];
    if (l > cth) l = cth + cspan * Math.tanh((l - cth) / cspan); else if (l < -cth) l = -cth - cspan * Math.tanh((-l - cth) / cspan);
    if (r > cth) r = cth + cspan * Math.tanh((r - cth) / cspan); else if (r < -cth) r = -cth - cspan * Math.tanh((-r - cth) / cspan);
    const a = Math.max(Math.abs(l), Math.abs(r));
    env += (a - env) * (a > env ? at : rl);
    const g = env > th ? Math.pow(env / th, -0.75) : 1;
    AL[i] += l; AR[i] += r;              // dry kit
    SL[i] = l * g; SRr[i] = r * g;       // S now holds the compressed copy
    if ((i & 3) === 0) { dE += l * l + r * r; wE += SL[i] * SL[i] + SRr[i] * SRr[i]; }
  }
  const m = Math.sqrt(dE / (wE + 1e-12)) * wet; // level-matched, then blended
  for (let i = 0; i < N; i++) { AL[i] += SL[i] * m; AR[i] += SRr[i] * m; }
  SL.fill(0); SRr.fill(0);
}

// generic stereo writer from tmp buffers
// haas > 0: the side signal is delayed by `haas` samples against the mid (decorrelated, mono-compatible width)
function writeTmp(i0, len, g, send, toS, cat, width = 1, haas = 0) {
  const L = toS ? R.SL : R.AL, Rr = toS ? R.SR : R.AR; const tl = R.tmpL, tr = R.tmpR; let e = 0;
  const n = Math.min(len, R.N - i0);
  if (haas > 0) {
    for (let i = 0; i < n; i++) {
      const m = (tl[i] + tr[i]) * 0.5 * g, k = i - haas, sd = k >= 0 ? (tl[k] - tr[k]) * 0.5 * g * width : 0;
      const a = m + sd, b = m - sd; const j = i0 + i; L[j] += a; Rr[j] += b; R.VL[j] += a * send; R.VR[j] += b * send; e += a * a + b * b;
    }
  } else {
    for (let i = 0; i < n; i++) { const m = (tl[i] + tr[i]) * 0.5 * g, sd = (tl[i] - tr[i]) * 0.5 * g * width; const a = m + sd, b = m - sd; const j = i0 + i; L[j] += a; Rr[j] += b; R.VL[j] += a * send; R.VR[j] += b * send; e += a * a + b * b; }
  }
  stat(cat, e * 0.5);
}

// RBJ biquad (transposed direct form II); per-instance state
class Biquad {
  constructor() { this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; this.z1 = 0; this.z2 = 0; }
  _set(b0, b1, b2, a0, a1, a2) { this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0; return this; }
  hp(f, q = 0.707) { const w = TAU * Math.min(f, SR * 0.45) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q); return this._set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al); }
  lp(f, q = 0.707) { const w = TAU * Math.min(f, SR * 0.45) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q); return this._set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al); }
  bp(f, q = 0.707) { const w = TAU * Math.min(f, SR * 0.45) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q); return this._set(al, 0, -al, 1 + al, -2 * c, 1 - al); }
  peak(f, q, db) { const A = Math.pow(10, db / 40), w = TAU * Math.min(f, SR * 0.45) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q); return this._set(1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A); }
  shelf(f, db, high) {
    const A = Math.pow(10, db / 40), w = TAU * Math.min(f, SR * 0.45) / SR, c = Math.cos(w), s = Math.sin(w), al = s / 2 * Math.SQRT2, k = 2 * Math.sqrt(A) * al;
    return high
      ? this._set(A * ((A + 1) + (A - 1) * c + k), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - k), (A + 1) - (A - 1) * c + k, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - k)
      : this._set(A * ((A + 1) - (A - 1) * c + k), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - k), (A + 1) + (A - 1) * c + k, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - k);
  }
  reset() { this.z1 = this.z2 = 0; return this; }
  run(x) { const y = this.b0 * x + this.z1; this.z1 = this.b1 * x - this.a1 * y + this.z2; this.z2 = this.b2 * x - this.a2 * y; return y; }
  /** process a whole array in place */
  proc(X, n = X.length) { const { b0, b1, b2, a1, a2 } = this; let z1 = this.z1, z2 = this.z2; for (let i = 0; i < n; i++) { const x = X[i], y = b0 * x + z1; z1 = b1 * x - a1 * y + z2; z2 = b2 * x - a2 * y; X[i] = y; } this.z1 = z1; this.z2 = z2; }
}
// chord-stem EQ (per event, on the tmp buffers): 12 dB/oct high-pass + a 300 Hz dip, so pads and comps leave the
// low-mids to kick and bass (phone speakers cannot play them anyway and the mix gets muddy)
function chordEQ(len, hpF) {
  const a = R.eq[0].hp(hpF, 0.707).reset(), b = R.eq[1].hp(hpF, 0.707).reset(), c = R.eq[2].peak(230, 1, -3).reset(), d = R.eq[3].peak(230, 1, -3).reset();
  a.proc(R.tmpL, len); b.proc(R.tmpR, len); c.proc(R.tmpL, len); d.proc(R.tmpR, len);
  const e = R.eq[6].peak(400, 1, -1.5).reset(), f = R.eq[7].peak(400, 1, -1.5).reset();
  e.proc(R.tmpL, len); f.proc(R.tmpR, len);
}

const RC12 = Math.pow(2, 12 / 1200), RC7 = Math.pow(2, 7 / 1200);
const DET7 = [-1, -0.64, -0.3, 0, 0.3, 0.64, 1], AMP7 = [0.72, 0.86, 0.95, 1, 0.95, 0.86, 0.72];
const DET5 = [-1, -0.45, 0, 0.45, 1], AMP5 = [0.8, 0.93, 1, 0.93, 0.8];
// supersaw chord voice (stab / pad / swell)
function renderSaw(ev, o, sectionDur) {
  const i0 = Math.round(ev.t * SR); if (i0 >= R.N) return;
  const relS = o.rel * SR, durS = ev.dur * SR;
  const len = Math.min(R.tmpL.length, Math.floor(durS + relS * 7));
  const L = R.tmpL, Rr = R.tmpR; L.fill(0, 0, len); Rr.fill(0, 0, len);
  const V = o.voices, DET = V === 7 ? DET7 : DET5, AMP = V === 7 ? AMP7 : AMP5;
  const norm = 1 / Math.sqrt(V * ev.notes.length);
  // pitch bend into the note (future-bass swell): bend semitones -> 0 over 1/8 beat, eased out
  const BM = R.bendMul; let bl = 0;
  if (ev.bend) { bl = Math.min(BM.length, Math.floor(R.beat / 8 * SR)); for (let i = 0; i < bl; i++) { const u = 1 - i / bl; BM[i] = Math.pow(2, ev.bend * u * u / 12); } }
  for (const note of ev.notes) {
    const f = mtof(note);
    for (let v = 0; v < V; v++) {
      const fv = f * Math.pow(2, DET[v] * o.detune / 1200), dt0 = fv / SR;
      let ph = R.rng();
      // wide (drop) chords: alternate the unison voices hard left / right (+-0.9; the centre voice stays centred), so
      // every detuned pair is split across the image -> a wide, decorrelated supersaw that still sums to mono cleanly
      const mid = V >> 1, alt = ev.wide && !ev.mono ? (v === mid ? 0 : ((v < mid) === !(v & 1) ? -1 : 1) * 0.9) : null;
      const [gl, gr] = panGains(alt != null ? alt : DET[v] * o.width); const a = AMP[v] * norm;
      const al = a * gl, ar = a * gr;
      for (let i = 0; i < len; i++) {
        const dt = i < bl ? dt0 * BM[i] : dt0;
        ph += dt; if (ph >= 1) ph -= 1;
        let s = 2 * ph - 1;
        if (ph < dt) { const x = ph / dt; s -= x + x - x * x - 1; } else if (ph > 1 - dt) { const x = (ph - 1) / dt; s -= x * x + x + x + 1; }
        L[i] += s * al; Rr[i] += s * ar;
      }
    }
  }
  const fl = R.f1, fr = R.f2; fl.ic1 = fl.ic2 = fr.ic1 = fr.ic2 = 0;
  const atkS = Math.max(1, o.atk * SR), rc = Math.exp(-1 / relS);
  const br = ev.bright;
  let rel = 1;
  // 1/16 gain chop (depth 0.8), smoothed so the gate never clicks
  const chopS = ev.chop ? ev.chop * SR : 0, chopK = 1 - Math.exp(-1 / (0.0025 * SR)); let cg = 1;
  // formant LFO (drop stabs): a band-pass "vowel" peak sweeping ~650 Hz <-> ~1900 Hz once per 2 beats (song-synced),
  // added on top of the low-pass -> the chord bus "talks" (oh -> eh) instead of sitting static
  const fmA = o.formant || 0, f3 = R.f3, f4 = R.f4; if (fmA) { f3.ic1 = f3.ic2 = f4.ic1 = f4.ic2 = 0; }
  for (let i = 0; i < len; i++) {
    if ((i & 15) === 0) {
      const t = i / SR; let fc;
      if (ev.sweep) { const p = ev.sweep[0] + (ev.sweep[1] - ev.sweep[0]) * Math.min(1, i / durS); fc = 350 * Math.pow(22, p * p); }
      else { const c1 = Math.min(o.cut0, o.cut1 * (ev.lpMul || 1)); fc = (c1 + (o.cut0 - c1) * Math.exp(-t / o.cutDecay)) * (0.35 + 0.65 * br); }
      if (ev.tilt) fc *= ev.tilt[0] + (ev.tilt[1] - ev.tilt[0]) * Math.min(1, i / durS); // drop phrase-1 filter opening
      fl.set(fc, o.q); fr.copy(fl);
      if (fmA) { const ph = (ev.t + t) / (2 * R.beat); f3.set(650 * Math.pow(2.9, 0.5 - 0.5 * Math.cos(TAU * ph)), 2.2); f4.copy(f3); }
    }
    let env = i < atkS ? i / atkS : 1;
    if (chopS) { const ph = (i % chopS) / chopS; cg += ((ph < 0.55 ? 1 : 0.2) - cg) * chopK; env *= cg; }
    if (i > durS) { rel *= rc; env *= rel; }
    let yl = fl.run(L[i]), yr = fr.run(Rr[i]);
    if (fmA) { f3.run(yl); f4.run(yr); yl += f3.bp * fmA; yr += f4.bp * fmA; }
    L[i] = yl * env; Rr[i] = yr * env;
  }
  chordEQ(len, o.hp || 200);
  // drops: wide (side Haas-delayed 10 ms); mono-flagged sections (intros / breaks): narrow
  if (ev.mono) writeTmp(i0, len, o.gain * ev.vel, o.send, true, 'chords', 0.25);
  else if (ev.wide) writeTmp(i0, len, o.gain * ev.vel, o.send, true, 'chords', 2.3, Math.round(0.014 * SR));
  else writeTmp(i0, len, o.gain * ev.vel, o.send, true, 'chords', 1.7);
}

// fast sine (table, linear interp); x in cycles
const SIN_N = 4096, SIN_T = new Float32Array(SIN_N + 1); for (let i = 0; i <= SIN_N; i++) SIN_T[i] = Math.sin(TAU * i / SIN_N);
function fsin(x) { x -= Math.floor(x); const p = x * SIN_N, k = p | 0; return SIN_T[k] + (SIN_T[k + 1] - SIN_T[k]) * (p - k); }

// FM electric piano / rhodes
function renderEP(ev, o) {
  const i0 = Math.max(0, Math.round((ev.t + (ev.jit || 0)) * SR)); if (i0 >= R.N) return;
  const durS = ev.dur * SR, relS = o.rel * SR;
  const len = Math.min(R.tmpL.length, Math.floor(durS + relS * 7));
  const L = R.tmpL, Rr = R.tmpR; L.fill(0, 0, len); Rr.fill(0, 0, len);
  const rc = Math.exp(-1 / relS), dk = Math.exp(-1 / (o.decay * SR)), ik = Math.exp(-1 / (o.iDecay * SR)), tk = Math.exp(-1 / (0.03 * SR));
  ev.notes.forEach((note, ni) => {
    const f = mtof(note); const dC = f / SR, dT = f * o.tineRatio / SR;
    const delay = Math.round((ev.roll || 0) * ni * SR);
    let pc = 0, pm = 0, pt = 0, env = 1, idx = o.i0 * (0.6 + 0.4 * ev.vel), tine = o.tine, rel = 1;
    const pan = (ni / Math.max(1, ev.notes.length - 1) - 0.5) * o.width; const [gl, gr] = panGains(pan);
    const scale = 1 / Math.sqrt(ev.notes.length) * Math.min(1, 330 / f + 0.45);
    for (let i = delay; i < len; i++) {
      const s = fsin(pc + fsin(pm) * (idx + o.i1) * 0.15915494) + (tine > 1e-4 ? fsin(pt) * tine : 0);
      pc += dC; pm += dC; pt += dT; if (pc > 1) pc -= 1; if (pm > 1) pm -= 1; if (pt > 1) pt -= 1;
      env *= dk; idx *= ik; tine *= tk;
      let e = env * scale; const k = i - delay;
      if (k < 40) e *= k / 40;
      if (i > durS) { rel *= rc; e *= rel; if (e < 2e-5) break; }
      else if (k > 400 && e < 2e-5) break;
      L[i] += s * e * gl; Rr[i] += s * e * gr;
    }
  });
  if (o.trem) { const w = TAU * o.trem / SR; for (let i = 0; i < len; i++) { const m = Math.sin(w * (i0 + i)) * 0.18; L[i] *= 1 + m; Rr[i] *= 1 - m; } }
  chordEQ(len, o.hp || 140);
  writeTmp(i0, len, o.gain * ev.vel, o.send, true, 'chords', 1.4);
}

// additive piano (mono into the lead bus, or panned stereo for chords) using recursive sine oscillators.
// Per note: inharmonic partials with per-partial decay, the 3 lowest partials doubled by a 2nd string detuned
// ~+-1 cent (the slow beating of a real unison), velocity-dependent brightness, a hammer knock + felt thump, and a
// copy into the sympathetic-resonance send R.PS (rendered later as undamped strings ringing along with the chord).
const PIANO_DET = [0, 1.0007, 0.99955, 1.0004];
function renderPiano(midi, t, dur, vel, bright, out, gain, outR = null, pan = 0, maxP = 10) {
  const i0 = Math.round(t * SR); if (i0 >= R.N) return 0;
  const f = mtof(midi); const P = Math.min(maxP, vel > 0.8 ? 14 : 10), B = 0.00038;
  const T1 = 2.6 * Math.min(1.6, Math.max(0.5, 330 / f));
  const durS = dur * SR; const len = Math.min(R.N - i0, Math.floor(durS + 0.35 * SR * 4), Math.floor(T1 * 5 * SR));
  const [gl, gr] = outR ? panGains(pan) : [1, 0];
  const PS = R.PS, ps = R.psSend || 0;
  let e = 0;
  for (let n = 1; n <= P; n++) {
    const fn0 = f * n * Math.sqrt(1 + B * n * n); if (fn0 > SR * 0.42) break;
    // two-band velocity timbre: low partials follow velocity, upper partials follow velocity^2 (harder = brighter)
    const amp0 = gain * vel * Math.pow(n, -1.15) * Math.pow(0.55 + 0.4 * bright * vel, n - 1) * (n > 3 ? 0.55 + 0.9 * vel * vel : 1);
    const d = Math.exp(-1 / ((T1 / (1 + 0.55 * (n - 1))) * SR));
    const dr = Math.exp(-1 / (0.12 * SR));
    const strings = n <= 3 ? 2 : 1;
    for (let sI = 0; sI < strings; sI++) {
      const fn = fn0 * PIANO_DET[strings === 2 ? 1 + sI : 0], w = TAU * fn / SR, k = 2 * Math.cos(w);
      let env = amp0 / strings * (sI ? 0.95 : 1.05); const floor = Math.max(1e-7, gain * vel * 6e-4);
      // recursive oscillator: y[i+1] = 2cos(w) y[i] - y[i-1], y[0]=0, y[-1]=sin(-w)  => y[i] = sin(i w)
      let ya = 0, yb = Math.sin(-w);
      for (let i = 0; i < len; i++) {
        let a = env; if (i < 60) a *= i / 60;
        const v = ya * a, j = i0 + i;
        if (outR) { out[j] += v * gl; outR[j] += v * gr; } else out[j] += v;
        if (ps) PS[j] += v * ps;
        e += v * v * strings; // (unison strings sum coherently)
        const yn = k * ya - yb; yb = ya; ya = yn;
        env *= d; if (i > durS) env *= dr;
        if (env < floor && i > 64) break; // partial has decayed 60 dB
      }
    }
  }
  // hammer: a bright knock (band-passed ~1.4 kHz, 6 ms) + felt thump (low-passed, 12 ms)
  let lp = 0, lf = 0, kb = 0, kl = 0; const hs = SR / 44100;
  const hl = Math.min(len, Math.floor(0.04 * SR)), kc = 1 - Math.exp(-TAU * 1400 / SR);
  for (let i = 0; i < hl; i++) {
    const x = R.rng() * 2 - 1; lp += (x - lp) * 0.3; lf += (x - lf) * 0.02; kl += (x - kl) * kc; kb += (kl - kb) * kc * 0.5;
    const v = (lp * 0.22 * vel * Math.exp(-i / (90 * hs)) + lf * 0.9 * Math.exp(-i / (0.012 * SR)) + (kl - kb) * 0.5 * vel * Math.exp(-i / (0.006 * SR))) * gain * vel;
    const j = i0 + i; if (outR) { out[j] += v * gl; outR[j] += v * gr; } else out[j] += v;
  }
  return e;
}

// sympathetic resonance: 8 undamped "strings" (high-Q 2-pole resonators) tuned to the sounding chord's tones in
// octaves 3-5, excited by the piano send R.PS; they retune at each chord change and ring ~1.5 s -> a soft halo of the
// harmony behind the piano (stereo-spread, into the dry bus + reverb send)
function renderSympathetic(harmony, w0, amt) {
  const N = R.N, PS = R.PS; if (!PS) return;
  const NR = 8, c1 = new Float64Array(NR), c2 = new Float64Array(NR), y1 = new Float64Array(NR), y2 = new Float64Array(NR), gn = new Float64Array(NR);
  const rr = Math.exp(-1 / (1.5 * SR / Math.PI)); // ~1.5 s ring
  let hi = 0, e = 0;
  const tune = (h) => {
    const pcs = [...h.chord.pcs].sort((a, z) => a - z); let q = 0;
    for (let oct = 4; oct <= 6 && q < NR; oct++) for (const pc of pcs) { if (q >= NR) break; const fr = mtof(oct * 12 + pc); const w = TAU * fr / SR; c1[q] = 2 * rr * Math.cos(w); c2[q] = -rr * rr; gn[q] = (1 - rr) * 2 * Math.sin(w); q++; } // unity gain at resonance
    for (; q < NR; q++) { c1[q] = 0; c2[q] = 0; gn[q] = 0; }
  };
  const times = harmony.map((h) => Math.round((h.time - w0) * SR));
  while (hi + 1 < harmony.length && times[hi + 1] <= 0) hi++;
  tune(harmony[hi]);
  for (let i = 0; i < N; i++) {
    if (hi + 1 < harmony.length && i >= times[hi + 1]) { hi++; tune(harmony[hi]); }
    const x = PS[i]; let l = 0, r = 0;
    for (let q = 0; q < NR; q++) { const y = gn[q] * x + c1[q] * y1[q] + c2[q] * y2[q]; y2[q] = y1[q]; y1[q] = y; if (q & 1) r += y; else l += y; }
    l *= amt; r *= amt;
    R.AL[i] += l + r * 0.3; R.AR[i] += r + l * 0.3; R.VL[i] += l * 0.6; R.VR[i] += r * 0.6; e += l * l + r * r;
  }
  stat('chords', e * 0.5);
}

// lead synths → mono lead bus R.LD
function renderLead(ev, kind, prev) {
  const i0 = Math.max(0, Math.round((ev.t + (ev.jit || 0)) * SR)); if (i0 >= R.N) return;
  const out = R.LD;
  if (kind === 'piano') { stat('lead', renderPiano(ev.midi, Math.max(0, ev.t + (ev.jit || 0)), ev.dur, ev.vel, ev.bright, out, 0.34, null, 0, 14)); return; }
  const f = mtof(ev.midi); const durS = ev.dur * SR;
  const relS = (kind === 'pluck' ? 0.09 : 0.12) * SR, rc = Math.exp(-1 / relS);
  const len = Math.min(R.N - i0, Math.floor(durS + relS * 6));
  const svf = R.f1; svf.ic1 = svf.ic2 = 0;
  // stereo width layer: 2 extra voices detuned +-8 cents, panned +-0.5, -6 dB, own filters
  const sv3 = R.f3, sv4 = R.f4; sv3.ic1 = sv3.ic2 = sv4.ic1 = sv4.ic2 = 0;
  // (drops / choruses: the width voices go out to +-0.85 at -4 dB, detuned +-11 cents -> a wide lead stack)
  const wp = ev.wide ? 0.85 : 0.5, [wl3, wr3] = panGains(-wp), [wl4, wr4] = panGains(wp), dU = Math.pow(2, (ev.wide ? 11 : 8) / 1200), dD = 1 / dU;
  let p4 = R.rng(), p5 = R.rng(); const WL = R.AL, WR = R.AR, send = 0.3;
  let p1 = R.rng(), p2 = R.rng(), p3 = R.rng();
  // portamento: legato leaps of a 4th or more glide 30-60 ms; smaller legato steps glide 35 ms on the synlead and on
  // pluck notes of an 8th or longer (fast 16th runs stay articulated)
  const legato = prev && ev.t > prev.t && ev.t - (prev.t + prev.dur) < 0.03;
  const leap = legato ? Math.abs(ev.midi - prev.midi) : 0;
  const glideT = leap >= 5 ? 0.03 + Math.min(0.03, (leap - 5) * 0.005) : leap > 0 && (kind === 'synlead' || (ev.nDur || 0) >= 2) ? 0.035 : 0;
  // vibrato (5.5 Hz, +-12 cents) fades in after 250 ms on notes longer than a beat
  const vib = ev.dur > R.beat * 0.95 ? 0.0069 : 0;
  const glideFrom = glideT ? mtof(prev.midi) : f;
  let rel = 1, e = 0;
  const br = 0.45 + 0.55 * ev.bright;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    let ff = f;
    if (glideT && t < glideT) { const u = t / glideT; ff = glideFrom * Math.pow(f / glideFrom, u * (2 - u)); }
    if (vib && t > 0.25) ff *= 1 + vib * fsin(5.5 * (t - 0.25)) * Math.min(1, (t - 0.25) * 3.3);
    const d1 = ff / SR, d2 = ff * 1.0045 / SR, d3 = ff * 0.5 / SR;
    p1 += d1; if (p1 >= 1) p1 -= 1; p2 += d2; if (p2 >= 1) p2 -= 1; p3 += d3; if (p3 >= 1) p3 -= 1;
    let s = (2 * p1 - 1 - blep(p1, d1)) + (2 * p2 - 1 - blep(p2, d2));
    if (kind === 'synlead') { let q = p1 + 0.5; if (q >= 1) q -= 1; s = s * 0.6 + ((2 * p1 - 1 - blep(p1, d1)) - (2 * q - 1 - blep(q, d1))) * 0.5; }
    else s += fsin(p3) * 0.5;
    if ((i & 15) === 0) {
      const fc = kind === 'pluck' ? (900 + 5200 * Math.exp(-t / 0.11)) * br + ff * 1.2 : (1800 + 2600 * Math.exp(-t / 0.2)) * br + ff;
      svf.set(fc, kind === 'pluck' ? 1.1 : 0.9); sv3.copy(svf); sv4.copy(svf);
    }
    let env;
    if (kind === 'pluck') env = t < 0.002 ? t / 0.002 : 0.5 + 0.5 * Math.exp(-(t - 0.002) / 0.16);
    else env = t < 0.012 ? t / 0.012 : 0.85 + 0.15 * Math.exp(-(t - 0.012) / 0.2);
    if (i > durS) { rel *= rc; env *= rel; }
    const y = svf.run(s) * env * ev.vel * 0.3;
    out[i0 + i] += y;
    const d4 = ff * dU / SR, d5 = ff * dD / SR; p4 += d4; if (p4 >= 1) p4 -= 1; p5 += d5; if (p5 >= 1) p5 -= 1;
    const ga = env * ev.vel * 0.3 * (ev.wide ? 0.62 : 0.5);
    const ya = sv3.run(2 * p4 - 1 - blep(p4, d4)) * ga, yb = sv4.run(2 * p5 - 1 - blep(p5, d5)) * ga;
    const j = i0 + i, l = ya * wl3 + yb * wl4, r = ya * wr3 + yb * wr4;
    if (!ev.noWide) { WL[j] += l; WR[j] += r; R.VL[j] += l * send; R.VR[j] += r * send; }
    e += y * y + 0.5 * (l * l + r * r);
  }
  stat('lead', e);
}

// arps
function renderArp(ev, kind) {
  const i0 = Math.max(0, Math.round((ev.t + (ev.jit || 0)) * SR)); if (i0 >= R.N) return;
  const f = mtof(ev.midi); const durS = ev.dur * SR;
  const len = Math.min(R.N - i0, Math.floor(durS + 0.25 * SR));
  const [gl, gr] = panGains(ev.pan);
  const L = R.SL, Rr = R.SR; let e = 0;
  // width without delay: complementary L/R EQ — the left channel gets the arp's top lifted and its body dipped, the
  // right channel the mirror image (side = k * (high - low) around a 1.6 kHz crossover). L + R is exactly the dry
  // arp, so a phone speaker summing to mono hears no comb filter and loses < 0.5 dB
  const xc = 1 - Math.exp(-TAU * 1600 / SR), wk = 0.42; let xl = 0; let eM = 0;
  if (kind === 'bell8' || kind === 'bell' || kind === 'counter') {
    // counter-line bells: rounder (lower index, 2:1 ratio), longer, more reverb — answers the lead without fighting it
    const ctr = kind === 'counter';
    let pc = 0, pm = 0; const dC = TAU * f / SR, dM = TAU * f * (ctr ? 2 : 3.5) / SR, idx = ctr ? 0.9 : 1.6, dec = ctr ? 0.5 : 0.22;
    for (let i = 0; i < len; i++) {
      const t = i / SR; const s = Math.sin(pc + Math.sin(pm) * idx * Math.exp(-t / 0.08)); pc += dC; pm += dM;
      let env = Math.exp(-t / dec) * (i < 30 ? i / 30 : 1); if (i > durS) env *= Math.exp(-(i - durS) / ((ctr ? 0.15 : 0.08) * SR));
      const y = s * env * ev.vel * (kind === 'bell8' ? 0.24 : ctr ? 0.17 : 0.2); const j = i0 + i;
      xl += (y - xl) * xc; const sd = (y - 2 * xl) * wk, a = (y + sd) * gl, b = (y - sd) * gr, sn = ctr ? 0.6 : 0.4;
      L[j] += a; Rr[j] += b; R.VL[j] += a * sn; R.VR[j] += b * sn; e += a * a + b * b; eM += (a + b) * (a + b) * 0.5;
    }
  } else {
    const svf = R.f2; svf.ic1 = svf.ic2 = 0; let ph = R.rng(); const dt = f / SR;
    const soft = kind === 'soft';
    for (let i = 0; i < len; i++) {
      const t = i / SR; ph += dt; if (ph >= 1) ph -= 1; let q = ph + 0.32; if (q >= 1) q -= 1;
      const s = (2 * ph - 1 - blep(ph, dt)) - (2 * q - 1 - blep(q, dt));
      if ((i & 15) === 0) svf.set((soft ? 1200 : 1800) + (soft ? 1800 : 5200) * Math.exp(-t / 0.05), 1.2);
      let env = (t < 0.002 ? t / 0.002 : Math.exp(-t / (soft ? 0.18 : 0.09))); if (i > durS) env *= Math.exp(-(i - durS) / (0.03 * SR));
      const y = svf.run(s) * env * ev.vel * (soft ? 0.12 : 0.22); const j = i0 + i;
      xl += (y - xl) * xc; const sd = (y - 2 * xl) * wk, a = (y + sd) * gl, b = (y - sd) * gr;
      L[j] += a; Rr[j] += b; R.VL[j] += a * 0.3; R.VR[j] += b * 0.3; e += a * a + b * b; eM += (a + b) * (a + b) * 0.5;
    }
  }
  stat('arp', e / 2); stat('arpMono', eM / 2);
}

// bass voices (mono → sidechain bus)
function renderBass(ev) {
  const i0 = Math.max(0, Math.round((ev.t + (ev.jit || 0)) * SR)); if (i0 >= R.N) return;
  const f = mtof(ev.midi); const durS = ev.dur * SR;
  const relS = (ev.kind === 'sub' ? 0.04 : 0.05) * SR, rc = Math.exp(-1 / relS);
  const len = Math.min(R.N - i0, Math.floor(durS + relS * 6));
  const L = R.SL, Rr = R.SR; const svf = R.f1; svf.ic1 = svf.ic2 = 0; const svf2 = R.f2; svf2.ic1 = svf2.ic2 = 0;
  let p = 0, p2 = R.rng(), p3 = R.rng(), p4 = R.rng(), p5 = R.rng(), rel = 1, e = 0; const k = ev.kind;
  const dt = f / SR;
  let lfo = 0, yR = 0; const sv3 = R.f3, sv4 = R.f4;
  const sv5 = R.f5;
  if (k === 'reese') { sv3.ic1 = sv3.ic2 = sv4.ic1 = sv4.ic2 = sv5.ic1 = sv5.ic2 = 0; sv4.set(2000, 2.2); sv3.set(350, 0.55); sv5.copy(sv3); }
  // parallel "phone-speaker" layer: the bass, driven hard and band-passed 400-1500 Hz, ~-12 dB under the clean bass,
  // so the bass line's harmonics stay audible where small speakers have no low end
  const pHP = R.eq[4].hp(400, 0.7).reset(), pLP = R.eq[5].lp(1500, 0.7).reset(), pDrive = k === 'sub' || k === 'swell' ? 7 : k === '808' ? 5 : 3.5;
  const pMix = (k === 'mid' ? 0.12 : 0.24) / Math.tanh(pDrive * 0.4);
  const swellA = Math.max(0.05, durS * 0.55 / SR);
  for (let i = 0; i < len; i++) {
    const t = i / SR; let y; yR = NaN;
    if (k === 'sub' || k === 'swell') {
      p += dt; if (p >= 1) p -= 1;
      y = Math.tanh(1.6 * Math.sin(TAU * p)) * 0.78;
      const a = k === 'swell' ? Math.pow(Math.min(1, t / swellA), 2) : t < 0.006 ? t / 0.006 : 1; y *= a;
    } else if (k === 'growl') {
      const d2 = dt * 1.006; p2 += dt; if (p2 >= 1) p2 -= 1; p3 += d2; if (p3 >= 1) p3 -= 1;
      const s = (2 * p2 - 1 - blep(p2, dt)) + (2 * p3 - 1 - blep(p3, d2));
      if ((i & 15) === 0) svf.set(260 + 2400 * Math.exp(-t / 0.08), 2.2);
      y = Math.tanh(2.6 * svf.run(s)) * 0.185 * (t < 0.003 ? t / 0.003 : 1);
    } else if (k === 'reese') {
      // 4 detuned saws (+-12 / +-7 cents) split L/R, a 1/4-note LFO on the filter and a 2 kHz band-passed
      // distortion layer riding the same LFO
      const da = dt * RC12, db = dt / RC12, dc = dt * RC7, dd = dt / RC7;
      p2 += da; if (p2 >= 1) p2 -= 1; p3 += db; if (p3 >= 1) p3 -= 1; p4 += dc; if (p4 >= 1) p4 -= 1; p5 += dd; if (p5 >= 1) p5 -= 1;
      const sa = 2 * p2 - 1 - blep(p2, da), sb = 2 * p3 - 1 - blep(p3, db), sc2 = 2 * p4 - 1 - blep(p4, dc), sd = 2 * p5 - 1 - blep(p5, dd);
      if ((i & 15) === 0) {
        const tg = ev.t + t; lfo = 0.5 - 0.5 * Math.cos(TAU * tg / R.beat);
        svf.set(300 + 1100 * lfo + 1000 * Math.exp(-t / 0.05), 1.7); svf2.copy(svf);
      }
      const atk = t < 0.004 ? t / 0.004 : 1;
      const l = Math.tanh(2.2 * svf.run(sa + sc2)), r = Math.tanh(2.2 * svf2.run(sb + sd));
      sv4.run(Math.tanh(3.5 * (sa + sb + sc2 + sd) * 0.35)); const dist = sv4.bp * sv4.k * (0.25 + 0.75 * lfo);
      // (the clean sine sub under the reese is the separate 'sub' layer rendered from the same section)
      // mid layer for phone speakers: 2 saws +-12 cents, band-passed 150-800 Hz, 40 % driven, panned +-0.6 (wide; the
      // master keeps < 150 Hz mono)
      sv3.run(sa * 0.6 + Math.tanh(3 * sa) * 0.4); sv5.run(sb * 0.6 + Math.tanh(3 * sb) * 0.4);
      const mdA = sv3.bp * sv3.k * 0.11, mdB = sv5.bp * sv5.k * 0.11;
      y = (l * 0.17 + dist * 0.11 + mdA * 1.345 + mdB * 0.437) * atk; yR = (r * 0.17 + dist * 0.11 + mdA * 0.437 + mdB * 1.345) * atk;
    } else if (k === '808') {
      // tuned 808: pitch-dropping sine, saturated, slightly detuned 2nd layer for thickness
      const ff = f * (1 + 0.85 * Math.exp(-t / 0.016));
      p += ff / SR; if (p >= 1) p -= 1; p2 += ff * 1.004 / SR; if (p2 >= 1) p2 -= 1;
      const env = t < 0.003 ? t / 0.003 : 0.4 + 0.6 * Math.exp(-(t - 0.003) / 0.45);
      // (drive 1.7: fewer odd harmonics -> the 808's energy stays in the sub instead of thickening 150-250 Hz)
      y = Math.tanh(1.7 * (Math.sin(TAU * p) * 0.75 + Math.sin(TAU * p2) * 0.25) * env) * 0.76;
    } else if (k === 'finger') {
      p += dt; if (p >= 1) p -= 1; p2 += dt; if (p2 >= 1) p2 -= 1;
      const saw = 2 * p2 - 1 - blep(p2, dt);
      if ((i & 15) === 0) svf.set(380 + 2200 * Math.exp(-t / 0.05), 1.3);
      const env = t < 0.003 ? t / 0.003 : 0.62 + 0.38 * Math.exp(-(t - 0.003) / 0.12);
      y = (Math.sin(TAU * p) * 0.55 + svf.run(saw) * 0.42) * env;
      y = Math.tanh(1.4 * y) * 0.88;
      // chorus: a clean sine one octave under the root notes (same envelope) -> weight under the funk line
      if (ev.sub) { p3 += dt * 0.5; if (p3 >= 1) p3 -= 1; y += Math.sin(TAU * p3) * ev.sub * (0.75 + 0.25 * env) * (t < 0.006 ? t / 0.006 : 1); }
    } else if (k === 'round') {
      p += dt; if (p >= 1) p -= 1;
      const s = Math.sin(TAU * p) + 0.22 * Math.sin(2 * TAU * p) + 0.08 * Math.sin(3 * TAU * p);
      const env = t < 0.008 ? t / 0.008 : 0.7 + 0.3 * Math.exp(-(t - 0.008) / 0.35);
      y = Math.tanh(1.2 * s) * env * 0.6;
    } else { // 'mid' soft sustained
      p += dt; if (p >= 1) p -= 1; p2 += dt; if (p2 >= 1) p2 -= 1;
      if ((i & 15) === 0) svf.set(520, 0.8);
      const env = t < 0.02 ? t / 0.02 : 1;
      y = (Math.sin(TAU * p) * 0.6 + svf.run(2 * p2 - 1 - blep(p2, dt)) * 0.3) * env;
    }
    if (yR !== yR) yR = y;
    if (i > durS) { rel *= rc; y *= rel; yR *= rel; }
    y *= ev.vel; yR *= ev.vel;
    const ps = pLP.run(pHP.run(Math.tanh(pDrive * (y + yR) * 0.5))) * pMix * ev.vel;
    const j = i0 + i; L[j] += y + ps; Rr[j] += yR + ps; e += (y * y + yR * yR) * 0.5;
  }
  stat('bass', e);
}

// risers / impacts / downlifters
function renderFx(ev) {
  const i0 = Math.round(ev.t * SR);
  if (ev.kind === 'riser') {
    const start = Math.max(0, i0), len = Math.min(R.N - start, Math.floor(ev.dur * SR));
    const fl = R.f1, fr = R.f2; fl.ic1 = fl.ic2 = fr.ic1 = fr.ic2 = 0; let ph = 0, e = 0;
    for (let i = 0; i < len; i++) {
      const p = i / len;
      if ((i & 31) === 0) { fl.set(300 * Math.pow(32, p), 2.5); fr.copy(fl); }
      const f = 140 * Math.pow(9, p); ph += f / SR; if (ph >= 1) ph -= 1;
      const amp = p * p * (ev.short ? 0.26 : 0.2) * (i > len - 200 ? (len - i) / 200 : 1);
      const saw = (2 * ph - 1) * 0.12 * p;
      const yl = (fl.run(R.rng() * 2 - 1) * 1.1 + saw) * amp, yr = (fr.run(R.rng() * 2 - 1) * 1.1 + saw) * amp;
      const j = start + i; R.AL[j] += yl; R.AR[j] += yr; R.VL[j] += yl * 0.5; R.VR[j] += yr * 0.5; e += yl * yl;
    }
    stat('fx', e);
  } else if (ev.kind === 'impact') {
    const len = Math.min(R.N - i0, Math.floor(2.8 * SR)); let ph = 0, lp = 0, e = 0; const ig = ev.soft ? 0.6 : 1;
    for (let i = 0; i < len; i++) {
      const t = i / SR; const f = 32 + 60 * Math.exp(-t / 0.25); ph += f / SR;
      lp += ((R.rng() * 2 - 1) - lp) * 0.08;
      const y = (Math.sin(TAU * ph) * Math.exp(-t / 0.75) * 0.55 + lp * Math.exp(-t / 0.35) * 0.9) * (i < 40 ? i / 40 : 1) * (i > len * 0.8 ? (len - i) / (len * 0.2) : 1);
      const j = i0 + i; R.AL[j] += y * ig; R.AR[j] += y * ig; R.VL[j] += y * 0.9 * ig; R.VR[j] += y * 0.9 * ig; e += y * y * ig * ig;
    }
    stat('fx', e);
  } else if (ev.kind === 'revcrash') {
    // reversed crash swelling into the downbeat (ends exactly on it)
    const c = R.kit.crash[0], len = Math.min(Math.floor(ev.dur * SR), c.length - 1), end = i0 + len; let e = 0;
    const hp = R.f1; hp.ic1 = hp.ic2 = 0; hp.set(900, 0.7);
    for (let i = 0; i < len; i++) {
      const j = i0 + i; const p = i / len; const x = c[len - 1 - i]; hp.run(x);
      if (j < 0 || j >= R.N) continue;
      const y = hp.hp * (ev.soft ? 0.22 : 0.32) * p * p * (end - j < 64 ? (end - j) / 64 : 1);
      R.AL[j] += y * 0.92; R.AR[j] += y; R.VL[j] += y * 0.5; R.VR[j] += y * 0.5; e += y * y;
    }
    stat('fx', e);
  } else if (ev.kind === 'downlifter') {
    const len = Math.min(R.N - i0, Math.floor(ev.dur * SR)); const fl = R.f1, fr = R.f2; fl.ic1 = fl.ic2 = fr.ic1 = fr.ic2 = 0; let e = 0;
    for (let i = 0; i < len; i++) {
      const p = i / len;
      if ((i & 31) === 0) { fl.set(7000 * Math.pow(1 / 28, p), 2); fr.copy(fl); }
      const amp = (1 - p) * (1 - p) * 0.35 * (i < 400 ? i / 400 : 1);
      const yl = fl.run(R.rng() * 2 - 1) * amp, yr = fr.run(R.rng() * 2 - 1) * amp;
      const j = i0 + i; R.AL[j] += yl; R.AR[j] += yr; R.VL[j] += yl * 0.6; R.VR[j] += yr * 0.6; e += yl * yl;
    }
    stat('fx', e);
  }
}

// lo-fi bed: vinyl hiss + crackle, and a soft rain-on-glass layer (band-passed noise bed + sparse droplets).
// Sits ~-28 dB: present on headphones, never masking. Slowly breathes so it is not a static noise floor.
function renderVinyl() {
  let hl = 0, hr = 0, click = 0, cs = 1, e = 0; const N = R.N, rng = R.rng;
  const bl = R.eq[0].bp(2600, 0.5).reset(), br = R.eq[1].bp(3100, 0.5).reset();
  const dl = R.eq[2].bp(4200, 6).reset(), dr = R.eq[3].bp(3600, 6).reset();
  let drop = 0, dpan = 0;
  for (let i = 0; i < N; i++) {
    hl += ((rng() * 2 - 1) - hl) * 0.12; hr += ((rng() * 2 - 1) - hr) * 0.12;
    if (rng() < 0.00022) { click = (rng() * 2 - 1) * (0.03 + 0.07 * rng()); cs = rng() < 0.5 ? 1 : -1; }
    click *= 0.7;
    if (rng() < 0.0006) { drop = (0.4 + 0.6 * rng()) * 0.5; dpan = rng(); }
    drop *= 0.992;
    const breathe = 0.8 + 0.2 * Math.sin(TAU * 0.07 * i / SR);
    const rl = bl.run(rng() * 2 - 1) * 0.08 * breathe, rr = br.run(rng() * 2 - 1) * 0.08 * breathe;
    const dx = (rng() * 2 - 1) * drop, ddl = dl.run(dx) * (1 - dpan), ddr = dr.run(dx) * dpan;
    const l = hl * 0.16 + click * 2.6 + rl + ddl * 2.6, r = hr * 0.16 + click * cs * 1.6 + rr + ddr * 2.6;
    R.AL[i] += l; R.AR[i] += r; e += (l * l + r * r) * 0.5;
  }
  stat('fx', e);
}

// stereo ping-pong delay from mono lead bus into A + reverb send
function processLeadBus(stepLen, sendAmt, wet) {
  const D = Math.round(3 * stepLen * SR); const ra = new Float32Array(D), rb = new Float32Array(D);
  const N = R.N, LD = R.LD; let p = 0, lpA = 0, e = 0;
  const fb = 0.38;
  for (let i = 0; i < N; i++) {
    const x = LD[i]; const ya = ra[p], yb = rb[p];
    lpA += (yb * fb - lpA) * 0.35;
    ra[p] = x + lpA; rb[p] = ya;
    p++; if (p === D) p = 0;
    const l = x + ya * wet, r = x * 0.96 + yb * wet;
    R.AL[i] += l; R.AR[i] += r; R.VL[i] += (x + (ya + yb) * 0.5 * wet) * sendAmt; R.VR[i] += (x + (ya + yb) * 0.5 * wet) * sendAmt; e += x * x;
  }
}

function delayThrows(list, dly) {
  const N = R.N, LD = R.LD, D = Math.round(dly * SR); let e = 0;
  const hp = R.eq[4].hp(800, 0.7), lp = R.eq[5].lp(5000, 0.7);
  for (const c of list) {
    const i0 = Math.max(0, Math.round(c.t * SR)), i1 = Math.min(N, i0 + Math.round((c.dur + 2.6) * SR));
    const bl = new Float32Array(D), br = new Float32Array(D); let p = 0; hp.reset(); lp.reset();
    for (let i = i0; i < i1; i++) {
      const x = lp.run(hp.run(LD[i])), a = bl[p], b = br[p];
      bl[p] = x + b * 0.35; br[p] = a; p++; if (p === D) p = 0; // ping-pong: L -> R -> L ...
      const fade = i1 - i < 4800 ? (i1 - i) / 4800 : 1, l = a * 0.6 * fade, r = b * 0.6 * fade;
      R.AL[i] += l; R.AR[i] += r; R.VL[i] += l * 0.5; R.VR[i] += r * 0.5; e += l * l + r * r;
    }
  }
  stat('fx', e * 0.5);
}
// reverse-reverb swell: the next phrase's first note as a reversed, diffuse pad tail rising into its downbeat
function renderSwell(c) {
  const len = Math.round(c.dur * SR), i0 = Math.round(c.t * SR), f = mtof(c.midi); let e = 0;
  const fl = R.f1, fr = R.f2; fl.ic1 = fl.ic2 = fr.ic1 = fr.ic2 = 0; fl.set(2600, 0.7); fr.copy(fl);
  let p1 = R.rng(), p2 = R.rng(), p3 = R.rng(); const d1 = f * 1.006 / SR, d2 = f / 1.006 / SR, d3 = f * 2 / SR;
  for (let i = 0; i < len; i++) {
    const j = i0 + i; p1 += d1; p2 += d2; p3 += d3; if (p1 >= 1) p1 -= 1; if (p2 >= 1) p2 -= 1; if (p3 >= 1) p3 -= 1;
    const u = i / len, env = Math.exp((u - 1) * 4.5) * (len - i < 96 ? (len - i) / 96 : 1) * 0.16;
    const nz = (R.rng() * 2 - 1) * 0.25, o3 = Math.sin(TAU * p3) * 0.3;
    const l = fl.run(2 * p1 - 1 + o3 + nz) * env, r = fr.run(2 * p2 - 1 + o3 - nz) * env;
    if (j < 0 || j >= R.N) continue;
    R.AL[j] += l; R.AR[j] += r; R.VL[j] += l * 0.9; R.VR[j] += r * 0.9; e += l * l + r * r;
  }
  stat('fx', e * 0.5);
}

// sidechain ducking of the S bus (bass + chords): triggers are [time, depthMul] (kick 1, snare 0.5 where listed)
function applySidechain(trig, depth, rel) {
  const N = R.N, SL = R.SL, SRr = R.SR, AL = R.AL, AR = R.AR;
  const att = 0.004, relN = rel;
  const curve = (a, dp) => (a < 0 ? 1 : a < att ? 1 - dp * (a / att) : a < att + relN ? 1 - dp * Math.pow(1 - (a - att) / relN, 2) : 1);
  let k = 0, last = -1e9, prev = -1e9, dL = 0, dP = 0;
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    while (k < trig.length && trig[k][0] - att <= t) { prev = last; dP = dL; last = trig[k][0] - att; dL = depth * trig[k][1]; k++; }
    const g = Math.min(curve(t - last, dL), curve(t - prev, dP));
    AL[i] += SL[i] * g; AR[i] += SRr[i] * g;
  }
}

// produced "vocal chop" (future bass): a glottal-pulse source (band-limited saw with spectral tilt + pitch-synchronous
// breath) through 4 formants (F1-F3 + a ~3.3 kHz singer's formant) that glide from one vowel to the next across
// the chop (diphthongs), with consonant onsets (s / t at 6-9 kHz, or an m / n nasal murmur), hard-tuned
// "pitch-corrected" glides between neighbouring chops (fast S-curve, no vibrato), and a +7-cent double panned
// opposite at -7 dB for a produced stereo stack
const VOX_CONS = ['s', 't', 'n', '', 't', 's', '', 'm'];
const VOX_Q = [6, 11, 15, 18], VOX_G = [1, 0.72, 0.42, 0.3];
let VOX_F2 = null; // formant filters of the double voice
function renderVox(ev, prev) {
  const pre = Math.round(0.018 * SR); // consonants may start up to 18 ms before the note (like a singer)
  const i0 = Math.round(ev.t * SR); if (i0 >= R.N) return;
  const f = mtof(ev.midi), durS = ev.dur * SR, relS = 0.012 * SR, rc = Math.exp(-1 / relS);
  const len = Math.min(R.N - i0, Math.floor(durS + relS * 6));
  const h = hash32(Math.round(ev.t * 1000) * 7 + ev.midi);
  const cons = VOX_CONS[h % VOX_CONS.length], v2 = VOWELS[(VOWELS.indexOf(ev.vowel) + 1 + ((h >>> 4) % 3)) % VOWELS.length] || ev.vowel;
  const F = [...ev.vowel, 3300], G = [...v2, 3350];
  const fs = [R.f3, R.f4, R.f5, R.f6]; if (!VOX_F2) VOX_F2 = [new SVF(), new SVF(), new SVF(), new SVF()];
  const f2s = VOX_F2; for (let q = 0; q < 4; q++) { fs[q].ic1 = fs[q].ic2 = f2s[q].ic1 = f2s[q].ic2 = 0; }
  const nb = R.f1; nb.ic1 = nb.ic2 = 0; nb.set(7400, 1.6); // consonant band
  // pitch: glide from the previous chop when it ended < 90 ms ago (hard-tuned S-curve, 35 ms), else a 25 ms scoop
  const legato = prev && ev.t - (prev.t + prev.dur) < 0.09 && prev.midi !== ev.midi;
  const fFrom = legato ? mtof(prev.midi) : f * Math.pow(2, -0.7 / 12), gT = legato ? 0.035 : 0.025;
  const [gl, gr] = panGains(ev.pan), [dl, dr] = panGains(-ev.pan * 0.8 - 0.25 * Math.sign(ev.pan || 1));
  let ph = R.rng(), ph2 = R.rng(), tilt = 0, tilt2 = 0, rel = 1, e = 0;
  const nasal = cons === 'n' || cons === 'm';
  // consonant pre-onset (s / t): band-passed noise ahead of the vowel
  if (cons === 's' || cons === 't') {
    const cl = cons === 's' ? Math.round(0.03 * SR) : Math.round(0.006 * SR), st = Math.max(0, i0 - (cons === 's' ? pre : 0));
    for (let i = 0; i < cl && st + i < R.N; i++) {
      const u = i / cl, env = cons === 's' ? Math.sin(Math.PI * Math.min(1, u * 1.2)) * 0.5 : Math.exp(-u * 4) * 0.8;
      nb.run(R.rng() * 2 - 1); const y = nb.bp * nb.k * env * ev.vel * 0.5, j = st + i;
      R.AL[j] += y * gl; R.AR[j] += y * gr; R.VL[j] += y * 0.3; R.VR[j] += y * 0.3; e += y * y;
    }
  }
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    if ((i & 31) === 0) { // vowel glide (diphthong) over the chop; nasal onsets hold a low murmur for 30 ms
      const u = Math.min(1, t / Math.max(0.06, ev.dur * 0.9)), k = u * u * (3 - 2 * u);
      for (let q = 0; q < 4; q++) { fs[q].set(F[q] + (G[q] - F[q]) * k, VOX_Q[q]); f2s[q].copy(fs[q]); }
    }
    let ff = f;
    if (t < gT) { const u = t / gT; ff = fFrom * Math.pow(f / fFrom, u * u * (3 - 2 * u)); }
    const dt = ff / SR, dt2 = dt * 1.00405; ph += dt; if (ph >= 1) ph -= 1; ph2 += dt2; if (ph2 >= 1) ph2 -= 1;
    // glottal-ish source: saw with -6 dB/oct tilt above ~1.2 kHz, breath noise gated by the pulse phase
    const saw = 2 * ph - 1 - blep(ph, dt), saw2 = 2 * ph2 - 1 - blep(ph2, dt2);
    tilt += (saw - tilt) * 0.16; tilt2 += (saw2 - tilt2) * 0.16;
    const br = (R.rng() * 2 - 1) * (ph < 0.3 ? 0.16 : 0.05);
    const x = tilt * 1.6 + br, x2 = tilt2 * 1.6 + br;
    let y = 0, y2 = 0;
    for (let q = 0; q < 4; q++) { const fq = fs[q], fd = f2s[q]; fq.run(x); fd.run(x2); y += fq.bp * fq.k * VOX_G[q]; y2 += fd.bp * fd.k * VOX_G[q]; }
    let env = t < 0.004 ? t / 0.004 : 1;
    if (nasal && t < 0.03) env *= 0.35 + 0.65 * (t / 0.03);
    if (i > durS) { rel *= rc; env *= rel; }
    const a = y * env * ev.vel * 0.62, b = y2 * env * ev.vel * 0.62 * 0.45;
    const j = i0 + i, l = a * gl + b * dl, r = a * gr + b * dr;
    R.AL[j] += l; R.AR[j] += r; R.VL[j] += l * 0.45; R.VR[j] += r * 0.45; e += (l * l + r * r) * 0.5;
  }
  stat('vox', e);
}

// arrangement automation on the music bus (applied before risers / reverse crashes are added):
//  lp   = master low-pass closing over the last bars of a build (opens on the drop downbeat)
//  tape = tape-stop (pitch + speed to zero) over the final 1/8 before the gap
//  gap  = everything but the riser stops for the last beat before the drop
function applyAuto(list) {
  const N = R.N, chans = [R.AL, R.AR, R.VL, R.VR];
  for (const a of list) {
    if (a.kind === 'lp') {
      const i0 = Math.max(0, Math.floor(a.t0 * SR)), i1 = Math.floor(a.t1 * SR), i2 = Math.min(N, Math.floor(a.t2 * SR));
      const fs = [R.f1, R.f2, R.f3, R.f4], hs = [R.h1, R.h2, R.h3, R.h4]; for (const f of [...fs, ...hs]) { f.ic1 = f.ic2 = 0; } let dg = 1;
      for (let i = i0; i < i2; i++) {
        if (((i - i0) & 15) === 0) {
          const p = Math.min(1, (i - i0) / Math.max(1, i1 - i0)), pp = Math.pow(p, 1.4);
          fs[0].set(18000 * Math.pow(a.lo / 18000, pp), 1.1); fs[1].copy(fs[0]); fs[2].copy(fs[0]); fs[3].copy(fs[0]);
          hs[0].set(20 * Math.pow(400 / 20, pp), 0.8); hs[1].copy(hs[0]); hs[2].copy(hs[0]); hs[3].copy(hs[0]);
          dg = a.dip ? Math.pow(10, -a.dip * pp / 20) : 1;
        }
        for (let c = 0; c < 4; c++) { const X = chans[c]; hs[c].run(fs[c].run(X[i])); X[i] = hs[c].hp * dg; }
      }
    } else if (a.kind === 'hp') {
      // intro high-pass: f Hz (12 dB/oct) held to t1, then swept down to 20 Hz (open) by t2
      const i0 = Math.max(0, Math.floor(a.t0 * SR)), i1 = Math.floor(a.t1 * SR), i2 = Math.min(N, Math.floor(a.t2 * SR));
      const hs = [R.h1, R.h2, R.h3, R.h4]; for (const f of hs) { f.ic1 = f.ic2 = 0; }
      for (let i = i0; i < i2; i++) {
        if (((i - i0) & 15) === 0) { const p = i < i1 ? 0 : Math.min(1, (i - i1) / Math.max(1, i2 - i1)); hs[0].set(a.f * Math.pow(20 / a.f, p * p), 0.75); hs[1].copy(hs[0]); hs[2].copy(hs[0]); hs[3].copy(hs[0]); }
        for (let c = 0; c < 4; c++) { const X = chans[c]; hs[c].run(X[i]); X[i] = hs[c].hp; }
      }
    } else if (a.kind === 'tape') {
      const i0 = Math.max(0, Math.floor(a.t0 * SR)), n = Math.min(N - i0, Math.floor((a.t1 - a.t0) * SR));
      for (let c = 0; c < 2; c++) {
        const X = chans[c], src = X.slice(i0, i0 + n); let pos = 0;
        for (let i = 0; i < n; i++) {
          const u = i / n, r = 1 - u; pos += r * r * 0.5 + r * 0.5;
          const k = pos | 0, fr = pos - k; const v = k + 1 < n ? src[k] + (src[k + 1] - src[k]) * fr : 0;
          X[i0 + i] = v * (u > 0.85 ? (1 - u) / 0.15 : 1);
        }
      }
    } else if (a.kind === 'dip') {
      // phrase-turn dip: a 2-pole low-pass on the whole music bus, 20 kHz -> `lo` (raised-cosine, deepest at 55 %)
      // -> open again exactly on the next downbeat
      const i0 = Math.max(0, Math.floor(a.t0 * SR)), i1 = Math.min(N, Math.floor(a.t1 * SR)), n = Math.max(1, i1 - i0);
      const fs = [R.f1, R.f2, R.f3, R.f4]; for (const f of fs) { f.ic1 = f.ic2 = 0; }
      for (let i = i0; i < i1; i++) {
        if (((i - i0) & 15) === 0) {
          const u = (i - i0) / n, w = u < 0.55 ? 0.5 - 0.5 * Math.cos(Math.PI * u / 0.55) : 0.5 + 0.5 * Math.cos(Math.PI * (u - 0.55) / 0.45);
          fs[0].set(20000 * Math.pow(a.lo / 20000, w), 0.9); fs[1].copy(fs[0]); fs[2].copy(fs[0]); fs[3].copy(fs[0]);
        }
        for (let c = 0; c < 4; c++) { const X = chans[c]; X[i] = fs[c].run(X[i]); }
      }
    } else if (a.kind === 'gap') {
      const i0 = Math.max(0, Math.floor(a.t0 * SR)), i1 = Math.min(N, Math.floor(a.t1 * SR) - 1), fd = Math.floor(0.006 * SR);
      for (const X of chans) for (let i = i0; i < i1; i++) { const k = i - i0; X[i] *= k < fd ? 1 - k / fd : 0; }
    }
  }
}

// tape wow for lo-fi: 0.6 Hz, +-6 cents (variable delay line, processed backwards in place)
function applyWow(X, rate, cents) {
  const A = (Math.pow(2, cents / 1200) - 1) / (TAU * rate) * SR, w = TAU * rate / SR;
  for (let i = X.length - 1; i >= 0; i--) {
    const d = A * (1 + Math.sin(w * i)) + 1; const p = i - d; const k = Math.floor(p), f = p - k;
    X[i] = k >= 0 ? X[k] + (X[k + 1] - X[k]) * f : 0;
  }
}

// master mid/side: mono below 150 Hz, side lifted +2 dB above 2 kHz, and the side gain trimmed PER SECTION toward a
// width target — drops / choruses `hotDb` (future bass / city-pop / DnB -4.5 dB S/M: wide on headphones), every
// other section `calmDb` (~-6 dB) — so the drop opens up against the verse instead of the whole song sitting at
// one width. The side gain glides over 120 ms at the section boundaries.
function msStage(L, Rr, N, secs, off, hotDb, calmDb) {
  const c150 = 1 - Math.exp(-TAU * 150 / SR), c2k = 1 - Math.exp(-TAU * 2000 / SR);
  const ranges = secs.map((s) => [Math.max(0, Math.floor((s.start - off) * SR)), Math.min(N, Math.floor((s.end - off) * SR)), s.name === 'drop' || s.name === 'chorus']).filter(([a, z]) => z > a);
  if (!ranges.length) ranges.push([0, N, true]);
  // measure (one pass, the side filtered exactly like the processing below)
  let a1 = 0, a2 = 0, b1 = 0; const mE = new Float64Array(ranges.length), sE = new Float64Array(ranges.length); let k = 0;
  for (let i = 0; i < N; i++) {
    while (k < ranges.length - 1 && i >= ranges[k][1]) k++;
    const m = (L[i] + Rr[i]) * 0.5, sd = (L[i] - Rr[i]) * 0.5;
    a1 += (sd - a1) * c150; a2 += (a1 - a2) * c150; const h = sd - a2; b1 += (h - b1) * c2k; const so = h + (h - b1) * 0.26;
    if (i >= ranges[k][0] && i < ranges[k][1]) { mE[k] += m * m; sE[k] += so * so; }
  }
  const Ws = ranges.map(([, , hot], q) => {
    const cur = 10 * Math.log10((sE[q] + 1e-12) / (mE[q] + 1e-12));
    return Math.min(hot ? 3 : 1.8, Math.max(0.6, Math.pow(10, ((hot ? hotDb : calmDb) - cur) / 20)));
  });
  const glide = Math.round(0.12 * SR);
  const Wat = (i) => { // piecewise constant per section, cosine glide centred on each boundary
    let q = 0; while (q < ranges.length - 1 && i >= ranges[q][1]) q++;
    const w = Ws[q];
    if (q < ranges.length - 1 && i > ranges[q][1] - glide / 2) { const u = (i - (ranges[q][1] - glide / 2)) / glide; return w + (Ws[q + 1] - w) * (0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, u))); }
    if (q > 0 && i < ranges[q][0] + glide / 2) { const u = (i - (ranges[q][0] - glide / 2)) / glide; return Ws[q - 1] + (w - Ws[q - 1]) * (0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, u))); }
    return w;
  };
  let s1 = 0, s2 = 0, h1 = 0, W = Ws[0];
  for (let i = 0; i < N; i++) {
    if ((i & 63) === 0) W = Wat(i);
    const m = (L[i] + Rr[i]) * 0.5, sd = (L[i] - Rr[i]) * 0.5;
    s1 += (sd - s1) * c150; s2 += (s1 - s2) * c150; const hiS = sd - s2;
    h1 += (hiS - h1) * c2k; const so = (hiS + (hiS - h1) * 0.26) * W;
    L[i] = m + so; Rr[i] = m - so;
  }
  return Ws.map((w) => +w.toFixed(2));
}

// glue compressor ("bus glue"): feed-forward RMS (10 ms), stereo-linked, 2:1, 6 dB soft knee, 30 ms attack (the
// transients pass), AUTO release: a fast stage (attack 30 ms / release 120 ms) for the hits and a slow stage
// (attack 450 ms / release 700 ms) that rides sustained loud passages; the deeper of the two applies
function glue(L, Rr, N, thrDb, ratio, dry = false) {
  if (dry) return glueDry(L, Rr, N, thrDb, ratio);
  const pa = 1 - Math.exp(-1 / (0.01 * SR));
  const fa = 1 - Math.exp(-8 / (0.03 * SR)), fr = 1 - Math.exp(-8 / (0.12 * SR)), sa = 1 - Math.exp(-8 / (0.45 * SR)), sr = 1 - Math.exp(-8 / (0.7 * SR));
  const W = 6, sl = 1 - 1 / ratio; let pw = 0, gF = 0, gS = 0, g = 0, maxG = 0, sumG = 0, nG = 0, k = 1, k0 = 1;
  for (let i = 0; i < N; i++) {
    const p = (L[i] * L[i] + Rr[i] * Rr[i]) * 0.5; pw += (p - pw) * pa;
    if ((i & 7) === 0) { // control rate 1/8 (gain interpolated per sample)
      const over = 10 * Math.log10(pw + 1e-12) - thrDb;
      const target = over <= -W / 2 ? 0 : over >= W / 2 ? over * sl : sl * (over + W / 2) * (over + W / 2) / (2 * W);
      gF += (target - gF) * (target > gF ? fa : fr); gS += (target - gS) * (target > gS ? sa : sr);
      g = Math.max(gF, gS); k0 = k; k = Math.pow(10, -g / 20);
      if (g > maxG) maxG = g; if (g > 0.1) { sumG += g; nG++; }
    }
    if (dry) continue;
    const kk = k0 + (k - k0) * ((i & 7) + 1) / 8;
    L[i] *= kk; Rr[i] *= kk;
  }
  return { maxDb: +maxG.toFixed(2), avgDb: +(nG ? sumG / nG : 0).toFixed(2), pct: +(nG * 8 / N * 100).toFixed(1), thrDb: +thrDb.toFixed(2) };
}
// analysis-only glue (same detector + ballistics, power read every 4th sample): ~4x cheaper, used by glueTo
function glueDry(L, Rr, N, thrDb, ratio) {
  const pa = 1 - Math.exp(-4 / (0.01 * SR));
  const fa = 1 - Math.exp(-32 / (0.03 * SR)), fr = 1 - Math.exp(-32 / (0.12 * SR)), sa = 1 - Math.exp(-32 / (0.45 * SR)), sr = 1 - Math.exp(-32 / (0.7 * SR));
  const W = 6, sl = 1 - 1 / ratio; let pw = 0, gF = 0, gS = 0, sumG = 0, nG = 0;
  for (let i = 0; i < N; i += 4) {
    const p = (L[i] * L[i] + Rr[i] * Rr[i]) * 0.5; pw += (p - pw) * pa;
    if ((i & 31) === 0) { // control rate 1/32 (analysis only)
      const over = 10 * Math.log10(pw + 1e-12) - thrDb;
      const target = over <= -W / 2 ? 0 : over >= W / 2 ? over * sl : sl * (over + W / 2) * (over + W / 2) / (2 * W);
      gF += (target - gF) * (target > gF ? fa : fr); gS += (target - gS) * (target > gS ? sa : sr);
      const g = Math.max(gF, gS); if (g > 0.1) { sumG += g; nG++; }
    }
  }
  return { avgDb: nG ? sumG / nG : 0 };
}
// self-calibrating glue: the threshold is found (dry runs, bisection on the threshold) so the AVERAGE gain reduction
// lands on `goalDb` whatever the mix's crest factor is — a fixed "N dB under the target" offset over-compresses dense
// drops (the r5 slabs) and under-compresses sparse songs. The loudest phrases then get ~1.5-2.5 dB, verses ~0.3 dB.
function glueTo(L, Rr, N, ratio, goalDb, guessDb) {
  let lo = guessDb - 14, hi = guessDb + 10, thr = guessDb;
  for (let it = 0; it < 7; it++) {
    const r = glue(L, Rr, N, thr, ratio, true);
    if (r.avgDb > goalDb) lo = thr; else hi = thr;
    thr = (lo + hi) / 2;
  }
  return glue(L, Rr, N, hi, ratio);
}

// true-peak (4x oversampled) look-ahead limiter: 1.5 ms look-ahead with an S-curve attack that reaches the
// target exactly at the peak, program-dependent release (fast 70 ms + slow 350 ms when it works continuously)
const TP_TAPS = (() => {
  const out = []; for (const fr of [0.25, 0.5, 0.75]) {
    const c = new Float32Array(8); let s = 0;
    for (let k = 0; k < 8; k++) { const x = k - 3 - fr; const sinc = Math.abs(x) < 1e-9 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x); const w = 0.5 + 0.5 * Math.cos(Math.PI * x / 4.5); c[k] = sinc * w; s += c[k]; }
    for (let k = 0; k < 8; k++) c[k] /= s; out.push(c);
  }
  return out;
})();
function truePeakAt(X, i) {
  if (i < 3 || i + 5 > X.length) return i >= 0 && i < X.length ? Math.abs(X[i]) : 0;
  let m = Math.abs(X[i]);
  for (let q = 0; q < 3; q++) { const c = TP_TAPS[q]; let v = 0; for (let k = 0; k < 8; k++) v += c[k] * X[i - 3 + k]; v = Math.abs(v); if (v > m) m = v; }
  return m;
}
function truePeak(L, Rr, N) { let m = 0; for (let i = 0; i < N; i++) { const a = Math.max(Math.abs(L[i]), Math.abs(Rr[i])); if (a > m * 0.8) { const t = Math.max(truePeakAt(L, i), truePeakAt(Rr, i)); if (t > m) m = t; } } return m; }
function limiter(L, Rr, N, ceil, gbuf, tmp) {
  for (let i = 0; i < N; i++) {
    let p = Math.max(Math.abs(L[i]), Math.abs(Rr[i]));
    if (p > ceil * 0.8) p = Math.max(truePeakAt(L, i), truePeakAt(Rr, i), truePeakAt(L, i - 1), truePeakAt(Rr, i - 1));
    gbuf[i] = p > ceil ? ceil / p : 1;
  }
  const LA = Math.round(0.0015 * SR), h = LA >> 1; // 1.5 ms look-ahead
  // sliding minimum over [i, i+LA] (monotonic deque, scanned backwards)
  const dq = new Int32Array(N + 1); let hd = 0, tl = 0;
  for (let i = N - 1; i >= 0; i--) {
    while (tl > hd && gbuf[dq[tl - 1]] >= gbuf[i]) tl--;
    dq[tl++] = i;
    while (dq[hd] > i + LA) hd++;
    tmp[i] = gbuf[dq[hd]];
  }
  // two cascaded trailing boxcars (total support <= LA): smooth S-shaped attack, never late
  for (let pass = 0; pass < 2; pass++) {
    const src = pass === 0 ? tmp : gbuf, dst = pass === 0 ? gbuf : tmp; let acc = 0;
    for (let i = 0; i < N; i++) { acc += src[i]; if (i >= h) acc -= src[i - h]; dst[i] = i >= h ? acc / h : Math.min(src[i], acc / (i + 1)); }
  }
  // program-dependent release: 15 ms for the small inter-sample overs the clipper leaves (< 0.5 dB), stretching to
  // 120 ms at 2 dB of gain reduction (+ a slow 350 ms stage that only engages under sustained limiting)
  const rFast = 1 - Math.exp(-1 / (0.015 * SR)), rSlow = 1 - Math.exp(-1 / (0.12 * SR)), rs = 1 - Math.exp(-1 / (0.35 * SR)), as = 1 - Math.exp(-1 / (0.3 * SR));
  let f = 1, sl = 1, minG = 1, n = 0, at = 0;
  for (let i = 0; i < N; i++) {
    const a = tmp[i];
    const dep = Math.min(1, (1 - f) * 4.3); // 0 at 0 dB GR, 1 at ~2 dB
    f = a < f ? a : f + (a - f) * (rFast + (rSlow - rFast) * dep);
    sl += (a - sl) * (a < sl ? as : rs);
    const g = Math.min(a, f, sl);
    L[i] *= g; Rr[i] *= g; if (g < minG) { minG = g; at = i; } if (g < 0.99426) n++; // GR > 0.05 dB
  }
  return { maxGRdb: -20 * Math.log10(minG), limitedPct: (n / N) * 100, at: +(at / SR).toFixed(2) };
}

// -------------------------------------------------- reverb impulses (2 characters)
//  plate: short, bright, dense (future bass / DnB);  room: longer, darker, soft early field (lo-fi / city-pop)
function makeIRData(kind, seed, sr) {
  const rng = mulberry32(seed); const plate = kind === 'plate';
  const secs = plate ? 1.25 : 1.65, pre = Math.floor((plate ? 0.008 : 0.018) * sr);
  const len = Math.floor(secs * sr); const out = [new Float32Array(len), new Float32Array(len)];
  for (let ch = 0; ch < 2; ch++) {
    const d = out[ch]; let y = 0, y2 = 0;
    for (let i = pre; i < len; i++) {
      const t = (i - pre) / sr;
      const fc = plate ? 2600 + 13000 * Math.exp(-t / 0.35) : 900 + 7000 * Math.exp(-t / 0.22);
      const c = 1 - Math.exp(-TAU * Math.min(fc, sr * 0.45) / sr);
      y += ((rng() * 2 - 1) - y) * c; y2 += (y - y2) * (plate ? 1 : 0.85);
      const build = plate ? (t < 0.003 ? t / 0.003 : 1) : (t < 0.03 ? t / 0.03 : 1);
      d[i] = y2 * Math.exp(-6.9 * t / secs) * build;
    }
    // early reflections: a dense, decaying cluster (no isolated spikes -> no metallic ringing)
    const nE = plate ? 36 : 22, span = plate ? 0.03 : 0.065;
    for (let k = 0; k < nE; k++) { const tt = 0.002 + rng() * span; const at = pre + Math.floor(tt * sr); if (at < len) d[at] += (rng() * 2 - 1) * 0.22 * Math.exp(-tt / span); }
  }
  return out;
}

// -------------------------------------------------- mastering
function kCoefs() {
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K = Math.tan(Math.PI * f0 / SR); const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const s1 = { b0: (Vh + Vb * K / Q + K * K) / a0, b1: 2 * (K * K - Vh) / a0, b2: (Vh - Vb * K / Q + K * K) / a0, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
  f0 = 38.13547087602444; Q = 0.5003270373238773; K = Math.tan(Math.PI * f0 / SR); a0 = 1 + K / Q + K * K;
  const s2 = { b0: 1, b1: -2, b2: 1, a1: 2 * (K * K - 1) / a0, a2: (1 - K / Q + K * K) / a0 };
  return [s1, s2];
}
/** K-weighted mean square per 100 ms hop (summed over channels) */
function kHops(L, Rr, N) {
  const [s1, s2] = kCoefs();
  const hop = Math.round(0.1 * SR), nh = Math.floor(N / hop); const seg = new Float64Array(nh + 1);
  for (const X of [L, Rr]) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, u1 = 0, u2 = 0, z1 = 0, z2 = 0;
    for (let i = 0; i < nh * hop; i++) {
      const x = X[i];
      const y = s1.b0 * x + s1.b1 * x1 + s1.b2 * x2 - s1.a1 * y1 - s1.a2 * y2; x2 = x1; x1 = x; y2 = y1; y1 = y;
      const z = y - 2 * u1 + u2 - s2.a1 * z1 - s2.a2 * z2; u2 = u1; u1 = y; z2 = z1; z1 = z;
      seg[(i / hop) | 0] += z * z;
    }
  }
  return { seg, hop, nh };
}
const lufsOf = (ms) => -0.691 + 10 * Math.log10(ms + 1e-12);
function kWeightedLoudness(L, Rr, N) {
  const { seg, hop, nh } = kHops(L, Rr, N);
  const blocks = [];
  for (let j = 0; j + 4 <= nh; j++) blocks.push((seg[j] + seg[j + 1] + seg[j + 2] + seg[j + 3]) / (4 * hop));
  const abs = blocks.filter((m) => lufsOf(m) > -70);
  if (!abs.length) return -70;
  const relT = lufsOf(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((m) => lufsOf(m) > relT);
  return lufsOf(gated.reduce((a, b) => a + b, 0) / gated.length);
}
/** loudness of each section (ungated mean, LUFS) and relative to the loudest section (LU) */
function sectionLoudness(L, Rr, N, sections, t0, kh) {
  const { seg, hop, nh } = kh || kHops(L, Rr, N);
  const out = sections.map((s) => {
    const a = Math.max(0, Math.floor((s.start - t0) * SR / hop)), b = Math.min(nh, Math.floor((s.end - t0) * SR / hop));
    let m = 0; for (let j = a; j < b; j++) m += seg[j];
    return { name: s.name, lufs: b > a ? lufsOf(m / ((b - a) * hop)) : -70 };
  });
  const top = Math.max(...out.map((o) => o.lufs));
  return out.map((o) => ({ name: o.name, lufs: +o.lufs.toFixed(1), lu: +(o.lufs - top).toFixed(1) }));
}
// target loudness of each section relative to the song's final drop / chorus (LU). The ARRANGEMENT makes the contrast
// (builds are thinned and played as a crescendo, see compose); the master only trims: builds / pre-choruses and
// drops / choruses within +-1 dB (phrase 2 of a drop sits ~0.6 dB over phrase 1), static level trims elsewhere.
const SEC_TARGET = { intro: -10.2, verse: -4.8, pre: -7.0, build: -4.5, bridge: -5.2, break: -6.5, outro: -4.5 };
function sectionAutomation(meta, spec, L, Rr, N, secs, off) {
  if (!secs.length) return null;
  const meas = sectionLoudness(L, Rr, N, secs, off);
  const isHot = (n) => n === 'drop' || n === 'chorus';
  const allHot = meta.sections.map((x, i) => (isHot(x.name) ? i : -1)).filter((i) => i >= 0);
  const lastHot = allHot[allHot.length - 1];
  const idxOf = (s) => meta.sections.indexOf(s);
  const hotMeas = meas.filter((m, k) => isHot(secs[k].name));
  if (!hotMeas.length) return null;
  const ref = Math.max(...hotMeas.map((m) => m.lufs));
  const segs = [];
  const bar = 240 / spec.bpm;
  secs.forEach((s, k) => {
    const si = idxOf(s), hot = isHot(s.name);
    // drops / choruses build an arc over the song: the first sits 1.5 LU under the final one, the middle ones 0.9 LU
    const tgt = hot ? (si === lastHot ? 0 : si === allHot[0] ? -1.5 : -0.9) : SEC_TARGET[s.name] ?? -3;
    const cur = meas[k].lufs - ref;
    const build = s.name === 'build' || s.name === 'pre';
    let gdb = tgt - cur; gdb = hot ? Math.max(-2, Math.min(1, gdb)) : build ? Math.max(-2.5, Math.min(0.5, gdb)) : Math.max(s.name === 'intro' ? -4.5 : -3, Math.min(2, gdb));
    const t0 = s.start - off, t1 = s.end - off;
    if (hot) {
      // macro-dynamics inside a drop / chorus: phrase 1 sits ~1.2 dB under phrase 2 and leans upward (the chord filter
      // opens across it in the arrangement), phrase 2 gets the counter-line, the octave double and the full level
      const ph = s.bars >= 16 ? 8 : 4, tm = t0 + ph * bar;
      segs.push([t0, tm, gdb - 1.3, gdb - 0.7], [tm, t1, gdb + 0.1, gdb + 0.35]);
    } else if (build) segs.push([t0, t1, gdb - 0.4, gdb + 0.4]); // the crescendo is played; this only leans into it
    else if (s.bars >= 8) segs.push([t0, t1, gdb - 0.45, gdb + 0.45]); // verses / breaks lean into their 2nd half
    else segs.push([t0, t1, gdb, gdb]);
  });
  // reference: the final drop / chorus phrase 2 sits at 0 dB (the loudness + peak stage that follows sets the level)
  // (hot sections push 2 segments, all others 1)
  let lastHotSeg = -1, nSeg = 0; secs.forEach((s) => { nSeg += isHot(s.name) ? 2 : 1; if (idxOf(s) === lastHot) lastHotSeg = nSeg - 1; });
  const mx = lastHotSeg >= 0 ? segs[lastHotSeg][3] : Math.max(...segs.map((x) => Math.max(x[2], x[3])));
  for (const x of segs) { x[2] -= mx; x[3] -= mx; }
  // breakpoints: increases ramp in over the 20 ms BEFORE a boundary (the pre-drop gap), decreases over 40 ms after it
  const pts = [];
  const val = (x, t) => x[2] + (x[3] - x[2]) * Math.min(1, Math.max(0, (t - x[0]) / Math.max(1e-6, x[1] - x[0])));
  segs.forEach((x, k) => {
    let a = x[0], b = x[1];
    if (k > 0 && x[2] < segs[k - 1][3]) a += 0.04;
    if (k < segs.length - 1 && segs[k + 1][2] > x[3]) b -= 0.02;
    pts.push([a, val(x, a)], [b, val(x, b)]);
  });
  let j = 0, g = 1;
  for (let i = 0; i < N; i++) {
    if ((i & 31) === 0) { // gain curve evaluated every 32 samples (0.7 ms) — smooth, and no per-sample pow()
      const t = i / SR;
      while (j < pts.length - 2 && pts[j + 1][0] <= t) j++;
      const [ta, va] = pts[j], [tb, vb] = pts[Math.min(j + 1, pts.length - 1)];
      const db = t <= ta ? va : t >= tb ? vb : va + (vb - va) * (t - ta) / (tb - ta);
      g = Math.abs(db) > 0.001 ? Math.pow(10, db / 20) : 1;
    }
    if (g !== 1) { L[i] *= g; Rr[i] *= g; }
  }
  // pre-drop suck-out: the last bar of every build that lands on a drop / chorus impact must sit >= 7 LU under the
  // loudest section after mastering (aim -7.8 before the glue, which lifts it ~1 LU; the HP sweep + 1-beat gap in the arrangement do most of it; this trims what is left). The duck
  // falls across beat 1 of that bar, holds, and lets go only in the last 6 ms before the downbeat (inside the gap).
  const suck = [];
  { const kh = kHops(L, Rr, N), post = sectionLoudness(L, Rr, N, secs, off, kh), top = Math.max(...post.map((m) => m.lufs));
    secs.forEach((s) => {
      const si = idxOf(s), nx = spec.sections[si + 1];
      if (!nx || !(nx.fx || []).includes('impact') || nx.lift) return;
      const t1 = s.end - off, tb = t1 - bar; if (tb < 0 || t1 * SR > N) return;
      const [lb] = sectionLoudness(L, Rr, N, [{ name: 'lb', start: s.end - bar, end: s.end }], off, kh); // (builds are disjoint: one K pass serves all)
      const need = Math.min(0, -7.8 - (lb.lufs - top)); suck.push(+need.toFixed(1)); if (need > -0.2) return;
      const i0 = Math.floor(tb * SR), i1 = Math.floor((tb + bar / 4) * SR), i3 = Math.min(N, Math.floor(t1 * SR)), i2 = Math.max(i1, i3 - Math.floor(0.006 * SR));
      const gl = Math.pow(10, need / 20);
      for (let i = i0; i < i3; i++) {
        const u = i < i1 ? (i - i0) / (i1 - i0) : i < i2 ? 1 : 1 - (i - i2) / Math.max(1, i3 - i2);
        const k = 1 + (gl - 1) * (0.5 - 0.5 * Math.cos(Math.PI * u)); L[i] *= k; Rr[i] *= k;
      }
    }); }
  return { gainsDb: segs.map((x) => +((x[2] + x[3]) / 2).toFixed(1)), preLU: meas.map((m) => +(m.lufs - ref).toFixed(1)), suckDb: suck };
}

/** largest gain at which only the `events` biggest 50 ms peak blocks drive the clipper more than 2.5 dB over its ceiling */
function peakBudgetGain(L, Rr, N, c, events) {
  const B = Math.round(0.05 * SR), nb = Math.floor(N / B); const pk = new Float32Array(nb);
  for (let b = 0; b < nb; b++) { let m = 0; for (let i = b * B, e = i + B; i < e; i++) { const x = L[i] < 0 ? -L[i] : L[i], y = Rr[i] < 0 ? -Rr[i] : Rr[i]; if (x > m) m = x; if (y > m) m = y; } pk[b] = m; }
  pk.sort(); const v = pk[Math.max(0, nb - 1 - events)];
  return v > 0 ? c * 1.33 / v : 1e9;
}

/** |x| value that only `frac` of the samples (both channels) exceed — 4096-bin histogram over [0, top] */
function absQuantile(L, Rr, N, frac, top) {
  const B = 4096, h = new Uint32Array(B + 1), k = B / top;
  for (const X of [L, Rr]) for (let i = 0; i < N; i++) { const a = X[i] < 0 ? -X[i] : X[i]; h[a >= top ? B : (a * k) | 0]++; }
  let need = Math.floor(2 * N * frac), b = B; while (b > 0 && need >= h[b]) { need -= h[b]; b--; }
  return (b + 1) / k;
}
// lo-fi tape saturation (instead of a clipper): asymmetric tanh, unity slope at 0, driven so the song's 99.99th-
// percentile peak sits at the knee (~2 dB of rounding there) — the body of the mix stays linear (< 1 % THD at -12 dB)
function tapeSat(L, Rr, N, amt) {
  const p = absQuantile(L, Rr, N, 0.0001, 4) || 1, k = (0.6 + 0.8 * amt) / p, b = 0.07, tb = Math.tanh(b), nrm = 1 / (k * (1 - tb * tb));
  for (const X of [L, Rr]) for (let i = 0; i < N; i++) X[i] = (Math.tanh(k * X[i] + b) - tb) * nrm;
  // remove the tiny DC the bias leaves
  for (const X of [L, Rr]) { let m = 0; for (let i = 0; i < N; i++) m += X[i]; m /= N; for (let i = 0; i < N; i++) X[i] -= m; }
  return +(20 * Math.log10(k * p)).toFixed(1);
}
// stage 1 of the 2-stage limiter: soft clipper (transparent below -2.2 dB under its ceiling c) that rounds off the
// top ~2 dB of the biggest kick / snare transients before the true-peak limiter (output stays <= c for inputs up to
// +2.5 dB over c, so the limiter only catches inter-sample overs and the rare bigger event)
// The clip curve is driven by the local TRUE peak (4x interpolated around the sample), not the sample value, and the
// sample is scaled by the same gain: bright transients then come out without big inter-sample overs.
// lo-fi peak stage (instead of the clipper): a tape-style curve, linear up to 'kneeDb' under the ceiling c, then a
// tanh shoulder into c. Asymmetric (the negative half bends 1 dB later -> a little 2nd harmonic, like tape), driven by
// the local true peak like the clipper. Returns the % of samples rounded by > 0.5 dB.
function tapeCurve(L, Rr, N, c, kneeDb) {
  const tp = c * Math.pow(10, -kneeDb / 20), tn = Math.min(c * 0.97, tp * 1.122); let n = 0;
  for (const X of [L, Rr]) for (let i = 0; i < N; i++) {
    const x = X[i], a = x < 0 ? -x : x, t = x < 0 ? tn : tp;
    if (a > t * 0.8) {
      const e = Math.max(a, truePeakAt(X, i), truePeakAt(X, i - 1));
      if (e > t) { const sp = c - t, y = t + sp * Math.tanh((e - t) / sp); X[i] = x * (y / e); if (y < e * 0.944) n++; }
    }
  }
  return n / (2 * N) * 100;
}
function softClip(L, Rr, N, c, th = c * 0.78) {
  const span = c - th, pre = th * 0.8; let n = 0;
  for (const X of [L, Rr]) for (let i = 0; i < N; i++) {
    const x = X[i], a = x < 0 ? -x : x;
    if (a > pre) {
      const e = Math.max(a, truePeakAt(X, i), truePeakAt(X, i - 1));
      if (e > th) { const y = th + span * Math.tanh((e - th) / span); X[i] = x * (y / e); if (e - y > 0.006 * c) n++; }
    }
  }
  return n / (2 * N) * 100;
}

// -------------------------------------------------- render pipeline (synthesis -> reverb -> mix/master)
// Synthesis and mastering are pure JS on Float32Arrays and run in a module Web Worker (this same file, see the
// bottom); only the reverb convolution uses an OfflineAudioContext on the main thread (it renders on the browser's
// own audio thread, so the main thread is not blocked). Finished PCM is cached in IndexedDB per install.
export const RENDER_VERSION = 11;

function pickSR(ctx) { return ctx && ctx.sampleRate >= 22050 && ctx.sampleRate <= 96000 ? ctx.sampleRate : 48000; }

/** copy of a score with every event shifted by -w0 and limited to events that can sound inside [w0, w1] */
function windowScore(S, w0, w1) {
  const keep = (e, tail) => e.t < w1 && e.t + (e.dur || 0) + tail > w0;
  const sh = (e) => ({ ...e, t: e.t - w0 });
  return {
    ...S,
    drums: S.drums.filter((e) => keep(e, 2.7)).map(sh), bass: S.bass.filter((e) => keep(e, 0.5)).map(sh),
    chords: S.chords.filter((e) => keep(e, 1.2)).map(sh), lead: S.lead.filter((e) => keep(e, 0.8)).map(sh),
    pickups: S.pickups.filter((e) => keep(e, 0.8)).map(sh), dbl: S.dbl.filter((e) => keep(e, 0.8)).map(sh), arp: S.arp.filter((e) => keep(e, 0.6)).map(sh),
    vox: S.vox.filter((e) => keep(e, 0.3)).map(sh), fx: S.fx.filter((e) => keep(e, 3)).map(sh), candy: S.candy.filter((e) => keep(e, 3)).map(sh),
    sc: S.sc.filter(([t]) => t > w0 - 1 && t < w1).map(([t, d]) => [t - w0, d]),
    auto: S.auto.filter((a) => a.t0 < w1 && (a.t2 || a.t1) > w0).map((a) => ({ ...a, t0: a.t0 - w0, t1: a.t1 - w0, t2: a.t2 != null ? a.t2 - w0 : undefined })),
  };
}

/** stage 1: synthesize the dry mix + reverb send. win = [t0, t1] renders only that window (song-select preview) */
async function synthStage(meta, sr, win, yieldFn) {
  SR = sr;
  const spec = SPEC_BY_ID.get(meta.id); let sc = compose(spec);
  if (win) sc = windowScore(sc, win[0], win[1]);
  const N = Math.ceil((win ? win[1] - win[0] : meta.duration) * SR);
  R = {
    N, AL: new Float32Array(N), AR: new Float32Array(N), VL: new Float32Array(N), VR: new Float32Array(N),
    SL: new Float32Array(N), SR: new Float32Array(N), LD: new Float32Array(N),
    tmpL: new Float32Array(SR * 8), tmpR: new Float32Array(SR * 8), rng: mulberry32(spec.seed * 7 + 3), f1: new SVF(), f2: new SVF(), f3: new SVF(), f4: new SVF(), f5: new SVF(), f6: new SVF(),
    eq: [new Biquad(), new Biquad(), new Biquad(), new Biquad(), new Biquad(), new Biquad(), new Biquad(), new Biquad()],
    h1: new SVF(), h2: new SVF(), h3: new SVF(), h4: new SVF(),
    bendMul: new Float32Array(Math.ceil(SR * 0.1)), stats: {},
    PS: spec.inst.lead === 'piano' ? new Float32Array(N) : null, psSend: spec.inst.lead === 'piano' ? 0.1 : 0,
  };
  const timings = {}; let maxStep = 0;
  let s = performance.now();
  const mark = async (k) => { const d = performance.now() - s; timings[k] = Math.round(d); maxStep = Math.max(maxStep, d); if (yieldFn) await yieldFn(); s = performance.now(); };
  // drums
  const kit = R.kit = makeKit(spec.kit, mulberry32(spec.seed + 99));
  R.beat = 60 / spec.bpm;
  // backbeat-forward balance: snare + clap land within ~2-3 dB (RMS) of the kick — the 2 and 4 are what players tap to
  const DG = { kick: 0.95, snare: 3.0, ghost: 0.66, tom: 0.62, clap: 1.4, hatC: 0.42, hatO: 0.3, ride: 0.3, crash: 0.34, shaker: 0.4, rim: 0.48 };
  if (spec.kit === 'dnb') Object.assign(DG, { kick: 0.88, snare: 1.95, ghost: 0.8, hatC: 0.44 });
  if (spec.kit === 'cp') Object.assign(DG, { kick: 0.66, snare: 2.0, clap: 1.0, shaker: 2.3, hatC: 1.6, hatO: 1.15, ride: 1.0, rim: 1.4, crash: 0.5 }); // city-pop: the hats / shaker groove is a lead element
  if (spec.kit === 'lofi') Object.assign(DG, { kick: 0.95, snare: 2.9, ghost: 0.95, tom: 0.7, hatC: 1.0, hatO: 0.6, shaker: 1.0, rim: 0.85 });
  const DS = { kick: 0.0, snare: 0.22, ghost: 0.12, tom: 0.2, clap: 0.3, hatC: 0.04, hatO: 0.08, ride: 0.1, crash: 0.22, shaker: 0.06, rim: 0.25 };
  const rr = {};
  for (const d of sc.drums) {
    const takes = kit[d.kind]; if (!takes) continue;
    const h = hash32(Math.round(d.t * 1000) * 131 + d.kind.length * 7919 + d.kind.charCodeAt(0));
    const c = rr[d.kind] = (rr[d.kind] ?? (h & 3)) + 1 + (takes.length > 2 ? (h >>> 3) & 1 : 0);
    const smp = takes[c % takes.length];
    mixOneShot(smp, Math.max(0, d.t + (d.jit || 0)), d.vel * (d.g ?? 1) * (DG[d.kind] ?? 0.3), d.pan, DS[d.kind] || 0, true, d.rate || 1, d.kind === 'kick' ? 'kick' : d.kind === 'snare' || d.kind === 'clap' ? 'snare' : 'perc');
  }
  // ear candy: snare rolls ramping +7 semitones (32nds over the last beat of a turnaround bar)
  for (const c of sc.candy) if (c.kind === 'roll') {
    const n = 8; for (let k = 0; k < n; k++) { const u = k / (n - 1); const t = c.t + c.dur * k / n; const smp = kit.snare[k % kit.snare.length];
      mixOneShot(smp, t, (0.22 + 0.5 * u * u) * DG.snare * 0.85, (k & 1 ? 0.12 : -0.12), DS.snare, true, Math.pow(2, 7 * u / 12), 'fx'); }
  }
  drumBus(spec.kit === 'lofi' ? 0.22 : 0.3, sc.candy.filter((c) => c.kind === 'lpdip'));
  await mark('drums');
  for (const b of sc.bass) renderBass(spec.inst.bass === 'reese' && b.kind === 'sub' ? { ...b, vel: 1.5 } : b);
  await mark('bass');
  const ci = spec.inst.chord;
  for (const c of sc.chords) {
    if (c.layer === 'stab') renderSaw(c, { voices: 7, detune: 26, width: 0.9, cut0: 9500, cut1: 3000, cutDecay: 0.14, q: 0.8, atk: 0.003, rel: 0.07, gain: 0.68, send: 0.25, hp: 180, formant: 0.55 });
    else if (c.layer === 'final') {
      if (ci === 'saw') renderSaw(c, { voices: 7, detune: 22, width: 0.9, cut0: 9000, cut1: 2200, cutDecay: 0.5, q: 0.7, atk: 0.003, rel: 0.9, gain: 0.5, send: 0.55, hp: 90 });
      else renderEP(c, { decay: 2.6, iDecay: 0.4, i0: 2.0, i1: 0.2, tine: 0.15, tineRatio: 14, rel: 0.9, width: 0.9, gain: 0.5, send: 0.55, trem: 0, hp: 90 });
    } else if (c.layer === 'pad' || c.layer === 'swell') {
      if (ci === 'rhodes' || ci === 'ep') renderSaw(c, { voices: 5, detune: 14, width: 0.8, cut0: 1700, cut1: 1700, cutDecay: 1, q: 0.6, atk: 0.35, rel: 0.6, gain: ci === 'rhodes' ? 0.1 : 0.12, send: 0.5, hp: 220 });
      else renderSaw(c, { voices: 5, detune: 18, width: 0.85, cut0: 3000, cut1: 2000, cutDecay: 0.6, q: 0.7, atk: c.layer === 'swell' ? 0.02 : 0.12, rel: 0.35, gain: c.layer === 'swell' ? 0.17 : 0.2, send: 0.45, hp: 210 });
    } else if (c.layer === 'comp') renderEP(c, { decay: 1.1, iDecay: 0.22, i0: 2.2, i1: 0.25, tine: 0.18, tineRatio: 14, rel: 0.07, width: 0.7, gain: spec.compGain || 0.42, send: 0.22, trem: 0, hp: 150 });
    else if (c.layer === 'rolled') {
      // lo-fi piano bed: the rolled chords are played on the same piano as the melody (panned low -> high), with a
      // soft tremolo rhodes doubling underneath for the warm lo-fi colour
      if (ci === 'rhodes') {
        let e = 0; const nn = c.notes.length;
        c.notes.forEach((note, ni) => { e += renderPiano(note, Math.max(0, c.t + (c.roll || 0) * ni), c.dur, Math.min(1, c.vel * 0.95), c.bright, R.SL, 0.25, R.SR, (ni / Math.max(1, nn - 1) - 0.5) * 0.7, 7); });
        stat('chords', e);
        if (c.notes.length > 3) renderEP(c, { decay: 2.2, iDecay: 0.5, i0: 1.1, i1: 0.12, tine: 0.07, tineRatio: 14, rel: 0.22, width: 0.8, gain: 0.17, send: 0.4, trem: 3.2, hp: 120 }); // (downbeat chords only)
      } else renderEP(c, { decay: 2.2, iDecay: 0.5, i0: 1.1, i1: 0.12, tine: 0.07, tineRatio: 14, rel: 0.22, width: 0.8, gain: 0.34, send: 0.4, trem: 3.2, hp: 120 });
    }
  }
  await mark('chords');
  for (const a of sc.arp) renderArp(a, a.kind === 'bell8' ? 'bell8' : a.kind === 'counter' ? 'counter' : spec.inst.arp === 'bell' ? 'bell' : a.kind);
  await mark('arp');
  let prev = null;
  for (const l of sc.lead) { renderLead(l, spec.inst.lead, prev); prev = l; }
  prev = null; for (const l of sc.dbl) { renderLead(l, spec.inst.lead, prev); prev = l; } // phrase-2 octave double
  processLeadBus(sc.stepLen, spec.inst.lead === 'piano' ? 0.45 : 0.3, spec.inst.lead === 'piano' ? 0.22 : 0.3);
  // ear candy: delay throws — the phrase's last lead note re-rendered into a dotted-8th ping-pong delay (35 %
  // feedback, band-passed 800 Hz - 5 kHz), wet only (the dry note already plays)
  const throws = sc.candy.filter((c) => c.kind === 'throw');
  if (throws.length) { R.LD.fill(0); for (const c of throws) renderLead({ ...c, noWide: true }, spec.inst.lead, null); delayThrows(throws, sc.stepLen * 3); }
  { let pv = null; for (const v of sc.vox) { renderVox(v, pv); pv = v; } }
  if (R.PS) { renderSympathetic(sc.harmony, win ? win[0] : 0, 0.6); R.PS = null; }
  await mark('lead');
  if (spec.kit === 'lofi') renderVinyl();
  applySidechain(sc.sc, spec.sc.depth, spec.sc.rel);
  R.SL = R.SR = null;
  applyAuto(sc.auto);
  // pickups ride over the pre-drop gap, so they are rendered after the gap automation
  if (sc.pickups.length) {
    R.LD.fill(0); prev = null;
    for (const l of sc.pickups) { renderLead(l, spec.inst.lead, prev); prev = l; }
    const LD = R.LD; for (let i = 0; i < N; i++) { const x = LD[i]; if (x) { R.AL[i] += x; R.AR[i] += x * 0.96; R.VL[i] += x * 0.45; R.VR[i] += x * 0.45; } }
  }
  R.LD = null;
  for (const f of sc.fx) renderFx(f);
  for (const c of sc.candy) if (c.kind === 'revswell') renderSwell(c);
  if (spec.wow) { applyWow(R.AL, 0.6, 6); applyWow(R.AR, 0.6, 6); }
  await mark('fx+sc');
  const out = { N, AL: R.AL, AR: R.AR, VL: R.VL, VR: R.VR, stats: R.stats, timings, maxStepMs: Math.round(maxStep) };
  R = null;
  return out;
}

// the reverb runs at HALF the sample rate when the song renders at >= 44.1 kHz (the return is low-passed at 7-13 kHz
// anyway): the send is decimated 2:1 (15-tap half-band), convolved, and the wet signal interpolated back 1:2 —
// about half the convolution work and half the data shipped to / from the main thread
const HB = (() => { const h = new Float32Array(15); let s = 0; for (let k = -7; k <= 7; k++) { const x = k / 2, sinc = k === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x), w = 0.42 + 0.5 * Math.cos(Math.PI * k / 8) + 0.08 * Math.cos(2 * Math.PI * k / 8); h[k + 7] = sinc * w; s += h[k + 7]; } for (let k = 0; k < 15; k++) h[k] /= s; return h; })();
function decim2(X) {
  const n = X.length, m = Math.ceil(n / 2), o = new Float32Array(m);
  for (let j = 0; j < m; j++) { const c = 2 * j; let v = 0; for (let k = -7; k <= 7; k++) { const q = c + k; if (q >= 0 && q < n) v += HB[k + 7] * X[q]; } o[j] = v; }
  return o;
}
// (g = 1/sqrt(2): a normalized ConvolverNode at half rate comes out +3 dB hotter — rate-calibrated scale over half
// as many IR taps)
function interp2(X, n, g = Math.SQRT1_2) {
  const o = new Float32Array(n), m = X.length, c = TP_TAPS[1];
  for (let j = 0; j < m; j++) {
    if (2 * j < n) o[2 * j] = X[j] * g;
    if (2 * j + 1 < n) { let v = 0; for (let k = 0; k < 8; k++) { const q = j - 3 + k; if (q >= 0 && q < m) v += c[k] * X[q]; } o[2 * j + 1] = v * g; }
  }
  return o;
}
const reverbRate = (sr) => (sr >= 44100 ? sr / 2 : sr);

/** stage 2: reverb send -> wet (OfflineAudioContext convolution; runs on the browser's audio render thread) */
async function reverbStage(VL, VR, irL, irR, sr) {
  const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const N = VL.length; const roc = new OAC(2, N, sr);
  const sendBuf = roc.createBuffer(2, N, sr); sendBuf.copyToChannel(VL, 0); sendBuf.copyToChannel(VR, 1);
  const ir = roc.createBuffer(2, irL.length, sr); ir.copyToChannel(irL, 0); ir.copyToChannel(irR, 1);
  const rs = roc.createBufferSource(); rs.buffer = sendBuf;
  const conv = roc.createConvolver(); conv.normalize = true; conv.buffer = ir;
  rs.connect(conv); conv.connect(roc.destination); rs.start(0);
  const wet = await roc.startRendering();
  return [wet.getChannelData(0), wet.getChannelData(1)];
}

/** stage 3: mix (reverb return EQ, bus EQ) + master (M/S width, glue, loudness, clipper + true-peak limiter) */
function masterStage(meta, sr, AL, AR, wetL, wetR, stats, timings, win) {
  SR = sr;
  const t0 = performance.now();
  const spec = SPEC_BY_ID.get(meta.id); const N = AL.length;
  const lofi = spec.kit === 'lofi';
  // reverb return: HP 220 / LP (room darker) -> sum
  const rh = [new Biquad().hp(220), new Biquad().hp(220)], rl = [new Biquad().lp(spec.ir === 'room' ? 7000 : 13000, 0.5), new Biquad().lp(spec.ir === 'room' ? 7000 : 13000, 0.5)];
  const W = [wetL, wetR], D = [AL, AR];
  for (let c = 0; c < 2; c++) { rh[c].proc(W[c]); rl[c].proc(W[c]); const d = D[c], w = W[c], g = spec.reverb; for (let i = 0; i < N; i++) { const x = d[i] + w[i] * g; d[i] = Number.isFinite(x) ? x : 0; } }
  // bus EQ: rumble HP, low-mid trim, presence, air (lo-fi: tape-dark top instead of air)
  for (let c = 0; c < 2; c++) {
    const X = D[c];
    new Biquad().hp(26, 0.7).proc(X);
    new Biquad().peak(190, 0.9, spec.lowMid ?? (lofi ? -1.2 : -2.4)).proc(X);
    new Biquad().peak(2600, 0.7, spec.presence ?? (lofi ? 1.0 : 2.0)).proc(X);
    if (lofi) { new Biquad().shelf(10000, spec.air10k ?? 2, true).proc(X); new Biquad().lp(Math.min(17500, SR * 0.45), 0.6).proc(X); } // warm, but with some air on the piano
    else { new Biquad().shelf(7000, 2.0, true).proc(X); new Biquad().shelf(11000, spec.air ?? 2.5, true).proc(X); }
    if (spec.shelf9k) new Biquad().shelf(9000, spec.shelf9k, true).proc(X);
  }
  // exciter: a 6 kHz high-passed copy, soft-saturated (adds 12-20 kHz harmonics), high-passed again, blended in
  if (spec.exciter) {
    const k = spec.exciter;
    for (let c = 0; c < 2; c++) {
      const X = D[c], h1 = new Biquad().hp(6000, 0.7), h2 = new Biquad().hp(6000, 0.7), h3 = new Biquad().hp(7000, 0.7);
      let rms = 0; for (let i = 0; i < N; i += 16) rms += X[i] * X[i]; rms = Math.sqrt(rms / (N / 16)) + 1e-6;
      const drive = 4 / rms; // a high band at ~-12 dB under the mix RMS reaches the knee of the saturator
      // (rational tanh: within 0.2 % of Math.tanh up to |x| = 3, hard 1 beyond; ~5x cheaper over 6 M samples)
      for (let i = 0; i < N; i++) { const hp = h2.run(h1.run(X[i])), x = hp * drive, x2 = x * x, s = x > 3 ? 1 : x < -3 ? -1 : x * (27 + x2) / (27 + 9 * x2); X[i] += h3.run(s / drive) * k; }
    }
  }
  const L = AL, Rr = AR;
  const tapeDb = spec.tape ? tapeSat(L, Rr, N, spec.tape) : null;
  const secs = win ? meta.sections.filter((x) => x.end > win[0] && x.start < win[1]) : meta.sections;
  const hot = meta.sections.reduce((a, x) => (x.energy > a.energy ? x : a));
  const off = win ? win[0] : 0;
  const h0 = Math.max(0, Math.floor((hot.start - off) * SR)), h1 = Math.min(N, Math.floor((hot.end - off) * SR));
  const width = msStage(L, Rr, N, secs, off, spec.width ?? -6, spec.widthCalm ?? (spec.width ?? -6) - 1.5);
  // a preview window is all drop / chorus: it is mastered 0.5 LU over the song's integrated target, so song select ->
  // gameplay never sounds like a level drop (gated: |preview - song| <= 1 LU)
  const target = spec.lufs + (win ? 0.5 : 0);
  // order: level-normalise -> glue (it shapes the mix balance) -> section automation (measured AFTER the glue, so the
  // macro-dynamics it sets are the ones that ship) -> loudness / peak stage (clipper + limiter only touch peaks)
  let lu = kWeightedLoudness(L, Rr, N);
  const preLu = lu;
  let g = Math.pow(10, (target - lu) / 20);
  for (let i = 0; i < N; i++) { L[i] *= g; Rr[i] *= g; }
  // glue: 2:1 with the threshold ~5.5 dB under the target -> ~1.5-2 dB average on the music bus (drops / choruses
  // ~2-3 dB, verses ~1 dB), 30 ms attack keeps the kick / snare transients
  // glue: 2:1, threshold 7.5 dB under the target -> ~0.8 dB average (drops ~1-1.5 dB, verses ~0.3 dB): it holds the
  // mix together without flattening the kick-by-kick envelope (the attack players time their taps to)
  const glueInfo = glueTo(L, Rr, N, 2, spec.glueDb ?? (lofi ? 0.6 : 0.85), target - 7.5);
  const auto = sectionAutomation(meta, spec, L, Rr, N, secs, off);
  // peak stage: soft clipper transparent below -2.0 dBFS (curving into a -1.0 dBFS asymptote), then the true-peak
  // limiter at -1.0 dBTP. The clipper knee is GATED: it never sits lower than the level only 0.25 % of the samples
  // exceed, so at most 0.25 % of the samples are clipped and the rest of the peak control falls to the limiter.
  // (lo-fi: no clipper at all — the tape stage rounds the peaks)
  // clipper asymptote 0.3 dB under the -1.0 dBTP ceiling: what the clipper leaves as inter-sample residue then fits
  // under the ceiling, so the limiter stays a rarely-touched safety net instead of riding every kick
  const ceil = Math.pow(10, -1.0 / 20), clipC = Math.pow(10, -1.3 / 20), clipTh0 = Math.pow(10, -2.0 / 20), useClip = spec.clip !== false;
  // 4th-order 18.5 kHz band-limit before the clipper (linear, so it runs once, before the loudness loop): near-Nyquist
  // energy (exciter, crash / impact noise) is what turns clipped samples into big inter-sample peaks
  if (SR > 40000) for (const X of [L, Rr]) { new Biquad().lp(18500, 0.54).proc(X); new Biquad().lp(18500, 1.31).proc(X); }
  // loudness TARGET (not a ceiling): gain -> clipper -> true-peak limiter -> measure, iterated (closed-form gain step
  // from the measured miss) until the integrated loudness is within 0.1 LU of the target (max 4 passes)
  lu = kWeightedLoudness(L, Rr, N);
  const gT = Math.pow(10, (target - lu) / 20);
  const srcL = L.slice(), srcR = Rr.slice(), gbuf = new Float32Array(N), gtmp = new Float32Array(N);
  // (gain in dB; step 1 is the measured miss x1.3 — clip + limit eat ~25 % of a gain step — then secant steps)
  let gdb = 20 * Math.log10(gT), clipPct = 0, clipTh = 0, tapePct = 0, lim = null, passes = 0, pG = 0, pM = 0, held = false;
  // peak budget: the limiter may work on <= 1.2 % of the samples with <= 1.2 dB GR. When the target needs more, the
  // song gives up loudness (max 0.45 LU) instead of transient attack — punch beats the last few tenths of an LU
  const overBudget = (l) => l.limitedPct > 1.2 || l.maxGRdb > 1.2;
  for (; passes < 5; passes++) {
    if (passes) { L.set(srcL); Rr.set(srcR); }
    const gk = Math.pow(10, gdb / 20); for (let i = 0; i < N; i++) { L[i] *= gk; Rr[i] *= gk; }
    if (!useClip) tapePct = tapeCurve(L, Rr, N, clipC, spec.tapeKnee ?? 5);
    if (useClip) { clipTh = Math.min(clipC * 0.985, Math.max(clipTh0, absQuantile(L, Rr, N, 0.0025, 4))); clipPct = softClip(L, Rr, N, clipC, clipTh); }
    lim = limiter(L, Rr, N, ceil, gbuf, gtmp);
    lu = kWeightedLoudness(L, Rr, N);
    const miss = target - lu;
    if (overBudget(lim) && miss < 0.15 && passes < 4) { held = true; gdb -= 0.3; continue; }
    if (held || Math.abs(miss) < 0.15 || passes === 4) { passes++; break; }
    const slope = passes ? Math.min(1, Math.max(0.4, (pM - miss) / (gdb - pG || 1e-6))) : 1 / 1.3; // dLU per dB of gain
    pG = gdb; pM = miss; gdb += miss / slope;
  }
  lim.budgetDb = +(gdb - 20 * Math.log10(gT)).toFixed(2); lim.passes = passes;
  // fades: tiny fade-in; the song ends on its composed final hit, so only the last of the reverb tail is faded
  const fi = Math.floor(0.004 * SR); for (let i = 0; i < fi; i++) { L[i] *= i / fi; Rr[i] *= i / fi; }
  if (!win) { const fo = Math.floor(0.8 * SR); for (let i = 0; i < fo; i++) { const k = N - 1 - i; const w = Math.pow(i / fo, 1.5); L[k] *= w; Rr[k] *= w; } }
  let peak = 0, ss = 0;
  for (let i = 0; i < N; i++) { const a = L[i], b = Rr[i]; const m = Math.max(Math.abs(a), Math.abs(b)); if (m > peak) peak = m; ss += a * a + b * b; }
  const tp = truePeak(L, Rr, N);
  let mE = 0, sE = 0, xLR = 0, eL = 0, eR = 0; for (let i = h0; i < h1; i++) { const m = L[i] + Rr[i], d = L[i] - Rr[i]; mE += m * m; sE += d * d; xLR += L[i] * Rr[i]; eL += L[i] * L[i]; eR += Rr[i] * Rr[i]; }
  // mono fold-down (one phone speaker): loudness of [M, M] (M = (L + R) / 2) against the stereo [L, R]
  const kh = kHops(L, Rr, N);
  let monoLossLU = null;
  { const M = new Float32Array(N); for (let i = 0; i < N; i++) M[i] = (L[i] + Rr[i]) * 0.5; monoLossLU = +(kWeightedLoudness(M, M, N) - kWeightedLoudness(L, Rr, N)).toFixed(2); }
  const secLu = sectionLoudness(L, Rr, N, secs, off, kh);
  // last bar before every drop / chorus entry, relative to the loudest section (the pre-drop suck-out)
  const preDrop = [];
  { const top = Math.max(...secLu.map((x) => x.lufs)), barS = 240 / spec.bpm;
    meta.sections.forEach((x, i) => {
      const nx = spec.sections[i + 1]; if (!nx || !(nx.fx || []).includes('impact') || nx.lift || x.end - off > N / SR + 0.01 || x.end - barS - off < 0) return;
      const [b] = sectionLoudness(L, Rr, N, [{ name: x.name, start: x.end - barS, end: x.end }], off, kh); preDrop.push({ at: +x.end.toFixed(2), lu: +(b.lufs - top).toFixed(1) });
    }); }
  timings.master = Math.round(performance.now() - t0);
  const arpMonoLossDb = stats.arp && stats.arpMono ? +(10 * Math.log10(stats.arpMono / stats.arp)).toFixed(2) : null;
  const stems = {}; for (const [k, v] of Object.entries(stats)) if (k !== 'arpMono') stems[k] = +(10 * Math.log10(v / N + 1e-12)).toFixed(1);
  const info = {
    timings, peak: +peak.toFixed(4), truePeakDb: +(20 * Math.log10(tp)).toFixed(2), rmsDb: +(10 * Math.log10(ss / (2 * N))).toFixed(2),
    lufs: +lu.toFixed(2), preLufs: +preLu.toFixed(2), maxGRdb: +lim.maxGRdb.toFixed(2), limitedPct: +lim.limitedPct.toFixed(2), limAt: lim.at, budgetDb: lim.budgetDb, clipPct: +clipPct.toFixed(2), tapePct: +tapePct.toFixed(2), peakHeld: held, clipKneeDb: useClip ? +(20 * Math.log10(clipTh)).toFixed(2) : null, tapeDb, glue: glueInfo, msWidth: width, monoLossLU, arpMonoLossDb, preDrop,
    sideMidDb: +(10 * Math.log10(sE / (mE + 1e-12))).toFixed(1), corr: +(xLR / Math.sqrt(eL * eR + 1e-12)).toFixed(2), target, passes: lim.passes, stemsDb: stems, sampleRate: SR, length: N, ir: spec.ir || 'plate',
    sections: secLu, window: win || null, automation: auto,
  };
  return { L, R: Rr, info };
}

// ---- main-thread side: worker pool (1 preview worker + 1 song worker), IndexedDB-backed PCM cache, fallback
const IS_WORKER = typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope; // eslint-disable-line no-undef
const _workers = {};
let _jobSeq = 0, _songJobs = 0; const _jobs = new Map();
let _workerBroken = false;
function getWorker(lane) {
  if (_workerBroken || typeof Worker === 'undefined') return null;
  if (_workers[lane]) return _workers[lane];
  try {
    const w = new Worker(new URL(import.meta.url), { type: 'module', name: 'prismline-audio-' + lane });
    w.onmessage = (e) => onWorkerMsg(w, e.data);
    w.onerror = (e) => { console.warn('[music] render worker failed, falling back to main thread:', e.message || e); _workerBroken = true; for (const [id, j] of _jobs) if (j.w === w) { _jobs.delete(id); j.fail(new Error('worker failed')); } };
    _workers[lane] = w; return w;
  } catch (e) { _workerBroken = true; return null; }
}
async function onWorkerMsg(w, m) {
  const j = _jobs.get(m.job); if (!j) return;
  if (m.op === 'reverb') {
    // the only main-thread stage: hand the send to the browser's offline audio thread, return the wet signal
    const t = performance.now();
    try {
      const pr = reverbStage(m.VL, m.VR, m.irL, m.irR, m.sr);
      j.mainMs += performance.now() - t;
      const [wl, wr] = await pr; const t2 = performance.now();
      const a = new Float32Array(wl), b = new Float32Array(wr); // own copies (transferable)
      j.mainMs += performance.now() - t2; j.reverbMs = Math.round(performance.now() - t);
      w.postMessage({ op: 'wet', job: m.job, wetL: a, wetR: b }, [a.buffer, b.buffer]);
    } catch (e) { _jobs.delete(m.job); j.fail(e); }
  } else if (m.op === 'done') { _jobs.delete(m.job); m.mainMs = j.mainMs; j.ok(m); }
  else if (m.op === 'error') { _jobs.delete(m.job); j.fail(new Error(m.msg)); }
}
// previews render in parallel, one worker per song (up to hardwareConcurrency - 1 lanes, max 4)
const PREVIEW_LANES = Math.max(1, Math.min(4, ((globalThis.navigator && navigator.hardwareConcurrency) || 2) - 1));
const PREVIEW_SR = 24000; // previews: 12 kHz bandwidth (song select on phone speakers), ~1/2 of the synthesis cost -> first preview < 1 s; the full song renders at the device rate
// full songs: 2 render lanes on machines with >= 6 cores and >= 4 GB (each full render peaks at ~150 MB), else 1
const SONG_LANES = ((globalThis.navigator && navigator.hardwareConcurrency) || 2) >= 6 && ((globalThis.navigator && navigator.deviceMemory) || 8) >= 4 ? 2 : 1;
function workerRender(meta, sr, win, cache, lane) {
  const w = getWorker(lane); if (!w) return Promise.resolve(null);
  return new Promise((ok, fail) => {
    const job = ++_jobSeq;
    _jobs.set(job, { w, ok, fail, mainMs: 0, reverbMs: 0 });
    w.postMessage({ op: 'render', job, id: meta.id, sr, win, cache });
  });
}
let _queue = Promise.resolve(); // main-thread fallback renders share module-level DSP state -> strictly serialized
const tick = () => new Promise((r) => setTimeout(r, 0));
async function localRender(meta, sr, win) {
  const t0 = performance.now();
  const syn = await synthStage(meta, sr, win, tick);
  const spec = SPEC_BY_ID.get(meta.id);
  const rsr = reverbRate(sr), half = rsr !== sr;
  const [irL, irR] = makeIRData(spec.ir || 'plate', spec.seed + 5, rsr);
  const tr = performance.now(); let [wl, wr] = await reverbStage(half ? decim2(syn.VL) : syn.VL, half ? decim2(syn.VR) : syn.VR, irL, irR, rsr);
  if (half) { wl = interp2(wl, syn.N); wr = interp2(wr, syn.N); }
  syn.timings.reverb = Math.round(performance.now() - tr);
  await tick();
  const res = masterStage(meta, sr, syn.AL, syn.AR, wl, wr, syn.stats, syn.timings, win);
  res.info.ms = Math.round(performance.now() - t0); res.info.worker = false; res.info.maxMainStepMs = Math.max(syn.maxStepMs, res.info.timings.master);
  return res;
}
// AudioBuffer assembly off the critical path: the worker's PCM arrives as transferred Float32Arrays; it is copied into
// the AudioBuffer in 1 s slices inside idle callbacks (4 ms budget per callback), so creating a 2-minute buffer never
// costs the UI a frame
const idleSlice = () => new Promise((r) => (globalThis.requestIdleCallback ? requestIdleCallback(r, { timeout: 50 }) : setTimeout(() => r(null), 0)));
async function toAudioBufferSliced(ctx, L, Rr, sr) {
  const n = L.length; let b;
  if (ctx && ctx.createBuffer) b = ctx.createBuffer(2, n, sr);
  else return toAudioBuffer(ctx, L, Rr, sr);
  let mx = 0;
  for (let i = 0; i < n;) {
    const dl = await idleSlice(); const t0 = performance.now();
    do {
      const e = Math.min(n, i + sr);
      b.copyToChannel(L.subarray(i, e), 0, i); b.copyToChannel(Rr.subarray(i, e), 1, i); i = e;
    } while (i < n && performance.now() - t0 < 4 && (!dl || dl.timeRemaining() > 1));
    mx = Math.max(mx, performance.now() - t0);
  }
  b._maxSliceMs = mx;
  return b;
}
function toAudioBuffer(ctx, L, Rr, sr) {
  let b;
  if (ctx && ctx.createBuffer) b = ctx.createBuffer(2, L.length, sr);
  else if (typeof AudioBuffer !== 'undefined') b = new AudioBuffer({ numberOfChannels: 2, length: L.length, sampleRate: sr });
  else { const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext; b = new OAC(2, 1, sr).createBuffer(2, L.length, sr); }
  b.copyToChannel(L, 0); b.copyToChannel(Rr, 1);
  return b;
}
// full-song jobs are scheduled NEWEST FIRST: each song lane runs one job at a time and, when it frees up, takes the
// most recently requested song. Scrolling through song select queues background renders; the song the player
// actually taps (the latest request) jumps that queue instead of waiting behind every song browsed before it.
const _songQ = []; const _laneBusy = new Array(SONG_LANES).fill(false);
function pumpSongs() {
  for (let l = 0; l < SONG_LANES && _songQ.length; l++) {
    if (_laneBusy[l]) continue;
    const j = _songQ.pop(); _laneBusy[l] = true;
    workerRender(j.meta, j.sr, null, j.cache, 'song' + l).then(j.ok, j.fail).finally(() => { _laneBusy[l] = false; pumpSongs(); });
  }
}
function songJob(meta, sr, cache) { return new Promise((ok, fail) => { _songQ.push({ meta, sr, cache, ok, fail }); pumpSongs(); }); }
async function renderAny(meta, ctx, win, opts) {
  const sr = win ? Math.min(pickSR(ctx), PREVIEW_SR) : pickSR(ctx); const t0 = performance.now();
  let res = null;
  if (opts.worker !== false) {
    try { res = await (win ? workerRender(meta, sr, win, opts.cache !== false, 'preview' + (SONGS.indexOf(meta) % PREVIEW_LANES)) : songJob(meta, sr, opts.cache !== false)); } catch (e) { console.warn('[music] worker render failed, rendering on the main thread:', e.message); res = null; }
  }
  if (!res) res = await (_queue = _queue.catch(() => {}).then(() => localRender(meta, sr, win)));
  const tb = performance.now();
  const buf = await toAudioBufferSliced(ctx, res.L, res.R, sr);
  const info = res.info; info.wallMs = Math.round(performance.now() - t0); info.bufferMs = Math.round(performance.now() - tb);
  info.bufferSliceMs = +(buf._maxSliceMs || 0).toFixed(1);
  if (res.mainMs != null) info.mainMs = Math.round(res.mainMs + (buf._maxSliceMs || 0));
  return { buf, info };
}

const _renderCache = new Map();
/** Render (or load from the per-install cache) the full song. opts: { cache: true, worker: true } */
export function renderSong(song, ctx, opts = {}) {
  const id = typeof song === 'string' ? song : song.id;
  if (_renderCache.has(id)) return _renderCache.get(id);
  const meta = SONGS.find((s) => s.id === id);
  const p = renderAny(meta, ctx, null, opts).then(({ buf, info }) => {
    meta.renderInfo = info; meta.buffer = buf; if (song && typeof song === 'object') song.buffer = buf; gateRender(meta); return buf;
  });
  _renderCache.set(id, p);
  p.catch(() => _renderCache.delete(id));
  // memory cap: each full song is ~35-40 MB of float audio; mobile Safari kills the tab well before desktop does
  const cap = MAX_CACHED_SONGS();
  while (_renderCache.size > cap) {
    const old = _renderCache.keys().next().value; if (old === id) break;
    _renderCache.delete(old); const m = SONGS.find((s) => s.id === old); if (m) m.buffer = null;
  }
  return p;
}
function MAX_CACHED_SONGS() {
  try { if (typeof matchMedia === 'function' && (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1)) return 2; } catch (_) { /* worker / no DOM */ }
  return 8;
}
const _previewCache = new Map();
let _previewsWarm = false;
/** Render only the song-select preview window (fast; cached). Returns an AudioBuffer with `.previewStart` (song s at
 *  buffer time 0) — engine.playPreview(buffer, song.previewStart, song.previewDuration) handles the offset. */
export function renderPreview(song, ctx, opts = {}) {
  const id = typeof song === 'string' ? song : song.id;
  if (_previewCache.has(id)) return _previewCache.get(id);
  const meta = SONGS.find((s) => s.id === id);
  const w0 = Math.max(0, meta.previewStart - 0.25), w1 = Math.min(meta.duration, meta.previewStart + meta.previewDuration + 0.6);
  const p = renderAny(meta, ctx, [w0, w1], opts).then(({ buf, info }) => { buf.previewStart = w0; meta.previewInfo = info; meta.previewBuffer = buf; gateRender(meta); return buf; });
  _previewCache.set(id, p);
  p.catch(() => _previewCache.delete(id));
  // the first preview request warms every other song's preview in parallel (own worker lanes), so scrolling through
  // song select never waits on a queue; later launches load them from the IndexedDB PCM cache
  if (!_previewsWarm && opts.warm !== false) {
    _previewsWarm = true;
    setTimeout(() => { for (const s of SONGS) if (!_previewCache.has(s.id)) renderPreview(s, ctx, { ...opts, warm: false }).catch(() => {}); }, 0);
  }
  return p;
}

// ---- worker side
if (IS_WORKER) {
  const DB = 'prismline-audio', STORE = 'pcm';
  let dbP = null;
  const db = () => dbP || (dbP = new Promise((ok) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); r.onblocked = () => ok(null);
    } catch { ok(null); }
  }));
  const idb = async (mode, fn) => { const d = await db(); if (!d) return null; return new Promise((ok) => { try { const tx = d.transaction(STORE, mode); const rq = fn(tx.objectStore(STORE)); rq.onsuccess = () => ok(rq.result ?? null); rq.onerror = () => ok(null); } catch { ok(null); } }); };
  const toI16 = (X) => { const o = new Int16Array(X.length); for (let i = 0; i < X.length; i++) { const v = X[i] * 32767; o[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v); } return o; };
  const toF32 = (X) => { const o = new Float32Array(X.length); for (let i = 0; i < X.length; i++) o[i] = X[i] / 32767; return o; };
  const pending = new Map();
  let wq = Promise.resolve();
  const post = (m, tr) => self.postMessage(m, tr || []);
  const yieldTask = () => new Promise((r) => setTimeout(r, 0));
  self.onmessage = (e) => {
    const m = e.data;
    // a returned reverb is mastered right away (between synthesis stages of the next job), so a queued render never
    // delays the one that is already almost finished; masterStage touches no shared synthesis state
    if (m.op === 'wet') { onWet(m); return; }
    wq = wq.then(async () => {
      try {
        if (m.op === 'render') {
          const t0 = performance.now();
          const meta = SONGS.find((s) => s.id === m.id);
          const key = `${m.id}|v${RENDER_VERSION}|${m.sr}|${m.win ? 'p' + m.win.map((x) => x.toFixed(2)).join('-') : 'full'}`;
          if (m.cache) {
            const hit = await idb('readonly', (st) => st.get(key));
            if (hit && hit.L && hit.L.length) {
              const L = toF32(hit.L), Rr = toF32(hit.R);
              post({ op: 'done', job: m.job, L, R: Rr, info: { ...hit.info, cached: true, ms: Math.round(performance.now() - t0) } }, [L.buffer, Rr.buffer]);
              return;
            }
          }
          await yieldTask();
          const syn = await synthStage(meta, m.sr, m.win, yieldTask);
          const spec = SPEC_BY_ID.get(meta.id);
          const rsr = reverbRate(m.sr), half = rsr !== m.sr;
          const [irL, irR] = makeIRData(spec.ir || 'plate', spec.seed + 5, rsr);
          pending.set(m.job, { syn, meta, m, t0, key, tr: performance.now(), half });
          const VL = half ? decim2(syn.VL) : syn.VL, VR = half ? decim2(syn.VR) : syn.VR;
          post({ op: 'reverb', job: m.job, sr: rsr, VL, VR, irL, irR }, [VL.buffer, VR.buffer, irL.buffer, irR.buffer]);
          syn.VL = syn.VR = null;
        }
      } catch (err) { post({ op: 'error', job: m.job, msg: String(err && err.stack || err) }); }
    });
  };
  function onWet(m) {
    const p = pending.get(m.job); if (!p) return; pending.delete(m.job);
    try {
      const sr0 = SR;
      p.syn.timings.reverb = Math.round(performance.now() - p.tr);
      const wL = p.half ? interp2(m.wetL, p.syn.N) : m.wetL, wR = p.half ? interp2(m.wetR, p.syn.N) : m.wetR;
      const res = masterStage(p.meta, p.m.sr, p.syn.AL, p.syn.AR, wL, wR, p.syn.stats, p.syn.timings, p.m.win);
      SR = sr0; // an interrupted synthesis job keeps its own rate
      res.info.ms = Math.round(performance.now() - p.t0); res.info.worker = true; res.info.maxWorkerStepMs = Math.max(p.syn.maxStepMs, res.info.timings.master);
      const out = { op: 'done', job: m.job, L: res.L, R: res.R, info: res.info };
      if (p.m.cache) { const rec = { L: toI16(res.L), R: toI16(res.R), info: res.info }; idb('readwrite', (st) => st.put(rec, p.key)); }
      post(out, [res.L.buffer, res.R.buffer]);
    } catch (err) { post({ op: 'error', job: m.job, msg: String(err && err.stack || err) }); }
  }
}
