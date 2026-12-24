import * as alphaTab from '@coderline/alphatab';
import { DYNAMICS } from './core/dynamics';
import type { Polyphony } from './core/audioAnalysis';
import type { WrittenValue } from './core/quantize';
import { enableAudio, enableMidi, listSources, onSourcesChanged } from './input/sources';
import { prefs, setPref } from './preferences';
import { Recorder } from './recorder';
import * as edit from './score/editing';
import { readGearFx, type GearFx } from './score/gearFx';
import { DEMO_TEX, INSTRUMENTS, newScoreTex } from './score/templates';
import { $, el, press, toast } from './ui/dom';
import { renderGear } from './ui/gearPanel';
import { drawLive } from './ui/liveStrip';
import { Navigator } from './ui/navigator';
import './ui/style.css';

const { StaveProfile } = alphaTab;
const api = new alphaTab.AlphaTabApi($('score'), {
  core: { fontDirectory: './font/', includeNoteBounds: true },
  display: { staveProfile: StaveProfile[prefs.view] },
  player: {
    playerMode: alphaTab.PlayerMode.EnabledSynthesizer, soundFont: './soundfont/sonivox.sf2',
    scrollElement: $('scroll'), enableUserInteraction: true,
  },
});

// ---------- state ----------
const history = new edit.History();
let gear: GearFx | null = null;
let fromFile = false;
let fileName = '';
let trackIndex = 0;
let cursor: { beat: alphaTab.model.Beat; string: number } | null = null;
let value = { duration: 4, dots: 0 };
let recorder: Recorder | null = null;
let preparing = false;
let mutedForTake = false;
let midiStale = false;
let midiTimer = 0;

const track = () => api.score?.tracks[trackIndex] ?? null;
const staff = () => track()?.staves[0] ?? null;
const written = (): WrittenValue => ({ ...value, ticks: (3840 / value.duration) * (value.dots ? 1.5 : 1) });
const isPlaying = () => api.playerState === alphaTab.synth.PlayerState.Playing;

// ---------- score ----------
const navigator_ = new Navigator({
  select: (t, bar) => { if (recorder || preparing) return; selectTrack(t, bar ?? cursor?.beat.voice.bar.index ?? 0); if (bar !== null) seek(bar); },
  mute: (t, on) => api.changeTrackMute([t], on),
  solo: (t, on) => api.changeTrackSolo([t], on),
  volume: (t, v) => { const base = t.playbackInfo.volume || 1; api.changeTrackVolume([t], v / base); },
});

function openScore(score: alphaTab.model.Score, name: string, fx: GearFx | null, isFile: boolean) {
  api.stop();
  history.clear();
  gear = fx; fromFile = isFile; fileName = name;
  trackIndex = 0;
  waiting.length = 0;
  draw(() => api.renderScore(score, [0]));
  navigator_.load(score);
  selectTrack(0, 0, false);
}

function selectTrack(index: number, bar: number, render = true) {
  const score = api.score;
  if (!score) return;
  const changed = trackIndex !== index;
  trackIndex = index;
  const s = score.tracks[index].staves[0];
  const beat = s.bars[Math.min(bar, s.bars.length - 1)].voices[0].beats[0];
  setCursor(beat, cursor?.string ?? s.tuning.length);
  if (changed && render) draw(() => api.renderTracks([score.tracks[index]]));
  renderGear(score.tracks[index].name, gear, index, fromFile);
  $('scroll').scrollLeft = 0;
}

function seek(bar: number) {
  const master = api.score?.masterBars[bar];
  if (master && api.tickCache) api.tickPosition = api.tickCache.getMasterBarStart(master);
}

/**
 * The layout worker answers with positions of the beats it was given, so the score must not change
 * while it is drawing: edits typed meanwhile wait for their turn.
 */
let drawing = false;
let drawingTimer = 0;
const waiting: (() => void)[] = [];
function whenDrawn(action: () => void) {
  if (drawing) waiting.push(action); else action();
}
function drawn() {
  drawing = false;
  clearTimeout(drawingTimer);
  while (!drawing && waiting.length) waiting.shift()!();
}
function draw(render: () => void) {
  drawing = true;
  clearTimeout(drawingTimer);
  drawingTimer = window.setTimeout(drawn, 5000); // never lock the editor if a drawing gets lost
  render();
}

