import type { GearEffect, GearFx } from '../score/gearFx';
import { $, el, icon } from './dom';

const COLORS: Record<string, string> = {
  amp: '#d9b45b', drive: '#ff7a3d', reverb: '#6fb3d9', delay: '#7f93e0', modulation: '#b583d6', eq: '#79c48a', dynamics: '#d97a92', wah: '#c9d45b',
};

function pedal(e: GearEffect) {
  const box = el('div', { className: `pedal${e.bypassed ? ' off' : ''}`, title: `${e.id}\n${e.parameters.join('  ')}` }, e.name, e.bypassed ? ' (off)' : '');
  box.style.setProperty('--c', COLORS[e.kind] ?? '#8a7d6e');
  // the file stores knob positions without names, so none are invented here
  const knobs = el('div', { className: 'knobs' }, ...e.parameters.map(v => {
    const k = el('span', { className: 'knob' });
    k.style.setProperty('--turn', `${-135 + Math.max(0, Math.min(1, v)) * 270}deg`);
    return k;
  }));
  box.append(knobs);
  return box;
}

export function renderGear(trackName: string, fx: GearFx | null, trackIndex: number, fromFile: boolean, sound: HTMLElement | null, rename: () => void) {
  const panel = $('gear'), pencil = el('button', { className: 'icon', title: 'Rename the track', onclick: rename }, icon('pencil'));
  pencil.setAttribute('aria-label', 'Rename the track');
  panel.replaceChildren(el('h2', { className: 'title' }, el('span', {}, trackName), pencil), ...(sound ? [el('label', { title: 'What playback and Hear yourself use for this track' }, 'Sound ', sound)] : []));
  if (!fx) {
    panel.append(el('p', {}, fromFile ? 'This file format does not expose its effects. Save it as .gp from Guitar Pro 7 or 8 to see them.' : 'No effects: this tab was not loaded from a .gp file.'));
    return;
  }
  if (!fx.tracks[trackIndex]) panel.append(el('p', {}, 'No effects: this track was added here.'));
  for (const s of fx.tracks[trackIndex] ?? []) {
    panel.append(el('h3', {}, s.name || 'Sound'), ...(s.effects.length ? s.effects.map(pedal) : [el('p', {}, 'No effects')]));
  }
  if (fx.master.length) panel.append(el('h3', {}, 'Master'), ...fx.master.map(pedal));
  panel.append(el('p', {}, 'Shown as stored in the file. Playback does not apply them yet.'));
}
