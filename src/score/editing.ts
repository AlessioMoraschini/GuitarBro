import * as alphaTab from '@coderline/alphatab';
import { classifyCurve } from '../core/expression';
import type { Fretted } from '../core/fretting';
import { splitTicks, type WrittenValue } from '../core/quantize';
import { QUARTER, type BarSpan, type QuantBeat } from '../core/types';

const { model } = alphaTab;
type Score = alphaTab.model.Score;
type Staff = alphaTab.model.Staff;
type Bar = alphaTab.model.Bar;
type Beat = alphaTab.model.Beat;
type Note = alphaTab.model.Note;

export interface Edit { apply(): void; revert(): void }
export const combine = (...edits: Edit[]): Edit => ({
  apply: () => edits.forEach(e => e.apply()),
  revert: () => [...edits].reverse().forEach(e => e.revert()),
});

export class History {
  private done: Edit[] = [];
  private undone: Edit[] = [];
  run(edit: Edit) { edit.apply(); this.done.push(edit); this.undone = []; }
  undo() { const e = this.done.pop(); if (e) { e.revert(); this.undone.push(e); } return !!e; }
  redo() { const e = this.undone.pop(); if (e) { e.apply(); this.done.push(e); } return !!e; }
  clear() { this.done = []; this.undone = []; }
  get canUndo() { return this.done.length > 0; }
  get canRedo() { return this.undone.length > 0; }
}

export const setProps = <T extends object>(target: T, values: Partial<T>): Edit => {
  const old = Object.fromEntries(Object.keys(values).map(k => [k, target[k as keyof T]])) as Partial<T>;
  return { apply: () => void Object.assign(target, values), revert: () => void Object.assign(target, old) };
};

/**
 * Gives every part of the score its own id. alphaTab restarts its counters with each score it reads, so
 * what is added later can repeat ids in use, and a saved file would then mix the bars that share one.
 */
export function uniqueIds(score: Score) {
  const bars = score.tracks.flatMap(t => t.staves).flatMap(s => s.bars), voices = bars.flatMap(b => b.voices), beats = voices.flatMap(v => v.beats);
  for (const list of [bars, voices, beats, beats.flatMap(b => b.notes)] as { id: number }[][]) {
    const seen = new Set<number>();
    let next = list.reduce((m, x) => Math.max(m, x.id), -1) + 1;
    for (const x of list) {
      if (seen.has(x.id)) x.id = next++;
      seen.add(x.id);
    }
  }
}

/** Bars with more music than their time signature holds: the playhead jumps back and forth there. */
export const overfullBars = (score: Score) => score.masterBars.filter(m => !m.isAnacrusis && score.tracks.flatMap(t => t.staves)
  .some(s => s.bars[m.index].voices.some(v => v.beats.length > 1 && v.beats.reduce((n, b) => n + b.displayDuration, 0) > m.calculateDuration() + 1))).length;

export const renameTrack = (track: alphaTab.model.Track, name: string): Edit => setProps(track, { name, shortName: name.slice(0, 10) });

/** Open string pitches as they sound, lowest string first (alphaTab stores them highest first). */
export const openStrings = (staff: Staff) => [...staff.tuning].reverse().map(p => p + staff.capo);
export const isWritable = (staff: Staff) => staff.isStringed && !staff.isPercussion;
export const isFullBarRest = (beat: Beat) => beat.isRest && beat.voice.beats.length === 1;
export const beatTicks = (beat: Beat) => (isFullBarRest(beat) ? barTicks(beat.voice.bar) : beat.playbackDuration);
export const barTicks = (bar: Bar) => bar.masterBar.calculateDuration();
const pulse = (bar: Bar) => {
  const { timeSignatureNumerator: n, timeSignatureDenominator: d } = bar.masterBar;
  return d >= 8 && n % 3 === 0 && n > 3 ? (QUARTER * 4 * 3) / d : QUARTER;
};
export const barSpan = (bar: Bar, start: number): BarSpan => ({ start, ticks: barTicks(bar), beatTicks: pulse(bar) });

