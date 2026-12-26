/**
 * The usual distance between clicks and the notes played on them, in milliseconds. The first two
 * clicks only give the beat. Null when too few notes answer, or when they do not agree.
 */
export function clickDelay(onsets: number[], clicks: number, beatMs: number): number | null {
  const early = -120, late = beatMs - 200, found: number[] = [];
  for (let k = 2; k < clicks; k++) {
    const near = onsets.map(t => t - k * beatMs).filter(d => d >= early && d < late);
    if (near.length) found.push(near.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a)));
  }
  if (found.length < Math.ceil((clicks - 2) * 0.6)) return null;
  const middle = found.sort((a, b) => a - b)[found.length >> 1], spread = found.map(d => Math.abs(d - middle)).sort((a, b) => a - b)[found.length >> 1];
  return spread > 45 ? null : Math.round(middle);
}
