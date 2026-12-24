import { readFileSync } from 'node:fs';
import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { SOUND_GROUPS } from '../src/core/sounds';
import { readPreset } from '../src/input/soundfont';
import { History } from '../src/score/editing';
import { planMeter, setMeter, setSound, setTempo, soundChanges, tempoAt } from '../src/score/measures';
import { DEMO_TEX } from '../src/score/templates';

const settings = new alphaTab.Settings();
type Score = alphaTab.model.Score;
const load = (tex: string) => alphaTab.importer.ScoreLoader.loadAlphaTex(tex, settings);
const reload = (s: Score) => alphaTab.importer.ScoreLoader.loadScoreFromBytes(new alphaTab.exporter.Gp7Exporter().export(s, settings), settings);
const tab = (body: string) => load(`\\tempo 100\n.\n\\staff {tabs}\n\\tuning E4 B3 G3 D3 A2 E2\n\\ts 4 4 ${body}`);
const showBeats = (beats: alphaTab.model.Beat[]) => beats.map(x => `${x.graceType ? 'g' : ''}${x.notes.map(n => `${n.isTieDestination ? 't' : ''}${n.fret}${n.isHammerPullOrigin ? 'h' : ''}`).join('+') || 'r'}/${x.duration}${'.'.repeat(x.dots)}${x.hasTuplet ? `:${x.tupletNumerator}` : ''}`).join(' ');
const show = (s: Score, t = 0) => s.tracks[t].staves[0].bars.map(b => showBeats(b.voices[0].beats)).join(' | ');
const meters = (s: Score) => s.masterBars.map(m => `${m.timeSignatureNumerator}/${m.timeSignatureDenominator}`).join(' ');
const tempos = (s: Score) => s.masterBars.map(m => m.tempoAutomations.map(a => `${a.value}@${+a.ratioPosition.toFixed(3)}`).join(',')).join(' | ');
/** What is heard: onset, pitch and length with ties joined, for every track. */
const music = (s: Score) => s.tracks.map(t => {
  const out: [number, number, number][] = [];
  for (const b of t.staves[0].bars.flatMap(x => x.voices).flatMap(v => v.beats)) for (const n of b.notes) {
    const at = b.absoluteDisplayStart, tied = n.isTieDestination && out.findLast(o => o[1] === n.realValue && o[0] + o[2] === at);
    if (tied) tied[2] += b.displayDuration; else out.push([at, n.realValue, b.displayDuration]);
  }
  return out.map(o => o.join(':')).join(' ');
});
const exact = (s: Score) => s.tracks.flatMap(t => t.staves).flatMap(x => x.bars).every(b => b.voices.every(v => v.isEmpty || (v.beats.length === 1 && v.beats[0].isRest)
  || Math.abs(v.beats.reduce((n, x) => n + x.displayDuration, 0) - b.masterBar.calculateDuration()) < 1));
const apply = (s: Score, e: Parameters<History['run']>[0], h = new History()) => { h.run(e); s.finish(settings); return h; };

describe('tempo', () => {
  it('sets the whole song and drops the changes inside', () => {
    const s = tab('0.6.1 | \\tempo 150 0.6.1 | 0.6.1');
    const before = tempos(s), h = apply(s, setTempo(s, 90, null));
    expect(tempos(s)).toBe('90@0 |  | ');
    expect(tempos(reload(s))).toBe('90@0 |  | ');
    h.undo(); expect(tempos(s)).toBe(before);
  });
  it('changes a part and goes back, even in the middle of a bar', () => {
    const s = tab('0.6.4 0.6.4 0.6.4 0.6.4 | \\tempo 150 0.6.1 | 0.6.1 | 0.6.1');
    apply(s, setTempo(s, 80, { from: 1920, to: 7680 }));
    expect(tempos(s)).toBe('100@0,80@0.5 |  | 150@0 | ');
    expect([0, 1919, 1920, 7679, 7680].map(t => tempoAt(s, t))).toEqual([100, 100, 80, 80, 150]);
    expect(tempos(reload(s))).toBe('100@0,80@0.5 |  | 150@0 | ');
  });
});

