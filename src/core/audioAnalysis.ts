import type { CurvePoint, NoteEvent } from './types';

/** Analysis runs at half the usual device rate: plenty for a guitar, four times cheaper. */
export const HOP = 256;
export type Polyphony = 'auto' | 'mono' | 'chords';
export interface AnalysisOptions { polyphony: Polyphony; gateDb: number; expression: boolean; lowestPitch: number; highestPitch: number; rolling?: boolean }
interface Frame { rms: number; attack: number; /** Pick noise: what a ringing string has lost by then. */ edge: number; pitch: number; clarity: number }

interface Heard { pitches: number[]; single: boolean; ringing: boolean }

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

const SIZE = 16384;
const OVERTONES = [12, 19, 24, 28, 31];
/** The strongest partial close to a frequency. */
function near(mag: Float32Array, bin: number, hz: number) {
  const reach = Math.max(1, Math.round((hz * 0.018) / bin)), mid = Math.round(hz / bin);
  let best = Math.min(mid, mag.length - 1);
  for (let i = Math.max(1, mid - reach); i <= Math.min(mag.length - 1, mid + reach); i++) if (mag[i] > mag[best]) best = i;
  return best;
}

/** Heights of the partials at these multiples of a pitch, against the highest of the first eight. */
function partials(mag: Float32Array, rate: number, pitch: number) {
  const bin = rate / SIZE, hz = toHz(pitch), at = (k: number) => (k * hz < rate / 2 ? mag[near(mag, bin, k * hz)] : 0);
  const top = Math.max(...[1, 2, 3, 4, 5, 6, 7, 8].map(at)) || 1;
  return (k: number) => at(k) / top;
}
const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
/** Something sounds between the harmonics: more than one string. */
const between = (part: (k: number) => number) => Math.max(...[1.5, 2.5, 3.5].map(part)) > 0.1;
/**
 * A fifth repeats an octave below its root, where harmonics 1, 5 and 7 belong to neither string.
 * An overdriven amp adds them back, but weaker than in a string really playing there.
 */
const hollow = (part: (k: number) => number) => mean([1, 5, 7].map(part)) < 0.25 * mean([2, 3, 4, 6].map(part));
/** Higher up, a single string with a weak first harmonic looks the same: there it counts as one. */
const HIGHEST_ROOT = 62;

/** Whether a sound is one string at this pitch. Low strings are often weak in the first harmonic. */
export function isSingleString(mag: Float32Array, rate: number, pitch: number): boolean {
  const part = partials(mag, rate, pitch);
  return part(1) > 0.008 && !between(part) && !(pitch + 12 <= HIGHEST_ROOT && hollow(part)) && [1, 2, 3, 4, 5, 6, 7, 8].filter(k => part(k) > 0.02).length >= 5;
}

/** The root of a power chord, or null. Its octave, when played, hides in the root. */
export function powerChordRoot(mag: Float32Array, rate: number, lowest: number, highest: number): number | null {
  const bin = rate / SIZE;
  let best: number | null = null, strongest = 0;
  for (let root = lowest; root + 7 <= highest && root <= HIGHEST_ROOT; root++) {
    const part = partials(mag, rate, root - 12), hz = toHz(root - 12);
    if (part(2) < 0.04 || part(3) < 0.04 || part(4) + part(6) < 0.3 || between(part) || !hollow(part)) continue;
    // a third or any other note would leave something outside the harmonics
    let all = 0, own = 0;
    for (let i = Math.round((hz * 1.5) / bin); i * bin < hz * 8.5; i++) {
      const energy = mag[i] ** 2, k = (i * bin) / hz;
      all += energy;
      if (Math.abs(k - Math.round(k)) < 0.17) own += energy;
    }
    // the neighbouring semitone passes too: the right one is centred on the peaks
    const centred = [2, 3, 4, 6].reduce((n, k) => n + mag[Math.round((k * hz) / bin)], 0);
    if (own > all * 0.93 && centred > strongest) { strongest = centred; best = root; }
  }
  return best;
}

