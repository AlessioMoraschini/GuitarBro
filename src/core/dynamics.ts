/** Index matches alphaTab's DynamicValue (PPP = 0 .. FFF = 7). */
export const DYNAMICS = ['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff'] as const;

const levelOf = (velocity: number) => Math.max(0, Math.min(7, Math.floor(velocity / 16)));

/** Smallest velocity change that is written as a new dynamic: 48 at 0%, 3 at 100%. */
export const velocityThreshold = (sensitivity: number) => 48 - (Math.max(0, Math.min(100, sensitivity)) / 100) * 45;

/** `fixed` forces one level; otherwise the level moves only when the change exceeds the threshold. */
export function assignDynamics(velocities: number[], fixed: number | null, sensitivity: number): number[] {
  if (fixed !== null) return velocities.map(() => fixed);
  const threshold = velocityThreshold(sensitivity);
  let ref = velocities[0] ?? 80;
  return velocities.map(v => {
    if (Math.abs(v - ref) >= threshold) ref = v;
    return levelOf(ref);
  });
}

/** Audio level depends on input gain, so a take is scaled to make its loudest note an fff/ff. */
export function normalizeVelocities<T extends { velocity: number }>(notes: T[], target = 116): T[] {
  const max = Math.max(1, ...notes.map(n => n.velocity));
  return notes.map(n => ({ ...n, velocity: Math.max(1, Math.min(127, Math.round(n.velocity + target - max))) }));
}
