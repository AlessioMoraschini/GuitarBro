import type * as alphaTab from '@coderline/alphatab';
import { point, tidy, withPoint, type Point } from '../core/automation';
import type { Edit } from '../score/editing';
import { tempoPoints, writeTempo } from '../score/measures';
import { setLane, setMasterLane, type Rack } from '../score/rack';
import { $ } from './dom';
import { CELL } from './navigator';

const HEIGHT = 92, PAD = 12, REACH = 8;
type Score = alphaTab.model.Score;

export interface AutomationHandlers {
  /** `bar` is given when the drawn score changes too. */
  run(edit: Edit, bar?: number): void;
  meter(from: number, to: number): void;
  busy(): boolean;
}
interface Lane {
  label: string;
  points(): Point[];
  write?(points: Point[]): Edit;
  /** What is typed and shown, from the stored value and back. */
  show(v: number): number; store(v: number): number;
  min: number; max: number; step: number; unit: string;
  range(points: Point[]): [number, number];
  redraws?: boolean;
  steps?: boolean;
}
const percent = { show: (v: number) => Math.round(v * 1000) / 10, store: (v: number) => v / 100, min: 0, max: 100, step: 1, unit: '%', range: (): [number, number] => [0, 1] };
const sides = { show: (v: number) => Math.round((v - 0.5) * 200), store: (v: number) => v / 200 + 0.5, min: -100, max: 100, step: 1, unit: 'left - / right +', range: (): [number, number] => [0, 1] };
const plain = { show: (v: number) => v, store: (v: number) => v };

/** Everything that changes along the song, drawn under the bars it belongs to. */
export class AutomationPanel {
  private score: Score | null = null;
  private rack: Rack | null = null;
  private track = 0;
  private bar = 0;
  private playing = -1;
  private lane = 'tempo';
  private selected = 0;
  private drag: { points: Point[]; range: [number, number] } | null = null;
  private readonly canvas = $<HTMLCanvasElement>('lane');
  private readonly pick = $<HTMLSelectElement>('laneSelect');
  private readonly value = $<HTMLInputElement>('pointValue');
  private readonly soundValue = $<HTMLSelectElement>('pointSound');
  private readonly glide = $<HTMLInputElement>('pointGlide');
  private readonly barInput = $<HTMLInputElement>('pointBar');
  private readonly beatInput = $<HTMLInputElement>('pointBeat');

  constructor(private readonly on: AutomationHandlers) {
    this.pick.onchange = () => { this.lane = this.pick.value; this.selected = 0; this.draw(); };
    const change = (f: (p: Point) => Point) => () => {
      const lane = this.lanes()[this.lane], points = lane.points(), p = points[this.selected];
      if (!p || !lane.write || this.on.busy()) return this.draw();
      const next = f(p);
      this.commit(this.selected ? withPoint(points.filter(x => x !== p), next) : tidy([{ ...next, bar: 0, ratio: 0 }, ...points.slice(1)]), next);
    };
    this.value.onchange = change(p => {
      const lane = this.lanes()[this.lane], v = Number(this.value.value);
      return this.value.value === '' || !Number.isFinite(v) ? p : { ...p, value: lane.store(Math.max(lane.min, Math.min(lane.max, v))) };
    });
    this.soundValue.onchange = change(p => ({ ...p, value: Number(this.soundValue.value) }));
    this.glide.onchange = change(p => ({ ...p, linear: this.glide.checked }));
    this.barInput.onchange = this.beatInput.onchange = change(p => {
      const bars = this.score!.masterBars, bar = Math.max(0, Math.min(bars.length - 1, Math.round(Number(this.barInput.value)) - 1 || 0)), beats = bars[bar].timeSignatureNumerator;
      return { ...p, bar, ratio: Math.max(0, Math.min(beats - 0.01, (Number(this.beatInput.value) || 1) - 1)) / beats };
    });
    $('pointAdd').onclick = () => this.add(this.bar, 0);
    $('pointRemove').onclick = () => this.remove();
    this.canvas.onpointerdown = e => this.press(e);
    this.canvas.onkeydown = e => this.key(e);
    const scroll = $('barsScroll'), view = $('laneScroll');
    scroll.addEventListener('scroll', () => { view.scrollLeft = scroll.scrollLeft; });
    view.addEventListener('scroll', () => { if (Math.abs(scroll.scrollLeft - view.scrollLeft) > 1) scroll.scrollLeft = view.scrollLeft; });
  }

  get open() { return !$('automation').hidden; }
  load(score: Score, rack: Rack) { this.score = score; this.rack = rack; this.selected = 0; }
  update(track: number, bar: number) {
    if (track !== this.track) this.selected = 0;
    this.track = track; this.bar = bar;
    this.draw();
  }
  playhead(bar: number) { if (bar !== this.playing) { this.playing = bar; if (this.open) this.paint(); } }

