import * as alphaTab from '@coderline/alphatab';
import { movePoints, perform, point, tidy, type BarTime, type Pass, type Point } from '../core/automation';
import { STUDIO, studioGroup } from '../core/instruments';
import { SOUND_GROUPS } from '../core/sounds';
import { combine, setProps, type Edit } from './editing';

const { AutomationType } = alphaTab.model;
type Score = alphaTab.model.Score;
type Track = alphaTab.model.Track;

/**
 * Everything about the sound of a song that alphaTab does not keep: instruments, pedals, amps and
 * automations. It lives beside the score and is written back into the saved file.
 */
export interface Effect { id: string; bypassed: boolean; parameters: number[]; /** As found in the file, to keep what is not understood. */ xml?: string }
export interface Sound { key: number; name: string; path: string; role: string; program: number; bank: number; patch: string | null; /** Null is an empty slot. */ effects: (Effect | null)[]; xml?: string }
export interface TrackRack {
  sounds: Sound[];
  /** Values are sound keys. */ changes: Point[];
  volume: Point[]; pan: Point[]; // 0..1
  /** Automations switched off in the file, and the values used in their place. */ off: string[]; fixedVolume?: number; fixedPan?: number;
  /** Played by Guitar Pro with its studio sounds, not plain MIDI. */ studio: boolean;
  stripXml?: string;
}
export type GpVersion = 'midi' | '7' | '8';
export interface Rack {
  /** The version of the opened file as written in it, if it is one that says so. */ source: string | null;
  version: GpVersion;
  tracks: TrackRack[];
  master: { effects: (Effect | null)[]; volume: Point[]; pan: Point[]; off: string[]; xml?: string };
}
export const VOLUME = 'DSPParam_12', PAN = 'DSPParam_11', MASTER_VOLUME = 'DSPParam_00', MASTER_PAN = 'DSPParam_01';

const KINDS: [RegExp, string][] = [
  [/^A\d|Combo|Stack/, 'amp'], [/Overdrive|Distortion|Fuzz/, 'drive'], [/Reverb/, 'reverb'], [/Delay|Echo/, 'delay'],
  [/Chorus|Flanger|Phaser|Modulation|Tremolo|Vibrato|Pitch/, 'modulation'], [/Eq/i, 'eq'], [/Compressor|Dynamic|Gate|Limiter/, 'dynamics'], [/Wah/, 'wah'], [/Volume/, 'volume'],
];
const NAMES: Record<string, string> = { E30_EqGEq: 'Guitar EQ', E31_EqBEq: 'Bass EQ', M08_GraphicEQ10Band: 'Graphic EQ, 10 bands', M09_GraphicEQ15Band: 'Graphic EQ, 15 bands' };
export function describeEffect(id: string): { kind: string; name: string } {
  const words = id.replace(/^[A-Z]\d+_/, '').replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2');
  return { kind: KINDS.find(([r]) => r.test(id))?.[1] ?? 'other', name: NAMES[id] ?? words.replace(/^(\w+) (.+ \1)$/, '$2') };
}

/**
 * Effects that can be added, with neutral or factory-like positions. Only those whose number of
 * controls was seen in real files: a wrong number could make a file unreadable.
 */
