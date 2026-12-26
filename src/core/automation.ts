/** One written change: from here on the value holds, or glides to the next change. */
export interface Point { bar: number; ratio: number; value: number; linear: boolean; visible: boolean; text?: string }
export interface BarTime { start: number; ticks: number }
/** A bar as it is played: repeats appear more than once. */
export interface Pass extends BarTime { bar: number }

const GLIDE = 240; // ticks between the steps of a glide

export const point = (bar: number, ratio: number, value: number, linear = false): Point => ({ bar, ratio, value, linear, visible: true });
const order = (a: Point, b: Point) => a.bar - b.bar || a.ratio - b.ratio;
const same = (a: Point, b: Point) => a.bar === b.bar && Math.abs(a.ratio - b.ratio) < 1e-4;

/** In song order; of two changes at one moment the later written wins. */
export const tidy = (points: Point[]) => points.map((p, i) => ({ p, i })).sort((a, b) => order(a.p, b.p) || a.i - b.i).map(x => x.p)
  .filter((p, i, all) => !all[i + 1] || !same(p, all[i + 1]));
export const withPoint = (points: Point[], p: Point) => tidy([...points.filter(x => !same(x, p)), p]);

const tickOf = (p: Point, bars: BarTime[]) => bars[p.bar].start + p.ratio * bars[p.bar].ticks;

/** The value at a tick of the written song. */
export function valueAt(points: Point[], bars: BarTime[], tick: number, fallback: number): number {
  let value = fallback;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], from = tickOf(p, bars);
    if (from > tick + 0.5) return i ? value : p.value;
    const next = points[i + 1], to = next ? tickOf(next, bars) : 0;
    value = p.linear && next && to > from ? p.value + (next.value - p.value) * Math.min(1, (tick - from) / (to - from)) : p.value;
  }
  return value;
}

/** What the player has to be told and when, following repeats. */
export function perform(points: Point[], bars: BarTime[], passes: Pass[], fallback: number): { tick: number; value: number }[] {
  const inside = points.filter(p => p.bar < bars.length), out: { tick: number; value: number }[] = [];
  let last: number | null = null;
  for (const pass of passes) {
    const { start, ticks } = bars[pass.bar], length = Math.min(ticks, pass.ticks);
    const at = new Set([0]);
    for (const p of inside) if (p.bar === pass.bar) at.add(Math.round(p.ratio * ticks));
    const glides = inside.some((p, i) => p.linear && inside[i + 1] && inside[i + 1].value !== p.value && p.bar <= pass.bar && inside[i + 1].bar >= pass.bar);
    if (glides) for (let t = 0; t < length; t += GLIDE) at.add(t);
    for (const t of [...at].sort((a, b) => a - b)) {
      if (t >= length && t) continue;
      const value = valueAt(inside, bars, start + t, fallback);
      if (value !== last) out.push({ tick: pass.start + t, value });
      last = value;
    }
  }
  return out;
}

/** Keeps changes on their music when bars move. */
export const movePoints = (points: Point[], move: (bar: number, ratio: number) => { bar: number; ratio: number }) => tidy(points.map(p => ({ ...p, ...move(p.bar, p.ratio) })));
