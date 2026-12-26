import type { NoteEvent } from '../src/core/types';
import { RATE } from './synth';

/** Harder than a clean synth: plucked-string model, overlapping strings, palm mutes, mains hum, hiss and an overdriven amp. */
export interface Pick { at: number; length: number; pitch: number; gain?: number; mute?: boolean }
export interface Room { hum?: number; hiss?: number; drive?: number; ring?: boolean }

function random(seed: number) { return () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1; }

export function perform(picks: Pick[], { hum = 0, hiss = 0, drive = 0, ring = false }: Room = {}): Float32Array {
  const noise = random(7), total = Math.max(...picks.map(p => p.at + p.length)) + 0.4, out = new Float32Array(Math.ceil(total * RATE));
  for (const p of picks) {
    const hz = 440 * 2 ** ((p.pitch - 69) / 12), period = RATE / hz, size = Math.floor(period - 0.5), frac = period - 0.5 - size;
    const line = new Float32Array(size + 2), gain = p.gain ?? 0.5;
    // the pick: noise, softened, taken near the bridge
    let soft = 0;
    for (let i = 0; i < line.length; i++) { soft += 0.55 * (noise() - soft); line[i] = soft; }
    const at = Math.round(line.length * 0.13), combed = line.map((v, i) => v - 0.8 * line[(i + at) % line.length]);
    line.set(combed);
    const mean = line.reduce((a, b) => a + b, 0) / line.length; for (let i = 0; i < line.length; i++) line[i] -= mean;
    const loss = p.mute ? 0.955 : 0.9965 ** Math.min(1, period / 200), count = Math.round((ring && !p.mute ? p.length + 0.35 : p.length) * RATE), from = Math.round(p.at * RATE);
    let head = 0, before = 0;
    for (let i = 0; i < count + 480 && from + i < out.length; i++) {
      const a = line[head], b = line[(head + 1) % line.length], v = b + (a - b) * frac;
      out[from + i] += v * gain * (i > count ? 1 - (i - count) / 480 : 1);
      line[head] = loss * 0.5 * (v + before); before = v;
      head = (head + 1) % (size + 1);
    }
  }
  for (let i = 0; i < out.length; i++) {
    let v = out[i];
    if (drive) v = Math.tanh(v * drive) * 0.5;
    out[i] = v + hum * (Math.sin((2 * Math.PI * 50 * i) / RATE) + 0.5 * Math.sin((2 * Math.PI * 150 * i) / RATE)) + hiss * noise();
  }
  return out;
}

const run = (pitches: number[], step: number, length = step * 0.96, extra: Partial<Pick> = {}): Pick[] => pitches.map((pitch, i) => ({ at: 0.3 + i * step, length, pitch, ...extra }));
const LOW = [33, 33, 36, 38, 33, 40, 38, 36, 35, 33, 41, 40], LEAD = [57, 60, 62, 64, 67, 69, 72, 69, 67, 64, 62, 60, 64, 69, 74, 76], RIFF = [40, 40, 43, 40, 45, 40, 46, 45, 40, 40, 43, 40];
const strum = (chords: number[][], step: number): Pick[] => chords.flatMap((c, i) => c.map((pitch, s) => ({ at: 0.3 + i * step + s * 0.004, length: step * 0.92, pitch, gain: 0.4 })));
const FIFTHS = [40, 45, 50, 52, 57, 43].map(root => [root, root + 7]), TRIADS = [[52, 56, 59], [57, 60, 64], [55, 59, 62], [50, 54, 57]];
export const HARD: Record<string, { picks: Pick[]; room?: Room }> = {
  'clean lead, 1/8 at 120': { picks: run(LEAD, 0.25) },
  'fast lead, 1/16 at 150': { picks: run([...LEAD, ...LEAD], 0.1) },
  'low riff, tuned to A': { picks: run(LOW, 0.2) },
  'repeated low notes, 1/16 at 140': { picks: run([40, 40, 40, 40, 43, 43, 43, 43, 38, 38, 38, 38], 0.107) },
  'palm mutes': { picks: run(RIFF, 0.18, 0.12, { mute: true }) },
  'fast palm mutes, overdriven': { picks: run([...RIFF, ...RIFF], 0.12, 0.1, { mute: true }), room: { drive: 12, hiss: 0.0015 } },
  'overdriven lead': { picks: run(LEAD, 0.2), room: { drive: 14, hiss: 0.003 } },
  'overdriven, strings left ringing': { picks: run(LEAD, 0.25), room: { drive: 6, ring: true } },
  'clean, strings left ringing': { picks: run(LEAD, 0.25), room: { ring: true } },
  'hum and hiss': { picks: run(LEAD, 0.25, 0.2), room: { hum: 0.008, hiss: 0.004 } },
  'soft after loud': { picks: run(LEAD, 0.3).map((p, i) => ({ ...p, gain: i % 2 ? 0.08 : 0.7 })) },
  'silence after the music, with hum': { picks: [...run(LEAD.slice(0, 6), 0.25, 0.2), { at: 5, length: 0.2, pitch: 64 }], room: { hum: 0.008, hiss: 0.004 } },
  'power chords': { picks: strum(FIFTHS, 0.4) },
  'fast power chords': { picks: strum([...FIFTHS, ...FIFTHS], 0.2), room: { drive: 6 } },
  'power chords, overdriven': { picks: strum(FIFTHS, 0.4), room: { drive: 12 } },
  'triads, overdriven': { picks: strum(TRIADS, 0.6), room: { drive: 12 } },
  'loud and soft without a pause': { picks: Array.from({ length: 48 }, (_, i) => ({ at: 0.3 + i * 0.2, length: 0.195, pitch: LEAD[i % 5], gain: [0.7, 0.12, 0.3, 0.06][i % 4] })) },
  'uneven dynamics, 1/8 triplets': { picks: run(LEAD, 0.167).map((p, i) => ({ ...p, gain: [0.6, 0.2, 0.35][i % 3] })) },
};

/** Share of notes right (within 50 ms, same pitch), counting both the missed and the invented ones. */
export function score(heard: NoteEvent[], picks: Pick[]) {
  const left = [...heard];
  let right = 0, late = 0;
  for (const p of picks) {
    const i = left.findIndex(n => Math.abs(n.onMs - p.at * 1000) < 50 && n.pitch === p.pitch);
    if (i >= 0) { right++; late += Math.abs(left[i].onMs - p.at * 1000); left.splice(i, 1); }
  }
  return { f1: heard.length ? (2 * right) / (heard.length + picks.length) : 0, missed: picks.length - right, invented: left.length, offMs: right ? late / right : 0 };
}
