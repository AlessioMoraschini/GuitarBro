import { assignFrets } from '../core/fretting';
import { DEGREES, matchScales, NOTE_NAMES, scaleHas, type HeardNote, type ScaleMatch } from '../core/scales';
import { $, el } from './dom';

export type NeckView = 'neck' | 'keyboard';
export type NeckLabels = 'names' | 'degrees';
const FRETS = 24, LOW_KEY = 24, HIGH_KEY = 96;
const COLORS = { root: '#e08a4a', played: '#c3c6cb', scale: '#4a4e55', live: '#5fd08a', ink: '#17181a', text: '#d9dbde', line: '#4a4d53', muted: '#7f838a' };
const isBlack = (pitch: number) => [1, 3, 6, 8, 10].includes(pitch % 12);

/** Scales that fit the selected music, drawn on the neck or the keyboard with the incoming notes on top. */
export class NeckPanel {
  view: NeckView = 'neck';
  labels: NeckLabels = 'names';
  /** As the player looks down on it, the lowest string is the nearest one, on top. */
  lowOnTop = true;
  private open: number[] = [];
  private used = new Set<number>();
  private matches: ScaleMatch[] = [];
  private chosen: ScaleMatch | null = null;
  private pinned = '';
  private bar: Set<number> | null = null;
  private live: number[] = [];
  private readonly canvas = $<HTMLCanvasElement>('neckCanvas');

  constructor() { new ResizeObserver(() => this.draw()).observe(this.canvas); }

  /** @param open open string pitches, lowest first; empty when the track has no strings */
  setMusic(notes: HeardNote[], from: string, open: number[]) {
    this.open = open.length ? open : [40, 45, 50, 55, 59, 64];
    this.used = new Set(notes.map(n => n.pitch % 12));
    this.matches = matchScales(notes);
    const id = (m: ScaleMatch) => `${m.root}:${m.name}`;
    this.chosen = this.matches.find(m => id(m) === this.pinned) ?? this.matches[0] ?? null;
    $('neckFrom').textContent = from;
    $('scales').replaceChildren(...this.matches.map(m => {
      const missing = m.outside.map(pc => NOTE_NAMES[pc]).join(' ');
      const b = el('button', { type: 'button', className: 'scale', title: missing ? `${m.percent}% of the playing time is in this scale. Outside: ${missing}` : 'Every note is in this scale' },
        `${NOTE_NAMES[m.root]} ${m.name}`, el('small', {}, missing ? `without ${missing}` : ''), el('b', {}, `${m.percent}%`));
      b.setAttribute('aria-pressed', String(m === this.chosen));
      b.onclick = () => {
        this.pinned = id(m);
        this.chosen = m;
        for (const x of $('scales').children) x.setAttribute('aria-pressed', String(x === b));
        this.draw();
      };
      return b;
    }));
    if (!this.matches.length) $('scales').append(el('p', {}, 'No notes here. Drag over the score, or pick a track that has some.'));
    this.draw();
  }

  /** Pitch classes of the bar being played, or null when the player is still. */
  setBar(pitchClasses: Set<number> | null) { this.bar = pitchClasses; this.draw(); }

  setLive(pitches: number[]) {
    if (pitches.length === this.live.length && pitches.every((p, i) => p === this.live[i])) return;
    this.live = pitches;
    this.draw();
  }

  private label(pitch: number) {
    return this.labels === 'degrees' && this.chosen ? DEGREES[(pitch - this.chosen.root + 12) % 12] : NOTE_NAMES[pitch % 12];
  }
  /** Colour of a note at rest, or null when it is not worth showing. */
  private tone(pitch: number): string | null {
    const pc = pitch % 12;
    if (this.chosen && pc === this.chosen.root) return COLORS.root;
    if (this.chosen && !scaleHas(this.chosen, pc)) return null;
    return (this.bar ?? this.used).has(pc) ? COLORS.played : this.chosen ? COLORS.scale : null;
  }

  draw() {
    const { canvas } = this, w = canvas.clientWidth, h = canvas.clientHeight, dpr = devicePixelRatio;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const g = canvas.getContext('2d')!;
    g.scale(dpr, dpr);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if (this.view === 'neck') this.drawNeck(g, w, h); else this.drawKeyboard(g, w, h);
  }

