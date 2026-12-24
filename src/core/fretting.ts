/** `string` follows alphaTab: 1 is the lowest string. */
export interface Fretted { pitch: number; string: number; fret: number }
interface Shape { notes: Fretted[]; hand: number | null; cost: number }

const MAX_SPAN = 4;
const MAX_SHAPES = 64;

/** @param open open string pitches (capo included), lowest string first */
function shapesFor(pitches: number[], open: number[], maxFret: number): Shape[] {
  const shapes: Shape[] = [];
  const walk = (i: number, used: number, notes: Fretted[], lo: number, hi: number) => {
    if (i === pitches.length) {
      const fretted = notes.filter(n => n.fret > 0);
            const avg = fretted.reduce((s, n) => s + n.fret, 0) / (fretted.length || 1);
      const strings = notes.map(n => n.string);
      const holes = Math.max(...strings) - Math.min(...strings) + 1 - notes.length;
      const cost = avg * 0.18 + (fretted.length ? hi - lo : 0) * 0.5 + holes * 0.6;
      if (!fretted.length) shapes.push({ notes: [...notes], hand: null, cost });
      // any finger may play the note, so the hand can sit up to three frets below it
      else for (let hand = lo; hand >= Math.max(1, Math.min(lo, hi - 3)); hand--) shapes.push({ notes: [...notes], hand, cost });
      return;
    }
    for (let s = 0; s < open.length; s++) {
      const fret = pitches[i] - open[s];
      if (used & (1 << s) || fret < 0 || fret > maxFret) continue;
      const nlo = fret ? Math.min(lo, fret) : lo;
      const nhi = fret ? Math.max(hi, fret) : hi;
      if (nhi - nlo > MAX_SPAN) continue;
      notes.push({ pitch: pitches[i], string: s + 1, fret });
      walk(i + 1, used | (1 << s), notes, nlo, nhi);
      notes.pop();
    }
  };
  walk(0, 0, [], 99, 0);
  return shapes.sort((a, b) => a.cost - b.cost).slice(0, MAX_SHAPES);
}

/** Drops as few notes as possible until the chord fits a hand. */
function playable(pitches: number[], open: number[], maxFret: number): Shape[] {
  let set = [...new Set(pitches)].filter(p => open.some(o => p >= o && p - o <= maxFret)).sort((a, b) => a - b);
  while (set.length) {
    const shapes = shapesFor(set, open, maxFret);
    if (shapes.length) return shapes;
    // inner voices are the least missed: try each removal, else drop the second lowest
    const drop = set.findIndex((_, i) => i > 0 && shapesFor(set.filter((__, j) => j !== i), open, maxFret).length > 0);
    set = set.filter((_, j) => j !== (drop > 0 ? drop : Math.min(1, set.length - 1)));
  }
  return [];
}

/** Picks the fingering with the least hand movement over the whole take (Viterbi). Unplayable groups are []. */
export function assignFrets(groups: number[][], open: number[], maxFret = 24): Fretted[][] {
  const lattice = groups.map(g => playable(g, open, maxFret));
  type Cell = { total: number; from: number; hand: number | null };
  const table: Cell[][] = [];
  let prev: Cell[] = [{ total: 0, from: -1, hand: null }];
  for (const shapes of lattice) {
    const options: Shape[] = shapes.length ? shapes : [{ notes: [], hand: null, cost: 0 }];
    const row = options.map(shape => {
      let best: Cell = { total: Infinity, from: -1, hand: null };
      prev.forEach((p, from) => {
        const move = shape.hand === null || p.hand === null ? 0 : Math.abs(shape.hand - p.hand) * 0.9;
        const total = p.total + shape.cost + move;
        if (total < best.total) best = { total, from, hand: shape.hand ?? p.hand };
      });
      return best;
    });
    table.push(row);
    prev = row;
  }
  const out: Fretted[][] = new Array(groups.length);
  let pick = prev.reduce((b, c, i) => (c.total < prev[b].total ? i : b), 0);
  for (let i = groups.length - 1; i >= 0; i--) {
    out[i] = lattice[i][pick]?.notes ?? [];
    pick = table[i][pick].from;
  }
  return out;
}
