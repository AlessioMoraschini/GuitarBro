import * as alphaTab from '@coderline/alphatab';
import { beforeEach, describe, expect, it } from 'vitest';
import { assignFrets } from '../src/core/fretting';
import { gridTicks, quantize } from '../src/core/quantize';
import type { TickNote } from '../src/core/types';
import { describeEffect } from '../src/score/gearFx';
import { appendBars, appendTrack, overfullBars, renameTrack, uniqueIds, barSpan, History, openStrings, resizeBeat, setFret, writeTake } from '../src/score/editing';
import { INSTRUMENTS, newScoreTex } from '../src/score/templates';
import { RIFF } from './riff';

const settings = new alphaTab.Settings();
const load = (tex: string) => alphaTab.importer.ScoreLoader.loadAlphaTex(tex, settings);
const EIGHTH = { duration: 8, dots: 0, ticks: 480 }, QUARTER = { duration: 4, dots: 0, ticks: 960 }, HALF = { duration: 2, dots: 0, ticks: 1920 };
const reload = (s: alphaTab.model.Score) => alphaTab.importer.ScoreLoader.loadScoreFromBytes(new alphaTab.exporter.Gp7Exporter().export(s, settings), settings);
const show = (b: alphaTab.model.Bar) => b.voices[0].beats.map(x => `${x.notes.map(n => `${n.isTieDestination ? 't' : ''}${n.fret}@${n.string}`).join('+') || 'r'}/${x.duration}${'.'.repeat(x.dots)}`).join(' ');
const sum = (b: alphaTab.model.Bar) => b.voices[0].beats.reduce((s, x) => s + x.playbackDuration, 0);

let score: alphaTab.model.Score, history: History;
const run = (e: ReturnType<typeof resizeBeat>) => { history.run(e!); score.finish(settings); };
const bar = (i: number) => score.tracks[0].staves[0].bars[i];
beforeEach(() => {
  score = load(newScoreTex({ title: 'T', tempo: 120, numerator: 4, denominator: 4, bars: 4, instrument: 'guitar' }));
  history = new History();
});

describe('editing keeps bars exact', () => {
  it('types into an empty bar, resizes, undoes', () => {
    run(setFret(bar(0).voices[0].beats[0], 6, 5, QUARTER));
    expect(show(bar(0))).toBe('5@6/4 r/2.');
    run(resizeBeat(bar(0).voices[0].beats[0], EIGHTH));
    expect(sum(bar(0))).toBe(3840);
    run(resizeBeat(bar(0).voices[0].beats[0], HALF));
    expect(show(bar(0))).toBe('5@6/2 r/2');
    while (history.undo()) score.finish(settings);
    expect(show(bar(0))).toBe('r/1');
  });
  it('refuses a value longer than the bar', () => {
    run(setFret(bar(0).voices[0].beats[0], 6, 5, QUARTER));
    expect(resizeBeat(bar(0).voices[0].beats[1], { duration: 1, dots: 0, ticks: 3840 })).toBeNull();
  });
  it('saves an added track apart from the others', () => {
    const extra = load(newScoreTex({ title: '', tempo: 120, numerator: 4, denominator: 4, bars: 4, instrument: 'guitar' }));
    const edited = (e: Parameters<typeof run>[0]) => { history.run(e!); uniqueIds(score); score.finish(settings); };
    edited(setFret(bar(0).voices[0].beats[0], 6, 5, QUARTER));
    edited(appendTrack(score, extra, 'Second'));
    edited(setFret(score.tracks[1].staves[0].bars[0].voices[0].beats[0], 6, 9, HALF));
    edited(setFret(bar(1).voices[0].beats[0], 6, 7, QUARTER));
    edited(renameTrack(score.tracks[0], 'Lead guitar'));
    const back = reload(score);
    expect(back.tracks.map(t => t.name)).toEqual(['Lead guitar', 'Second']);
    expect(back.tracks.map(t => t.staves[0].bars.slice(0, 2).map(show).join(' | '))).toEqual(['5@6/4 r/2. | 7@6/4 r/2.', '9@6/2 r/2 | r/1']);
    expect(overfullBars(back)).toBe(0);
  });
  it('appends and removes bars', () => {
    run(appendBars(score, 3));
    expect([score.masterBars.length, score.tracks[0].staves[0].bars.length]).toEqual([7, 7]);
    expect(reload(score).masterBars.length).toBe(7);
    history.undo(); score.finish(settings);
    expect(score.masterBars.length).toBe(4);
  });
});

it('a recorded take survives a .gp round trip, sounding pitches included', () => {
  const staff = score.tracks[0].staves[0];
  staff.capo = 2;
  const take: TickNote[] = [[0, 950, 45], [960, 1900, 57], [1920, 4800, 64], [4800, 5700, 60]].map(([start, end, pitch]) => ({ start, end, pitch, velocity: 90 }));
  take[1].curve = Array.from({ length: 48 }, (_, i) => ({ at: i / 47, semitones: Math.min(2, i / 8) }));
  const bars = quantize(take, [0, 1, 2, 3].map(i => barSpan(staff.bars[i], i * 3840)), gridTicks(16), 60);
  const frets = assignFrets(take.map(n => [n.pitch]), openStrings(staff));
  run(writeTake(staff.bars, bars, frets.map(f => ({ frets: f, dynamic: 6, durationMs: 500 }))));
  const back = reload(score).tracks[0].staves[0];
  expect(show(back.bars[1])).toBe(show(bar(1)));
  const notes = back.bars.flatMap(b => b.voices[0].beats).flatMap(b => b.notes);
  expect(notes.map(n => n.realValue)).toEqual([45, 57, 64, 64, 60]);
  expect(notes.map(n => n.isTieDestination)).toEqual([false, false, false, true, false]);
  expect(notes[1].hasBend).toBe(true);
  expect(notes[1].maxBendPoint!.value).toBe(4);
  expect(notes[0].beat.dynamics).toBe(6);
  expect(back.bars.slice(0, 2).map(sum)).toEqual([3840, 3840]);
  expect(show(back.bars[2])).toBe('r/1');
});

it('templates load', () => {
  for (const instrument of Object.keys(INSTRUMENTS))
    expect(load(newScoreTex({ title: 'a "b"', tempo: 90, numerator: 7, denominator: 8, bars: 2, instrument })).masterBars[0].timeSignatureNumerator).toBe(7);
  const demo = load(RIFF);
  expect(demo.tracks.map(t => t.staves[0].bars.length)).toEqual([8, 8, 8]);
  for (const t of demo.tracks) for (const b of t.staves[0].bars) expect(sum(b)).toBe(3840);
});

it('names gear', () => {
  expect(describeEffect('E03_OverdriveScreamer')).toEqual({ kind: 'drive', name: 'Overdrive Screamer' });
  expect(describeEffect('A06_StackBritishStack').kind).toBe('amp');
  expect(describeEffect('M03_StudioReverbRoomStudioA').kind).toBe('reverb');
});
