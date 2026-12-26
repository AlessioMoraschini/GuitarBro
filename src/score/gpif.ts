import type * as alphaTab from '@coderline/alphatab';
import { point, tidy, type Point } from '../core/automation';
import { MASTER_PAN, MASTER_VOLUME, nextKey, PAN, VOLUME, type Effect, type Rack, type Sound, type TrackRack } from './rack';

/** Reads and writes what alphaTab leaves out of Guitar Pro 7 and 8 files: `Content/score.gpif` inside the .gp archive. */
const SCORE = 'Content/score.gpif';

// ---------- the archive ----------
interface Entry { name: string; method: number; crc: number; size: number; data: Uint8Array<ArrayBuffer> }
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const text = new TextDecoder();
const pipe = async (data: Uint8Array<ArrayBuffer>, through: CompressionStream | DecompressionStream) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(through)).arrayBuffer());

function readZip(file: Uint8Array): Entry[] {
  const v = view(file);
  let end = file.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return [];
  let p = v.getUint32(end + 16, true);
  return Array.from({ length: v.getUint16(end + 10, true) }, () => {
    const nameLength = v.getUint16(p + 28, true), local = v.getUint32(p + 42, true), packed = v.getUint32(p + 20, true);
    const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const e: Entry = { name: text.decode(file.subarray(p + 46, p + 46 + nameLength)), method: v.getUint16(p + 10, true), crc: v.getUint32(p + 16, true), size: v.getUint32(p + 24, true), data: file.slice(from, from + packed) };
    p += 46 + nameLength + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    return e;
  });
}
const content = async (e: Entry) => text.decode(e.method ? await pipe(e.data, new DecompressionStream('deflate-raw')) : e.data);

function crc32(data: Uint8Array) {
  let c = ~0;
  for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return ~c >>> 0;
}
async function pack(name: string, body: string): Promise<Entry> {
  const raw = new TextEncoder().encode(body) as Uint8Array<ArrayBuffer>;
  return { name, method: 8, crc: crc32(raw), size: raw.length, data: await pipe(raw, new CompressionStream('deflate-raw')) };
}
function writeZip(entries: Entry[]): Uint8Array<ArrayBuffer> {
  const names = entries.map(e => new TextEncoder().encode(e.name)), DATE = 0x21; // 1 January 1980
  const out = new Uint8Array(entries.reduce((n, e, i) => n + 76 + names[i].length * 2 + e.data.length, 22)), v = view(out), at: number[] = [];
  let p = 0;
  const fields = (e: Entry, i: number, o: number) => {
    v.setUint16(o, 20, true); v.setUint16(o + 4, e.method, true); v.setUint16(o + 8, DATE, true);
    v.setUint32(o + 10, e.crc, true); v.setUint32(o + 14, e.data.length, true); v.setUint32(o + 18, e.size, true); v.setUint16(o + 22, names[i].length, true);
  };
  entries.forEach((e, i) => { at[i] = p; v.setUint32(p, 0x04034b50, true); fields(e, i, p + 4); out.set(names[i], p + 30); out.set(e.data, p + 30 + names[i].length); p += 30 + names[i].length + e.data.length; });
  const start = p;
  entries.forEach((e, i) => { v.setUint32(p, 0x02014b50, true); v.setUint16(p + 4, 20, true); fields(e, i, p + 6); v.setUint32(p + 42, at[i], true); out.set(names[i], p + 46); p += 46 + names[i].length; });
  v.setUint32(p, 0x06054b50, true); v.setUint16(p + 8, entries.length, true); v.setUint16(p + 10, entries.length, true); v.setUint32(p + 12, p - start, true); v.setUint32(p + 16, start, true);
  return out;
}

// ---------- reading ----------
const child = (e: Element | null | undefined, tag: string) => [...(e?.children ?? [])].find(c => c.tagName === tag) ?? null;
const read = (e: Element | null | undefined, tag: string) => child(e, tag)?.textContent?.trim() ?? '';
const kids = (e: Element | null | undefined) => [...(e?.children ?? [])];
const numbers = (s: string) => s.split(/\s+/).filter(Boolean).map(Number);
const toXml = (e: Element) => new XMLSerializer().serializeToString(e);
const parse = (xml: string) => new DOMParser().parseFromString(xml, 'text/xml').documentElement;
const FADER = 'I01_VolumeAndPan'; // the last effect of the master holds its volume and pan
const BYPASS = /^bypass$/i; // written both as Bypass and ByPass