export const EFFECTS: Record<string, number[]> = {
  A01_ComboTop30: [0.8, 0.5, 0.8, 0.7, 0.25, 0.2, 0, 0], A04_ComboEddie: [0, 0.45, 1, 0, 0.25, 0.3, 0.7], A05_StackBritishVintage: [0.85, 0.67, 0.36, 0.66, 0.58],
  A06_StackBritishStack: [1, 0.7, 0.5, 0.5, 0.6, 0.5, 0.9, 0], A10_StackClassic: [0.5, 0, 0, 0.6, 0.5, 0.5, 0.5, 0.6], A11_StackAural: [1, 0.8, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 1, 1],
  A14_LightBritishLight: [1, 0.7, 0.6, 0.5, 0.4, 0.4, 0.3, 0],
  E01_OverdriveBlues: [0.2, 0.4, 0.8], E03_OverdriveScreamer: [0.8, 0.5, 0.8], E15_ChorusEnsemble: [0.25, 0.75, 0.3], E18_FlangerMistress: [0.25, 0.75, 0.5],
  E27_CompressorSorr: [0.5, 0.6], E30_EqGEq: Array(8).fill(0.5), E31_EqBEq: Array(8).fill(0.5), E33_WahAutoWah: [0.2, 0.3, 0.3],
  M01_StudioReverbHallConcertHall: [1, 0.5, 0.1, 0, 0.5, 0], M03_StudioReverbRoomStudioA: [1, 0.3, 0.3, 0.4, 0.3], M04_StudioReverbRoomAmbience: [1, 0.3, 0.4, 0.5, 0.2],
  M05_StudioReverbPlatePercussive: [1, 0.2, 0.3, 0.5, 0.5], M06_DynamicAnalogDynamic: [0.4, 0.2, 0.4, 0.4, 0.6, 0.4, 0.7, 0.5], M07_DynamicClassicDynamic: [0.4, 0.5, 0.6],
  M08_GraphicEQ10Band: [0, 0, ...Array(11).fill(0.5)], M12_DelayDigitalDelay: [0.4, 0.4, 0.3], M13_ModulationDigitalChorus: [0.25, 0.5, 0.5, 0.3], M14_ModulationDigitalFlanger: [0.35, 0.75, 0.75, 0.7],
};
/** Guitar Pro has six slots on a sound. */
export const SLOTS = 6;

let keys = 0;
export const nextKey = () => ++keys;
const gmName = (program: number) => SOUND_GROUPS[program >> 3]?.[1][program & 7] ?? `Sound ${program}`;
export const midiSound = (program: number, bank = 0): Sound => ({ key: nextKey(), name: gmName(program), path: `Midi/${program}`, role: 'User', program, bank, patch: null, effects: [] });

const beatsOf = (t: Track) => t.staves.flatMap(s => s.bars).flatMap(b => b.voices).flatMap(v => v.beats);
const share = (v: number) => Math.max(0, Math.min(1, v / 16));

/** Formats without studio sounds: MIDI instruments, and the mix changes written on the beats. */
export function rackOfTrack(t: Track): TrackRack {
  const info = t.playbackInfo, first = midiSound(info.program, info.bank);
  const rack: TrackRack = { sounds: [first], changes: [point(0, 0, first.key)], volume: [point(0, 0, share(info.volume))], pan: [point(0, 0, share(info.balance))], off: [], studio: false };
  let bank = info.bank;
  for (const b of beatsOf(t)) for (const a of b.automations) {
    const bar = b.voice.bar.index, ratio = a.ratioPosition || b.playbackStart / b.voice.bar.masterBar.calculateDuration();
    if (a.type === AutomationType.Volume) rack.volume.push(point(bar, ratio, share(a.value)));
    if (a.type === AutomationType.Balance) rack.pan.push(point(bar, ratio, share(a.value)));
    if (a.type === AutomationType.Bank) bank = a.value;
    if (a.type === AutomationType.Instrument) {
      let sound = rack.sounds.find(s => s.program === a.value && s.bank === bank);
      if (!sound) rack.sounds.push(sound = midiSound(a.value, bank));
      if (rack.changes[rack.changes.length - 1].value !== sound.key) rack.changes.push(point(bar, ratio, sound.key));
    }
  }
  return Object.assign(rack, { changes: tidy(rack.changes), volume: tidy(rack.volume), pan: tidy(rack.pan) });
}
export const rackOf = (score: Score, source: string | null = null): Rack => ({
  source, version: source ? 'midi' : '7', tracks: score.tracks.map(rackOfTrack), master: { effects: [], volume: [point(0, 0, 0.7)], pan: [point(0, 0, 0.5)], off: [] },
});

