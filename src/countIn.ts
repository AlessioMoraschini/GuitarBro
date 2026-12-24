/**
 * One bar of clicks before the player starts. alphaTab has its own, but it moves the cursor while
 * counting and never recovers when interrupted, so the player is started here, right on the downbeat.
 */
export interface CountInOptions { beats: number; beatMs: number; output: string; volume: number; onBeat(beat: number): void; start(): void }

let context: AudioContext | null = null;

async function openContext(output: string) {
  context ??= new AudioContext({ latencyHint: 'interactive' });
  const target = context as AudioContext & { sinkId?: string; setSinkId?(id: string): Promise<void> };
  if (target.setSinkId && (target.sinkId ?? '') !== output) await target.setSinkId(output).catch(() => {});
  await context.resume();
  return context;
}

function click(ctx: AudioContext, at: number, accent: boolean, volume: number) {
  const tone = ctx.createOscillator(), gain = ctx.createGain();
  tone.type = 'triangle';
  tone.frequency.value = accent ? 1760 : 1175;
  gain.gain.setValueAtTime(volume * 0.5, at);
  gain.gain.exponentialRampToValueAtTime(0.0005, at + 0.06);
  tone.connect(gain).connect(ctx.destination);
  tone.start(at);
  tone.stop(at + 0.07);
  return tone;
}

/** The player needs a moment between play() and its first sample: learned from every start. */
let startDelay = 12;
export const learnStartDelay = (ms: number) => { if (ms >= 0 && ms < 150) startDelay += (ms - startDelay) * 0.5; };

export class CountIn {
  private cancelled = false;
  private tones: OscillatorNode[] = [];

  constructor(private readonly options: CountInOptions) { void this.run(); }

  cancel() {
    this.cancelled = true;
    this.tones.forEach(t => t.disconnect());
  }

  private async run() {
    const { beats, beatMs, output, volume, onBeat, start } = this.options;
    const ctx = await openContext(output);
    if (this.cancelled) return;
    const first = ctx.currentTime + 0.12;
    const zero = performance.now() + 120;
    this.tones = Array.from({ length: beats }, (_, i) => click(ctx, first + (i * beatMs) / 1000, i === 0, volume));
    performance.mark('downbeat', { startTime: zero + beats * beatMs });
    let shown = -1;
    const step = () => {
      if (this.cancelled) return;
      const elapsed = performance.now() - zero;
      const left = beats * beatMs - startDelay - elapsed;
      const beat = Math.min(beats - 1, Math.floor(elapsed / beatMs));
      if (beat > shown) onBeat(shown = beat);
      if (left <= 0) return start();
      // close to the downbeat a frame is too coarse
      if (left < 20) setTimeout(step, 0); else requestAnimationFrame(step);
    };
    step();
  }
}

/** Two notes on the chosen output, for the settings test. */
export async function playTestSound(output: string, volume: number) {
  const ctx = await openContext(output);
  [0, 0.25, 0.5].forEach((t, i) => click(ctx, ctx.currentTime + 0.05 + t, i === 2, volume));
}