const readPoint = (a: Element, value: number): Point => ({
  bar: Number(read(a, 'Bar')) || 0, ratio: Number(read(a, 'Position')) || 0, value, linear: read(a, 'Linear') === 'true', visible: read(a, 'Visible') !== 'false',
  ...(read(a, 'Text') ? { text: read(a, 'Text') } : {}),
});
/** Always begins with a value at the start of the song. */
const lane = (owner: Element | null, type: string, start: number): Point[] => {
  const points = tidy(kids(child(owner, 'Automations')).filter(a => read(a, 'Type') === type).map(a => readPoint(a, Number(read(a, 'Value')) || 0)));
  if (!points.length || points[0].bar || points[0].ratio) points.unshift(point(0, 0, points[0]?.value ?? start));
  return points;
};
const bypassed = (e: Element | null) => read(e, 'ByPassedAutomations').split(/\s+/).filter(Boolean);
const readEffect = (e: Element): Effect | null => {
  const id = e.getAttribute('id'), off = kids(e).find(c => BYPASS.test(c.tagName));
  return id ? { id, bypassed: !!off && off.textContent?.trim() !== 'false', parameters: numbers(read(e, 'Parameters')), xml: toXml(e) } : null;
};
const soundId = (s: { path: string; name: string; role: string }) => `${s.path};${s.name};${s.role}`;

function readTrack(t: Element): TrackRack | null {
  const strip = child(child(t, 'RSE'), 'ChannelStrip'), values = numbers(read(strip, 'Parameters'));
  const sounds: Sound[] = kids(child(t, 'Sounds')).map(s => {
    const midi = child(s, 'MIDI'), rse = child(s, 'RSE');
    return {
      key: nextKey(), name: read(s, 'Name'), path: read(s, 'Path'), role: read(s, 'Role'), program: Number(read(midi, 'Program')) || 0,
      bank: ((Number(read(midi, 'MSB')) & 127) << 7) | Number(read(midi, 'LSB')), patch: read(rse, 'SoundbankPatch') || null, effects: kids(child(rse, 'EffectChain')).map(readEffect), xml: toXml(s),
    };
  });
  if (!sounds.length) return null;
  const changes = tidy(kids(child(t, 'Automations')).filter(a => read(a, 'Type') === 'Sound').flatMap(a => {
    const sound = sounds.find(s => soundId(s) === read(a, 'Value'));
    return sound ? [readPoint(a, sound.key)] : [];
  }));
  if (!changes.length || changes[0].bar || changes[0].ratio) changes.unshift(point(0, 0, sounds[0].key));
  const off = bypassed(strip);
  return {
    ...(off.includes(VOLUME) ? { fixedVolume: values[12] } : {}), ...(off.includes(PAN) ? { fixedPan: values[11] } : {}),
    sounds, changes, volume: lane(strip, VOLUME, values[12] ?? 0.9), pan: lane(strip, PAN, values[11] ?? 0.5), off,
    studio: read(t, 'AudioEngineState') !== 'MIDI', ...(strip ? { stripXml: toXml(strip) } : {}),
  };
}

/** Null when the file is not a Guitar Pro 7 or 8 one. Files saved by early versions of this app have no studio part. */
export async function readRack(file: Uint8Array, fallback: Rack): Promise<Rack | null> {
  if (file[0] !== 0x50 || file[1] !== 0x4b) return null;
  const entry = readZip(file).find(e => e.name === SCORE);
  if (!entry) return null;
  const xml = await content(entry), root = parse(xml), masterTrack = child(root, 'MasterTrack'), rse = child(masterTrack, 'RSE');
  const byId = new Map(kids(child(root, 'Tracks')).map(t => [t.getAttribute('id'), t]));
  const effects = kids(child(rse, 'Master')).map(readEffect).filter(e => e?.id !== FADER), fader = child(rse, 'Master')?.querySelector(`[id=${FADER}]`) ?? null, level = numbers(read(fader, 'Parameters'));
  const source = read(root, 'GPVersion'), off = bypassed(fader);
  return {
    source, version: source.startsWith('8') && !xml.includes('<!-- Written by alphaTab') ? '8' : '7', // alphaTab always says 8
    tracks: read(masterTrack, 'Tracks').split(/\s+/).map((id, i) => { const t = byId.get(id); return (t && readTrack(t)) || fallback.tracks[i]; }).slice(0, fallback.tracks.length),
    master: { effects, volume: lane(fader, MASTER_VOLUME, level[0] ?? 0.7), pan: lane(fader, MASTER_PAN, level[1] ?? 0.5), off, ...(rse ? { xml: toXml(rse) } : {}) },
  };
}

