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
