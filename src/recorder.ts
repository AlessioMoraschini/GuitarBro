import type * as alphaTab from '@coderline/alphatab';
import { assignDynamics, normalizeVelocities } from './core/dynamics';
import { assignFrets } from './core/fretting';
import { gridTicks, quantize } from './core/quantize';
import { Timeline } from './core/timeline';
import { QUARTER, type TickNote } from './core/types';
import type { MonitorOptions } from './input/monitor';
import { openSource, type InputSession } from './input/sources';
import { barSpan, openStrings, writeTake, type Edit } from './score/editing';

export interface RecordOptions {
  source: string; grid: number; dynamics: number | null; sensitivity: number; latency: number;
  polyphony: 'auto' | 'mono' | 'chords'; expression: boolean; gate: number; transpose: number; monitor: MonitorOptions | null;
}
export interface TakeResult { edit: Edit | null; notes: number; dropped: number }
export interface LiveNote { string: number; fret: number; start: number; end: number }

const STRUM_MS = 45;
const RECENT = 200;

/** One take: collects input while the player runs, then turns it into a single undoable edit. */
export class Recorder {
  private readonly timeline = new Timeline();
  private constructor(
    private readonly session: InputSession,
    readonly staff: alphaTab.model.Staff,
    private readonly options: RecordOptions,
  ) {}

  static async open(staff: alphaTab.model.Staff, options: RecordOptions) {
    const open = openStrings(staff);
    const session = await openSource(options.source, {
      polyphony: options.polyphony, gateDb: options.gate, expression: options.expression,
      lowestPitch: open[0], highestPitch: open[open.length - 1] + 24,
    }, options.transpose, options.monitor);
    return new Recorder(session, staff, options);
  }

  position(songMs: number, tick: number) { this.timeline.add({ atMs: performance.now(), songMs, tick }); }
  sounding() { return this.session.sounding(); }
  setMonitorVolume(v: number) { this.session.setMonitorVolume(v); }
  level() { return this.session.level(); }
  close() { this.session.close(); }

  private ticks(fromMs?: number, recent?: number): TickNote[] {
    return this.timeline.ready ? this.timeline.toTicks(this.session.notes(fromMs), this.options.latency, recent) : [];
  }

  /** Song position right now, or null while the count-in runs. */
  now(): number | null { return this.timeline.ready ? this.timeline.mapper(0, RECENT)(performance.now()) : null; }

  /** What has been heard lately, for the live strip. */
  live(): LiveNote[] {
    const notes = this.ticks(performance.now() - 8000, RECENT);
    const frets = assignFrets(notes.map(n => [n.pitch]), openStrings(this.staff));
    return notes.flatMap((n, i) => frets[i].map(f => ({ string: f.string, fret: f.fret, start: n.start, end: n.end })));
  }

  /** @param passes the bars as the player ran through them, repeats unrolled */
  finish(passes: { bar: number; start: number }[]): TakeResult {
    const { ticksPerMs } = this.timeline;
    const { options, staff } = this;
    const last = this.timeline.lastTick;
    let notes = this.ticks();
    this.close();
    if (options.source.startsWith('audio:')) notes = normalizeVelocities(notes);
    const played = passes.filter(p => p.start <= last);
    const spans = played.map(p => barSpan(staff.bars[p.bar], p.start));
    if (!notes.length || !spans.length) return { edit: null, notes: 0, dropped: 0 };

    const bars = quantize(notes, spans, gridTicks(options.grid), Math.min(STRUM_MS * ticksPerMs, QUARTER / 4));
    const groups: { pitches: number[]; velocity: number; ticks: number }[] = [];
    for (const beat of bars.flatMap(b => b ?? [])) {
      if (beat.group < 0) continue;
      const g = (groups[beat.group] ??= { pitches: beat.notes.map(n => n.pitch), velocity: Math.max(...beat.notes.map(n => n.velocity)), ticks: 0 });
      g.ticks += beat.ticks;
    }
    const filled = Array.from(groups, g => g ?? { pitches: [], velocity: 80, ticks: 0 });
    const frets = assignFrets(filled.map(g => g.pitches), openStrings(staff));
    const levels = assignDynamics(filled.map(g => g.velocity), options.dynamics, options.sensitivity);
    const total = filled.reduce((s, g) => s + g.pitches.length, 0);
    const written = frets.reduce((s, f) => s + f.length, 0);

    // a repeated bar keeps its latest pass
    const latest = new Map<number, number>();
    played.forEach((p, i) => { if (bars[i]) latest.set(p.bar, i); });
    const order = [...latest.values()].sort((a, b) => a - b);
    const edit = written
      ? writeTake(order.map(i => staff.bars[played[i].bar]),
        order.map(i => bars[i]!.map(b => ({ ...b, start: b.start - played[i].start }))),
        filled.map((g, i) => ({ frets: frets[i], dynamic: levels[i], durationMs: g.ticks / ticksPerMs })))
      : null;
    return { edit, notes: written, dropped: total - written };
  }
}