/** Editing during playback redraws at once, but the sound is rebuilt when the player pauses. */
function refresh() {
  const score = api.score!;
  score.finish(api.settings);
  draw(() => api.render());
  navigator_.draw();
  updateButtons();
  midiStale = true;
  clearTimeout(midiTimer);
  midiTimer = window.setTimeout(syncMidi, 300);
}
function syncMidi() {
  if (!midiStale || isPlaying()) return;
  midiStale = false;
  const at = api.tickPosition;
  api.loadMidiForScore();
  api.tickPosition = at;
}

function run(e: edit.Edit | null) {
  if (!e) return toast('That length does not fit here.');
  history.run(e);
  refresh();
}
function travel(step: 'undo' | 'redo') {
  if (recorder || !history[step]()) return;
  const bar = cursor?.beat.voice.bar.index ?? 0;
  refresh();
  selectTrack(trackIndex, bar);
}

// ---------- cursor and editing ----------
const caret = el('div', { id: 'caret', hidden: true });

function setCursor(beat: alphaTab.model.Beat, string: number) {
  const s = beat.voice.bar.staff;
  cursor = { beat, string: Math.max(1, Math.min(s.tuning.length || 1, string)) };
  if (!edit.isFullBarRest(beat)) value = { duration: beat.duration, dots: Math.min(1, beat.dots) };
  navigator_.update(trackIndex, beat.voice.bar.index);
  placeCaret();
  updateButtons();
}

/** The tab staff is the last one drawn for a beat. */
function tabBounds(beat: alphaTab.model.Beat) { return api.boundsLookup?.findBeats(beat)?.at(-1) ?? null; }
const stringY = (box: alphaTab.rendering.Bounds, strings: number, string: number) => box.y + ((strings - string) / (strings - 1)) * box.h;

function placeCaret() {
  const s = staff();
  const b = cursor && s && edit.isWritable(s) ? tabBounds(cursor.beat) : null;
  caret.hidden = !b;
  if (!b || !cursor || !s) return;
  if (!caret.isConnected) $('score').append(caret);
  const y = stringY(b.barBounds.visualBounds, s.tuning.length, cursor.string);
  const x = b.onNotesX || b.visualBounds.x;
  Object.assign(caret.style, { left: `${x - 9}px`, top: `${y - 9}px`, width: '18px', height: '18px' });
}

let clickY = 0;
$('score').addEventListener('mousedown', e => { clickY = e.clientY - $('score').getBoundingClientRect().top; }, true);
api.beatMouseDown.on(beat => {
  if (recorder || preparing) return;
  const s = beat.voice.bar.staff, box = tabBounds(beat)?.barBounds.visualBounds;
  const n = s.tuning.length;
  setCursor(beat, box && n > 1 ? n - Math.round(((clickY - box.y) / box.h) * (n - 1)) : 1);
});
api.noteMouseDown.on(note => { if (!recorder && !preparing && note.isStringed) setCursor(note.beat, note.string); });
api.postRenderFinished.on(() => { placeCaret(); drawn(); });

let typed = { fret: 0, at: 0, key: '' };
function typeFret(digit: number) {
  const s = staff();
  if (!cursor || !s) return;
  if (!edit.isWritable(s)) return toast('Drum and non-stringed tracks are view only for now.');
  const key = `${cursor.beat.id}:${cursor.string}`;
  const joined = typed.key === key && performance.now() - typed.at < 900 ? typed.fret * 10 + digit : digit;
  const fret = joined <= 24 ? joined : digit;
  typed = { fret, at: performance.now(), key };
  run(edit.setFret(cursor.beat, cursor.string, fret, written()));
  if (!isPlaying()) { const note = cursor.beat.getNoteOnString(cursor.string); if (note && !midiStale) api.playNote(note); }
}
function setValue(next: Partial<typeof value>) {
  value = { ...value, ...next };
  if (cursor && !edit.isFullBarRest(cursor.beat)) run(edit.resizeBeat(cursor.beat, written()));
  updateButtons();
}
const currentNote = () => cursor?.beat.getNoteOnString(cursor.string) ?? null;
function onNote(change: (n: alphaTab.model.Note) => edit.Edit) {
  const n = currentNote();
  if (n) run(change(n)); else toast('Select a note first.');
}
function step(by: number) {
  if (!cursor) return;
  const { beat } = cursor, bar = beat.voice.bar;
  const next = beat.voice.beats[beat.voice.beats.indexOf(beat) + by] ?? (by > 0 ? bar.nextBar?.voices[0].beats[0] : bar.previousBar?.voices[0].beats.at(-1));
  if (next) setCursor(next, cursor.string);
}

