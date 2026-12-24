/** Minimal SoundFont 2 reader: just what is needed to play one melodic preset. */
export interface Region {
  keys: [number, number]; velocities: [number, number];
  samples: Float32Array<ArrayBuffer>; rate: number; loop: [number, number] | null; // seconds
  rootKey: number; tuneCents: number; gain: number; cutoffHz: number;
  attack: number; hold: number; decay: number; sustain: number; release: number;
}

type Gens = Map<number, number>;
const G = { start: 0, end: 1, loopStart: 2, loopEnd: 3, startCoarse: 4, cutoff: 8, endCoarse: 12, attack: 34, hold: 35, decay: 36, sustain: 37, release: 38,
  instrument: 41, keys: 43, velocities: 44, loopStartCoarse: 45, attenuation: 48, loopEndCoarse: 50, coarse: 51, fine: 52, sample: 53, mode: 54, root: 58 };

export function readPreset(file: ArrayBuffer, program: number, bank = 0): Region[] {
  const view = new DataView(file);
  const tag = (p: number) => String.fromCharCode(...new Uint8Array(file, p, 4));
  const chunks = new Map<string, { at: number; size: number }>();
  const walk = (p: number, end: number) => {
    while (p + 8 <= end) {
      const id = tag(p), size = view.getUint32(p + 4, true);
      if (id === 'LIST' || id === 'RIFF') walk(p + 12, p + 8 + size); else chunks.set(id, { at: p + 8, size });
      p += 8 + size + (size & 1);
    }
  };
  walk(0, file.byteLength);
  const u16 = (id: string, record: number, size: number, field: number) => view.getUint16(chunks.get(id)!.at + record * size + field, true);
  const s16 = (v: number) => (v << 16) >> 16;

  const zone = (gen: string, from: number, to: number): Gens => {
    const g: Gens = new Map();
    for (let i = from; i < to; i++) g.set(u16(gen, i, 4, 0), u16(gen, i, 4, 2));
    return g;
  };
  /** Zones of a preset or instrument; the first one without a target holds the defaults. */
  const zones = (bag: string, gen: string, from: number, to: number, target: number) => {
    const all = Array.from({ length: to - from }, (_, i) => zone(gen, u16(bag, from + i, 4, 0), u16(bag, from + i + 1, 4, 0)));
    const defaults = all.length && !all[0].has(target) ? all[0] : new Map<number, number>();
    return all.filter(z => z.has(target)).map(z => new Map([...defaults, ...z]));
  };
  const range = (g: Gens, id: number): [number, number] => { const v = g.get(id); return v === undefined ? [0, 127] : [v & 255, v >> 8]; };
  const overlap = (a: [number, number], b: [number, number]): [number, number] => [Math.max(a[0], b[0]), Math.min(a[1], b[1])];

  const presets = chunks.get('phdr')!.size / 38 - 1;
  const preset = Array.from({ length: presets }, (_, i) => i).find(i => u16('phdr', i, 38, 20) === program && u16('phdr', i, 38, 22) === bank);
  if (preset === undefined) return [];
  const regions: Region[] = [];
  for (const p of zones('pbag', 'pgen', u16('phdr', preset, 38, 24), u16('phdr', preset + 1, 38, 24), G.instrument)) {
    const inst = p.get(G.instrument)!;
    for (const z of zones('ibag', 'igen', u16('inst', inst, 22, 20), u16('inst', inst + 1, 22, 20), G.sample)) {
      const keys = overlap(range(p, G.keys), range(z, G.keys)), velocities = overlap(range(p, G.velocities), range(z, G.velocities));
      if (keys[0] > keys[1] || velocities[0] > velocities[1]) continue;
      const sum = (id: number, fallback = 0) => s16(z.get(id) ?? fallback) + s16(p.get(id) ?? 0);
      const seconds = (id: number) => Math.min(20, 2 ** (sum(id, -12000) / 1200));
      const header = chunks.get('shdr')!.at + z.get(G.sample)! * 46;
      const at = (field: number, fine: number, coarse: number) => view.getUint32(header + field, true) + s16(z.get(fine) ?? 0) + s16(z.get(coarse) ?? 0) * 32768;
      const start = at(20, G.start, G.startCoarse), end = at(24, G.end, G.endCoarse), rate = view.getUint32(header + 36, true);
      const pcm = new Int16Array(file, chunks.get('smpl')!.at + start * 2, end - start);
      const root = s16(z.get(G.root) ?? -1);
      regions.push({
        keys, velocities, rate, samples: Float32Array.from(pcm, v => v / 32768),
        loop: (z.get(G.mode) ?? 0) & 1 ? [(at(28, G.loopStart, G.loopStartCoarse) - start) / rate, (at(32, G.loopEnd, G.loopEndCoarse) - start) / rate] : null,
        rootKey: root >= 0 && root < 128 ? root : view.getUint8(header + 40),
        tuneCents: sum(G.coarse) * 100 + sum(G.fine) + view.getInt8(header + 41),
        gain: 10 ** (-sum(G.attenuation) * 0.4 / 200),
        cutoffHz: Math.min(20000, 8.176 * 2 ** (sum(G.cutoff, 13500) / 1200)),
        attack: seconds(G.attack), hold: seconds(G.hold), decay: seconds(G.decay),
        sustain: 10 ** (-Math.max(0, sum(G.sustain)) / 200), release: seconds(G.release),
      });
    }
  }
  return regions;
}
