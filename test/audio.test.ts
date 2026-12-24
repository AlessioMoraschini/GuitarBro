import { describe, expect, it } from 'vitest';
import { TakeAnalyzer, type AnalysisOptions } from '../src/core/audioAnalysis';
import { classifyCurve } from '../src/core/expression';
import { pluck, RATE } from './synth';

const options: AnalysisOptions = { polyphony: 'auto', gateDb: -45, expression: false, lowestPitch: 37, highestPitch: 88 };
const analyze = (pcm: Float32Array, o: Partial<AnalysisOptions> = {}) => {
  const a = new TakeAnalyzer(RATE, { ...options, ...o });
  for (let i = 0; i < pcm.length; i += 512) a.push(pcm.subarray(i, i + 512));
  return a.notes(0);
};

describe('single notes', () => {
  it('hears pitch, order and timing of a run', () => {
    const line = [40, 45, 52, 57, 64, 69, 76, 37];
    const notes = analyze(pluck(line.map((p, i) => ({ at: 0.2 + i * 0.25, length: 0.24, pitches: [p] }))));
    expect(notes.map(n => n.pitch)).toEqual(line);
    notes.forEach((n, i) => expect(Math.abs(n.onMs - (200 + i * 250))).toBeLessThan(25));
  });
  it('separates repeated notes that keep ringing', () => {
    const notes = analyze(pluck([0, 1, 2, 3].map(i => ({ at: 0.1 + i * 0.2, length: 0.2, pitches: [45] }))));
    expect(notes.map(n => n.pitch)).toEqual([45, 45, 45, 45]);
  });
  it('hears the difference between soft and hard picking', () => {
    const [soft, hard] = analyze(pluck([{ at: 0.1, length: 0.4, pitches: [52], gain: 0.1 }, { at: 0.6, length: 0.4, pitches: [52], gain: 0.8 }]));
    expect(hard.velocity - soft.velocity).toBeGreaterThan(20);
  });
  it('ignores silence and hiss', () => {
    const hiss = Float32Array.from({ length: RATE }, (_, i) => Math.sin(i * i) * 0.001);
    expect(analyze(hiss)).toEqual([]);
  });
});

describe('chords (experimental)', () => {
  const pitchClasses = (v: number[]) => [...new Set(v.map(p => p % 12))].sort((a, b) => a - b);
  it.each([
    ['E5 power chord', [40, 47]], ['A5', [45, 52]], ['C major', [48, 52, 55]], ['A minor', [45, 52, 57, 60]], ['D major', [50, 57, 62, 66]],
  ])('%s', (_, chord) => {
    const heard = analyze(pluck([{ at: 0.1, length: 0.8, pitches: chord }])).map(n => n.pitch);
    expect(pitchClasses(heard)).toEqual(pitchClasses(chord));
    expect(Math.min(...heard)).toBe(chord[0]);
  });
});

describe('expression (experimental)', () => {
  const play = (bend: (t: number) => number) => {
    const notes = analyze(pluck([{ at: 0.1, length: 1.2, pitches: [62], bend }]), { expression: true });
    expect(notes.map(n => n.pitch)).toEqual([62]);
    return classifyCurve(notes[0].curve, notes[0].offMs - notes[0].onMs);
  };
  it('straight note stays straight', () => expect(play(() => 0)).toEqual({ bend: null, vibrato: 'none' }));
  it('full bend', () => {
    const e = play(t => Math.max(0, Math.min(2, (t - 0.2) * 8)));
    expect(e.bend![0].value).toBe(0);
    expect(e.bend![e.bend!.length - 1].value).toBe(4);
    expect(e.vibrato).toBe('none');
  });
  it('vibrato is not a bend', () => {
    const e = play(t => 0.35 * Math.sin(2 * Math.PI * 5.5 * t));
    expect(e.vibrato).not.toBe('none');
    expect(e.bend).toBeNull();
  });
  it('hammer-on becomes a legato note', () => {
    const notes = analyze(pluck([{ at: 0.1, length: 1, pitches: [57], bend: t => (t > 0.4 ? 2 : 0) }]));
    expect(notes.map(n => [n.pitch, !!n.legato])).toEqual([[57, false], [59, true]]);
  });
});