/** Where the fader of a track stands at the start. */
export const levelOf = (r: TrackRack) => (r.off.includes(VOLUME) ? r.fixedVolume ?? r.volume[0].value : r.volume[0].value);

/** The rack is in charge: alphaTab must not play or save its own, poorer copy. */
export function takeOver(score: Score, rack: Rack) {
  score.tracks.forEach((t, i) => {
    for (const b of beatsOf(t)) if (b.automations.length) b.automations = b.automations.filter(a => a.type === AutomationType.Tempo || a.type === AutomationType.SyncPoint);
    const r = rack.tracks[i], first = r && soundAt(r, 0);
    if (first) Object.assign(t.playbackInfo, { program: first.program, bank: first.bank, volume: levelOf(r) * 16, balance: (r.off.includes(PAN) ? r.fixedPan ?? 0.5 : r.pan[0].value) * 16 });
  });
}

/** The sound in use when a bar begins. */
export function soundAt(r: TrackRack, bar: number, ratio = 0): Sound {
  const p = r.changes.filter(c => c.bar < bar || (c.bar === bar && c.ratio <= ratio + 1e-4)).pop() ?? r.changes[0];
  return r.sounds.find(s => s.key === p?.value) ?? r.sounds[0];
}

// ---------- edits ----------
export const setEffects = (owner: { effects: (Effect | null)[] }, effects: (Effect | null)[]): Edit => setProps(owner, { effects });
export const changeEffect = (owner: { effects: (Effect | null)[] }, at: number, change: Partial<Effect>) => setEffects(owner, owner.effects.map((e, i) => (i === at && e ? { ...e, ...change } : e)));
/** Free slots stay at the end, as Guitar Pro writes them. */
export const addEffect = (owner: { effects: (Effect | null)[] }, id: string, parameters: number[]) => setEffects(owner, [...owner.effects.filter(Boolean), { id, bypassed: false, parameters: [...parameters] }]);
export const removeEffect = (owner: { effects: (Effect | null)[] }, at: number) => setEffects(owner, owner.effects.filter((e, i) => e && i !== at));
export function moveEffect(owner: { effects: (Effect | null)[] }, at: number, by: number): Edit {
  const list = [...owner.effects];
  [list[at], list[at + by]] = [list[at + by], list[at]];
  return setEffects(owner, list);
}

/** Another MIDI instrument. The pedals of a studio sound stay with it. */
export const setProgram = (r: TrackRack, sound: Sound, program: number): Edit => combine(
  setProps(sound, { program, bank: 0, ...(sound.patch ? {} : { name: gmName(program), path: `Midi/${program}` }) }), setProps(r, { sounds: [...r.sounds] }));
export function setStudio(r: TrackRack, sound: Sound, id: string): Edit {
  const group = studioGroup(id);
  if (!group) return setProps(r, {});
  const near = sound.program >= group.range[0] && sound.program <= group.range[1];
  const kept = sound.patch !== null && studioGroup(sound.patch) === group;
  return combine(setProps(sound, { patch: id, program: near ? sound.program : group.program, bank: 0, ...(kept ? {} : { path: group.path, name: group.sets[id] }) }), setProps(r, { studio: true }));
}
/** A new sound starts as a copy, so its pedals can be changed on their own. */
export function copySound(r: TrackRack, sound: Sound): { edit: Edit; sound: Sound } {
  let n = 2;
  const base = sound.name.replace(/ \d+$/, '');
  while (r.sounds.some(s => s.name === `${base} ${n}`)) n++;
  const made: Sound = { ...sound, key: nextKey(), name: `${base} ${n}`, role: 'User' };
  return { sound: made, edit: setProps(r, { sounds: [...r.sounds, made] }) };
}
export const removeSound = (r: TrackRack, sound: Sound): Edit => {
  const sounds = r.sounds.filter(s => s !== sound), changes = r.changes.filter(c => c.value !== sound.key);
  if (!changes.length || changes[0].bar || changes[0].ratio) changes.unshift(point(0, 0, changes[0]?.value ?? sounds[0].key));
  return setProps(r, { sounds, changes });
};
/** The studio sound Guitar Pro would most likely use for a MIDI one. */
export const studioFor = (program: number) => STUDIO.find(g => program >= g.range[0] && program <= g.range[1]);

