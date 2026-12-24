export const RATE = 24000;
export interface Pluck { at: number; length: number; pitches: number[]; gain?: number; bend?: (t: number) => number }

/** Decaying, slightly inharmonic string tones with a noisy pick attack. */
export function pluck(notes: Pluck[], rate = RATE): Float32Array {
  const total = Math.max(...notes.map(n => n.at + n.length)) + 0.3;
  const out = new Float32Array(Math.ceil(total * rate));
  let seed = 11;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const n of notes) {
    n.pitches.forEach((pitch, s) => {
      const from = Math.round((n.at + s * 0.004) * rate), count = Math.round((n.length + 0.05) * rate);
      const phase = new Float64Array(13);
      const gain = ((n.gain ?? 0.5) / Math.sqrt(n.pitches.length)) * 0.4;
      for (let i = 0; i < count && from + i < out.length; i++) {
        const t = i / rate;
        const hz = 440 * 2 ** ((pitch + (n.bend?.(t) ?? 0) - 69) / 12);
        let v = 0;
        for (let h = 1; h <= 12; h++) {
          const f = hz * h * Math.sqrt(1 + 0.00008 * h * h);
          if (f > rate * 0.45) break;
          phase[h] += (2 * Math.PI * f) / rate;
          v += (Math.sin(phase[h]) * Math.abs(Math.sin(Math.PI * h * 0.17))) / h * 1.8 * Math.exp(-t * (0.8 + h * 0.5));
        }
        if (t < 0.006) v += noise() * 0.7;
        const release = t > n.length ? Math.exp(-(t - n.length) * 120) : 1;
        out[from + i] += v * gain * release * Math.min(1, t * 2000);
      }
    });
  }
  return out;
}
