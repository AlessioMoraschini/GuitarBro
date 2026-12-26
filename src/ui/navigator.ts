import type * as alphaTab from '@coderline/alphatab';
import { $, el, press } from './dom';

const ROW = 26, HEAD = 20;
/** Width of a bar, shared with the automation lane. */
/** Width of a bar: short songs fill the space, long ones scroll. The automation lane shares it. */
export let CELL = 20;
type Track = alphaTab.model.Track;

const PALETTE = ['#c9804f', '#5f93b5', '#6a9f78', '#b39a55', '#9072ab', '#b06a7d', '#559c94', '#7d88b8'];

export interface NavigatorHandlers {
  select(track: number, bar: number | null): void;
  /** Shift+click: everything from the selected bar to this one. */
  extend(bar: number): void;
  /** The bars got wider or narrower. */
  resized(): void;
  canRename(): boolean;
  rename(track: Track, name: string): void;
  mute(track: Track, on: boolean): void;
  solo(track: Track, on: boolean): void;
  /** While the fader moves, then once when it is let go. */
  volume(track: Track, value: number, done: boolean): void;
}

/** Bottom overview: one row per track, one cell per bar. */
export class Navigator {
  private score: alphaTab.model.Score | null = null;
  private track = 0;
  private bar = 0;
  private playing = -1;
  private readonly canvas = $<HTMLCanvasElement>('bars');

  constructor(private readonly on: NavigatorHandlers) {
    this.canvas.addEventListener('click', e => {
      if (!this.score) return;
      const bar = Math.floor(e.offsetX / CELL), track = Math.floor((e.offsetY - HEAD) / ROW);
      if (bar >= this.score.masterBars.length) return;
      if (e.shiftKey) on.extend(bar);
      else on.select(Math.max(0, Math.min(this.score.tracks.length - 1, track < 0 ? this.track : track)), bar);
    });
  }

  /** The file's colours, unless every track shares the default one. */
  private color(t: Track) {
    const plain = new Set(this.score!.tracks.map(x => x.color.rgba)).size === 1;
    return plain ? PALETTE[t.index % PALETTE.length] : t.color.rgba;
  }

  load(score: alphaTab.model.Score) {
    this.score = score;
    $('tracks').replaceChildren(...score.tracks.map(t => {
      const info = t.playbackInfo;
      const flag = (label: string, title: string, key: 'isMute' | 'isSolo', apply: (on: boolean) => void) => {
        const b = el('button', { className: 'mini toggle', textContent: label, title });
        b.setAttribute('aria-label', `${title} ${t.name}`);
        press(b, info[key]);
        b.onclick = e => { e.stopPropagation(); info[key] = !info[key]; press(b, info[key]); apply(info[key]); };
        return b;
      };
      const volume = el('input', { type: 'range', min: '0', max: '16', step: '0.1', value: String(info.volume), title: 'Volume' });
      volume.setAttribute('aria-label', `Volume ${t.name}`);
      volume.onclick = e => e.stopPropagation();
      volume.oninput = () => this.on.volume(t, Number(volume.value), false);
      volume.onchange = () => this.on.volume(t, Number(volume.value), true);
      const row = el('div', { className: 'track' },
        el('button', { className: 'name', textContent: `${t.index + 1}. ${t.name}`, title: `${t.name}\nDouble-click to rename`, ondblclick: () => { if (this.on.canRename()) this.rename(t.index); } }),
        flag('M', 'Mute', 'isMute', v => this.on.mute(t, v)), flag('S', 'Solo', 'isSolo', v => this.on.solo(t, v)), volume);
      row.style.setProperty('--c', this.color(t));
      row.onclick = () => this.on.select(t.index, null);
      return row;
    }));
    this.draw();
  }

  /** Whether the names on screen are the ones of the score. */
  named(score: alphaTab.model.Score) { return score.tracks.every((t, i) => $('tracks').children[i]?.querySelector('.name')?.getAttribute('title')?.startsWith(`${t.name}\n`)); }

  /** Turns the name into a text field: Enter or leaving it confirms, Esc cancels. */
  rename(index: number) {
    const t = this.score?.tracks[index], name = $('tracks').children[index]?.querySelector<HTMLElement>('.name');
    if (!t || !name) return;
    const input = el('input', { className: 'name', value: t.name, maxLength: 60 });
    input.setAttribute('aria-label', 'Track name');
    let open = true;
    const close = (keep: boolean) => {
      if (!open) return;
      open = false;
      input.replaceWith(name);
      const text = input.value.trim();
      if (keep && text && text !== t.name) this.on.rename(t, text);
    };
    input.onclick = e => e.stopPropagation();
    input.onblur = () => close(true);
    input.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') close(e.key === 'Enter'); };
    name.replaceWith(input);
    input.focus();
    input.select();
  }

  update(track: number, bar: number) { this.track = track; this.bar = bar; this.draw(); }

  playhead(bar: number) {
    if (bar === this.playing) return;
    this.playing = bar;
    this.draw();
    const box = $('barsScroll'), x = bar * CELL;
    if (bar >= 0 && (x < box.scrollLeft || x > box.scrollLeft + box.clientWidth - CELL * 2)) box.scrollLeft = x - CELL * 2;
  }

  draw() {
    const { score, canvas } = this;
    if (!score) return;
    [...$('tracks').querySelectorAll<HTMLInputElement>('input[type=range]')].forEach((v, i) => { if (score.tracks[i] && v !== document.activeElement) v.value = String(score.tracks[i].playbackInfo.volume); });
    [...$('tracks').children].forEach((r, i) => r.classList.toggle('on', i === this.track));
    const cell = Math.max(20, Math.min(64, Math.floor($('barsScroll').clientWidth / score.masterBars.length)));
    if (cell !== CELL) { CELL = cell; this.on.resized(); }
    const w = score.masterBars.length * CELL, h = HEAD + score.tracks.length * ROW, dpr = Math.min(devicePixelRatio, 32000 / w);
    canvas.width = w * dpr; canvas.height = h * dpr;
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    const g = canvas.getContext('2d')!;
    g.scale(dpr, dpr);
    g.font = '10px "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    score.masterBars.forEach((m, i) => {
      g.fillStyle = m.section ? '#ffb84d' : '#7f838a';
      if (m.section) g.fillRect(i * CELL, 0, 2, HEAD);
      if (i % 4 === 0 || m.section) g.fillText(String(i + 1), i * CELL + 4, HEAD / 2);
    });
    score.tracks.forEach((t, r) => {
      const color = this.color(t);
      const y = HEAD + r * ROW;
      if (r === this.track) { g.fillStyle = '#2a2d35'; g.fillRect(0, y, w, ROW); }
      for (let i = 0; i < score.masterBars.length; i++) {
        const filled = t.staves.some(s => s.bars[i] && !s.bars[i].isRestOnly);
        g.globalAlpha = filled ? 0.8 : 0.09;
        g.fillStyle = filled ? color : '#ffffff';
        g.fillRect(i * CELL + 1, y + 3, CELL - 2, ROW - 6);
      }
      g.globalAlpha = 1;
    });
    g.strokeStyle = '#e6e7e9'; g.lineWidth = 1;
    g.strokeRect(this.bar * CELL + 0.5, HEAD + this.track * ROW + 1.5, CELL - 1, ROW - 3);
    if (this.playing >= 0) { g.fillStyle = 'rgba(255,255,255,.16)'; g.fillRect(this.playing * CELL, 0, CELL, h); }
  }
}
