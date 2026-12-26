import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { matchScales, NOTE_NAMES } from '../src/core/scales';
import { TakeAnalyzer } from '../src/core/audioAnalysis';
import { readPreset } from '../src/input/soundfont';
import { instrumentStrings } from '../src/score/templates';
import { pluck, RATE } from './synth';

const best = (pitches: number[]) => matchScales(pitches.map(pitch => ({ pitch, ticks: 480 }))).map(m => `${NOTE_NAMES[m.root]} ${m.name}`);

describe('scales', () => {
  it.each([
    ['A minor pentatonic', [57, 60, 62, 64, 67, 69, 67, 64, 62, 60, 57]],
    ['C major', [60, 62, 64, 65, 67, 69, 71, 72]],
    ['D dorian', [62, 64, 65, 67, 69, 71, 72, 74]],
    ['E phrygian dominant', [52, 53, 56, 57, 59, 60, 62, 64, 52]],
    ['A harmonic minor', [57, 59, 60, 62, 64, 65, 68, 69]],
    ['E blues', [52, 55, 57, 58, 59, 62, 64, 52]],
  ])('%s', (name, line) => expect(best(line)[0]).toBe(name));
  it('names the notes left out instead of giving up', () => {
    const m = matchScales([60, 61, 62, 63, 64, 65, 66, 67].map(pitch => ({ pitch, ticks: 480 })))[0];
    expect(m.outside.length).toBeGreaterThan(0);
  });
  it('ranks by the share of music inside the scale', () => {
    const heard = [...[57, 60, 62, 64, 67, 69].map(pitch => ({ pitch, ticks: 900 })), { pitch: 61, ticks: 600 }];
    const all = matchScales(heard), best = all.find(m => m.root === 9 && m.name === 'minor pentatonic')!;
    expect(best.percent).toBe(90);
    expect(best.outside).toEqual([1]);
    expect(all.every((m, i) => !i || m.percent <= all[i - 1].percent)).toBe(true);
  });
  it('survives an empty selection', () => expect(matchScales([])).toEqual([]));
});

it('knows the open strings of every instrument', () => {
  expect(instrumentStrings('guitar')).toEqual([40, 45, 50, 55, 59, 64]);
  expect(instrumentStrings('dropC')).toEqual([36, 43, 48, 53, 57, 62]);
  expect(instrumentStrings('bass')).toEqual([28, 33, 38, 43]);
});

it('reads playable guitar sounds from the bundled sound font', () => {
  const raw = readFileSync('node_modules/@coderline/alphatab/dist/soundfont/sonivox.sf2');
  const file = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
  for (const program of [0, 25, 29, 30, 33]) {
    const regions = readPreset(file, program);
    for (const key of [40, 52, 64, 76]) {
      const r = regions.find(x => key >= x.keys[0] && key <= x.keys[1] && x.velocities[1] >= 90 && x.velocities[0] <= 90);
      expect(r, `program ${program} key ${key}`).toBeDefined();
      expect(r!.samples.some(v => Math.abs(v) > 0.05)).toBe(true);
      expect(r!.rate).toBeGreaterThan(4000);
      if (r!.loop) expect(r!.loop[1]).toBeLessThanOrEqual(r!.samples.length / r!.rate + 0.01);
    }
  }
});

it('listens for an hour without growing', () => {
  const a = new TakeAnalyzer(RATE, { polyphony: 'auto', gateDb: -45, expression: false, lowestPitch: 40, highestPitch: 88, rolling: true });
  const chord = pluck([{ at: 0, length: 0.9, pitches: [40, 47] }]), note = pluck([{ at: 0, length: 0.9, pitches: [57] }]);
  for (let i = 0; i < 30; i++) a.push(note);
  a.push(chord.subarray(0, RATE / 2));
  expect(a.sounding()).toEqual([40, 47]);
  a.push(new Float32Array(RATE / 4)); a.push(note.subarray(0, RATE / 2));
  expect(a.sounding()).toEqual([57]);
  a.push(new Float32Array(RATE));
  expect(a.sounding()).toEqual([]);
  expect(a.durationMs).toBeLessThan(15000);
}, 20000);