  private lanes(): Record<string, Lane> {
    const score = this.score!, rack = this.rack!, r = rack.tracks[this.track];
    const meters: Point[] = score.masterBars.flatMap((m, i) => {
      const b = score.masterBars[i - 1];
      return !b || b.timeSignatureNumerator !== m.timeSignatureNumerator || b.timeSignatureDenominator !== m.timeSignatureDenominator ? [point(i, 0, i)] : [];
    });
    return {
      tempo: { label: 'Tempo', points: () => tempoPoints(score), write: p => writeTempo(score, p), ...plain, min: 20, max: 400, step: 1, unit: 'BPM', redraws: true,
        range: p => { const v = p.map(x => x.value), lo = Math.min(...v), hi = Math.max(...v), room = Math.max(20, (hi - lo) * 0.25); return [Math.max(20, lo - room), Math.min(400, hi + room)]; } },
      meter: { label: 'Time signature', points: () => meters, ...plain, min: 0, max: 0, step: 1, unit: '', steps: true, range: () => [0, 1] },
      sound: { label: 'Track: sound', points: () => r.changes, write: p => setLane(r, 'changes', p), ...plain, min: 0, max: 0, step: 1, unit: '', steps: true, range: () => [0, 1] },
      volume: { label: 'Track: volume', points: () => r.volume, write: p => setLane(r, 'volume', p), ...percent },
      pan: { label: 'Track: pan', points: () => r.pan, write: p => setLane(r, 'pan', p), ...sides },
      masterVolume: { label: 'Master: volume', points: () => rack.master.volume, write: p => setMasterLane(rack, 'volume', p), ...percent },
      masterPan: { label: 'Master: pan', points: () => rack.master.pan, write: p => setMasterLane(rack, 'pan', p), ...sides },
    };
  }
  private commit(points: Point[], keep: Point | null) {
    const lane = this.lanes()[this.lane];
    this.selected = keep ? Math.max(0, points.findIndex(p => p.bar === keep.bar && Math.abs(p.ratio - keep.ratio) < 1e-4)) : 0;
    this.on.run(lane.write!(points), lane.redraws ? 0 : undefined);
  }
  private add(bar: number, ratio: number, value?: number) {
    const lane = this.lanes()[this.lane];
    if (this.on.busy()) return;
    if (!lane.write) return this.openMeter(bar);
    const points = lane.points(), before = points.filter(p => p.bar < bar || (p.bar === bar && p.ratio <= ratio)).pop() ?? points[0];
    const sounds = this.rack!.tracks[this.track].sounds;
    // a new change of sound is only useful if it is another sound
    const next = this.lane === 'sound' ? sounds[(sounds.findIndex(s => s.key === before.value) + 1) % sounds.length].key : value ?? before.value;
    const p = point(bar, ratio, next, false);
    this.commit(withPoint(points, p), p);
  }
  private remove() {
    const lane = this.lanes()[this.lane], points = lane.points();
    if (!lane.write || !this.selected || this.on.busy()) return;
    this.commit(points.filter((_, i) => i !== this.selected), points[this.selected - 1]);
  }
  private openMeter(bar: number) {
    const points = this.lanes().meter.points(), at = points.findLastIndex(p => p.bar <= bar);
    this.on.meter(points[at].bar, (points[at + 1]?.bar ?? this.score!.masterBars.length) - 1);
  }

  // ---------- drawing ----------
  private x(p: Point) { return (p.bar + p.ratio) * CELL + 3; }
  private y(v: number, [lo, hi]: [number, number]) { return PAD + (1 - (v - lo) / (hi - lo || 1)) * (HEIGHT - PAD * 2); }

