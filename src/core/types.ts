export const QUARTER = 960; // MIDI ticks per quarter, same resolution as alphaTab

/** Pitch deviation in semitones from the played note, `at` is 0..1 along the note. */
export interface CurvePoint { at: number; semitones: number }

/** What every input source produces. Times are performance.now() milliseconds. */
export interface NoteEvent {
  pitch: number;
  onMs: number;
  offMs: number;
  velocity: number; // 1..127
  legato?: boolean; // hammer-on / pull-off: pitch changed without a new attack
  curve?: CurvePoint[];
}

export interface TickNote extends Omit<NoteEvent, 'onMs' | 'offMs'> { start: number; end: number }

export interface QuantNote { pitch: number; velocity: number; tied: boolean; legato: boolean; curve?: CurvePoint[] }
/** One beat of the written bar; no notes means rest. */
export interface QuantBeat { start: number; ticks: number; notes: QuantNote[]; group: number }
export interface BarSpan { start: number; ticks: number; beatTicks: number }