describe('time signature', () => {
  const RIFF = '0.6.8 1.6.8 2.6.8 3.6.8 5.6.4 7.6.4 | 8.6.4 9.6.4 10.6.2 | 12.6.1';
  it('keeps the bars and says what is cut', () => {
    const s = tab(RIFF), before = show(s);
    expect(planMeter(s, 0, 2, { numerator: 3, denominator: 4 })).toEqual({ lost: 1, shorter: 2, before: 3, after: 4, parts: 1, same: false });
    const h = apply(s, setMeter(s, settings, 0, 2, { numerator: 3, denominator: 4 }, 'bars'));
    expect(meters(s)).toBe('3/4 3/4 3/4');
    expect(show(s)).toBe('0/8 1/8 2/8 3/8 5/4 | 8/4 9/4 10/4 | 12/2.');
    h.undo(); s.finish(settings); expect(show(s)).toBe(before); expect(meters(s)).toBe('4/4 4/4 4/4');
    h.redo(); s.finish(settings); expect(meters(s)).toBe('3/4 3/4 3/4'); expect(exact(s)).toBe(true);
  });
  it('keeps every note by moving the bar lines', () => {
    const s = tab(RIFF), before = music(s);
    apply(s, setMeter(s, settings, 0, 2, { numerator: 7, denominator: 8 }, 'notes'));
    expect(meters(s)).toBe('7/8 7/8 7/8 7/8');
    expect(music(s)).toEqual(before);
    expect(exact(s)).toBe(true);
    const back = reload(s);
    expect(meters(back)).toBe('7/8 7/8 7/8 7/8');
    expect(music(back)).toEqual(before);
    expect(back.masterBars.map(m => m.start)).toEqual([0, 3360, 6720, 10080]);
  });
  it('changes only the chosen bars', () => {
    const s = tab(RIFF);
    apply(s, setMeter(s, settings, 1, 1, { numerator: 5, denominator: 4 }, 'bars'));
    expect(meters(s)).toBe('4/4 5/4 4/4');
    expect(show(s)).toBe('0/8 1/8 2/8 3/8 5/4 7/4 | 8/4 9/4 10/2 r/4 | 12/1');
    expect(meters(reload(s))).toBe('4/4 5/4 4/4');
  });
  it('carries hammer-ons, triplets, grace notes and tempo changes along', () => {
    const s = tab('0.6.2 0.6.4 5.6{h}.4 | 7.6.8{tu 3} 8.6.8{tu 3} 9.6.8{tu 3} 1.6.4 2.6{gr}.8 3.6.2 | \\tempo 140 0.6.1'), before = music(s);
    apply(s, setMeter(s, settings, 0, 2, { numerator: 7, denominator: 8 }, 'notes'));
    expect(music(s)).toEqual(before);
    expect(exact(s)).toBe(true);
    expect(show(s)).toContain('t5h/8 7/8:3 8/8:3 9/8:3');
    expect(tempoAt(s, 7679)).toBe(100); expect(tempoAt(s, 7680)).toBe(140);
    expect(music(reload(s))).toEqual(before);
  });
  it('keeps repeats and sections on their bars', () => {
    const s = tab('\\ro \\section "Riff" 0.6.1 | \\rc 2 1.6.1 | \\section "End" 2.6.1 | 3.6.1');
    apply(s, setMeter(s, settings, 0, 3, { numerator: 3, denominator: 4 }, 'notes'));
    expect(s.masterBars.map(m => `${m.isRepeatStart ? '(' : ''}${m.section?.text ?? ''}${m.repeatCount ? ')' : ''}`)).toEqual(['(Riff', '', ')', 'End', '', '']);
    expect(exact(s)).toBe(true);
  });
  it('works on every track of the demo, back and forth', () => {
    for (const [numerator, denominator] of [[7, 8], [3, 4], [5, 4], [6, 8], [15, 16], [12, 8]]) {
      const s = load(DEMO_TEX), before = music(s), h = new History();
      apply(s, setMeter(s, settings, 0, 7, { numerator, denominator }, 'notes'), h);
      expect(music(s)).toEqual(before); expect(exact(s)).toBe(true); expect(music(reload(s))).toEqual(before);
      h.undo(); s.finish(settings); expect(music(s)).toEqual(before); expect(s.masterBars.length).toBe(8);
    }
  });
});

describe('sound', () => {
  it('replaces the sound and its changes, and survives saving', () => {
    const s = tab('0.6.4 {instrument 30} 0.6.4 0.6.2 | 0.6.1'.replace(' {instrument 30}', '{instrument 30}')), t = s.tracks[0], old = t.playbackInfo.program;
    const h = apply(s, setSound(t, 48));
    expect(t.playbackInfo.program).toBe(48); expect(soundChanges(t)).toBe(0);
    expect(reload(s).tracks[0].playbackInfo.program).toBe(48);
    h.undo(); s.finish(settings); expect(t.playbackInfo.program).toBe(old);
  });
  it('lists 128 sounds that all exist in the sound bank', () => {
    const names = SOUND_GROUPS.flatMap(g => g[1]);
    expect(new Set(names).size).toBe(128);
    const b = readFileSync('node_modules/@coderline/alphatab/dist/soundfont/sonivox.sf2'), file = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
    const missing = names.filter((_, i) => { try { return !readPreset(file, i).length; } catch { return true; } });
    expect(missing).toEqual([]);
  });
});