  draw() {
    if (!this.open || !this.score || !this.rack?.tracks[this.track]) return;
    const lanes = this.lanes(), busy = this.on.busy();
    this.pick.replaceChildren(...Object.entries(lanes).map(([id, l]) => { const n = l.points().length - 1; return new Option(n > 0 ? `${l.label} (${n} ${n === 1 ? 'change' : 'changes'})` : l.label, id); }));
    this.pick.value = this.lane;
    const lane = lanes[this.lane], points = lane.points();
    this.selected = Math.min(this.selected, points.length - 1);
    const p = points[this.selected], master = this.score.masterBars[p.bar], isSound = this.lane === 'sound', isMeter = !lane.write;
    $('pointEditor').hidden = isMeter;
    $('laneHint').textContent = isMeter ? 'Click a stretch to change its time signature.'
      : isSound && this.rack.tracks[this.track].sounds.length < 2 ? 'One sound so far. Make another from the Sound panel, at the bar where it starts.'
        : this.lane === 'tempo' ? 'Glides are saved for Guitar Pro. Here the tempo changes at once.'
          : this.lane === 'masterPan' ? 'Saved for Guitar Pro, not heard here.' : 'Click the lane to add a change, drag it to move it.';
    this.value.hidden = isSound; this.soundValue.hidden = !isSound; $('pointGlideBox').hidden = !!lane.steps;
    $('pointUnit').textContent = lane.unit;
    Object.assign(this.value, { min: String(lane.min), max: String(lane.max), step: this.lane === 'tempo' ? 'any' : String(lane.step), value: String(lane.show(p.value)) });
    if (isSound) { this.soundValue.replaceChildren(...this.rack.tracks[this.track].sounds.map((s, i) => new Option(`${i + 1}. ${s.name}`, String(s.key)))); this.soundValue.value = String(p.value); }
    this.glide.checked = p.linear;
    this.glide.disabled = busy || this.selected === points.length - 1;
    this.barInput.value = String(p.bar + 1);
    this.beatInput.value = String(Math.round((p.ratio * master.timeSignatureNumerator + 1) * 100) / 100);
    for (const c of [this.barInput, this.beatInput, $<HTMLButtonElement>('pointRemove')]) c.disabled = busy || !this.selected;
    for (const c of [this.value, this.soundValue]) c.disabled = busy;
    $<HTMLButtonElement>('pointAdd').disabled = busy || (isSound && this.rack.tracks[this.track].sounds.length < 2);
    $('pointAdd').textContent = `Add at bar ${this.bar + 1}`;
    this.paint();
  }

  private paint() {
    const { score, canvas } = this;
    if (!score || !this.rack) return;
    const lane = this.lanes()[this.lane], points = this.drag?.points ?? lane.points(), range = this.drag?.range ?? lane.range(points);
    const w = score.masterBars.length * CELL, dpr = Math.min(devicePixelRatio, 32000 / w), g = canvas.getContext('2d')!;
    canvas.width = w * dpr; canvas.height = HEIGHT * dpr;
    canvas.style.width = `${w}px`; canvas.style.height = `${HEIGHT}px`;
    g.scale(dpr, dpr);
    g.font = '11px "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    g.fillStyle = 'rgba(255,255,255,.035)';
    for (let i = 0; i < score.masterBars.length; i += 8) g.fillRect(i * CELL, 0, CELL * 4, HEIGHT);
    g.fillStyle = 'rgba(255,184,77,.10)';
    g.fillRect(this.bar * CELL, 0, CELL, HEIGHT);
    if (this.playing >= 0) { g.fillStyle = 'rgba(255,255,255,.14)'; g.fillRect(this.playing * CELL, 0, CELL, HEIGHT); }
    const label = (p: Point) => (this.lane === 'meter' ? `${score.masterBars[p.bar].timeSignatureNumerator}/${score.masterBars[p.bar].timeSignatureDenominator}`
      : this.lane === 'sound' ? this.rack!.tracks[this.track].sounds.find(s => s.key === p.value)?.name ?? '' : String(Math.round(lane.show(p.value) * 10) / 10));
    if (lane.steps) {
      points.forEach((p, i) => {
        const x = this.x(p) - 3, end = points[i + 1] ? this.x(points[i + 1]) - 3 : w, on = i === this.selected && !!lane.write;
        g.fillStyle = on ? 'rgba(255,184,77,.30)' : i % 2 ? 'rgba(111,184,224,.20)' : 'rgba(111,184,224,.12)';
        g.fillRect(x + 1, PAD, end - x - 2, HEIGHT - PAD * 2);
        g.fillStyle = on ? '#ffb84d' : '#6fb8e0';
        g.fillRect(x, PAD, 3, HEIGHT - PAD * 2);
        g.save(); g.beginPath(); g.rect(x, 0, end - x - 2, HEIGHT); g.clip();
        g.fillStyle = '#e8e9ec'; g.fillText(label(p), x + 8, HEIGHT / 2);
        g.restore();
      });
      return;
    }
    g.strokeStyle = '#6fb8e0'; g.lineWidth = 2;
    g.beginPath();
    points.forEach((p, i) => {
      const x = this.x(p), y = this.y(p.value, range), before = points[i - 1];
      if (!i) g.moveTo(x, y); else { if (!before.linear) g.lineTo(x, this.y(before.value, range)); g.lineTo(x, y); }
    });
    g.lineTo(w, this.y(points[points.length - 1].value, range));
    g.stroke();
    let free = -Infinity;
    points.forEach((p, i) => {
      const x = this.x(p), y = this.y(p.value, range), on = i === this.selected;
      g.fillStyle = on ? '#ffb84d' : '#6fb8e0';
      g.beginPath(); g.arc(x, y, on ? 5 : 4, 0, 7); g.fill();
      if (!on && x < free) return; // no room for its number
      const text = label(p), right = x + 8 + g.measureText(text).width > w;
      g.fillStyle = on ? '#ffd699' : '#b9bdc5';
      g.fillText(text, right ? x - 8 - g.measureText(text).width : x + 8, y > 20 ? y - 9 : y + 11);
      free = x + 14 + g.measureText(text).width;
    });
  }

