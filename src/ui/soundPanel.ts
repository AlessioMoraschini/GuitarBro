import { STUDIO, STUDIO_DRUMS, type StudioGroup } from '../core/instruments';
import { SOUND_GROUPS } from '../core/sounds';
import { combine, setProps, type Edit } from '../score/editing';
import {
  addEffect, changeEffect, copySound, describeEffect, EFFECTS, moveEffect, removeEffect, removeSound, setLane, setProgram, setStudio, SLOTS, soundAt, studioFor,
  type Effect, type GpVersion, type Rack, type Sound,
} from '../score/rack';
import { withPoint, point } from '../core/automation';
import { $, el, icon, press } from './dom';
import { knob } from './knob';

const COLORS: Record<string, string> = {
  amp: '#e0b95c', drive: '#ff8a50', reverb: '#6fb8e0', delay: '#8b9df0', modulation: '#bd8fe0', eq: '#7fcf92', dynamics: '#e58aa2', wah: '#d0dc62', volume: '#a9adb5',
};
const KIND_LABELS: Record<string, string> = { amp: 'Amps', drive: 'Drive', dynamics: 'Dynamics', eq: 'Equalizers', modulation: 'Modulation', delay: 'Delay', reverb: 'Reverb', wah: 'Wah' };

export interface PanelHandlers { run(edit: Edit, note?: string): void; rename(): void; busy(): boolean }
interface Shown { rack: Rack; index: number; name: string; drums: boolean; bar: number }

const labelled = (text: string, control: HTMLElement, title = '') => el('label', { title }, text, control);
const button = (label: string, name: string, onclick: () => void, disabled = false) => {
  const b = el('button', { type: 'button', className: 'icon', title: label, onclick, disabled }, icon(name));
  b.setAttribute('aria-label', label);
  return b;
};
function groups<T extends string | number>(list: { label: string; items: [string, T][] }[]) {
  return list.map(g => { const o = el('optgroup', { label: g.label }); o.append(...g.items.map(([text, value]) => new Option(text, String(value)))); return o; });
}

/** The side panel: which instrument a track uses, its sounds along the song, and their pedals and amps. */
export class SoundPanel {
  private shown: Shown | null = null;
  private editing = 0;
  constructor(private readonly on: PanelHandlers) {}

  /** The sound being edited, or the one in use at the cursor. */
  private sound(s: Shown): Sound {
    const r = s.rack.tracks[s.index];
    return r.sounds.find(x => x.key === this.editing) ?? soundAt(r, s.bar);
  }

  show(next: Shown) {
    // another track or another moment: follow the music again
    if (this.shown && (this.shown.rack !== next.rack || this.shown.index !== next.index || this.shown.bar !== next.bar)) this.editing = 0;
    this.shown = next;
    this.draw();
  }

