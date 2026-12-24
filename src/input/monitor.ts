import { readPreset, type Region } from './soundfont';

export interface MonitorOptions { program: number; output: string; volume: number }
interface Voice { sources: AudioBufferSourceNode[]; envelope: GainNode[]; release: number }

let soundFont: Promise<ArrayBuffer> | null = null;
const presets = new Map<number, Region[]>();
const loadPreset = async (program: number) => {
  soundFont ??= fetch('./soundfont/sonivox.sf2').then(r => { if (!r.ok) throw new Error('Sounds could not be loaded.'); return r.arrayBuffer(); });
  const file = await soundFont.catch(e => { soundFont = null; throw e; });
  if (!presets.has(program)) presets.set(program, readPreset(file, program));
  return presets.get(program)!;
};

/** Sends an audio context to the chosen output; falls back to the system default. */
export async function routeTo(context: AudioContext, output: string) {
  const target = context as AudioContext & { sinkId?: string; setSinkId?(id: string): Promise<void> };
  if (target.setSinkId && (target.sinkId ?? '') !== output) await target.setSinkId(output).catch(() => {});
}

/** Plays incoming MIDI notes at once with the sound of the track, beside the player. */
export class Monitor {
  private readonly context = new AudioContext({ latencyHint: 'interactive' });
  private readonly master = this.context.createGain();
  private readonly buffers = new Map<Region, AudioBuffer>();
  private readonly voices = new Map<number, Voice>();
  private regions: Region[] = [];
  private bendCents = 0;

  static async open(options: MonitorOptions) {
    const m = new Monitor();
    try {
      m.regions = await loadPreset(options.program);
      await routeTo(m.context, options.output);
      // chords must not clip
      m.master.connect(new DynamicsCompressorNode(m.context, { threshold: -10, ratio: 8, attack: 0.002 })).connect(m.context.destination);
      m.volume = options.volume;
      void m.context.resume();
      return m;
    } catch (e) { m.close(); throw e; }
  }

  set volume(v: number) { this.master.gain.value = v; }
  /** Sounding voices, for tests. */
  get active() { return this.voices.size; }

  noteOn(pitch: number, velocity: number) {
    this.noteOff(pitch);
    const { context: ctx } = this, now = ctx.currentTime;
    const voice: Voice = { sources: [], envelope: [], release: 0.08 };
    for (const r of this.regions) {
      if (pitch < r.keys[0] || pitch > r.keys[1] || velocity < r.velocities[0] || velocity > r.velocities[1]) continue;
      let buffer = this.buffers.get(r);
      if (!buffer) {
        buffer = ctx.createBuffer(1, r.samples.length, r.rate);
        buffer.copyToChannel(r.samples, 0);
        this.buffers.set(r, buffer);
      }
      const source = new AudioBufferSourceNode(ctx, { buffer, loop: !!r.loop, loopStart: r.loop?.[0] ?? 0, loopEnd: r.loop?.[1] ?? 0, detune: this.bendCents });
      source.playbackRate.value = 2 ** (((pitch - r.rootKey) * 100 + r.tuneCents) / 1200);
      const envelope = ctx.createGain(), peak = r.gain * (velocity / 127) ** 2;
      const top = now + Math.max(0.002, r.attack);
      envelope.gain.setValueAtTime(0, now);
      envelope.gain.linearRampToValueAtTime(peak, top);
      envelope.gain.setValueAtTime(peak, top + r.hold);
      envelope.gain.exponentialRampToValueAtTime(Math.max(1e-5, peak * r.sustain), top + r.hold + Math.max(0.01, r.decay));
      source.connect(new BiquadFilterNode(ctx, { type: 'lowpass', frequency: Math.min(r.cutoffHz, ctx.sampleRate / 2) })).connect(envelope).connect(this.master);
      source.start(now);
      voice.sources.push(source);
      voice.envelope.push(envelope);
      voice.release = Math.min(0.6, Math.max(0.04, r.release));
    }
    if (voice.sources.length) this.voices.set(pitch, voice);
  }

  noteOff(pitch: number) {
    const voice = this.voices.get(pitch);
    if (!voice) return;
    this.voices.delete(pitch);
    const now = this.context.currentTime;
    for (const e of voice.envelope) { e.gain.cancelAndHoldAtTime(now); e.gain.setTargetAtTime(0, now, voice.release / 5); }
    for (const s of voice.sources) s.stop(now + voice.release * 1.6);
  }

  bend(semitones: number) {
    this.bendCents = semitones * 100;
    for (const v of this.voices.values()) for (const s of v.sources) s.detune.value = this.bendCents;
  }

  close() { this.voices.clear(); if (this.context.state !== 'closed') void this.context.close(); }
}