/**
 * Experimental chord detector: repeatedly takes the pitch whose harmonics explain most of the
 * spectrum, then removes them. Octave doublings are partly hidden and may be missed.
 */
export function detectChord(pcm: Float32Array, rate: number, lowest: number, highest: number, maxNotes = 6): number[] {
  const size = SIZE;
  const mag = fftMagnitudes(pcm, size);
  const root = powerChordRoot(mag, rate, lowest, highest);
  if (root !== null) return [root, root + 7];
  const bin = rate / size;
  const peak = mag.reduce((m, v) => Math.max(m, v), 0);
  if (!peak) return [];
  const HARMONICS = 8;
  const at = (hz: number) => near(mag, bin, hz);
  const found: number[] = [];
  let strongest = 0;
  while (found.length < maxNotes) {
    let bestPitch = -1, bestScore = 0;
    for (let p = lowest; p <= highest; p++) {
      if (found.includes(p)) continue;
      const f = toHz(p);
      // no fundamental: a ghost sub-harmonic, unless the odd harmonics prove a low string
      if (mag[at(f)] < peak * 0.06 && !(f < 130 && mag[at(f)] > peak * 0.01 && [3, 5].every(h => mag[at(h * f)] > peak * 0.05))) continue;
      let score = 0;
      for (let h = 1; h <= HARMONICS && h * f < rate / 2; h++) score += Math.sqrt(mag[at(h * f)] / peak) / h ** 0.7;
      // what sits on a harmonic of a note already found is most likely that harmonic
      if (found.some(q => OVERTONES.includes(p - q)) && score < strongest * 0.75) continue;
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
  private lastStep = 0;
  private chordCache = new Map<string, Heard>();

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
    if (this.level < this.gate()) return [];
    const single = this.pitch;
    if (this.options.polyphony === 'mono') return single === null ? [] : [single];
    const block = this.frames.length >> 2; // a chord changes slower than the screen
    if (block !== this.heardAt) {
      this.heardAt = block;
      const last = this.pcm.subarray(Math.max(0, this.length - Math.round(this.rate * 0.25)), this.length);
      this.heard = single !== null && isSingleString(fftMagnitudes(last, SIZE), this.rate, single) ? [single] : detectChord(last, this.rate, this.options.lowestPitch, this.options.highestPitch);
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
      let energy = 0, high = 0, edge = 0;
      for (let i = from; i < to; i++) {
        const x = this.pcm[i], d = x - this.lastSample;
        this.lastSample = x;
        energy += x * x;
        high += d * d;
        edge += (d - this.lastStep) ** 2;
        this.lastStep = d;
      }
      const rms = Math.sqrt(energy / HOP);
      const p = rms > gate * 0.5
        ? detectPitch(this.pcm, to, this.rate, toHz(this.options.lowestPitch - 1), toHz(this.options.highestPitch + 1))
        : { pitch: NaN, clarity: 0 };
      this.frames.push({ rms, attack: Math.sqrt(high / HOP), edge: Math.sqrt(edge / HOP), ...p });
    }
  }

  /** The chosen gate, raised above a hum or hiss that never stops. */
  private gate(): number {
    const chosen = 10 ** (this.options.gateDb / 20), n = this.frames.length;
    if (n < 40) return chosen;
    if (Math.abs(n - this.floorAt) > 90) {
      this.floorAt = n;
      const levels = Float32Array.from(this.frames, f => f.rms).sort();
      this.floor = levels[Math.floor(n * 0.05)];
    }
    return Math.max(chosen, Math.min(this.floor * 1.8, chosen * 5)); // steady playing is no noise: never raised by more than 14 dB
  }
  private floor = 0;
  private floorAt = -1000;

  private onsets(gate: number): number[] {
    const out: number[] = [];
    const f = this.frames;
    const refractory = Math.ceil((0.055 * this.rate) / HOP);
    for (let i = 0; i < f.length; i++) {
      const next = f[Math.min(i + 1, f.length - 1)];
      if (Math.max(f[i].rms, next.rms) < gate) continue;
      let attack = 0, body = 0, edge = 0;
      for (let k = Math.max(0, i - 5); k < i; k++) { attack = Math.max(attack, f[k].attack); body = Math.max(body, f[k].rms); edge = Math.max(edge, f[k].edge); }
      const jump = f[i].attack > attack * 1.7 + gate * 0.05 || f[i].rms > body * 1.6 + gate * 0.2 || f[i].edge > edge * 2.2 + gate * 0.08;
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
    const gate = this.gate();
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

      const settle = Math.min(6, Math.floor((off - on) / 2));
      const clear = f.slice(on + settle, off).filter(x => x.clarity > 0.8);
      const steady = clear.length >= (off - on - settle) * 0.6, middle = median(clear.map(x => x.pitch));
      const cuts = [on, ...this.legatoSplits(on + settle, off), off];
      // one string and then another pitch is a melody, whatever the spectrum of the whole says
      const first = median(f.slice(on + settle, cuts[1]).filter(x => x.clarity > 0.8).map(x => x.pitch));
      const melody = this.options.polyphony === 'auto' && steady && cuts.length > 2 && !!this.chordAt(on, cuts[1], first)?.single;
      const heard = this.options.polyphony === 'mono' || melody ? null : this.chordAt(on, off, steady ? middle : NaN);
      const chord = heard?.pitches ?? [];
      // the common period of a chord always lies below its lowest note; a single string never does
      const below = this.options.lowestPitch, fifth = chord.length === 2 && chord[1] - chord[0] === 7 && (chord[0] - 12 < below || Math.abs(middle - chord[0] + 12) < 0.6);
      const several = chord.length > 1 && (this.options.polyphony === 'chords' || !steady || fifth);
      if (heard && !heard.single && chord.length && (heard.ringing || several || (steady && middle < chord[0] - 0.5))) {
        for (const pitch of chord) out.push({ pitch, onMs: ms(on), offMs: ms(off), velocity });
        return;
      }
      let previous: number | null = null; // a leap over a fifth is a new string, not a hammer-on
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

  /** What was picked at `on`: strings still ringing from before are left out. */
  private chordAt(on: number, off: number, pitch: number): Heard | null {
    const { rate, pcm, options } = this;
    const from = on * HOP + Math.round(rate * 0.012), to = Math.min(off * HOP, from + Math.round(rate * 0.4));
    if (to - from < rate * 0.05) return null;
    const key = `${from}:${to}:${Math.round(pitch)}`;
    let heard = this.chordCache.get(key);
    if (heard) return heard;
    const now = pcm.subarray(from, to);
    heard = { pitches: [], single: Number.isFinite(pitch) && isSingleString(fftMagnitudes(now, SIZE), rate, pitch), ringing: false };
    if (!heard.single && to - from >= rate * 0.09) {
      const all = detectChord(now, rate, options.lowestPitch, options.highestPitch), length = Math.round(rate * 0.09), end = on * HOP - Math.round(rate * 0.006);
      const old = end - length >= 0 ? fftMagnitudes(pcm.subarray(end - length, end), SIZE) : null, fresh = fftMagnitudes(pcm.subarray(from, from + length), SIZE), bin = rate / SIZE;
      const strength = (mag: Float32Array, p: number) => [1, 2, 3].reduce((n, h) => n + mag[near(mag, bin, toHz(p) * h)], 0);
      const isNew = (p: number) => !old || strength(fresh, p) > strength(old, p) * 1.25;
      // a new power chord often shares notes with the one before: a new root brings its fifth
      const picked = all.length === 2 && all[1] - all[0] === 7 && isNew(all[0]) ? all : all.filter(isNew);
      heard.ringing = picked.length > 0 && picked.length < all.length;
      heard.pitches = picked.length ? picked : all;
    }
    this.chordCache.set(key, heard);
    return heard;
  }
}
