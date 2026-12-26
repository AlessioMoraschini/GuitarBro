import { el } from './dom';

export interface KnobOptions { value: number; label: string; key: string; commit(value: number): void }

const TRAVEL = 140; // pixels from one end to the other

/** Drag up or down, or use the arrow keys. The change counts when the knob is let go. */
export function knob({ value, label, key, commit }: KnobOptions) {
  const dial = el('span', { className: 'dial' }), number = el('output', {});
  const box = el('div', { className: 'knob', tabIndex: 0, title: `${label}: drag up or down, or use the arrows` }, dial, number);
  box.dataset.key = key;
  box.setAttribute('role', 'slider');
  box.setAttribute('aria-label', label);
  box.setAttribute('aria-valuemin', '0');
  box.setAttribute('aria-valuemax', '100');
  let now = value;
  const show = (v: number) => {
    now = Math.max(0, Math.min(1, v));
    dial.style.setProperty('--turn', `${-135 + now * 270}deg`);
    dial.style.setProperty('--fill', `${now * 270}deg`);
    number.textContent = String(Math.round(now * 100));
    box.setAttribute('aria-valuenow', number.textContent);
  };
  show(value);
  box.onpointerdown = e => {
    if (e.button) return;
    const from = now, y = e.clientY;
    box.setPointerCapture(e.pointerId);
    box.focus();
    e.preventDefault();
    box.onpointermove = m => show(from + (y - m.clientY) / (m.shiftKey ? TRAVEL * 5 : TRAVEL));
    const end = (keep: boolean) => { box.onpointermove = box.onpointerup = box.onpointercancel = null; if (!keep) show(from); else if (now !== from) commit(now); };
    box.onpointerup = () => end(true);
    box.onpointercancel = () => end(false);
  };
  box.onkeydown = e => {
    const by = { ArrowUp: 0.01, ArrowRight: 0.01, ArrowDown: -0.01, ArrowLeft: -0.01, PageUp: 0.1, PageDown: -0.1, Home: -1, End: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    e.stopPropagation(); // the arrows also move through the score
    const old = now;
    show(now + by);
    if (now !== old) commit(now);
  };
  return box;
}
