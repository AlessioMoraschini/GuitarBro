export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const DEGREES = ['1', 'b2', '2', 'b3', '3', '4', 'b5', '5', 'b6', '6', 'b7', '7'];

/** `common` nudges ties toward the names a player would expect first. */
const SCALES: { name: string; steps: number[]; common: number }[] = [
  { name: 'major', steps: [0, 2, 4, 5, 7, 9, 11], common: 3 },
  { name: 'minor', steps: [0, 2, 3, 5, 7, 8, 10], common: 3 },
  { name: 'minor pentatonic', steps: [0, 3, 5, 7, 10], common: 3 },
  { name: 'major pentatonic', steps: [0, 2, 4, 7, 9], common: 2 },
  { name: 'blues', steps: [0, 3, 5, 6, 7, 10], common: 2 },
  { name: 'harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11], common: 2 },
  { name: 'dorian', steps: [0, 2, 3, 5, 7, 9, 10], common: 2 },
  { name: 'phrygian', steps: [0, 1, 3, 5, 7, 8, 10], common: 2 },
  { name: 'mixolydian', steps: [0, 2, 4, 5, 7, 9, 10], common: 2 },
  { name: 'lydian', steps: [0, 2, 4, 6, 7, 9, 11], common: 1 },
  { name: 'phrygian dominant', steps: [0, 1, 4, 5, 7, 8, 10], common: 1 },
  { name: 'melodic minor', steps: [0, 2, 3, 5, 7, 9, 11], common: 1 },
  { name: 'locrian', steps: [0, 1, 3, 5, 6, 8, 10], common: 0 },
  { name: 'hungarian minor', steps: [0, 2, 3, 6, 7, 8, 11], common: 0 },
  { name: 'double harmonic', steps: [0, 1, 4, 5, 7, 8, 11], common: 0 },
  { name: 'whole tone', steps: [0, 2, 4, 6, 8, 10], common: 0 },
  { name: 'diminished (whole-half)', steps: [0, 2, 3, 5, 6, 8, 9, 11], common: 0 },
  { name: 'diminished (half-whole)', steps: [0, 1, 3, 4, 6, 7, 9, 10], common: 0 },
];

export interface HeardNote { pitch: number; ticks: number }
export interface ScaleMatch { root: number; name: string; steps: number[]; outside: number[]; percent: number; score: number }

export const scaleHas = (s: Pick<ScaleMatch, 'root' | 'steps'>, pitch: number) => s.steps.includes((pitch - s.root + 120) % 12);

/**
 * Ranks scales by the share of the music they hold: time spent on notes in the scale against time
 * spent outside. Equal shares are common (modes have the same notes), and there the root the music
 * leans on decides.
 */
export function matchScales(notes: HeardNote[], minPercent = 50): ScaleMatch[] {
  const total = notes.reduce((s, n) => s + n.ticks, 0);
  if (!total) return [];
  const weight = new Array<number>(12).fill(0);
  for (const n of notes) weight[n.pitch % 12] += n.ticks / total;
  const used = weight.flatMap((w, pc) => (w ? [pc] : []));
  const lean = weight.map(w => w);
  lean[notes[0].pitch % 12] += 0.15;
  lean[notes[notes.length - 1].pitch % 12] += 0.15;
  lean[notes.reduce((a, b) => (b.pitch < a.pitch ? b : a)).pitch % 12] += 0.2;

  return Array.from({ length: 12 }, (_, root) => SCALES.map(({ name, steps, common }) => {
    const outside = used.filter(pc => !steps.includes((pc - root + 12) % 12));
    const missed = outside.reduce((s, pc) => s + weight[pc], 0);
    const unused = steps.length - (used.length - outside.length);
    const fifth = steps.includes(7) ? weight[(root + 7) % 12] : 0;
    const score = lean[root] + fifth * 0.3 + common * 0.05 - missed * 4 - outside.length * 0.12 - unused * 0.05;
    return { root, name, steps, outside, percent: Math.round((1 - missed) * 100), score };
  })).flat().filter(m => m.percent >= minPercent).sort((a, b) => b.percent - a.percent || b.score - a.score);
}
