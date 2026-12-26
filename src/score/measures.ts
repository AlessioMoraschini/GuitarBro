import * as alphaTab from '@coderline/alphatab';
import { point, type Point } from '../core/automation';
import { splitTicks, type WrittenValue } from '../core/quantize';
import { QUARTER } from '../core/types';
import { barTicks, combine, newBeat, setProps, type Edit } from './editing';

const { model } = alphaTab;
type Score = alphaTab.model.Score;
type MasterBar = alphaTab.model.MasterBar;
type Bar = alphaTab.model.Bar;
type Beat = alphaTab.model.Beat;
type Note = alphaTab.model.Note;
type Automation = alphaTab.model.Automation;

const staves = (score: Score) => score.tracks.flatMap(t => t.staves);

// ---------- tempo ----------
const DEFAULT_TEMPO = 120;
const position = (m: MasterBar, a: Automation) => m.start + Math.round(a.ratioPosition * m.calculateDuration());

/** Quarter notes per minute at a tick of the written score. */
export function tempoAt(score: Score, tick: number): number {
  let tempo = DEFAULT_TEMPO;
  for (const m of score.masterBars) {
    if (m.start > tick) break;
    for (const a of m.tempoAutomations) if (position(m, a) <= tick) tempo = a.value;
  }
  return tempo;
}

/** Tempo changes written after the opening one. */
export const tempoChanges = (score: Score, from = 0, to = Infinity) =>
  score.masterBars.flatMap(m => m.tempoAutomations.map(a => position(m, a))).filter(t => t > from && t < to).length;

/** One tempo for the whole song, or for a stretch of it: the music after it goes back to the tempo it had. */
export function setTempo(score: Score, bpm: number, part: { from: number; to: number } | null): Edit {
  const last = score.masterBars[score.masterBars.length - 1];
  const from = part?.from ?? 0, to = part && part.to < last.start + last.calculateDuration() ? part.to : Infinity;
  const after = to < Infinity ? tempoAt(score, to) : 0;
  return combine(...score.masterBars.map(m => {
    const length = m.calculateDuration();
    const kept = m.tempoAutomations.filter(a => position(m, a) < from || position(m, a) >= to);
    const put = (tick: number, value: number) => {
      if (tick < m.start || tick >= m.start + length || kept.some(a => position(m, a) === tick)) return;
      const a = new model.Automation();
      a.type = model.AutomationType.Tempo;
      a.ratioPosition = (tick - m.start) / length;
      a.value = value;
      kept.push(a);
    };
    put(from, bpm);
    put(to, after);
    kept.sort((a, b) => a.ratioPosition - b.ratioPosition);
    return setProps(m, { tempoAutomations: kept });
  }));
}

/** The tempo as changes along the song; it always has one at the start. */
export function tempoPoints(score: Score): Point[] {
  const points = score.masterBars.flatMap((m, bar) => m.tempoAutomations.map(a => ({ bar, ratio: a.ratioPosition, value: a.value, linear: a.isLinear, visible: a.isVisible, ...(a.text ? { text: a.text } : {}) })));
  if (!points.length || points[0].bar || points[0].ratio) points.unshift(point(0, 0, DEFAULT_TEMPO));
  return points;
}
export const writeTempo = (score: Score, points: Point[]): Edit => combine(...score.masterBars.map((m, bar) => setProps(m, {
  tempoAutomations: points.filter(p => p.bar === bar).map(p => {
    const a = new model.Automation();
    return Object.assign(a, { type: model.AutomationType.Tempo, ratioPosition: p.ratio, value: p.value, isLinear: p.linear, isVisible: p.visible, text: p.text ?? '' });
  }),
})));

// ---------- time signature ----------
export interface Meter { numerator: number; denominator: number }
/** `bars` keeps the bars and cuts what no longer fits; `notes` keeps the music and moves the bar lines. */
export type MeterMode = 'bars' | 'notes';

const ticksOf = (m: Meter) => (m.numerator * QUARTER * 4) / m.denominator;

/** Bars whose lines may move together. Repeats, endings and jumps must stay on a bar line. */
function stretches(masters: MasterBar[], from: number, to: number, mode: MeterMode): number[][] {
  const out: number[][] = [];
  for (let i = from; i <= to; i++) {
    const m = masters[i], before = masters[i - 1];
    const fixed = i === from || mode === 'bars' || m.isRepeatStart || before.isRepeatEnd || m.alternateEndings !== before.alternateEndings
      || !!m.directions?.size || !!before.directions?.size || m.isAnacrusis || before.isAnacrusis;
    if (fixed) out.push([i]); else out[out.length - 1].push(i);
  }
  return out;
}

