import type { LiveNote, Recorder } from '../recorder';
import { $ } from './dom';

const WINDOW = 960 * 8;
let notes: LiveNote[] = [];
let frame = 0;

/** Provisional tab of what is being played. It scrolls every frame; the listening runs less often. */
export function drawLive(recorder: Recorder) {
  const canvas = $<HTMLCanvasElement>('live');
  const { clientWidth: w, clientHeight: h } = canvas, dpr = devicePixelRatio;
  if (canvas.width !== Math.round(w * dpr)) canvas.width = Math.round(w * dpr);
  if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const strings = recorder.staff.tuning.length;
  const y = (s: number) => 14 + ((strings - s) * (h - 28)) / Math.max(1, strings - 1);
  const head = w - 40;
  g.fillStyle = '#34373c';
  for (let s = 1; s <= strings; s++) g.fillRect(0, Math.round(y(s)), w, 1);
  const now = recorder.now();
  if (now !== null) {
    if (frame++ % 6 === 0) notes = recorder.live();
    const x = (tick: number) => head - ((now - tick) / WINDOW) * head;
    for (let t = Math.ceil((now - WINDOW) / 960) * 960; t < now; t += 960) g.fillRect(x(t), 6, 1, h - 12);
    g.font = '600 12px "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    for (const n of notes) {
      const from = x(n.start), label = String(n.fret), width = g.measureText(label).width + 6;
      g.fillStyle = 'rgba(224,138,74,.4)';
      g.fillRect(from, y(n.string) - 2, Math.max(0, x(Math.min(n.end, now)) - from), 4);
      g.fillStyle = '#17181a';
      g.fillRect(from - 2, y(n.string) - 7, width, 14);
      g.fillStyle = '#f0b384';
      g.fillText(label, from + 1, y(n.string) + 1);
    }
  } else { notes = []; frame = 0; }
  g.fillStyle = '#e5484d';
  g.fillRect(head, 4, 1, h - 8);
}