const TOOLS: [string, string, (n: alphaTab.model.Note) => edit.Edit, (n: alphaTab.model.Note) => boolean][] = [
  ['H/P', 'Hammer-on or pull-off to the next note', n => edit.toggleNote(n, 'isHammerPullOrigin'), n => n.isHammerPullOrigin],
  ['Bend', 'Full bend', edit.toggleBend, n => n.hasBend],
  ['Vibrato', 'Vibrato', edit.toggleVibrato, n => !!n.vibrato],
  ['P.M.', 'Palm mute', n => edit.toggleNote(n, 'isPalmMute'), n => n.isPalmMute],
  ['Let ring', 'Let ring', n => edit.toggleNote(n, 'isLetRing'), n => n.isLetRing],
  ['Dead', 'Dead note (X)', n => edit.toggleNote(n, 'isDead'), n => n.isDead],
];
const toolButtons = TOOLS.map(([label, title, change]) => {
  const b = el('button', { textContent: label, title, className: 'toggle' });
  b.onclick = () => whenDrawn(() => onNote(change));
  return b;
});
const durationButtons = [1, 2, 4, 8, 16, 32, 64].map(d => {
  const b = el('button', { textContent: d === 1 ? '1' : `1/${d}`, className: 'toggle', title: 'Note length (+ shorter, - longer)' });
  b.onclick = () => whenDrawn(() => setValue({ duration: d }));
  return b;
});
$('noteTools').append(...toolButtons);
$('durations').append(...durationButtons);

function updateButtons() {
  const busy = !!recorder || preparing, note = currentNote();
  $<HTMLButtonElement>('undo').disabled = busy || !history.canUndo;
  $<HTMLButtonElement>('redo').disabled = busy || !history.canRedo;
  for (const id of ['new', 'open', 'addBars', 'speed', 'customSpeed', 'source', 'dot', 'beatDynamics']) $<HTMLButtonElement>(id).disabled = busy;
  durationButtons.forEach((b, i) => { press(b, 2 ** i === value.duration); b.disabled = busy; });
  toolButtons.forEach((b, i) => { press(b, !!note && TOOLS[i][3](note)); b.disabled = busy; });
  press($('dot'), value.dots > 0);
  if (cursor) $<HTMLSelectElement>('beatDynamics').value = String(cursor.beat.dynamics);
}

// ---------- transport ----------
const speedSelect = $<HTMLSelectElement>('speed'), customSpeed = $<HTMLInputElement>('customSpeed');
function applySpeed() {
  const custom = speedSelect.value === 'custom';
  $('customSpeedBox').hidden = !custom;
  api.playbackSpeed = custom ? Math.max(0.2, Math.min(2, Number(customSpeed.value) / 100 || 1)) : Number(speedSelect.value);
}
speedSelect.onchange = customSpeed.onchange = applySpeed;

function applyClicks() {
  api.metronomeVolume = prefs.metronome ? 1 : 0;
  api.countInVolume = prefs.countIn ? 1 : 0;
  press($('metronome'), prefs.metronome);
  press($('countIn'), prefs.countIn);
}
const toggleMetronome = () => { setPref('metronome', !prefs.metronome); applyClicks(); };
$('metronome').onclick = toggleMetronome;
$('countIn').onclick = () => { setPref('countIn', !prefs.countIn); applyClicks(); };

function togglePlay() {
  if (recorder) return void stopRecording();
  if (preparing) return;
  if (!api.isReadyForPlayback) return toast('Sounds are still loading.');
  syncMidi();
  api.playPause();
}
$('play').onclick = togglePlay;
$('stop').onclick = () => { if (recorder) stopRecording(); else { api.stop(); seek(0); } };
$('record').onclick = () => (recorder ? stopRecording() : void startRecording());