/** What a change of time signature would do, to tell before doing it. */
export function planMeter(score: Score, from: number, to: number, meter: Meter) {
  const { masterBars } = score, length = ticksOf(meter);
  let lost = 0, shorter = 0;
  for (const staff of staves(score)) for (let i = from; i <= to; i++) {
    if (masterBars[i].isAnacrusis) continue;
    for (const v of staff.bars[i].voices) for (const b of v.beats) {
      if (b.displayStart >= length) lost += b.notes.length;
      else if (b.displayStart + b.displayDuration > length) shorter += b.notes.length;
    }
  }
  const parts = stretches(masterBars, from, to, 'notes');
  const bars = parts.reduce((n, s) => n + (masterBars[s[0]].isAnacrusis ? 1 : Math.ceil(s.reduce((t, i) => t + masterBars[i].calculateDuration(), 0) / length)), 0);
  const same = masterBars.slice(from, to + 1).every(m => m.timeSignatureNumerator === meter.numerator && m.timeSignatureDenominator === meter.denominator);
  return { lost, shorter, before: to - from + 1, after: bars, parts: parts.length, same };
}

const copy = (score: Score, settings: alphaTab.Settings) => model.JsonConverter.jsObjectToScore(model.JsonConverter.scoreToJsObject(score), settings);

/** Puts another set of bars into the score. */
function install(score: Score, masters: MasterBar[], bars: Bar[][]) {
  score.masterBars = masters;
  staves(score).forEach((staff, s) => {
    staff.bars = bars[s];
    staff.bars.forEach((b, i) => {
      b.staff = staff;
      b.index = i;
      b.previousBar = staff.bars[i - 1] ?? null;
      b.nextBar = staff.bars[i + 1] ?? null;
    });
  });
  masters.forEach((m, i) => {
    const before = masters[i - 1] ?? null;
    m.score = score;
    m.index = i;
    m.previousMasterBar = before;
    m.nextMasterBar = masters[i + 1] ?? null;
    m.start = before ? before.start + (before.isAnacrusis ? 0 : before.calculateDuration()) : 0;
  });
  score.rebuildRepeatGroups();
}

interface Item { start: number; ticks: number; beat: Beat }

/** The beats of one voice over a stretch, placed from its start. Empty and silent bars leave a gap. */
function line(bars: Bar[], starts: number[], voice: number): Item[] {
  return bars.flatMap((bar, i) => {
    const v = bar.voices[voice];
    if (!v || v.isEmpty || (v.beats.length === 1 && v.beats[0].isRest)) return [];
    const length = barTicks(bar);
    return v.beats.filter(b => b.displayStart < length).map(beat => ({
      start: starts[i] + beat.displayStart, ticks: Math.min(beat.displayDuration, length - beat.displayStart), beat,
    }));
  });
}

type Written = WrittenValue & { tuplet: boolean };
/** Values that add up to a length, as tuplet members when plain ones cannot. */
function values(offset: number, ticks: number, beat: Beat | null, pulse: number): Written[] {
  const plain = splitTicks(offset, ticks, pulse);
  if (plain) return plain.map(v => ({ ...v, tuplet: false }));
  const inTuplet = beat?.hasTuplet ? splitTicks(0, (ticks * beat.tupletNumerator) / beat.tupletDenominator, Infinity) : null;
  if (inTuplet) return inTuplet.map(v => ({ ...v, tuplet: true }));
  throw new Error('a tuplet falls across a new bar line');
}

function shape(beat: Beat, v: Written, like: Beat | null) {
  beat.duration = v.duration as alphaTab.model.Duration;
  beat.dots = v.dots;
  beat.tupletNumerator = v.tuplet ? like!.tupletNumerator : -1;
  beat.tupletDenominator = v.tuplet ? like!.tupletDenominator : -1;
  return beat;
}