  private drawNeck(g: CanvasRenderingContext2D, w: number, h: number) {
    const n = this.open.length, nut = 34, fretW = (w - nut - 6) / FRETS, top = 12, bottom = h - 26;
    const y = (s: number) => top + ((this.lowOnTop ? s : n - 1 - s) * (bottom - top)) / (n - 1);
    const x = (fret: number) => (fret ? nut + (fret - 0.5) * fretW : 16);
    g.fillStyle = '#2b2e33';
    for (const f of [3, 5, 7, 9, 12, 15, 17, 19, 21, 24]) g.fillRect(nut + (f - 1) * fretW, top - 4, fretW, bottom - top + 8);
    g.fillStyle = COLORS.line;
    for (let f = 0; f <= FRETS; f++) g.fillRect(Math.round(nut + f * fretW), top - 4, f ? 1 : 3, bottom - top + 8);
    for (let s = 0; s < n; s++) g.fillRect(nut, Math.round(y(s)), w - nut - 6, s < n / 2 ? 2 : 1);
    g.font = '10px "Segoe UI", sans-serif';
    g.fillStyle = COLORS.muted;
    for (const f of [3, 5, 7, 9, 12, 15, 17, 19, 21, 24]) g.fillText(String(f), x(f), h - 6);

    const r = Math.min(9, (bottom - top) / (n - 1) / 2 - 0.5, fretW / 2 - 1);
    const best = new Set((this.live.length ? assignFrets([this.live], this.open)[0] : []).map(f => `${f.string - 1}:${f.fret}`));
    for (let s = 0; s < n; s++) for (let f = 0; f <= FRETS; f++) {
      const pitch = this.open[s] + f, tone = this.tone(pitch), sounding = this.live.includes(pitch), main = best.has(`${s}:${f}`);
      if (!tone && !sounding) continue;
      g.beginPath();
      g.arc(x(f), y(s), main ? r + 1 : r, 0, Math.PI * 2);
      g.fillStyle = main ? COLORS.live : tone ?? COLORS.ink;
      g.fill();
      // the same pitch can be played elsewhere on the neck: outline those places
      if (sounding && !main) { g.strokeStyle = COLORS.live; g.lineWidth = 2; g.stroke(); }
      g.fillStyle = main || tone === COLORS.root || tone === COLORS.played ? COLORS.ink : COLORS.text;
      g.fillText(this.label(pitch), x(f), y(s) + 0.5);
    }
  }

  private drawKeyboard(g: CanvasRenderingContext2D, w: number, h: number) {
    const whites = Array.from({ length: HIGH_KEY - LOW_KEY + 1 }, (_, i) => LOW_KEY + i).filter(p => !isBlack(p));
    const keyW = w / whites.length, height = h - 6;
    const place = (p: number) => (isBlack(p) ? { x: (whites.indexOf(p - 1) + 1) * keyW - keyW * 0.31, w: keyW * 0.62, h: height * 0.6 } : { x: whites.indexOf(p) * keyW, w: keyW - 1, h: height });
    g.font = '10px "Segoe UI", sans-serif';
    for (const black of [false, true]) for (let p = LOW_KEY; p <= HIGH_KEY; p++) {
      if (isBlack(p) !== black) continue;
      const k = place(p), sounding = this.live.includes(p), tone = this.tone(p);
      g.fillStyle = sounding ? COLORS.live : black ? '#17181a' : '#8b8f96';
      g.fillRect(k.x, 0, k.w, k.h);
      if (black) { g.strokeStyle = '#33363b'; g.lineWidth = 1; g.strokeRect(k.x + 0.5, 0.5, k.w - 1, k.h - 1); }
      const cx = k.x + k.w / 2, cy = k.h - 12;
      if (tone && !sounding) {
        g.beginPath();
        g.arc(cx, cy, Math.min(8, k.w / 2 - 0.5), 0, Math.PI * 2);
        g.fillStyle = tone;
        g.fill();
      }
      if (tone || sounding) {
        g.fillStyle = tone === COLORS.scale && !sounding ? COLORS.text : COLORS.ink;
        g.fillText(this.label(p), cx, cy + 0.5);
      } else if (p % 12 === 0) { g.fillStyle = COLORS.ink; g.fillText(`C${p / 12 - 1}`, cx, cy); }
    }
  }
}