  private draw() {
    const s = this.shown, panel = $('gear');
    if (!s || !s.rack.tracks[s.index]) return;
    const focus = (document.activeElement as HTMLElement | null)?.dataset.key, busy = this.on.busy();
    const { rack } = s, r = rack.tracks[s.index], sound = this.sound(s), studio = rack.version !== 'midi';
    const parts: (Node | string)[] = [el('h2', { className: 'title' }, el('span', { title: s.name }, s.name), button('Rename the track', 'pencil', () => this.on.rename(), busy))];

    const version = el('select', { id: 'gpVersion' }, new Option('Guitar Pro 3 to 6', 'midi'), new Option('Guitar Pro 7', '7'), new Option('Guitar Pro 8', '8'));
    version.value = rack.version;
    version.onchange = () => this.on.run(setProps(rack, { version: version.value as GpVersion }));
    parts.push(labelled('Instruments of', version, 'Which list of instruments to choose from, and the version that saved files are meant for'));
    if (rack.source) parts.push(el('p', { className: 'hint' }, `This file comes from ${/^\d/.test(rack.source) ? `Guitar Pro ${rack.source}` : rack.source}.`));

    if (studio) {
      const select = el('select', { id: 'studio' }), lists: StudioGroup[] = s.drums ? [STUDIO_DRUMS] : STUDIO;
      if (!sound.patch) select.append(new Option('None, MIDI only', ''));
      else if (!lists.some(g => sound.patch! in g.sets)) select.append(new Option(sound.patch.replace(/-/g, ' '), sound.patch));
      select.append(...groups(lists.map(g => ({ label: g.label, items: Object.entries(g.sets).map(([id, name]) => [name, id] as [string, string]) }))));
      select.value = sound.patch ?? '';
      select.onchange = () => { if (select.value) this.on.run(setStudio(r, sound, select.value)); };
      parts.push(labelled('Instrument', select, 'The studio instrument Guitar Pro will use'));
    }
    if (!s.drums) {
      const midi = el('select', { id: 'sound' }, ...groups(SOUND_GROUPS.map(([label, names], g) => ({ label, items: names.map((n, i) => [n, g * 8 + i] as [string, number]) }))));
      midi.value = String(sound.program);
      midi.onchange = () => this.on.run(setProgram(r, sound, Number(midi.value)));
      parts.push(labelled(studio ? 'Heard here as' : 'Instrument', midi, 'What playback and Hear yourself use'));
    }

    if (r.sounds.length > 1) {
      const pick = el('select', { id: 'soundPick' }, ...r.sounds.map((x, i) => new Option(`${i + 1}. ${x.name}`, String(x.key))));
      pick.value = String(sound.key);
      pick.onchange = () => { this.editing = Number(pick.value); this.draw(); };
      parts.push(labelled('Sound to edit', pick, 'This track changes sound along the song'));
    }
    const row = el('div', { className: 'sounds' });
    const here = soundAt(r, s.bar);
    if (here !== sound) row.append(el('button', { type: 'button', id: 'useSound', onclick: () => this.on.run(setLane(r, 'changes', withPoint(r.changes, point(s.bar, 0, sound.key)))) }, `Use from bar ${s.bar + 1}`));
    else if (s.bar) row.append(el('button', { type: 'button', id: 'newSound', title: 'Copies this sound: change its instrument and pedals from this bar on', onclick: () => {
      const made = copySound(r, sound);
      this.on.run(combine(made.edit, setLane(r, 'changes', withPoint(r.changes, point(s.bar, 0, made.sound.key)))));
    } }, `New sound from bar ${s.bar + 1}`));
    if (r.sounds.length > 1) row.append(button('Remove this sound', 'trash', () => { this.editing = 0; this.on.run(removeSound(r, sound)); }));
    if (row.children.length) parts.push(row);

    if (!studio) parts.push(el('p', { className: 'hint' }, 'Guitar Pro 3 to 6 files use MIDI instruments here. Choose Guitar Pro 7 or 8 for studio instruments, pedals and amps.'));
    else {
      parts.push(el('h3', {}, 'Pedals and amp'), ...this.chain(sound, 'track', extra => (sound.patch || !studioFor(sound.program) || s.drums ? combine(extra, setProps(r, { studio: true })) : combine(setStudio(r, sound, Object.keys(studioFor(sound.program)!.sets)[0]), extra))));
      const master = el('details', {}, el('summary', {}, 'Master effects'), ...this.chain(rack.master, 'master', e => e));
      master.open = this.masterOpen;
      master.ontoggle = () => { this.masterOpen = master.open; };
      parts.push(master, el('p', { className: 'hint' }, 'Guitar Pro plays these effects. Here they are edited and saved, not heard yet.'));
    }
    panel.replaceChildren(...parts);
    panel.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button, select').forEach(c => { if (busy) c.disabled = true; });
    if (focus) panel.querySelector<HTMLElement>(`[data-key="${focus}"]`)?.focus();
  }
  private masterOpen = false;

  private chain(owner: { effects: (Effect | null)[] }, where: string, onAdd: (e: Edit) => Edit): Node[] {
    const list = owner.effects.map((e, at) => ({ e, at })).filter((x): x is { e: Effect; at: number } => !!x.e);
    const cards = list.map(({ e, at }, n) => {
      const { kind, name } = describeEffect(e.id);
      const power = el('button', { type: 'button', className: 'power', title: e.bypassed ? 'Off: click to switch on' : 'On: click to switch off', onclick: () => this.on.run(changeEffect(owner, at, { bypassed: !e.bypassed })) }, el('i', {}), name);
      press(power, !e.bypassed);
      const tools = el('span', { className: 'tools' },
        button(`Move ${name} earlier`, 'up', () => this.on.run(moveEffect(owner, at, list[n - 1].at - at)), n === 0),
        button(`Move ${name} later`, 'down', () => this.on.run(moveEffect(owner, at, list[n + 1].at - at)), n === list.length - 1),
        button(`Remove ${name}`, 'trash', () => this.on.run(removeEffect(owner, at))));
      // the file stores the controls in order but without names, so none are invented here
      const knobs = el('div', { className: 'knobs' }, ...e.parameters.map((value, i) => knob({
        value, label: `${name}, control ${i + 1}`, key: `${where}:${at}:${i}`,
        commit: v => this.on.run(changeEffect(owner, at, { parameters: e.parameters.map((p, k) => (k === i ? v : p)) })),
      })));
      const card = el('div', { className: `pedal${e.bypassed ? ' off' : ''}` }, el('div', { className: 'head' }, power, tools), knobs);
      card.style.setProperty('--c', COLORS[kind] ?? '#a9adb5');
      return card;
    });
    if (where === 'master') return cards.length ? cards : [el('p', { className: 'hint' }, 'None in this song.')];
    const add = el('select', { className: 'add', id: 'addEffect', disabled: list.length >= SLOTS }, new Option(list.length >= SLOTS ? 'All six slots are in use' : 'Add an effect', ''),
      ...groups(Object.entries(KIND_LABELS).map(([kind, label]) => ({ label, items: Object.keys(EFFECTS).filter(id => describeEffect(id).kind === kind).map(id => [describeEffect(id).name, id] as [string, string]) }))));
    add.setAttribute('aria-label', 'Add an effect');
    add.onchange = () => { if (add.value) this.on.run(onAdd(addEffect(owner, add.value, EFFECTS[add.value]))); };
    return [...cards, add];
  }
}