export function newBeat(value: WrittenValue): Beat {
  const beat = new model.Beat();
  beat.isEmpty = false;
  beat.duration = value.duration as alphaTab.model.Duration;
  beat.dots = value.dots;
  return beat;
}
const rests = (position: number, ticks: number, bar: Bar) => splitTicks(position, ticks, pulse(bar))?.map(newBeat) ?? null;

/** Swaps the content of a bar; other voices are blanked because the new content is the whole bar. */
function replaceBeats(bar: Bar, beats: Beat[], keepVoice: Beat['voice'] | null = null): Edit {
  const target = keepVoice ?? bar.voices[0];
  const before = bar.voices.map(v => v.beats);
  const after = bar.voices.map(v => {
    if (v === target) return beats;
    if (keepVoice || v.isEmpty) return v.beats;
    return [new model.Beat()].map(b => { b.isEmpty = true; return b; });
  });
  const put = (sets: Beat[][]) => bar.voices.forEach((v, i) => {
    v.beats = [];
    sets[i].forEach(b => v.addBeat(b));
  });
  return { apply: () => put(after), revert: () => put(before) };
}

/** Changes a beat's length keeping the bar exact: following beats are eaten, or rests fill the gap. */
export function resizeBeat(beat: Beat, value: WrittenValue): Edit | null {
  const bar = beat.voice.bar;
  const list = beat.voice.beats;
  const at = list.indexOf(beat);
  const position = isFullBarRest(beat) ? 0 : beat.playbackStart;
  const room = barTicks(bar) - position;
  const length = value.ticks;
  if (beat.hasTuplet || length > room) return null;
  let gap = beatTicks(beat) - length;
  let next = at + 1;
  while (gap < 0 && next < list.length) gap += beatTicks(list[next++]);
  if (gap < 0) return null;
  const filler = gap ? rests(position + length, gap, bar) : [];
  if (!filler) return null;
  const beats = [...list.slice(0, at + 1), ...filler, ...list.slice(next)];
  return combine(
    setProps(beat, { duration: value.duration as alphaTab.model.Duration, dots: value.dots, isEmpty: false }),
    replaceBeats(bar, beats, beat.voice),
  );
}

export function setFret(beat: Beat, string: number, fret: number, value: WrittenValue): Edit {
  const existing = beat.getNoteOnString(string);
  if (existing) return setProps(existing, { fret, isTieDestination: false, isDead: false });
  const note = new model.Note();
  note.string = string;
  note.fret = fret;
  note.dynamics = beat.dynamics;
  const add: Edit = { apply: () => beat.addNote(note), revert: () => beat.removeNote(note) };
  const fit = isFullBarRest(beat) ? resizeBeat(beat, value) : null;
  return fit ? combine(fit, add) : combine(setProps(beat, { isEmpty: false }), add);
}

export const deleteNote = (note: Note): Edit => {
  const beat = note.beat;
  return { apply: () => beat.removeNote(note), revert: () => beat.addNote(note) };
};

export const toggleNote = (note: Note, key: 'isPalmMute' | 'isLetRing' | 'isDead' | 'isHammerPullOrigin' | 'isGhost') =>
  setProps(note, { [key]: !note[key] } as Partial<Note>);
export const toggleVibrato = (note: Note) =>
  setProps(note, { vibrato: note.vibrato ? model.VibratoType.None : model.VibratoType.Slight });
export function toggleBend(note: Note): Edit {
  const points = note.hasBend ? null : [new model.BendPoint(0, 0), new model.BendPoint(30, 4), new model.BendPoint(60, 4)];
  return bendTo(note, points);
}
const bendTo = (note: Note, points: alphaTab.model.BendPoint[] | null): Edit => {
  const max = points?.reduce((m, p) => (p.value > m.value ? p : m)) ?? null;
  return setProps(note, { bendPoints: points, maxBendPoint: max, bendType: points ? model.BendType.Custom : model.BendType.None });
};
export const setDynamics = (beat: Beat, level: number): Edit =>
  combine(setProps(beat, { dynamics: level }), ...beat.notes.map(n => setProps(n, { dynamics: level })));

export interface WrittenGroup { frets: Fretted[]; dynamic: number; durationMs: number }