// ---------- writing ----------
type Doc = XMLDocument;
const make = (doc: Doc, tag: string, body?: string | Node[], cdata = false) => {
  const e = doc.createElement(tag);
  if (typeof body === 'string') e.append(cdata ? doc.createCDATASection(body) : body); else if (body) e.append(...body);
  return e;
};
const put = (doc: Doc, owner: Element, tag: string, body: string) => { const e = child(owner, tag) ?? owner.appendChild(doc.createElement(tag)); e.textContent = body; return e; };
const short = (n: number) => String(Math.round(n * 1e6) / 1e6);
const own = (doc: Doc, xml: string) => doc.importNode(parse(xml), true) as Element;

const automation = (doc: Doc, type: string, p: Point, value: string, cdata = false) => make(doc, 'Automation', [
  make(doc, 'Type', type), make(doc, 'Linear', String(p.linear)), make(doc, 'Bar', String(p.bar)), make(doc, 'Position', short(p.ratio)), make(doc, 'Visible', String(p.visible)),
  ...(p.text ? [make(doc, 'Text', p.text, true)] : []), make(doc, 'Value', value, cdata)]);

/** Replaces the automations of the given kinds and leaves the others alone. */
function putLanes(doc: Doc, owner: Element, lanes: Record<string, Point[]>, off: string[]) {
  let list = child(owner, 'Automations');
  if (!list) owner.append(list = doc.createElement('Automations'));
  for (const a of kids(list)) if (read(a, 'Type') in lanes) a.remove();
  for (const [type, points] of Object.entries(lanes)) list.append(...points.map(p => automation(doc, type, p, short(p.value))));
  child(owner, 'ByPassedAutomations')?.remove();
  if (off.length) list.before(make(doc, 'ByPassedAutomations', off.join(' ')));
}

function effectNode(doc: Doc, e: Effect | null): Element {
  if (!e) return doc.createElement('Effect');
  const node = e.xml ? own(doc, e.xml) : doc.createElement('Effect');
  node.setAttribute('id', e.id);
  const parameters = put(doc, node, 'Parameters', e.parameters.map(short).join(' ')), old = kids(node).filter(c => BYPASS.test(c.tagName));
  if (!e.bypassed) old.forEach(o => o.remove());
  else if (!old.length) parameters.before(doc.createElement('ByPass'));
  return node;
}

function soundNode(doc: Doc, s: Sound): Element {
  const node = s.xml ? own(doc, s.xml) : make(doc, 'Sound', ['Name', 'Label', 'Path', 'Role', 'MIDI'].map(t => doc.createElement(t)));
  if (read(node, 'Name') !== s.name) for (const tag of ['Name', 'Label']) put(doc, node, tag, '').append(doc.createCDATASection(s.name));
  put(doc, node, 'Path', s.path);
  put(doc, node, 'Role', s.role);
  const midi = child(node, 'MIDI') ?? node.appendChild(doc.createElement('MIDI'));
  put(doc, midi, 'LSB', String(s.bank & 127)); put(doc, midi, 'MSB', String((s.bank >> 7) & 127)); put(doc, midi, 'Program', String(s.program));
  let rse = child(node, 'RSE');
  if (!s.patch && !s.effects.some(Boolean) && !rse) return node;
  rse ??= node.appendChild(doc.createElement('RSE'));
  if (s.patch) { const patch = child(rse, 'SoundbankPatch'); if (patch) patch.textContent = s.patch; else rse.prepend(make(doc, 'SoundbankPatch', s.patch)); }
  const chain = child(rse, 'EffectChain') ?? rse.appendChild(doc.createElement('EffectChain'));
  chain.replaceChildren(...s.effects.map(e => effectNode(doc, e)));
  return node;
}

