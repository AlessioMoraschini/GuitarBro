import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { movePoints, perform, point, tidy, valueAt, withPoint, type Pass } from '../src/core/automation';
import { STUDIO, STUDIO_DRUMS } from '../src/core/instruments';
import { History } from '../src/score/editing';
import { setMeter } from '../src/score/measures';
import { addEffect, addTrackRack, barTimes, changeEffect, copySound, describeEffect, EFFECTS, moveEffect, moveRack, playAutomations, rackOf, removeEffect, removeSound, setLane, setProgram, setStudio, soundAt, takeOver } from '../src/score/rack';
import { RIFF } from './riff';

const settings = new alphaTab.Settings();
const load = (tex: string) => alphaTab.importer.ScoreLoader.loadAlphaTex(tex, settings);
const open = (tex = RIFF) => { const score = load(tex), rack = rackOf(score); takeOver(score, rack); score.finish(settings); return { score, rack, h: new History() }; };
const bars = Array.from({ length: 4 }, (_, i) => ({ start: i * 3840, ticks: 3840 }));
const straight: Pass[] = bars.map((b, bar) => ({ ...b, bar }));

describe('automations', () => {
  it('hold, or glide to the next change', () => {
    const p = [point(0, 0, 0.2), point(1, 0, 0.4, true), point(3, 0, 0.8)];
    expect([0, 3839, 3840, 7680, 11520, 14000].map(t => +valueAt(p, bars, t, 0).toFixed(2))).toEqual([0.2, 0.2, 0.4, 0.6, 0.8, 0.8]);
  });
  it('keep song order and one change per moment', () => {
    expect(tidy([point(1, 0.5, 3), point(0, 0, 1), point(1, 0.5, 4)]).map(p => p.value)).toEqual([1, 4]);
    expect(withPoint([point(0, 0, 1), point(1, 0, 2)], point(1, 0, 5)).map(p => p.value)).toEqual([1, 5]);
  });
  it('are played again on a repeat, only where the value changes', () => {
    const p = [point(0, 0, 1), point(1, 0.5, 2)], repeated: Pass[] = [0, 1, 0, 1].map((bar, i) => ({ bar, start: i * 3840, ticks: 3840 }));
    expect(perform(p, bars, repeated, 0)).toEqual([{ tick: 0, value: 1 }, { tick: 5760, value: 2 }, { tick: 7680, value: 1 }, { tick: 13440, value: 2 }]);
  });
  it('glide in small steps across bars', () => {
    const e = perform([point(0, 0, 0), point(0, 0.5, 0, true), point(2, 0, 1)], bars, straight, 0);
    expect(e[0]).toEqual({ tick: 0, value: 0 }); expect(e.length).toBeGreaterThan(20); expect(e.at(-1)).toEqual({ tick: 7680, value: 1 });
    e.slice(1).forEach((x, i) => expect(x.value).toBeGreaterThan(e[i].value));
  });
  it('ignore bars that no longer exist', () => expect(perform([point(0, 0, 1), point(9, 0, 2)], bars, straight, 0)).toEqual([{ tick: 0, value: 1 }]));
  it('move with their bars', () => expect(movePoints([point(0, 0, 1), point(2, 0, 2)], (bar, ratio) => ({ bar: bar + 1, ratio })).map(p => p.bar)).toEqual([1, 3]));
});

