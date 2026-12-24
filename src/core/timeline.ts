import type { NoteEvent, TickNote } from './types';

/** One player position report: when it arrived and which song time / tick it carried. Song time already includes the playback speed. */
export interface Anchor { atMs: number; songMs: number; tick: number }

/**
 * Maps wall clock to ticks. Reports arrive with jitter, but song time runs linearly against the
 * wall clock, so a line fitted through all of them is far steadier than the nearest report.
 */
export class Timeline {
  private anchors: Anchor[] = [];

  add(a: Anchor) {
    const last = this.anchors[this.anchors.length - 1];
    if (!last || a.songMs > last.songMs) this.anchors.push(a);
  }
  get ready() { return this.anchors.length > 1; }
  /** Average ticks per real millisecond over the take. */
  get ticksPerMs() {
    const a = this.anchors[0], b = this.anchors[this.anchors.length - 1];
    return a && b.songMs > a.songMs ? ((b.tick - a.tick) / (b.songMs - a.songMs)) : 1.92;
  }
  get lastTick() { return this.anchors[this.anchors.length - 1]?.tick ?? 0; }

  /** Median offset between song time and wall clock. */
  private offset() {
    const d = this.anchors.map(a => a.songMs - a.atMs).sort((x, y) => x - y);
    return d[d.length >> 1];
  }

  mapper(latencyMs: number): (ms: number) => number {
    const a = this.anchors;
    const offset = this.offset();
    return ms => {
      const song = ms - latencyMs + offset;
      let i = 1;
      while (i < a.length - 1 && a[i].songMs < song) i++;
      const p = a[i - 1], q = a[i];
      return p.tick + ((song - p.songMs) / (q.songMs - p.songMs)) * (q.tick - p.tick);
    };
  }

  toTicks(events: NoteEvent[], latencyMs: number): TickNote[] {
    const map = this.mapper(latencyMs);
    return events.map(({ onMs, offMs, ...rest }) => ({ ...rest, start: map(onMs), end: map(offMs) }));
  }
}
