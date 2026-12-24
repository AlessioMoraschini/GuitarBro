import type { CurvePoint, NoteEvent } from './types';

/** Analysis runs at half the usual device rate: plenty for a guitar, four times cheaper. */
export const HOP = 256;
export type Polyphony = 'auto' | 'mono' | 'chords';
export interface AnalysisOptions { polyphony: Polyphony; gateDb: number; expression: boolean; lowestPitch: number; highestPitch: number; rolling?: boolean }
interface Frame { rms: number; attack: number; pitch: number; clarity: number }

const toMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440);
const toHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const median = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[v.length >> 1] : NaN);

/** YIN pitch detector on the samples ending at `end`. */
export function detectPitch(pcm: Float32Array, end: number, rate: number, minHz: number, maxHz: number) {
  const maxLag = Math.ceil(rate / minHz);
  const minLag = Math.max(2, Math.floor(rate / maxHz));
  const window = Math.max(512, Math.ceil(maxLag * 1.3));
  const begin = end - window - maxLag;
  if (begin < 0) return { pitch: NaN, clarity: 0 };
  const diff = new Float32Array(maxLag + 1);
  let sum = 0;
  const norm = new Float32Array(maxLag + 1).fill(1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let d = 0;
    // anchored at the newest samples, so a fresh note takes over quickly
    for (let i = end - window; i < end; i++) { const x = pcm[i] - pcm[i - lag]; d += x * x; }
    diff[lag] = d;
    sum += d;
    norm[lag] = sum ? (d * lag) / sum : 1;
  }
  let best = -1;
  for (let lag = minLag; lag < maxLag; lag++) {
    if (norm[lag] < 0.12) {
      while (lag + 1 < maxLag && norm[lag + 1] < norm[lag]) lag++;
      best = lag;
      break;
    }
  }
  if (best < 0) {
    best = minLag;
    for (let lag = minLag; lag < maxLag; lag++) if (norm[lag] < norm[best]) best = lag;
  }
  const a = norm[best - 1], b = norm[best], c = norm[best + 1] ?? b;
  const curve = a - 2 * b + c;
  const lag = best + (curve > 0 ? (a - c) / (2 * curve) : 0);
  return { pitch: toMidi(rate / lag), clarity: 1 - b };
}

function fftMagnitudes(input: Float32Array, size: number): Float32Array {
  const re = new Float32Array(size), im = new Float32Array(size);
  const n = Math.min(size, input.length);
  for (let i = 0; i < n; i++) re[i] = input[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; }
  }
  for (let len = 2; len <= size; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let k = 0; k < len / 2; k++) {
      const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
      for (let i = k; i < size; i += len) {
        const j = i + len / 2;
        const xr = re[j] * wr - im[j] * wi, xi = re[j] * wi + im[j] * wr;
        re[j] = re[i] - xr; im[j] = im[i] - xi;
        re[i] += xr; im[i] += xi;
      }
    }
  }
  const mag = new Float32Array(size / 2);
  for (let i = 0; i < mag.length; i++) mag[i] = Math.hypot(re[i], im[i]) / n;
  return mag;
}

/**
 * Experimental chord detector: repeatedly takes the pitch whose harmonics explain most of the
 * spectrum, then removes them. Octave doublings are partly hidden and may be missed.
 */
export function detectChord(pcm: Float32Array, rate: number, lowest: number, highest: number, maxNotes = 6): number[] {
  const size = 16384;
  const mag = fftMagnitudes(pcm, size);
  const bin = rate / size;
  const peak = mag.reduce((m, v) => Math.max(m, v), 0);
  if (!peak) return [];
  const HARMONICS = 8;
  const at = (hz: number) => {
    const reach = Math.max(1, Math.round((hz * 0.018) / bin));
    const mid = Math.round(hz / bin);
    let best = mid;
    for (let i = Math.max(1, mid - reach); i <= Math.min(mag.length - 1, mid + reach); i++) if (mag[i] > mag[best]) best = i;
    return best;
  };
  const found: number[] = [];
  let strongest = 0;
  while (found.length < maxNotes) {
    let bestPitch = -1, bestScore = 0;
    for (let p = lowest; p <= highest; p++) {
      if (found.includes(p)) continue;
      const f = toHz(p);
      if (mag[at(f)] < peak * 0.06) continue; // no fundamental: a ghost sub-harmonic
      let score = 0;
      for (let h = 1; h <= HARMONICS && h * f < rate / 2; h++) score += Math.sqrt(mag[at(h * f)] / peak) / h ** 0.7;
      if (score > bestScore) { bestScore = score; bestPitch = p; }
    }
    if (bestPitch < 0 || bestScore < strongest * 0.42) break;
    strongest = Math.max(strongest, bestScore);
    found.push(bestPitch);
    const f = toHz(bestPitch);
    let envelope = mag[at(f)];
    for (let h = 1; h * f < rate / 2 && h <= 24; h++) {
      const c = at(h * f);
      const height = mag[c];
      // a harmonic louder than the decaying envelope also belongs to another note: keep the excess
      const keep = h > 1 && height > envelope * 1.25 ? (height - envelope) / height : 0;
      const spread = Math.max(3, Math.round((rate / Math.min(pcm.length, size)) * 2.2 / bin));
      for (let i = Math.max(0, c - spread); i <= Math.min(mag.length - 1, c + spread); i++) mag[i] *= keep;
      envelope = Math.min(envelope, height) * 0.95;
    }
  }
  return found.sort((a, b) => a - b);
}