describe('rack', () => {
  it('takes sound changes off the notes, so a new take cannot erase them', () => {
    const { score, rack } = open('\\track "A"\n\\staff {tabs}\n\\tuning E4 B3 G3 D3 A2 E2\n\\instrument 29\n0.6.1 | 0.6.2 0.6.2{instrument 30} | 0.6.1');
    expect(rack.tracks[0].sounds.map(s => s.program)).toEqual([29, 30]);
    expect(rack.tracks[0].changes.map(c => [c.bar, c.ratio])).toEqual([[0, 0], [1, 0.5]]);
    expect(soundAt(rack.tracks[0], 1).program).toBe(29); expect(soundAt(rack.tracks[0], 2).program).toBe(30);
    expect(score.tracks[0].staves[0].bars[1].voices[0].beats[1].automations).toEqual([]);
  });
  it('edits effects and undoes them', () => {
    const { rack, h } = open(), s = rack.tracks[0].sounds[0], ids = () => s.effects.map(e => `${e!.id}${e!.bypassed ? '-' : ''}`).join();
    h.run(addEffect(s, 'E03_OverdriveScreamer', EFFECTS.E03_OverdriveScreamer)); h.run(addEffect(s, 'E30_EqGEq', EFFECTS.E30_EqGEq));
    h.run(changeEffect(s, 0, { bypassed: true })); h.run(moveEffect(s, 0, 1));
    expect(ids()).toBe('E30_EqGEq,E03_OverdriveScreamer-');
    h.run(removeEffect(s, 0)); expect(ids()).toBe('E03_OverdriveScreamer-');
    for (let i = 0; i < 5; i++) h.undo();
    expect(s.effects).toEqual([]);
  });
  it('changes instrument, keeping a fitting MIDI sound', () => {
    const { rack, h } = open(), r = rack.tracks[1], s = r.sounds[0];
    h.run(setStudio(r, s, 'Tele-Guitar')); expect([s.program, s.patch, r.studio]).toEqual([30, 'Tele-Guitar', true]);
    h.run(setStudio(r, s, 'Pre-Bass')); expect([s.program, s.path]).toEqual([33, 'Stringed/Basses/Clean Bass']);
    h.run(setProgram(r, s, 48)); expect(s.program).toBe(48);
    h.undo(); h.undo(); h.undo(); expect([s.program, s.patch, r.studio]).toEqual([30, null, false]);
  });
  it('adds and removes sounds without leaving changes behind', () => {
    const { rack, h } = open(), r = rack.tracks[0], first = r.sounds[0], made = copySound(r, first);
    h.run(made.edit); h.run(setLane(r, 'changes', withPoint(r.changes, point(2, 0, made.sound.key))));
    expect(soundAt(r, 3)).toBe(made.sound);
    h.run(removeSound(r, first)); expect(r.changes.every(c => c.value === made.sound.key) && r.changes[0].bar === 0).toBe(true);
    h.undo(); h.undo(); h.undo(); expect(r.sounds).toEqual([first]);
  });
  it.each(['bars', 'notes'] as const)('follows a new time signature: keep the %s', mode => {
    const { score, rack, h } = open(), r = rack.tracks[0];
    r.volume = [point(0, 0, 0.5), point(4, 0, 0.9), point(6, 0.5, 0.1)];
    const change = setMeter(score, settings, 2, 5, { numerator: 3, denominator: 4 }, mode), was = r.volume.map(p => barTimes(score)[p.bar].start + p.ratio * 3840);
    h.run(change); h.run(moveRack(rack, change.move));
    const now = r.volume.map(p => barTimes(score)[p.bar].start + p.ratio * barTimes(score)[p.bar].ticks);
    if (mode === 'bars') expect(r.volume.map(p => p.bar)).toEqual([0, 4, 6]); else expect(now.slice(0, 2)).toEqual(was.slice(0, 2));
    expect(r.volume[2].ratio).toBe(0.5);
    h.undo(); h.undo(); expect(r.volume.map(p => p.bar)).toEqual([0, 4, 6]);
  });
  it('grows with the tracks', () => {
    const { score, rack, h } = open(); h.run(addTrackRack(rack, score.tracks[0])); expect(rack.tracks.length).toBe(4); h.undo(); expect(rack.tracks.length).toBe(3);
  });
  it('writes volume, pan and sound into the MIDI', () => {
    const { score, rack } = open(), r = rack.tracks[0], midi = new alphaTab.midi.MidiFile(), made = copySound(r, r.sounds[0]);
    made.edit.apply(); made.sound.program = 81; r.volume = [point(0, 0, 0.5), point(1, 0, 0.25)]; r.changes = withPoint(r.changes, point(1, 0.5, made.sound.key));
    playAutomations(midi, score, rack, barTimes(score).map((b, bar) => ({ ...b, bar })));
    const c = score.tracks[0].playbackInfo.primaryChannel, on = midi.events.filter(e => (e as { channel?: number }).channel === c) as (alphaTab.midi.ControlChangeEvent & alphaTab.midi.ProgramChangeEvent)[];
    expect(on.filter(e => e.controller === 7).map(e => [e.tick, e.value])).toEqual([[0, 64], [3840, 32]]);
    expect(on.filter(e => e.program !== undefined && e.controller === undefined).map(e => [e.tick, e.program])).toEqual([[0, 29], [5760, 81]]);
  });
  it('names effects and instruments', () => {
    expect(describeEffect('E03_OverdriveScreamer')).toEqual({ kind: 'drive', name: 'Overdrive Screamer' });
    expect(describeEffect('E30_EqGEq').name).toBe('Guitar EQ'); expect(describeEffect('M12_DelayDigitalDelay').name).toBe('Digital Delay'); expect(describeEffect('I01_VolumeAndPan').kind).toBe('volume');
    const ids = [...STUDIO, STUDIO_DRUMS].flatMap(g => Object.keys(g.sets)); expect(new Set(ids).size).toBe(ids.length); expect(ids.length).toBeGreaterThan(150);
    expect([...STUDIO].every(g => g.program >= 0 && g.program < 128 && Object.values(g.sets).every(Boolean))).toBe(true);
  });
});