  // ---------- pointer and keys ----------
  private place(x: number, free: boolean) {
    const bars = this.score!.masterBars, at = Math.max(0, Math.min(bars.length - 0.001, (x - 3) / CELL)), bar = Math.floor(at), beats = bars[bar].timeSignatureNumerator;
    const ratio = free ? at - bar : Math.round((at - bar) * beats) / beats;
    return ratio >= 1 ? (bar + 1 < bars.length ? { bar: bar + 1, ratio: 0 } : { bar, ratio: (beats - 1) / beats }) : { bar, ratio };
  }

  private press(e: PointerEvent) {
    if (e.button || !this.score || !this.rack || this.on.busy()) return;
    this.canvas.focus();
    const lane = this.lanes()[this.lane], points = lane.points(), range = lane.range(points);
    if (!lane.write) return this.openMeter(this.place(e.offsetX, false).bar);
    const near = points.map((p, i) => ({ i, d: lane.steps ? Math.abs(this.x(p) - e.offsetX) : Math.hypot(this.x(p) - e.offsetX, this.y(p.value, range) - e.offsetY) })).sort((a, b) => a.d - b.d)[0];
    const valueOf = (y: number) => {
      const v = range[0] + (1 - (y - PAD) / (HEIGHT - PAD * 2)) * (range[1] - range[0]), shown = Math.round(lane.show(v) / lane.step) * lane.step;
      return Math.max(range[0], Math.min(range[1], lane.store(Math.max(lane.min, Math.min(lane.max, shown)))));
    };
    if (near.d > REACH) {
      const { bar, ratio } = this.place(e.offsetX, e.altKey);
      if (this.lane === 'sound') { this.selected = points.findLastIndex(p => p.bar + p.ratio <= bar + ratio); return this.draw(); }
      return this.add(bar, ratio, valueOf(e.offsetY));
    }
    this.selected = near.i;
    this.draw();
    const start = points[near.i], others = points.filter(p => p !== start), box = this.canvas.getBoundingClientRect(), downX = e.clientX, downY = e.clientY;
    let moved = start, active = false;
    this.canvas.setPointerCapture(e.pointerId);
    this.canvas.onpointermove = m => {
      active ||= Math.hypot(m.clientX - downX, m.clientY - downY) > 3;
      if (!active) return;
      moved = { ...start, ...(near.i ? this.place(m.clientX - box.left, m.altKey) : {}), ...(lane.steps ? {} : { value: valueOf(m.clientY - box.top) }) };
      if (near.i && !moved.bar && moved.ratio < 1e-4) moved = { ...moved, ratio: 1 / this.score!.masterBars[0].timeSignatureNumerator }; // the start keeps its own value
      const next = withPoint(others, moved);
      this.drag = { points: next, range };
      this.selected = next.indexOf(moved);
      this.paint();
    };
    const end = (keep: boolean) => {
      this.canvas.onpointermove = this.canvas.onpointerup = this.canvas.onpointercancel = null;
      const next = this.drag?.points;
      this.drag = null;
      if (keep && next) this.commit(next, moved); else this.draw();
    };
    this.canvas.onpointerup = () => end(true);
    this.canvas.onpointercancel = () => end(false);
  }

  private key(e: KeyboardEvent) {
    const lane = this.lanes()[this.lane], points = lane.points();
    const actions: Record<string, () => void> = {
      Delete: () => this.remove(), Backspace: () => this.remove(),
      ArrowLeft: () => { this.selected = Math.max(0, this.selected - 1); this.draw(); }, ArrowRight: () => { this.selected = Math.min(points.length - 1, this.selected + 1); this.draw(); },
      ArrowUp: () => this.nudge(1), ArrowDown: () => this.nudge(-1),
    };
    if (!actions[e.key] || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation(); // these keys also edit the score
    actions[e.key]();
  }
  private nudge(by: number) {
    const lane = this.lanes()[this.lane], points = lane.points(), p = points[this.selected];
    if (!lane.write || lane.steps || this.on.busy()) return;
    const next = { ...p, value: lane.store(Math.max(lane.min, Math.min(lane.max, lane.show(p.value) + by * lane.step))) };
    this.commit(points.map(x => (x === p ? next : x)), next);
  }
}