/** Keeps a bend or a vibrato, drops the tiny drift every string has. */
export function describeCurve(pitches: number[], base: number): CurvePoint[] | undefined {
  if (pitches.length < 8) return undefined;
  const dev = pitches.map((_, i) => median(pitches.slice(Math.max(0, i - 1), i + 2)) - base);
  if (Math.max(...dev.map(Math.abs)) < 0.18) return undefined;
  const count = Math.min(48, dev.length);
  return Array.from({ length: count }, (_, i) => {
    const at = i / (count - 1);
    return { at, semitones: dev[Math.round(at * (dev.length - 1))] };
  });
}

/** Collects a take and turns it into notes. The same code serves the live preview and the final result. */
export class TakeAnalyzer {
  private pcm = new Float32Array(1 << 18);
  private length = 0;
  private frames: Frame[] = [];
  private lastSample = 0;
  private chordCache = new Map<string, number[]>();

  constructor(readonly rate: number, private readonly options: AnalysisOptions) {}

  get level() { return this.frames[this.frames.length - 1]?.rms ?? 0; }
  /** Pitch heard in the last moments, or null when nothing clear sounds. */
  get pitch() {
    const clear = this.frames.slice(-12).filter(f => f.clarity > 0.85);
    return clear.length > 6 ? Math.round(median(clear.map(f => f.pitch))) : null;
  }
  get durationMs() { return (this.length / this.rate) * 1000; }

  /** Pitches sounding right now. */
  sounding(): number[] {
    if (this.level < 10 ** (this.options.gateDb / 20)) return [];
    const single = this.pitch;
    if (this.options.polyphony === 'mono') return single === null ? [] : [single];
    const block = this.frames.length >> 2; // a chord changes slower than the screen
    if (block !== this.heardAt) {
      this.heardAt = block;
      this.heard = detectChord(this.pcm.subarray(Math.max(0, this.length - Math.round(this.rate * 0.25)), this.length), this.rate, this.options.lowestPitch, this.options.highestPitch);
    }
    const chord = this.heard;
    return single !== null && (chord.length < 2 || single >= chord[0]) ? [single] : chord;
  }
  private heard: number[] = [];
  private heardAt = -1;

  /** `rolling` keeps only the last seconds, for listening without recording. */
  private forget() {
    const drop = Math.floor((this.length - this.rate * 2) / HOP) * HOP;
    this.pcm.copyWithin(0, drop, this.length);
    this.length -= drop;
    this.frames.splice(0, drop / HOP);
  }

  push(chunk: Float32Array) {
    if (this.options.rolling && this.length > this.rate * 10) this.forget();
    if (this.length + chunk.length > this.pcm.length) {
      const grown = new Float32Array(this.pcm.length * 2);
      grown.set(this.pcm);
      this.pcm = grown;
    }
    this.pcm.set(chunk, this.length);
    this.length += chunk.length;
    const gate = 10 ** (this.options.gateDb / 20);
    while ((this.frames.length + 1) * HOP <= this.length) {
      const from = this.frames.length * HOP, to = from + HOP;
      let energy = 0, high = 0;
      for (let i = from; i < to; i++) {
        const x = this.pcm[i], d = x - this.lastSample;
        this.lastSample = x;
        energy += x * x;
        high += d * d;
      }
      const rms = Math.sqrt(energy / HOP);
      const p = rms > gate * 0.5
        ? detectPitch(this.pcm, to, this.rate, toHz(this.options.lowestPitch - 1), toHz(this.options.highestPitch + 1))
        : { pitch: NaN, clarity: 0 };
      this.frames.push({ rms, attack: Math.sqrt(high / HOP), ...p });
    }
  }

