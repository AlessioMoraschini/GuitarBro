import type { CurvePoint } from './types';

export type Vibrato = 'none' | 'slight' | 'wide';
/** `offset` is 0..60 and `value` counts quarter tones, as in Guitar Pro. */
export interface Expression { bend: { offset: number; value: number }[] | null; vibrato: Vibrato }

/** Tells a vibrato (regular oscillation) from a bend (a move to a new pitch). */
export function classifyCurve(curve: CurvePoint[] | undefined, durationMs: number): Expression {
  const none: Expression = { bend: null, vibrato: 'none' };
  if (!curve || curve.length < 6) return none;
  const values = curve.map(c => c.semitones);
  const smooth = values.map((_, i) => {
    const w = values.slice(Math.max(0, i - 5), i + 6);
    return w.reduce((s, v) => s + v, 0) / w.length;
  });
  const wobble = values.map((v, i) => v - smooth[i]);
  let crossings = 0, sign = 0;
  for (const w of wobble) {
    if (Math.abs(w) < 0.05) continue;
    if (sign && Math.sign(w) !== sign) crossings++;
    sign = Math.sign(w);
  }
  const rate = crossings / 2 / (durationMs / 1000);
  const depth = Math.max(...wobble) - Math.min(...wobble);
  const vibrato: Vibrato = crossings >= 4 && rate >= 2.5 && rate <= 10 && depth > 0.15 ? (depth > 0.7 ? 'wide' : 'slight') : 'none';

  const line = vibrato === 'none' ? values : smooth;
  const toValue = (s: number) => Math.max(0, Math.min(12, Math.round(s * 2)));
  const top = line.reduce((b, v, i) => (v > line[b] ? i : b), 0);
  if (line[top] < 0.75) return { bend: null, vibrato };
  const offset = (i: number) => Math.round(curve[i].at * 60);
  const target = toValue(line[top]);
  // first moment the note reaches its target, and where it leaves it
  const reach = line.findIndex(v => toValue(v) >= target);
  const points = [{ offset: 0, value: toValue(line[0]) }, { offset: Math.max(1, offset(reach)), value: target }];
  const end = toValue(line[line.length - 1]);
  if (end < target) {
    let leave = line.length - 1;
    while (leave > reach && toValue(line[leave]) < target) leave--;
    if (offset(leave) > points[1].offset) points.push({ offset: offset(leave), value: target });
    if (points[points.length - 1].offset < 60) points.push({ offset: 60, value: end });
  } else if (points[1].offset < 60) points.push({ offset: 60, value: target });
  return { bend: points, vibrato };
}
