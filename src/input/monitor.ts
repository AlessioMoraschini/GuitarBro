import { readPreset, type Region } from './soundfont';

export interface MonitorOptions { program: number; output: string; volume: number; response: Response }

/** Size of the audio buffer: smaller answers sooner, larger survives a busy computer. */
export type Response = 'fastest' | 'fast' | 'safe' | 'safest';
export const LATENCY_HINT: Record<Response, AudioContextLatencyCategory | number> = { fastest: 0, fast: 'interactive', safe: 0.04, safest: 0.1 };

/** Milliseconds between a sound being made and leaving the device, as far as the browser knows. Chrome counts its own buffer in it. */
export const outputDelay = (c: AudioContext) => Math.round((c.outputLatency || c.baseLatency) * 1000);

/** Bends only what would clip. Unlike a compressor it adds no delay (Chrome's looks 6 ms ahead). */
function softClip(context: AudioContext) {
  const curve = Float32Array.from({ length: 2049 }, (_, i) => {
    const x = (i / 1024 - 1) * 4, a = Math.abs(x);
    return a < 0.7 ? x : Math.sign(x) * (0.7 + 0.29 * Math.tanh((a - 0.7) / 0.29));
  });
  return [new GainNode(context, { gain: 0.25 }), new WaveShaperNode(context, { curve })] as const;
}
interface Voice { sources: AudioBufferSourceNode[]; envelope: GainNode[]; release: number }

let soundFont: Promise<ArrayBuffer> | null = null;
/** One audio engine for all sessions: opening one takes time, and the first notes would pay for it. */
let shared: { context: AudioContext; response: Response } | null = null;
let users = 0;
let rest = 0;
const buffers = new Map<Region, AudioBuffer>();
function borrow(response: Response) {
  if (shared && shared.response !== response && !users) { void shared.context.close(); shared = null; }
  shared ??= { context: new AudioContext({ latencyHint: LATENCY_HINT[response] }), response };
  clearTimeout(rest);
  users++;
  return shared.context;
}
function giveBack() {
  if (--users) return;
  rest = window.setTimeout(() => { if (!users) void shared?.context.suspend(); }, 5000);
}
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

/** Plays two clicks the way your notes are played and reports the delay of that route. */
export async function measureDelay(output: string, response: Response, volume: number) {
  const context = new AudioContext({ latencyHint: LATENCY_HINT[response] });
  try {
    await routeTo(context, output);
    await context.resume();
    for (const at of [0.1, 0.4]) {
      const tone = new OscillatorNode(context, { frequency: 880 }), gain = new GainNode(context, { gain: 0 });
      gain.gain.setValueAtTime(volume * 0.4, context.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.0005, context.currentTime + at + 0.08);
      tone.connect(gain).connect(context.destination);
      tone.start(context.currentTime + at);
      tone.stop(context.currentTime + at + 0.09);
    }
    await new Promise(r => setTimeout(r, 900)); // the device needs a moment to report
    return outputDelay(context);
  } finally { void context.close(); }
}

/** Plays incoming MIDI notes at once with the sound of the track, beside the player. */
export class Monitor {
  private readonly context: AudioContext;
  private readonly master: GainNode;
  private readonly voices = new Map<number, Voice>();
  private regions: Region[] = [];
  private bendCents = 0;
  private closed = false;

  private constructor(response: Response) {
    this.context = borrow(response);
    this.master = this.context.createGain();
  }

  static async open(options: MonitorOptions) {
    const m = new Monitor(options.response);
    try {
      m.regions = await loadPreset(options.program);
      await routeTo(m.context, options.output);
      const [drive, clip] = softClip(m.context);
      m.master.connect(drive).connect(clip).connect(m.context.destination);
      // ready before the first note, which would otherwise wait for them
      for (const r of m.regions) m.buffer(r);
      m.volume = options.volume;
      void m.context.resume();
      return m;
    } catch (e) { m.close(); throw e; }
  }

  set volume(v: number) { this.master.gain.value = v; }
  /** Sounding voices, for tests. */
  get active() { return this.voices.size; }

  private buffer(r: Region) {
    let buffer = buffers.get(r);
    if (!buffer) {
      buffer = this.context.createBuffer(1, r.samples.length, r.rate);
      buffer.copyToChannel(r.samples, 0);
      buffers.set(r, buffer);
    }
    return buffer;
  }

  noteOn(pitch: number, velocity: number) {
    this.noteOff(pitch);
    const { context: ctx } = this, now = ctx.currentTime;
    const voice: Voice = { sources: [], envelope: [], release: 0.08 };
    for (const r of this.regions) {
      if (pitch < r.keys[0] || pitch > r.keys[1] || velocity < r.velocities[0] || velocity > r.velocities[1]) continue;
      const buffer = this.buffer(r);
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

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const pitch of [...this.voices.keys()]) this.noteOff(pitch);
    setTimeout(() => this.master.disconnect(), 700); // let the last note fade
    giveBack();
  }
}