/** The rest of a note cut by a bar line: tied to what came before. Drums and dead notes do not ring on. */
function tail(beat: Beat, v: Written): Beat {
  const next = shape(newBeat(v), v, beat);
  next.dynamics = beat.dynamics;
  next.isLetRing = beat.isLetRing;
  next.isPalmMute = beat.isPalmMute;
  next.vibrato = beat.vibrato;
  for (const n of beat.notes) {
    if (n.isPercussion || n.isDead) continue;
    const t = new model.Note();
    Object.assign(t, { string: n.string, fret: n.fret, octave: n.octave, tone: n.tone, dynamics: n.dynamics, vibrato: n.vibrato, isLetRing: n.isLetRing, isPalmMute: n.isPalmMute, isTieDestination: true } satisfies Partial<Note>);
    next.addNote(t);
  }
  return next;
}

/** One voice of one new bar, from `lo` to `hi`. Null when nothing sounds or is written there. */
function fill(items: Item[], lo: number, hi: number, pulse: number): Beat[] | null {
  const out: Beat[] = [];
  let at = lo, written = false;
  const rest = (to: number, like: Beat | null) => {
    if (to > at) out.push(...values(at - lo, to - at, like, pulse).map(v => shape(newBeat(v), v, like)));
    at = Math.max(at, to);
  };
  for (const { start, ticks, beat } of items) {
    const end = start + ticks;
    if (ticks ? end <= lo || start >= hi : start < lo || start >= hi) continue;
    const from = Math.max(start, lo), to = Math.min(end, hi);
    rest(from, null);
    if (!beat.isRest) written = true;
    if (from === start && to === end && ticks === beat.displayDuration) out.push(beat);
    else if (beat.isRest) rest(to, beat);
    else {
      const pieces = values(from - lo, to - from, beat, pulse).map((v, i) => (i || from > start ? tail(beat, v) : null) ?? { first: v });
      for (const p of pieces) out.push('first' in p ? shape(beat, p.first, beat) : p);
      // what leads to the next note belongs to the end of this one
      const final = out[out.length - 1];
      if (to === end && final !== beat) for (const n of beat.notes) {
        const t = final.notes.find(x => x.string === n.string && x.fret === n.fret && Object.is(x.octave, n.octave) && Object.is(x.tone, n.tone));
        if (!t) continue;
        Object.assign(t, { isHammerPullOrigin: n.isHammerPullOrigin, slideOutType: n.slideOutType });
        Object.assign(n, { isHammerPullOrigin: false, slideOutType: model.SlideOutType.None });
      }
    }
    at = Math.max(at, to);
  }
  if (!written) return null;
  rest(hi, null);
  return out;
}

/** Where a moment of the old bars ends up. */
export type MoveTo = (bar: number, ratio: number) => { bar: number; ratio: number };