/** Writes a recorded take: `bars[i]` replaces `targets[i]`, null leaves the bar as it was. */
export function writeTake(targets: Bar[], bars: (QuantBeat[] | null)[], groups: WrittenGroup[]): Edit {
  const edits: Edit[] = [];
  let previous: Beat | null = null;
  bars.forEach((content, i) => {
    if (!content) { previous = null; return; }
    const bar = targets[i];
    const beats = content.map(q => {
      const ticks = splitTicks(q.start, q.ticks, Infinity)![0];
      const beat = newBeat(ticks);
      const group = groups[q.group];
      if (group) beat.dynamics = group.dynamic;
      for (const n of q.notes) {
        const place = group?.frets.find(f => f.pitch === n.pitch);
        if (!place) continue;
        const note = new model.Note();
        note.string = place.string;
        note.fret = place.fret;
        note.dynamics = group.dynamic;
        note.isTieDestination = n.tied;
        const origin = n.legato ? previous?.getNoteOnString(place.string) : null;
        if (origin && origin.fret !== place.fret) origin.isHammerPullOrigin = true;
        const { bend, vibrato } = classifyCurve(n.curve, group.durationMs);
        if (bend) bendTo(note, bend.map(p => new model.BendPoint(p.offset, p.value))).apply();
        if (vibrato !== 'none') note.vibrato = vibrato === 'wide' ? model.VibratoType.Wide : model.VibratoType.Slight;
        beat.addNote(note);
      }
      previous = beat;
      return beat;
    });
    edits.push(replaceBeats(bar, beats));
  });
  return combine(...edits);
}

/** Adds an empty track taken from a one-track score with the same number of bars. */
export function appendTrack(score: Score, source: Score, name: string): Edit {
  const track = source.tracks[0];
  track.name = name;
  track.shortName = name.slice(0, 10);
  const used = score.tracks.flatMap(t => [t.playbackInfo.primaryChannel, t.playbackInfo.secondaryChannel]);
  const free = (after: number) => (after + 1 === 9 ? 10 : after + 1); // channel 10 is for drums
  track.playbackInfo.primaryChannel = free(Math.max(-1, ...used));
  track.playbackInfo.secondaryChannel = free(track.playbackInfo.primaryChannel);
  const model0 = score.tracks[0]?.staves[0];
  track.staves[0].bars.forEach((bar, i) => {
    if (!model0) return;
    bar.keySignature = model0.bars[i].keySignature;
    bar.keySignatureType = model0.bars[i].keySignatureType;
  });
  return { apply: () => score.addTrack(track), revert: () => void score.tracks.pop() };
}

/** Appends empty bars that continue the last one. Undo removes them. */
export function appendBars(score: Score, count: number): Edit {
  const from = score.masterBars.length;
  const apply = () => {
    for (let i = 0; i < count; i++) {
      const last = score.masterBars[score.masterBars.length - 1];
      const master = new model.MasterBar();
      master.timeSignatureNumerator = last.timeSignatureNumerator;
      master.timeSignatureDenominator = last.timeSignatureDenominator;
      master.timeSignatureCommon = last.timeSignatureCommon;
      score.addMasterBar(master);
      for (const staff of score.tracks.flatMap(t => t.staves)) {
        const model0 = staff.bars[staff.bars.length - 1];
        const bar = new model.Bar();
        bar.clef = model0.clef;
        bar.clefOttava = model0.clefOttava;
        bar.keySignature = model0.keySignature;
        bar.keySignatureType = model0.keySignatureType;
        staff.addBar(bar);
        for (let v = 0; v < model0.voices.length; v++) {
          const voice = new model.Voice();
          bar.addVoice(voice);
          const beat = new model.Beat();
          beat.isEmpty = v > 0;
          beat.duration = model.Duration.Whole;
          voice.addBeat(beat);
        }
      }
    }
  };
  const revert = () => {
    score.masterBars.length = from;
    score.masterBars[from - 1].nextMasterBar = null;
    for (const staff of score.tracks.flatMap(t => t.staves)) {
      staff.bars.length = from;
      staff.bars[from - 1].nextBar = null;
    }
    score.rebuildRepeatGroups();
  };
  return { apply, revert };
}