async function startRecording() {
  const s = staff(), t = track();
  if (preparing || !s || !t) return;
  if (!edit.isWritable(s)) return toast('Pick a stringed track to record on.');
  if (!prefs.source) return toast('Choose a source first. Allow MIDI or audio input in Settings.');
  if (!api.isReadyForPlayback) return toast('Sounds are still loading.');
  preparing = true;
  updateButtons();
  try {
    if (isPlaying()) api.pause();
    syncMidi();
    const opened = await Recorder.open(s, {
      source: prefs.source, grid: prefs.grid, dynamics: prefs.dynamics === 'auto' ? null : Number(prefs.dynamics), sensitivity: prefs.sensitivity,
      latency: prefs.latency, polyphony: prefs.polyphony, expression: prefs.expression, gate: prefs.gate, transpose: prefs.transpose,
    });
    api.playbackRange = null;
    api.isLooping = false;
    seek(cursor?.beat.voice.bar.index ?? 0);
    recorder = opened;
    mutedForTake = !t.playbackInfo.isMute;
    if (mutedForTake) api.changeTrackMute([t], true);
    document.body.classList.add('recording');
    $('live').hidden = false;
    if (!api.play()) throw new Error('Playback could not start.');
    requestAnimationFrame(tick);
  } catch (e) {
    recorder?.close();
    recorder = null;
    leaveRecording();
    toast(`Recording did not start: ${(e as Error).message}`);
  } finally {
    preparing = false;
    updateButtons();
  }
}

function leaveRecording() {
  const t = track();
  if (mutedForTake && t) api.changeTrackMute([t], false);
  mutedForTake = false;
  document.body.classList.remove('recording');
  $('live').hidden = true;
  $('meter').style.transform = 'scaleX(0)';
}

function stopRecording() {
  const take = recorder;
  if (!take) return;
  recorder = null;
  // the repeats are unrolled here, exactly as they were heard
  const passes = (api.tickCache?.masterBars ?? []).map(m => ({ bar: m.masterBar.index, start: m.start }));
  const startBar = cursor?.beat.voice.bar.index ?? 0;
  const from = passes.findIndex(p => p.bar === startBar);
  if (isPlaying()) api.pause();
  leaveRecording();
  const result = take.finish(passes.slice(Math.max(0, from)));
  if (result.edit) {
    whenDrawn(() => { run(result.edit); selectTrack(trackIndex, startBar); seek(startBar); });
    toast(`${result.notes} notes written.${result.dropped ? ` ${result.dropped} did not fit on the neck.` : ''} Ctrl+Z removes the take.`);
  } else toast('Nothing was heard. Check the source and the noise gate in Settings.');
  updateButtons();
}

let frame = 0;
function tick() {
  if (!recorder) return;
  $('meter').style.transform = `scaleX(${recorder.level()})`;
  if (frame++ % 6 === 0) drawLive(recorder);
  requestAnimationFrame(tick);
}

api.playerPositionChanged.on(e => {
  if (recorder && !e.isSeek && isPlaying()) recorder.position(e.currentTime, e.currentTick);
  const m = api.tickCache?.masterBars.find(x => e.currentTick >= x.start && e.currentTick < x.end);
  if (!m) return;
  $('position').textContent = `${m.masterBar.index + 1} / ${api.score!.masterBars.length}`;
  navigator_.playhead(m.masterBar.index);
});
api.playerStateChanged.on(e => {
  const playing = e.state === alphaTab.synth.PlayerState.Playing;
  $('play').textContent = playing ? '❚❚' : '▶';
  if (!playing) { if (recorder && !preparing) stopRecording(); syncMidi(); }
});

