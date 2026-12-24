import { QUARTER, type BarSpan, type QuantBeat, type QuantNote, type TickNote } from './types';

export interface WrittenValue { duration: number; dots: number; ticks: number }

/** Every writable value from whole to 1/64, plain and dotted, longest first. */
const VALUES: WrittenValue[] = [1, 2, 4, 8, 16, 32, 64]
  .flatMap(duration => {
    const ticks = (QUARTER * 4) / duration;
    return duration === 64 ? [{ duration, dots: 0, ticks }] : [{ duration, dots: 1, ticks: ticks * 1.5 }, { duration, dots: 0, ticks }];
  })
  .sort((a, b) => b.ticks - a.ticks);

export const gridTicks = (division: number) => (QUARTER * 4) / division;

/**
 * Splits a length into writable values. A value starting off the beat never hides the next beat,
 * so the rhythm stays readable. Returns null when the length cannot be written (tuplet leftovers).
 */
export function splitTicks(position: number, length: number, beatTicks = QUARTER): WrittenValue[] | null {
  const out: WrittenValue[] = [];
  while (length > 0) {
    const offBeat = position % beatTicks;
    const room = offBeat ? Math.min(length, beatTicks - offBeat) : length;
    const value = VALUES.find(v => v.ticks <= room);
    if (!value) return null;
    out.push(value);
    position += value.ticks;
    length -= value.ticks;
  }
  return out;
}

interface Group { start: number; end: number; notes: TickNote[] }

/** Notes struck together (a strum) become one chord. */
export function clusterChords(notes: TickNote[], windowTicks: number): Group[] {
  const groups: Group[] = [];
  for (const n of [...notes].sort((a, b) => a.start - b.start)) {
    const last = groups[groups.length - 1];
    if (last && !n.legato && n.start - last.start <= windowTicks && !last.notes.some(o => o.pitch === n.pitch)) {
      last.notes.push(n);
      last.end = Math.max(last.end, n.end);
    } else groups.push({ start: n.start, end: n.end, notes: [n] });
  }
  return groups;
}

/**
 * Turns free-timed notes into written bars. Every returned bar sums exactly to its length;
 * bars in which nothing sounds are null, so the caller can leave them untouched.
 */
export function quantize(notes: TickNote[], bars: BarSpan[], grid: number, chordWindow: number): (QuantBeat[] | null)[] {
  if (!bars.length) return [];
  const first = bars[0].start;
  const lastBar = bars[bars.length - 1];
  const end = lastBar.start + lastBar.ticks;
  const snap = (t: number) => first + Math.round((t - first) / grid) * grid;

  const groups: Group[] = [];
  for (const g of clusterChords(notes, chordWindow)) {
    // a slightly early first note belongs to the first beat; anything earlier is count-in noise
    if (g.start < first - QUARTER / 2) continue;
    const start = Math.max(first, snap(g.start));
    if (start >= end) continue;
    const prev = groups[groups.length - 1];
    if (prev && prev.start === start) {
      for (const n of g.notes) if (!prev.notes.some(o => o.pitch === n.pitch)) prev.notes.push(n);
      prev.end = Math.max(prev.end, g.end);
    } else groups.push({ start, end: g.end, notes: [...g.notes] });
  }
  groups.forEach((g, i) => {
    const limit = groups[i + 1]?.start ?? end;
    g.end = Math.min(limit, Math.max(g.start + grid, snap(g.end)));
    if (i + 1 < groups.length && limit - g.end <= grid) g.end = limit; // finger lift, not a rest
  });

  return bars.map(bar => {
    const barEnd = bar.start + bar.ticks;
    const beats: QuantBeat[] = [];
    let pos = bar.start;
    const write = (to: number, group: number) => {
      const src = group < 0 ? null : groups[group];
      for (const v of splitTicks(pos - bar.start, to - pos, bar.beatTicks) ?? []) {
        const tied = !!src && pos > src.start;
        const written: QuantNote[] = (src?.notes ?? []).map(n => ({
          pitch: n.pitch, velocity: n.velocity, tied, legato: !tied && !!n.legato, curve: tied ? undefined : n.curve,
        }));
        beats.push({ start: pos, ticks: v.ticks, notes: written, group });
        pos += v.ticks;
      }
    };
    groups.forEach((g, i) => {
      if (g.end <= bar.start || g.start >= barEnd) return;
      if (g.start > pos) write(g.start, -1);
      write(Math.min(g.end, barEnd), i);
    });
    if (!beats.length) return null;
    if (pos < barEnd) write(barEnd, -1);
    return beats;
  });
}
