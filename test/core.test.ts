import { describe, expect, it } from 'vitest';
import { assignDynamics, normalizeVelocities } from '../src/core/dynamics';
import { assignFrets } from '../src/core/fretting';
import { gridTicks, quantize, splitTicks } from '../src/core/quantize';
import { Timeline } from '../src/core/timeline';
import type { BarSpan, TickNote } from '../src/core/types';

const bars = (n: number, ticks = 3840, beatTicks = 960): BarSpan[] => Array.from({ length: n }, (_, i) => ({ start: i * ticks, ticks, beatTicks }));
const note = (start: number, end: number, pitch = 60, velocity = 80): TickNote => ({ start, end, pitch, velocity });
const E_STD = [40, 45, 50, 55, 59, 64];

describe('quantize', () => {
  it('snaps sloppy quarters and fills the bar', () => {
    const [bar] = quantize([note(-20, 900), note(985, 1890), note(1900, 2850), note(2900, 3800)], bars(1), gridTicks(16), 60);
    expect(bar!.map(b => [b.start, b.ticks, b.notes.length])).toEqual([[0, 960, 1], [960, 960, 1], [1920, 960, 1], [2880, 960, 1]]);
  });
  it('ties a note across the barline', () => {
    const [a, b] = quantize([note(2880, 4800)], bars(2), gridTicks(8), 60);
    expect(a![a!.length - 1].notes[0].tied).toBe(false);
    expect(b![0].notes[0].tied).toBe(true);
    expect(b![0].ticks).toBe(960);
  });
  it('groups a strum into a chord and leaves silent bars alone', () => {
    const out = quantize([note(0, 900, 40), note(25, 900, 47), note(50, 900, 52)], bars(2), gridTicks(64), 80);
    expect(out[0]![0].notes).toHaveLength(3);
    expect(out[1]).toBeNull();
  });
  it('always fills every bar exactly, whatever is played', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const [ticks, beat] of [[3840, 960], [2880, 1440], [2880, 960], [3360, 960]])
      for (const grid of [8, 16, 32, 64])
        for (let k = 0; k < 40; k++) {
          const notes = Array.from({ length: 14 }, () => { const s = rnd() * ticks * 4 - 200; return note(s, s + rnd() * 2500, 40 + Math.floor(rnd() * 30)); });
          for (const bar of quantize(notes, bars(4, ticks, beat), gridTicks(grid), 60))
            if (bar) expect(bar.reduce((s, b) => s + b.ticks, 0)).toBe(ticks);
        }
  });
  it('refuses lengths that cannot be written', () => expect(splitTicks(0, 320)).toEqual(null));
});

describe('dynamics', () => {
  it('forces a fixed level', () => expect(assignDynamics([10, 120], 7, 50)).toEqual([7, 7]));
  it('writes small changes only when sensitive', () => {
    expect(new Set(assignDynamics([80, 98, 80], null, 0)).size).toBe(1);
    expect(assignDynamics([80, 98, 80], null, 100)).toEqual([5, 6, 5]);
  });
  it('normalizes a quiet take without changing its contrast', () =>
    expect(normalizeVelocities([{ velocity: 40 }, { velocity: 60 }]).map(n => n.velocity)).toEqual([96, 116]));
});

describe('fretting', () => {
  it('writes the pitch it was given', () => {
    const line = [40, 43, 45, 52, 55, 64, 76, 80];
    assignFrets(line.map(p => [p]), E_STD).forEach(([n], i) => expect(E_STD[n.string - 1] + n.fret).toBe(line[i]));
  });
  it('finds the open E major chord', () => {
    const [e] = assignFrets([[40, 47, 52, 56, 59, 64]], E_STD);
    expect(e.sort((a, b) => a.string - b.string).map(n => n.fret)).toEqual([0, 2, 2, 1, 0, 0]);
  });
  it('stays in position instead of jumping', () => {
    const run = assignFrets([[69], [71], [72], [74], [76]], E_STD).map(g => g[0].fret);
    expect(Math.max(...run) - Math.min(...run)).toBeLessThanOrEqual(5);
  });
  it('drops notes no hand can hold', () => {
    const [g] = assignFrets([[20, 40, 41, 42, 64]], E_STD);
    expect(new Set(g.map(n => n.string)).size).toBe(g.length);
    expect(g.length).toBeGreaterThan(0);
  });
});

it('timeline survives report jitter at half speed', () => {
  const t = new Timeline();
  for (let i = 0; i < 40; i++) t.add({ atMs: 5000 + i * 50 + ((i * 7) % 5) * 4, songMs: i * 50, tick: i * 48 });
  expect(Math.abs(t.mapper(0)(6000) - 960)).toBeLessThan(20);
});