// ---------- files ----------
async function openFile(file: File) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, api.settings);
    const fx = await readGearFx(bytes).catch(() => null);
    openScore(score, file.name.replace(/\.[^.]+$/, ''), fx, true);
  } catch {
    toast(`${file.name} could not be read. Supported: Guitar Pro 3 to 8 and MusicXML.`);
  }
}
$('open').onclick = () => $('file').click();
$<HTMLInputElement>('file').onchange = e => { const i = e.target as HTMLInputElement; if (i.files?.[0]) void openFile(i.files[0]); i.value = ''; };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer?.files[0]; if (f && !recorder && !preparing) void openFile(f); });
$('save').onclick = () => {
  if (!api.score) return;
  const data = new alphaTab.exporter.Gp7Exporter().export(api.score, api.settings);
  const url = URL.createObjectURL(new Blob([data as BlobPart]));
  el('a', { href: url, download: `${fileName || 'Untitled'} (GuitarBro).gp` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast(gear ? 'Saved as a copy. Amp and pedal settings are not written: keep the original file.' : 'Saved.');
};

const newDialog = $<HTMLDialogElement>('newDialog');
$('newInstrument').append(...Object.entries(INSTRUMENTS).map(([k, i]) => new Option(i.label, k)));
$('new').onclick = () => { newDialog.returnValue = ''; newDialog.showModal(); };
newDialog.onclose = () => {
  if (newDialog.returnValue !== 'create') return;
  const v = (id: string) => $<HTMLInputElement>(id).value;
  const within = (id: string, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(v(id))) || min));
  const [numerator, denominator] = v('newTime').split('/').map(Number);
  const title = v('newTitle') || 'Untitled';
  const tex = newScoreTex({ title, tempo: within('newTempo', 30, 300), numerator, denominator, bars: within('newBars', 1, 300), instrument: v('newInstrument') });
  openScore(alphaTab.importer.ScoreLoader.loadAlphaTex(tex, api.settings), title, null, false);
};
$('addBars').onclick = () => whenDrawn(() => { if (api.score) run(edit.appendBars(api.score, 4)); });

// ---------- options ----------
const dynamicsSelect = $<HTMLSelectElement>('dynamics');
dynamicsSelect.append(new Option('Detect', 'auto'), ...DYNAMICS.map((d, i) => new Option(`All ${d}`, String(i))));
$('beatDynamics').append(...DYNAMICS.map((d, i) => new Option(d, String(i))));
$<HTMLSelectElement>('beatDynamics').onchange = e => { const level = Number((e.target as HTMLSelectElement).value); whenDrawn(() => { if (cursor) run(edit.setDynamics(cursor.beat, level)); }); };
$('dot').onclick = () => whenDrawn(() => setValue({ dots: value.dots ? 0 : 1 }));
$('undo').onclick = () => whenDrawn(() => travel('undo'));
$('redo').onclick = () => whenDrawn(() => travel('redo'));

/** Binds a control to a preference and keeps its printed value current. */
function bind(id: string, read: () => string | boolean, write: (raw: string, checked: boolean) => void, after: () => void = () => {}) {
  const input = $<HTMLInputElement>(id);
  if (input.type === 'checkbox') input.checked = Boolean(read()); else input.value = String(read());
  input.addEventListener(input.type === 'range' ? 'input' : 'change', () => { write(input.value, input.checked); after(); });
  after();
}
bind('grid', () => String(prefs.grid), v => setPref('grid', Number(v)));
bind('dynamics', () => prefs.dynamics, v => setPref('dynamics', v), () => { $('sensitivityBox').hidden = prefs.dynamics !== 'auto'; });
bind('sensitivity', () => String(prefs.sensitivity), v => setPref('sensitivity', Number(v)), () => { $('sensitivityValue').textContent = `${prefs.sensitivity}%`; });
bind('polyphony', () => prefs.polyphony, v => setPref('polyphony', v as Polyphony));
bind('expression', () => prefs.expression, (_, on) => setPref('expression', on));
bind('transpose', () => String(prefs.transpose), v => setPref('transpose', Number(v)));
bind('gate', () => String(prefs.gate), v => setPref('gate', Number(v)), () => { $('gateValue').textContent = `${prefs.gate} dB`; });
bind('latency', () => String(prefs.latency), v => setPref('latency', Number(v) || 0));
bind('volume', () => String(prefs.volume), v => setPref('volume', Number(v)), () => { api.masterVolume = prefs.volume / 100; });
bind('view', () => prefs.view, v => setPref('view', v as 'ScoreTab' | 'Tab'), () => {
  if (api.settings.display.staveProfile === StaveProfile[prefs.view]) return;
  api.settings.display.staveProfile = StaveProfile[prefs.view];
  api.updateSettings();
  draw(() => api.render());
});

async function fillSources() {
  const sources = await listSources();
  for (const id of ['source', 'defaultSource']) {
    const select = $<HTMLSelectElement>(id);
    const group = (label: string, kind: string) => {
      const g = el('optgroup', { label });
      g.append(...sources.filter(s => s.kind === kind).map(s => new Option(s.label, s.id)));
      return g;
    };
    select.replaceChildren(...[group('MIDI', 'midi'), group('Audio', 'audio')].filter(g => g.children.length));
    if (!sources.some(s => s.id === prefs.source)) select.prepend(new Option(prefs.source ? 'Saved source not connected' : 'Choose a source', prefs.source));
    select.value = prefs.source;
  }
}
for (const id of ['source', 'defaultSource']) $<HTMLSelectElement>(id).onchange = e => { setPref('source', (e.target as HTMLSelectElement).value); void fillSources(); };
onSourcesChanged(() => void fillSources());