  private onsets(gate: number): number[] {
    const out: number[] = [];
    const f = this.frames;
    const refractory = Math.ceil((0.055 * this.rate) / HOP);
    for (let i = 0; i < f.length; i++) {
      const next = f[Math.min(i + 1, f.length - 1)];
      if (Math.max(f[i].rms, next.rms) < gate) continue;
      let attack = 0, body = 0;
      for (let k = Math.max(0, i - 5); k < i; k++) { attack = Math.max(attack, f[k].attack); body = Math.max(body, f[k].rms); }
      const jump = f[i].attack > attack * 1.7 + gate * 0.05 || f[i].rms > body * 1.6 + gate * 0.2;
      if (jump && (!out.length || i - out[out.length - 1] >= refractory)) out.push(i);
    }
    return out;
  }

  /** Points where the pitch jumps from one steady value to another without a pick attack. */
  private legatoSplits(a: number, b: number): number[] {
    const p = (i: number) => this.frames[i].pitch;
    const steady = (i: number) => {
      const v = [p(i), p(i + 1), p(i + 2), p(i + 3)];
      return v.every(Number.isFinite) && Math.max(...v) - Math.min(...v) < 0.15;
    };
    const out: number[] = [];
    for (let i = a + 3; i + 10 < b; i++) {
      const step = Math.abs(p(i + 9) - p(i));
      if (step > 0.75 && steady(i - 3 < a ? a : i - 3) && steady(i + 7)
        && this.frames[i].clarity > 0.85 && this.frames[i + 9].clarity > 0.85) {
        out.push(i + 4);
        i += 9;
      }
    }
    return out;
  }

  /** @param startMs wall clock of the first sample  @param fromMs skip notes older than this (live preview) */
  notes(startMs: number, fromMs = -Infinity): NoteEvent[] {
    const gate = 10 ** (this.options.gateDb / 20);
    const f = this.frames;
    const ms = (frame: number) => startMs + ((frame * HOP) / this.rate) * 1000;
    const onsets = this.onsets(gate);
    const out: NoteEvent[] = [];
    onsets.forEach((on, k) => {
      const limit = onsets[k + 1] ?? f.length;
      if (ms(limit) < fromMs) return;
      let peak = 0;
      for (let i = on; i < Math.min(limit, on + 8); i++) peak = Math.max(peak, f[i].rms);
      let off = on + 1;
      while (off < limit && f[off].rms > Math.max(gate * 0.6, peak * 0.06)) off++;
      if (off - on < 3) return; // click, not a note
      const velocity = Math.max(1, Math.min(127, Math.round(127 + 20 * Math.log10(peak) * 2.2)));

      const chord = this.options.polyphony === 'mono' ? [] : this.chordAt(on, off);
      const settle = Math.min(6, Math.floor((off - on) / 2));
      const clear = f.slice(on + settle, off).filter(x => x.clarity > 0.8);
      const steady = clear.length >= (off - on - settle) * 0.6;
      // the common period of a chord always lies below its lowest note; a single string never does
      const isChord = chord.length > 1 && (this.options.polyphony === 'chords' || !steady || median(clear.map(x => x.pitch)) < chord[0] - 0.5);
      if (isChord) {
        for (const pitch of chord) out.push({ pitch, onMs: ms(on), offMs: ms(off), velocity });
        return;
      }
      let previous: number | null = null; // a leap over a fifth is a new string, not a hammer-on
      const cuts = [on, ...this.legatoSplits(on + settle, off), off];
      for (let c = 0; c + 1 < cuts.length; c++) {
        const from = cuts[c] + (c ? 5 : settle), to = cuts[c + 1];
        let track = f.slice(from, to).filter(x => x.clarity > 0.8).map(x => x.pitch).filter(Number.isFinite);
        if (!track.length) track = f.slice(cuts[c], to).filter(x => x.clarity > 0.5).map(x => x.pitch).filter(Number.isFinite);
        if (!track.length) continue;
        // the picked fret is where the note starts; a bend then moves away from it
        const pitch = Math.round(median(track.slice(0, Math.max(3, Math.min(8, track.length)))));
        out.push({
          pitch, onMs: ms(cuts[c]), offMs: ms(to), velocity,
          ...(c && Math.abs(pitch - (previous ?? pitch)) <= 7 ? { legato: true } : {}),
          ...(this.options.expression ? { curve: describeCurve(track, pitch) } : {}),
        });
        previous = pitch;
      }
    });
    return out;
  }

  private chordAt(on: number, off: number): number[] {
    const from = on * HOP + Math.round(this.rate * 0.012);
    const to = Math.min(off * HOP, from + Math.round(this.rate * 0.4));
    if (to - from < this.rate * 0.09) return [];
    const key = `${from}:${to}`;
    let chord = this.chordCache.get(key);
    if (!chord) {
      chord = detectChord(this.pcm.subarray(from, to), this.rate, this.options.lowestPitch, this.options.highestPitch);
      this.chordCache.set(key, chord);
    }
    return chord;
  }
}
