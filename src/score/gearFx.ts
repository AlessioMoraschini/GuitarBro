/** Reads the pedal/amp chains of a Guitar Pro 7/8 file, which alphaTab does not model. */
export interface GearEffect { id: string; kind: string; name: string; bypassed: boolean; parameters: number[] }
export interface GearSound { name: string; path: string; program: number | null; effects: GearEffect[] }
export interface GearFx { tracks: GearSound[][]; master: GearEffect[] }

async function readZipEntry(file: Uint8Array, name: string): Promise<string | null> {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let end = file.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    const nameLength = view.getUint16(p + 28, true);
    if (new TextDecoder().decode(file.subarray(p + 46, p + 46 + nameLength)) === name) {
      const method = view.getUint16(p + 10, true), size = view.getUint32(p + 20, true), local = view.getUint32(p + 42, true);
      const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = file.slice(from, from + size);
      if (method === 0) return new TextDecoder().decode(data);
      return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    }
    p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  return null;
}

const KINDS: [RegExp, string][] = [
  [/^A\d|Combo|Stack/, 'amp'], [/Overdrive|Distortion|Fuzz/, 'drive'], [/Reverb/, 'reverb'], [/Delay|Echo/, 'delay'],
  [/Chorus|Flanger|Phaser|Modulation|Tremolo|Vibrato/, 'modulation'], [/Eq/i, 'eq'], [/Compressor|Dynamic|Gate|Limiter/, 'dynamics'], [/Wah/, 'wah'],
];

export function describeEffect(id: string): Pick<GearEffect, 'kind' | 'name'> {
  const words = id.replace(/^[A-Z]\d+_/, '').replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2');
  return { kind: KINDS.find(([r]) => r.test(id))?.[1] ?? 'other', name: words };
}

const child = (e: Element | null | undefined, tag: string) => [...(e?.children ?? [])].find(c => c.tagName === tag) ?? null;
const text = (e: Element | null, tag: string) => child(e, tag)?.textContent?.trim() ?? '';

/** Finds the chain wherever this GP version nests it. */
function readChain(root: Element | null): GearEffect[] {
  return [...(root?.getElementsByTagName('Effect') ?? [])].filter(e => e.getAttribute('id')).map(e => {
    const id = e.getAttribute('id')!;
    const bypass = [...e.children].find(c => /^bypass$/i.test(c.tagName));
    return {
      id, ...describeEffect(id),
      bypassed: !!bypass && bypass.textContent?.trim() !== 'false',
      parameters: text(e, 'Parameters').split(/\s+/).filter(Boolean).map(Number),
    };
  });
}

/** Null means "this format does not tell", which is different from "no effects". */
export async function readGearFx(file: Uint8Array): Promise<GearFx | null> {
  if (file[0] !== 0x50 || file[1] !== 0x4b) return null;
  const xml = await readZipEntry(file, 'Content/score.gpif');
  if (!xml) return null;
  const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
  const masterTrack = child(root, 'MasterTrack');
  const byId = new Map([...(child(root, 'Tracks')?.children ?? [])].map(t => [t.getAttribute('id'), t]));
  const tracks = text(masterTrack, 'Tracks').split(/\s+/).map(id => {
    const sounds = child(byId.get(id), 'Sounds');
    return [...(sounds?.children ?? [])].map(s => ({
      name: text(s, 'Name'), path: text(s, 'Path'),
      program: Number(text(child(s, 'MIDI'), 'Program') || NaN),
      effects: readChain(child(s, 'RSE')),
    })).map(s => ({ ...s, program: Number.isNaN(s.program) ? null : s.program }));
  });
  return { tracks, master: readChain(child(masterTrack, 'RSE')) };
}
