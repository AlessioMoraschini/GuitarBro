import { NOTE_NAMES } from '../core/scales';

export interface NewScore { title: string; tempo: number; numerator: number; denominator: number; bars: number; instrument: string }

/** Tunings are written highest string first, as alphaTex wants them. */
export const INSTRUMENTS: Record<string, { label: string; tuning: string; program: number }> = {
  guitar: { label: 'Guitar, standard', tuning: 'E4 B3 G3 D3 A2 E2', program: 29 },
  dropD: { label: 'Guitar, drop D', tuning: 'E4 B3 G3 D3 A2 D2', program: 30 },
  dropC: { label: 'Guitar, drop C', tuning: 'D4 A3 F3 C3 G2 C2', program: 30 },
  seven: { label: '7-string guitar', tuning: 'E4 B3 G3 D3 A2 E2 B1', program: 30 },
  acoustic: { label: 'Acoustic guitar', tuning: 'E4 B3 G3 D3 A2 E2', program: 25 },
  bass: { label: 'Bass, 4 strings', tuning: 'G2 D2 A1 E1', program: 33 },
};

/** Open strings of a listed instrument, lowest first. */
export const instrumentStrings = (key: string) => INSTRUMENTS[key].tuning.split(' ')
  .map(n => NOTE_NAMES.indexOf(n.slice(0, -1)) + (Number(n.slice(-1)) + 1) * 12).reverse();

export function newScoreTex(o: NewScore): string {
  const i = INSTRUMENTS[o.instrument];
  const bars = Array.from({ length: o.bars }, (_, k) => `${k ? '' : `\\ts ${o.numerator} ${o.denominator} `}r.1`).join(' | ');
  return `\\title "${o.title.replace(/["\\]/g, '')}"\n\\tempo ${o.tempo}\n.\n\\track "${i.label}"\n\\staff {tabs score}\n\\tuning ${i.tuning}\n\\instrument ${i.program}\n${bars}`;
}

/** Original demo: a backing to play over, with an empty lead track to record into. */
export const DEMO_TEX = `\\title "Bro, Press Record"
\\subtitle "GuitarBro demo"
\\tempo 96
.
\\track "Lead (record here)"
\\staff {tabs score}
\\tuning E4 B3 G3 D3 A2 E2
\\instrument 29
12.2{b (0 4)}.4 10.2.8 12.2.8 10.1{v}.4 12.2.4 | 10.2.8 9.3.8 7.3{h}.8 9.3.8 7.4{v}.2 | r.1 | r.1 | r.1 | r.1 | r.1 | r.1
\\track "Rhythm"
\\staff {tabs score}
\\tuning E4 B3 G3 D3 A2 E2
\\instrument 30
0.6{pm}.8 0.6{pm}.8 (2.5 2.4 0.6).4 0.6{pm}.8 0.6{pm}.8 (3.5 3.4).4 | 0.6{pm}.8 0.6{pm}.8 (5.5 5.4).4 (3.5 3.4).4 (2.5 2.4 0.6).4 | (3.6 5.5 5.4).2 (5.6 7.5 7.4).2 | (0.6 2.5 2.4).1 |
0.6{pm}.8 0.6{pm}.8 (2.5 2.4 0.6).4 0.6{pm}.8 0.6{pm}.8 (3.5 3.4).4 | 0.6{pm}.8 0.6{pm}.8 (5.5 5.4).4 (3.5 3.4).4 (2.5 2.4 0.6).4 | (3.6 5.5 5.4).2 (2.6 4.5 4.4).2 | (0.6 2.5 2.4).1
\\track "Bass"
\\staff {tabs score}
\\tuning G2 D2 A1 E1
\\instrument 33
0.4.8 0.4.8 0.4.4 0.4.8 0.4.8 3.3.4 | 0.4.8 0.4.8 5.3.4 3.3.4 2.3.4 | 3.4.2 5.4.2 | 0.4.1 | 0.4.8 0.4.8 0.4.4 0.4.8 0.4.8 3.3.4 | 0.4.8 0.4.8 5.3.4 3.3.4 2.3.4 | 3.4.2 2.4.2 | 0.4.1`;
