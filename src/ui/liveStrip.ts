import type { Recorder } from '../recorder';
import { $ } from './dom';

const WINDOW = 960 * 8;

/** Provisional tab of what is being played, before it is written to the score. */
export function drawLive(recorder: Recorder) {
  const canvas = $<HTMLCanvasElement>('live');
  const { clientWidth: w, clientHeight: h } = canvas;
  canvas.width = w * devicePixelRatio; canvas.height = h * devicePixelRatio;
  const g = canvas.getContext('2d')!;
  g.scale(devicePixelRatio, devicePixelRatio);
  const strings = recorder.staff.tuning.length;
  const y = (s: number) => 20 + ((strings - s) * (h - 40)) / (strings - 1);
  const { now, notes } = recorder.live();
  const x = (tick: number) => w - 40 - ((now - tick) / WINDOW) * (w - 60);
  g.strokeStyle = '#4a4036';
  for (let s = 1; s <= strings; s++) { g.beginPath(); g.moveTo(10, y(s)); g.lineTo(w - 10, y(s)); g.stroke(); }
  for (let t = Math.ceil((now - WINDOW) / 960) * 960; t < now; t += 960) { g.globalAlpha = 0.4; g.beginPath(); g.moveTo(x(t), 14); g.lineTo(x(t), h - 14); g.stroke(); }
  g.globalAlpha = 1;
  g.font = '600 15px "Segoe UI", sans-serif';
  g.textBaseline = 'middle';
  for (const n of notes) {
    const from = x(n.start), label = String(n.fret), width = g.measureText(label).width + 6;
    g.fillStyle = 'rgba(255,122,61,.35)';
    g.fillRect(from, y(n.string) - 3, Math.max(0, x(Math.min(n.end, now)) - from), 6);
    g.fillStyle = '#16130f';
    g.fillRect(from - 2, y(n.string) - 9, width, 18);
    g.fillStyle = '#ff9a68';
    g.fillText(label, from + 1, y(n.string) + 1);
  }
  g.fillStyle = '#ff4b4b';
  g.fillRect(w - 40, 10, 2, h - 20);
}
