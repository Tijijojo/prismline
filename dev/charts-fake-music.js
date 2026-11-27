// Stub of src/audio/music.js used by dev/charts.html only while the real module is missing.
export const SONGS = [
  { id: 'fake-a', title: 'Fake A (128 house)', artist: 'test', bpm: 128, offset: 0.42, duration: 132,
    sections: [{ start: 0, end: 15.4, energy: 0.25 }, { start: 15.4, end: 45.4, energy: 0.5 }, { start: 45.4, end: 60.4, energy: 0.72 },
      { start: 60.4, end: 90.4, energy: 1.0 }, { start: 90.4, end: 105.4, energy: 0.35 }, { start: 105.4, end: 124, energy: 0.95 }, { start: 124, end: 132, energy: 0.15 }] },
  { id: 'fake-b', title: 'Fake B (174 dnb)', artist: 'test', bpm: 174, offset: 0.2, duration: 140,
    sections: [{ start: 0, end: 22, energy: 0.3 }, { start: 22, end: 55, energy: 0.8 }, { start: 55, end: 77, energy: 0.4 }, { start: 77, end: 121, energy: 1.0 }, { start: 121, end: 140, energy: 0.2 }] },
  { id: 'fake-c', title: 'Fake C (92 swing)', artist: 'test', bpm: 92, offset: 0.6, duration: 126, swing: true,
    sections: [{ start: 0, end: 21, energy: 0.2 }, { start: 21, end: 63, energy: 0.55 }, { start: 63, end: 105, energy: 0.85 }, { start: 105, end: 126, energy: 0.3 }] },
];
export function getBeatGrid(song) {
  const bd = 60 / song.bpm, beats = [];
  for (let t = song.offset; t < song.duration + 2; t += bd) beats.push(t);
  return { beats, beatsPerBar: 4, bpm: song.bpm };
}
export async function renderSong() { return null; }