const outputSelect = $<HTMLSelectElement>('output');
async function fillOutputs() {
  const devices = await api.enumerateOutputDevices().catch(() => []);
  outputSelect.replaceChildren(new Option('System default', ''), ...devices.filter(d => d.deviceId !== 'default').map(d => new Option(d.label || 'Output', d.deviceId)));
  outputSelect.value = devices.some(d => d.deviceId === prefs.output) ? prefs.output : '';
}
async function applyOutput(id: string) {
  const device = (await api.enumerateOutputDevices()).find(d => d.deviceId === id) ?? null;
  await api.setOutputDevice(device);
}
outputSelect.onchange = () => {
  const id = outputSelect.value;
  applyOutput(id).then(() => setPref('output', id), () => { toast('That output device could not be opened.'); void fillOutputs(); });
};
const allow = (id: string, ask: () => Promise<void>) => { $(id).onclick = () => ask().then(fillSources).catch((e: Error) => toast(`Access was not granted: ${e.message}`)); };
allow('enableMidi', enableMidi);
allow('enableAudio', enableAudio);
$('openSettings').onclick = () => { void fillSources(); void fillOutputs(); $<HTMLDialogElement>('settings').showModal(); };

// ---------- keyboard ----------
addEventListener('keydown', e => {
  const target = e.target as HTMLElement;
  if (target.matches('input:not([type=range],[type=checkbox]), select') || document.querySelector('dialog[open]')) return;
  if (e.code === 'Space') { e.preventDefault(); return togglePlay(); }
  if (e.key.toLowerCase() === 'm' && !e.ctrlKey) return toggleMetronome();
  if (e.key.toLowerCase() === 'r' && !e.ctrlKey) return $('record').click();
  if (recorder || preparing) return;
  if (e.ctrlKey || e.metaKey) {
    const key = e.key.toLowerCase();
    if (key === 'z') { e.preventDefault(); whenDrawn(() => travel(e.shiftKey ? 'redo' : 'undo')); }
    if (key === 'y') { e.preventDefault(); whenDrawn(() => travel('redo')); }
    if (key === 's') { e.preventDefault(); $('save').click(); }
    return;
  }
  if (target.matches('input[type=range]')) return;
  if (/^\d$/.test(e.key)) return whenDrawn(() => typeFret(Number(e.key)));
  const actions: Record<string, () => void> = {
    ArrowLeft: () => step(-1), ArrowRight: () => step(1),
    ArrowUp: () => cursor && setCursor(cursor.beat, cursor.string + 1), ArrowDown: () => cursor && setCursor(cursor.beat, cursor.string - 1),
    Delete: () => onNote(edit.deleteNote), Backspace: () => onNote(edit.deleteNote),
    '+': () => value.duration < 64 && setValue({ duration: value.duration * 2 }), '-': () => value.duration > 1 && setValue({ duration: value.duration / 2 }),
    '.': () => setValue({ dots: value.dots ? 0 : 1 }), x: () => onNote(n => edit.toggleNote(n, 'isDead')),
  };
  if (actions[e.key]) { e.preventDefault(); whenDrawn(actions[e.key]); }
});
addEventListener('beforeunload', e => { if (history.canUndo) e.preventDefault(); });

// ---------- start ----------
api.error.on(e => { console.error(e); toast(`Something went wrong: ${e.message}`); });
api.playerReady.on(() => { applyClicks(); applySpeed(); api.masterVolume = prefs.volume / 100; if (prefs.output) applyOutput(prefs.output).catch(() => {}); });
applyClicks();
openScore(alphaTab.importer.ScoreLoader.loadAlphaTex(DEMO_TEX, api.settings), 'Bro, Press Record', null, false);
void fillSources();
// reconnect silently when permission was already granted
navigator.permissions?.query({ name: 'midi' as PermissionName }).then(p => { if (p.state === 'granted') void enableMidi(); }).catch(() => {});
Object.assign(window, { guitarBro: { api, history, idle: () => !drawing && !waiting.length } }); // handy in the console and for end-to-end tests