/** Changes the time signature of a run of bars on every track. Throws, changing nothing, when it cannot be written. */
export function setMeter(score: Score, settings: alphaTab.Settings, from: number, to: number, meter: Meter, mode: MeterMode): Edit & { move: MoveTo } {
  const old = { masters: score.masterBars, bars: staves(score).map(s => s.bars) };
  const work = copy(score, settings); // the bars on screen stay untouched for undo
  const { masterBars } = work, all = staves(work), length = ticksOf(meter);
  const pulse = meter.denominator >= 8 && meter.numerator % 3 === 0 && meter.numerator > 3 ? (QUARTER * 4 * 3) / meter.denominator : QUARTER;
  const masters = masterBars.slice(0, from), bars = all.map(s => s.bars.slice(0, from));
  const moved = new Map<number, (ratio: number) => { bar: MasterBar; ratio: number }>();

  for (const stretch of stretches(masterBars, from, to, mode)) {
    const olds = stretch.map(i => masterBars[i]), first = olds[0], last = olds[olds.length - 1];
    if (first.isAnacrusis) { // a pickup bar is as long as its notes
      Object.assign(first, { timeSignatureNumerator: meter.numerator, timeSignatureDenominator: meter.denominator, timeSignatureCommon: false });
      moved.set(first.index, ratio => ({ bar: first, ratio }));
      masters.push(first);
      all.forEach((s, k) => bars[k].push(s.bars[first.index]));
      continue;
    }
    if (mode === 'notes' && all.some(s => stretch.some(i => s.bars[i].simileMark))) throw new Error('some bars use repeat-bar signs');
    const lengths = olds.map(m => m.calculateDuration());
    const starts = lengths.map((_, i) => lengths.slice(0, i).reduce((a, b) => a + b, 0));
    const count = mode === 'bars' ? 1 : Math.ceil((starts[starts.length - 1] + lengths[lengths.length - 1]) / length);
    const source = (k: number) => starts.findLastIndex(s => s <= k * length);

    const made = Array.from({ length: count }, (_, k) => {
      const m = new model.MasterBar(), like = olds[source(k)];
      m.timeSignatureNumerator = meter.numerator;
      m.timeSignatureDenominator = meter.denominator;
      m.tripletFeel = like.tripletFeel;
      m.isFreeTime = like.isFreeTime;
      m.alternateEndings = first.alternateEndings;
      return m;
    });
    made[0].isRepeatStart = first.isRepeatStart;
    made[count - 1].repeatCount = last.repeatCount;
    for (const d of first.directions ?? []) made[0].addDirection(d);
    if (last !== first) for (const d of last.directions ?? []) made[count - 1].addDirection(d);
    /** Where a moment of the old bars is now; what fell off a shortened bar stays at its very end. */
    const place = (i: number, offset: number) => {
      const tick = Math.min(starts[i] + offset, count * length - 1), k = Math.floor(tick / length);
      return { bar: made[k], offset: tick - k * length };
    };
    olds.forEach((m, i) => {
      moved.set(m.index, ratio => { const p = place(i, Math.round(ratio * lengths[i])); return { bar: p.bar, ratio: p.offset / length }; });
      if (m.section) { const p = place(i, 0).bar; p.section ??= m.section; }
      if (m.isDoubleBar) place(i, lengths[i] - 1).bar.isDoubleBar = true;
      for (const a of m.tempoAutomations) { const p = place(i, Math.round(a.ratioPosition * lengths[i])); a.ratioPosition = p.offset / length; p.bar.tempoAutomations.push(a); }
      for (const [offset, f] of m.fermata ?? []) { const p = place(i, offset); p.bar.addFermata(p.offset, f); }
    });
    masters.push(...made);

    all.forEach((staff, s) => {
      const from_ = stretch.map(i => staff.bars[i]);
      const voices = Math.max(...from_.map(b => b.voices.length));
      const lines = Array.from({ length: voices }, (_, v) => line(from_, starts, v));
      for (let k = 0; k < count; k++) {
        const like = from_[source(k)], bar = new model.Bar();
        Object.assign(bar, { clef: like.clef, clefOttava: like.clefOttava, keySignature: like.keySignature, keySignatureType: like.keySignatureType, simileMark: like.simileMark } satisfies Partial<Bar>);
        if (mode === 'bars') bar.sustainPedals = like.sustainPedals;
        for (let v = 0; v < voices; v++) {
          const voice = new model.Voice();
          bar.addVoice(voice);
          let beats = fill(lines[v], k * length, (k + 1) * length, pulse);
          if (!beats) {
            const silent = new model.Beat();
            silent.isEmpty = v > 0;
            silent.duration = model.Duration.Whole;
            beats = [silent];
          }
          for (const b of beats) voice.addBeat(b);
        }
        bars[s].push(bar);
      }
    });
  }
  const targets = Array.from({ length: to - from + 1 }, (_, i) => moved.get(from + i)!), indexOf = new Map(masters.map((m, i) => [m, i])), added = masters.length - to - 1;
  const move: MoveTo = (bar, ratio) => {
    if (bar < from) return { bar, ratio };
    if (bar > to) return { bar: bar + added, ratio };
    const p = targets[bar - from](ratio);
    return { bar: indexOf.get(p.bar)!, ratio: p.ratio };
  };
  masters.push(...masterBars.slice(to + 1));
  all.forEach((s, k) => bars[k].push(...s.bars.slice(to + 1)));
  install(work, masters, bars);

  // ties, slides and hammer-ons are found again from the new layout; ids must be unique for that
  let beatId = 0, noteId = 0;
  for (const b of all.flatMap(s => s.bars).flatMap(x => x.voices).flatMap(v => v.beats)) {
    b.id = beatId++;
    for (const n of b.notes) {
      n.id = noteId++;
      Object.assign(n, { tieOrigin: null, tieDestination: null, slideOrigin: null, slideTarget: null, hammerPullOrigin: null, hammerPullDestination: null });
    }
  }
  const fresh = copy(work, settings);
  const next = { masters: fresh.masterBars, bars: staves(fresh).map(s => s.bars) };
  return { move, apply: () => install(score, next.masters, next.bars), revert: () => install(score, old.masters, old.bars) };
}