type Lane = 'volume' | 'pan' | 'changes';
/** Touching a lane that was switched off in the file switches it on. */
export const setLane = (r: TrackRack, lane: Lane, points: Point[]): Edit =>
  setProps(r, { [lane]: points, off: r.off.filter(o => o !== (lane === 'volume' ? VOLUME : lane === 'pan' ? PAN : '')) } as Partial<TrackRack>);
export const setMasterLane = (rack: Rack, lane: 'volume' | 'pan', points: Point[]): Edit =>
  setProps(rack.master, { [lane]: points, off: rack.master.off.filter(o => o !== (lane === 'volume' ? MASTER_VOLUME : MASTER_PAN)) });

export const moveRack = (rack: Rack, move: (bar: number, ratio: number) => { bar: number; ratio: number }): Edit => combine(
  ...rack.tracks.map(t => setProps(t, { changes: movePoints(t.changes, move), volume: movePoints(t.volume, move), pan: movePoints(t.pan, move) })),
  setProps(rack.master, { volume: movePoints(rack.master.volume, move), pan: movePoints(rack.master.pan, move) }),
);
export const addTrackRack = (rack: Rack, track: Track): Edit => {
  const added = rackOfTrack(track), { tracks } = rack;
  return setProps(rack, { tracks: [...tracks, added] });
};

// ---------- playback ----------
export const barTimes = (score: Score): BarTime[] => score.masterBars.map(m => ({ start: m.start, ticks: m.calculateDuration() }));

/** Writes the automations into the MIDI the player is about to load. */
export function playAutomations(midi: alphaTab.midi.MidiFile, score: Score, rack: Rack, passes: Pass[]) {
  const { ControlChangeEvent, ProgramChangeEvent, ControllerType } = alphaTab.midi, bars = barTimes(score);
  // the player has no master fader to move: every track follows it through its expression control
  const glides = rack.master.off.includes(MASTER_VOLUME) ? [] : rack.master.volume, loudest = Math.max(0.01, ...glides.map(p => p.value)), fade = perform(glides, bars, passes, 1);
  score.tracks.forEach((t, i) => {
    const r = rack.tracks[i];
    if (!r) return;
    const channels = new Set([t.playbackInfo.primaryChannel, t.playbackInfo.secondaryChannel]);
    const send = (controller: alphaTab.midi.ControllerType, points: Point[], off: string) => {
      if (r.off.includes(off)) return;
      for (const { tick, value } of perform(points, bars, passes, 0.5)) for (const c of channels) midi.addEvent(new ControlChangeEvent(i, tick, c, controller, Math.max(0, Math.min(127, Math.round(value * 128)))));
    };
    send(ControllerType.VolumeCoarse, r.volume, VOLUME);
    if (glides.length > 1) for (const { tick, value } of fade) for (const c of channels) midi.addEvent(new ControlChangeEvent(i, tick, c, ControllerType.ExpressionControllerCoarse, Math.round((value / loudest) * 127)));
    send(ControllerType.PanCoarse, r.pan, PAN);
    if (t.staves.some(s => s.isPercussion)) return;
    for (const { tick, value } of perform(r.changes.map(c => ({ ...c, linear: false })), bars, passes, r.sounds[0].key)) {
      const s = r.sounds.find(x => x.key === value) ?? r.sounds[0];
      for (const c of channels) {
        midi.addEvent(new ControlChangeEvent(i, tick, c, ControllerType.BankSelectCoarse, (s.bank >> 7) & 127));
        midi.addEvent(new ProgramChangeEvent(i, tick, c, s.program));
      }
    }
  });
}