function writeTrack(doc: Doc, node: Element, r: TrackRack, studio: boolean) {
  const names = new Set<string>();
  const sounds = r.sounds.map(s => { let name = s.name, n = 2; while (names.has(soundId({ ...s, name }))) name = `${s.name} ${n++}`; names.add(soundId({ ...s, name })); return { ...s, name }; });
  const rse = child(node, 'RSE') ?? node.appendChild(doc.createElement('RSE')), exported = child(rse, 'ChannelStrip');
  const strip = r.stripXml ? own(doc, r.stripXml) : exported ?? doc.createElement('ChannelStrip');
  if (strip !== exported) { if (exported) exported.replaceWith(strip); else rse.prepend(strip); }
  const values = numbers(read(strip, 'Parameters'));
  while (values.length < 16) values.push(0.5);
  if (!r.off.includes(PAN)) values[11] = r.pan[0].value;
  if (!r.off.includes(VOLUME)) values[12] = r.volume[0].value;
  put(doc, strip, 'Parameters', values.map(short).join(' '));
  putLanes(doc, strip, { [PAN]: r.pan, [VOLUME]: r.volume }, r.off);

  const list = make(doc, 'Sounds', sounds.map(s => soundNode(doc, s))), old = child(node, 'Sounds');
  if (old) old.replaceWith(list); else node.append(list);
  const automations = child(node, 'Automations') ?? node.appendChild(doc.createElement('Automations'));
  for (const a of kids(automations)) if (read(a, 'Type') === 'Sound') a.remove(); // sustain pedals stay
  automations.prepend(...r.changes.flatMap(c => { const s = sounds.find(x => x.key === c.value); return s ? [automation(doc, 'Sound', { ...c, linear: false }, soundId(s), true)] : []; }));
  put(doc, node, 'AudioEngineState', r.studio && studio ? 'RSE' : 'MIDI');
}

/** Puts the rack into a .gp file made by alphaTab, whose exporter knows nothing about it. */
export async function writeRack(file: Uint8Array, score: alphaTab.model.Score, rack: Rack): Promise<Uint8Array<ArrayBuffer>> {
  const entries = readZip(file), at = entries.findIndex(e => e.name === SCORE);
  const doc = new DOMParser().parseFromString(await content(entries[at]), 'text/xml'), root = doc.documentElement;
  if (rack.version !== '8') { // the header of Guitar Pro 7.6: version 8 opens it too
    put(doc, root, 'GPVersion', '7.6.0');
    const revision = put(doc, root, 'GPRevision', '12025');
    revision.setAttribute('required', '12021'); revision.setAttribute('recommended', '12023');
    const encoding = child(root, 'Encoding');
    if (encoding) put(doc, encoding, 'EncodingDescription', 'GP7');
  } else for (const n of [...(child(root, 'Encoding')?.childNodes ?? [])]) if (n.nodeType === 8) n.remove();
  kids(child(root, 'Tracks')).forEach((t, i) => { if (rack.tracks[i]) writeTrack(doc, t, rack.tracks[i], rack.version !== 'midi'); });

  const master = child(root, 'MasterTrack')!, tempo = kids(child(master, 'Automations')).filter(a => read(a, 'Type') === 'Tempo');
  // the exporter drops the decimals, and writes one more when the first bar has none
  const extra = score.masterBars[0].tempoAutomations.length ? 0 : 1;
  score.masterBars.flatMap(m => m.tempoAutomations).forEach((a, i) => { if (tempo[i + extra]) put(doc, tempo[i + extra], 'Value', `${short(a.value)} 2`); });
  if (rack.master.xml || rack.master.effects.length || rack.master.volume.length > 1 || rack.master.pan.length > 1) {
    const rse = rack.master.xml ? own(doc, rack.master.xml) : doc.createElement('RSE'), chain = child(rse, 'Master') ?? rse.appendChild(doc.createElement('Master'));
    const fader = kids(chain).find(e => e.getAttribute('id') === FADER) ?? doc.createElement('Effect'), { volume, pan, off } = rack.master, level = numbers(read(fader, 'Parameters'));
    fader.setAttribute('id', FADER);
    put(doc, fader, 'Parameters', [off.includes(MASTER_VOLUME) ? level[0] : volume[0].value, off.includes(MASTER_PAN) ? level[1] : pan[0].value].map(short).join(' '));
    chain.replaceChildren(...rack.master.effects.map(e => effectNode(doc, e)), fader);
    putLanes(doc, fader, { [MASTER_VOLUME]: rack.master.volume, [MASTER_PAN]: rack.master.pan }, rack.master.off);
    child(master, 'RSE')?.remove();
    master.append(rse);
  }
  const body = new XMLSerializer().serializeToString(doc);
  entries[at] = await pack(SCORE, body.startsWith('<?xml') ? body : `<?xml version="1.0" encoding="utf-8"?>${body}`);
  return writeZip(entries);
}
