import { TakeAnalyzer, type AnalysisOptions } from '../core/audioAnalysis';
import type { NoteEvent } from '../core/types';
import { LATENCY_HINT, Monitor, routeTo, type MonitorOptions } from './monitor';

export interface SourceInfo { id: string; kind: 'midi' | 'audio'; label: string }

/** A running input. `notes()` may be called at any time: notes still sounding end now. */
export interface InputSession {
  notes(fromMs?: number): NoteEvent[];
  level(): number; // 0..1
  /** The latest signal in words, or null when nothing arrives. */
  describe(): string | null;
  /** Pitches sounding right now, lowest first. */
  sounding(): number[];
  setMonitorVolume(volume: number): void;
  close(): void;
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const pitchName = (p: number) => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`;

export type Access = 'on' | 'ask' | 'blocked' | 'unsupported';
const permission = async (name: string): Promise<Access> => {
  const state = await navigator.permissions?.query({ name: name as PermissionName }).then(p => p.state, () => 'prompt');
  return state === 'granted' ? 'on' : state === 'denied' ? 'blocked' : 'ask';
};
/** Whether each kind of input may be used right now; the two are independent. */
export async function inputAccess(): Promise<{ midi: Access; audio: Access }> {
  const midi = !navigator.requestMIDIAccess ? 'unsupported' : midiAccess ? 'on' : await permission('midi');
  const audio = !navigator.mediaDevices?.getUserMedia ? 'unsupported' : await permission('microphone');
  return { midi: midi === 'on' && !midiAccess ? 'ask' : midi, audio };
}

let midiAccess: MIDIAccess | null = null;
const listeners = new Set<() => void>();
export const onSourcesChanged = (f: () => void) => void listeners.add(f);
const changed = () => listeners.forEach(f => f());

/** Asks for MIDI permission; call it from a click so the browser shows the prompt. */
export async function enableMidi() {
  if (!navigator.requestMIDIAccess) throw new Error('This browser has no MIDI support. Use Chrome or Edge.');
  midiAccess ??= await navigator.requestMIDIAccess();
  midiAccess.onstatechange = changed;
  changed();
}

/** Device names stay hidden until microphone permission is granted once. */
export async function enableAudio() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach(t => t.stop());
  changed();
}
navigator.mediaDevices?.addEventListener('devicechange', changed);

export async function listSources(): Promise<SourceInfo[]> {
  const midi = [...(midiAccess?.inputs.values() ?? [])]
    .filter(i => i.state === 'connected')
    .map(i => ({ id: `midi:${i.id}`, kind: 'midi' as const, label: i.name ?? 'MIDI input' }));
  const devices = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
  const audio = devices
    .filter(d => d.kind === 'audioinput' && d.deviceId)
    .map(d => ({ id: `audio:${d.deviceId}`, kind: 'audio' as const, label: d.label || 'Audio input' }));
  return [...midi, ...audio];
}

export async function openSource(id: string, options: AnalysisOptions, transpose: number, monitor: MonitorOptions | null = null): Promise<InputSession> {
  const device = id.slice(id.indexOf(':') + 1);
  return id.startsWith('midi:') ? openMidi(device, options, transpose, monitor) : openAudio(device, options, monitor);
}

const BEND_RANGE = 2; // semitones, the MIDI default

async function openMidi(id: string, { expression, rolling }: AnalysisOptions, transpose: number, monitoring: MonitorOptions | null): Promise<InputSession> {
  if (!midiAccess) await enableMidi();
  const input = midiAccess!.inputs.get(id);
  if (!input) throw new Error('MIDI device not connected.');
  // a take without its own sound is still a take
  const monitor = monitoring && (await Monitor.open(monitoring).catch(e => { console.warn('Monitoring is off', e); return null; }));
  type Held = NoteEvent & { channel: number; bends: { ms: number; semitones: number }[] };
  const all: Held[] = [];
  const held = new Map<number, Held>();
  let lastHit = 0, lastVelocity = 0;
  const onMessage = (e: MIDIMessageEvent) => {
    const [status, a, b] = e.data ?? [];
    const channel = status & 0x0f, type = status & 0xf0, key = (channel << 8) | a;
    if (type === 0x90 && b > 0) {
      const old = held.get(key);
      if (old) old.offMs = e.timeStamp;
      const note: Held = { pitch: a + transpose, velocity: b, onMs: e.timeStamp, offMs: Infinity, channel, bends: [] };
      monitor?.noteOn(note.pitch, b);
      held.set(key, note);
      if (rolling) all.length = 0;
      all.push(note);
      lastHit = performance.now();
      lastVelocity = b / 127;
    } else if (type === 0x80 || type === 0x90) {
      const note = held.get(key);
      if (note) note.offMs = e.timeStamp;
      held.delete(key);
      if (![...held.values()].some(n => n.pitch === a + transpose)) monitor?.noteOff(a + transpose);
    } else if (type === 0xe0) {
      const semitones = ((((b << 7) | a) - 8192) / 8192) * BEND_RANGE;
      monitor?.bend(semitones);
      if (expression) for (const n of held.values()) if (n.channel === channel) n.bends.push({ ms: e.timeStamp, semitones });
    }
  };
  await input.open();
  input.addEventListener('midimessage', onMessage);
  return {
    notes: (fromMs = -Infinity) => {
      const now = performance.now();
      return all.filter(n => n.offMs >= fromMs).map(({ channel: _, bends, ...n }) => {
        const offMs = Math.min(n.offMs, now);
        if (!bends.length) return { ...n, offMs };
        const curve = Array.from({ length: 48 }, (__, i) => {
          const ms = n.onMs + ((offMs - n.onMs) * i) / 47;
          return { at: i / 47, semitones: bends.filter(x => x.ms <= ms).at(-1)?.semitones ?? 0 };
        });
        return { ...n, offMs, curve };
      });
    },
    describe: () => {
      const n = all[all.length - 1];
      return n && performance.now() - lastHit < 1500 ? `${pitchName(n.pitch)}, velocity ${n.velocity}` : null;
    },
    level: () => Math.max(0, lastVelocity * (1 - (performance.now() - lastHit) / 400)),
    sounding: () => [...new Set([...held.values()].map(n => n.pitch))].sort((x, y) => x - y),
    setMonitorVolume: v => { if (monitor) monitor.volume = v; },
    close: () => { input.removeEventListener('midimessage', onMessage); monitor?.close(); },
  };
}

const CAPTURE_WORKLET = `registerProcessor('capture', class extends AudioWorkletProcessor {
  constructor() { super(); this.buffer = new Float32Array(1024); this.fill = 0; }
  process([input]) {
    if (!input.length) return true;
    for (let i = 0; i < input[0].length; i++) {
      let v = 0;
      for (const channel of input) v += channel[i];
      this.buffer[this.fill++] = v;
    }
    if (this.fill >= this.buffer.length) {
      this.port.postMessage({ end: currentTime + input[0].length / sampleRate, samples: this.buffer.slice() });
      this.fill = 0;
    }
    return true;
  }
});`;

async function openAudio(deviceId: string, options: AnalysisOptions, monitoring: MonitorOptions | null): Promise<InputSession> {
  // browser "voice" processing would destroy sustain and dynamics
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const context = new AudioContext({ latencyHint: LATENCY_HINT[monitoring?.response ?? 'fast'] });
  const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: 'text/javascript' }));
  try {
    await context.audioWorklet.addModule(url);
  } catch (e) {
    stream.getTracks().forEach(t => t.stop());
    void context.close();
    throw e;
  } finally {
    URL.revokeObjectURL(url);
  }
  const node = new AudioWorkletNode(context, 'capture', { numberOfOutputs: 0 });
  const factor = Math.max(1, Math.round(context.sampleRate / 24000));
  const analyzer = new TakeAnalyzer(context.sampleRate / factor, options);
  let tail = new Float32Array(factor);
  let received = 0;
  // messages can only arrive late, so the smallest delay seen is the true clock offset
  let startMs = Infinity;
  node.port.onmessage = ({ data }: MessageEvent<{ end: number; samples: Float32Array }>) => {
    const { samples } = data;
    received += samples.length;
    startMs = Math.min(startMs, performance.now() - (received / context.sampleRate) * 1000);
    const joined = new Float32Array(tail.length + samples.length);
    joined.set(tail);
    joined.set(samples, tail.length);
    const out = new Float32Array(Math.floor(samples.length / factor));
    for (let i = 0; i < out.length; i++) {
      let v = 0;
      for (let k = 0; k < factor * 2; k++) v += joined[i * factor + k] ?? 0;
      out[i] = v / (factor * 2);
    }
    tail = joined.slice(samples.length);
    analyzer.push(out);
  };
  const input = context.createMediaStreamSource(stream);
  input.connect(node);
  const monitor = context.createGain();
  if (monitoring) {
    monitor.gain.value = monitoring.volume;
    await routeTo(context, monitoring.output);
    input.connect(monitor).connect(context.destination);
  }
  await context.resume();
  return {
    notes: fromMs => (Number.isFinite(startMs) ? analyzer.notes(startMs, fromMs) : []),
    describe: () => {
      const db = Math.round(20 * Math.log10(analyzer.level + 1e-6));
      if (db < options.gateDb) return null;
      return `${db} dB${db > -3 ? ', too loud' : ''}${analyzer.pitch === null ? '' : `, ${pitchName(analyzer.pitch)}`}`;
    },
    level: () => Math.min(1, Math.max(0, 1 + (20 * Math.log10(analyzer.level + 1e-6)) / 60)),
    sounding: () => analyzer.sounding(),
    setMonitorVolume: v => { monitor.gain.value = v; },
    close: () => {
      node.port.onmessage = null;
      stream.getTracks().forEach(t => t.stop());
      void context.close();
    },
  };
}
