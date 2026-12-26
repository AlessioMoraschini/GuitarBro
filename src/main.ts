import * as alphaTab from '@coderline/alphatab';
import { DYNAMICS } from './core/dynamics';
import { clickDelay } from './core/latency';
import { CountIn, learnStartDelay } from './countIn';
import type { Polyphony } from './core/audioAnalysis';
import type { WrittenValue } from './core/quantize';
import { enableAudio, enableMidi, inputAccess, listSources, onSourcesChanged, openSource, type Access, type InputSession } from './input/sources';
import { measureDelay, type Response } from './input/monitor';
import { prefs, setPref } from './preferences';
import { Recorder } from './recorder';
import * as edit from './score/editing';
import * as measures from './score/measures';
import { readRack, writeRack } from './score/gpif';
import { addTrackRack, levelOf, moveRack, playAutomations, rackOf, setLane, soundAt, takeOver, type Rack } from './score/rack';
import { INSTRUMENTS, instrumentStrings, newScoreTex } from './score/templates';
import { $, el, icon, press, toast } from './ui/dom';
import { AutomationPanel } from './ui/automationPanel';
import { drawLive } from './ui/liveStrip';
import { Navigator } from './ui/navigator';
import { NeckPanel } from './ui/neckPanel';
import { SoundPanel } from './ui/soundPanel';
import './ui/style.css';

const { StaveProfile } = alphaTab;
const pageColors = () => (prefs.page === 'dark'
  ? { staffLineColor: '#4a4d53', barSeparatorColor: '#6b6f76', barNumberColor: '#92969d', mainGlyphColor: '#d9dbde', secondaryGlyphColor: '#d9dbde66', scoreInfoColor: '#d9dbde' }
  : { staffLineColor: '#a5a5a5', barSeparatorColor: '#222211', barNumberColor: '#a04a10', mainGlyphColor: '#000000', secondaryGlyphColor: '#00000066', scoreInfoColor: '#000000' });
const api = new alphaTab.AlphaTabApi($('score'), {
  core: { fontDirectory: './font/', includeNoteBounds: true },
  display: { staveProfile: StaveProfile[prefs.view], scale: 0.9, resources: pageColors() },
  player: {
    playerMode: alphaTab.PlayerMode.EnabledSynthesizer, soundFont: './soundfont/sonivox.sf2',
    scrollElement: $('scroll'), enableUserInteraction: true,
  },
});

// ---------- state ----------
const history = new edit.History();
/** Instruments, effects and automations: see rack.ts. */
let rack: Rack = { source: null, version: '7', tracks: [], master: { effects: [], volume: [], pan: [], off: [] } };
let fileName = '';
let trackIndex = 0;
let cursor: { beat: alphaTab.model.Beat; string: number } | null = null;
let value = { duration: 4, dots: 0 };
let recorder: Recorder | null = null;
let preparing = false;
type Part = { from: number; to: number; bars: [number, number] } | null;
let range: Part = null;
let test: InputSession | null = null;
let counting: CountIn | null = null;
let mutedForTake = false;
let midiStale = false;
let midiTimer = 0;

const neck = new NeckPanel();
let listener: InputSession | null = null;
let listenerKey = '';
let sourceReady = false;
let shownBar: number | null = null;

const track = () => api.score?.tracks[trackIndex] ?? null;
const staff = () => track()?.staves[0] ?? null;
const written = (): WrittenValue => ({ ...value, ticks: (3840 / value.duration) * (value.dots ? 1.5 : 1) });
const isPlaying = () => api.playerState === alphaTab.synth.PlayerState.Playing;

// ---------- score ----------
const navigator_ = new Navigator({
  resized: () => automation.draw(),
  select: (t, bar) => { if (recorder || preparing) return; selectTrack(t, bar ?? cursor?.beat.voice.bar.index ?? 0); if (bar !== null) { clearSelection(); seek(bar); } },
  extend: bar => {
    const s = staff(), here = cursor?.beat.voice.bar.index ?? 0;
    if (recorder || preparing || !s) return;
    selectBeats(s.bars[Math.min(here, bar)].voices[0].beats[0], s.bars[Math.max(here, bar)].voices[0].beats.at(-1)!);
  },
  canRename: () => !recorder && !preparing,
  rename: (t, name) => whenDrawn(() => { run(edit.renameTrack(t, name), 0); showSound(); }),
  mute: (t, on) => api.changeTrackMute([t], on),
  solo: (t, on) => api.changeTrackSolo([t], on),
  volume: (t, v, done) => {
    api.changeTrackVolume([t], v / 16 / (loadedVolume[t.index] || 1));
    const r = rack.tracks[t.index], from = r?.volume[0].value;
    if (!done || !r || recorder || preparing) return;
    // on an automated track the whole curve moves
    runRack(setLane(r, 'volume', r.volume.map((p, i) => ({ ...p, value: i && from ? Math.min(1, p.value * (v / 16 / from)) : v / 16 }))));
  },
});

const soundPanel = new SoundPanel({ run: e => runRack(e), rename: () => navigator_.rename(trackIndex), busy: () => !!recorder || preparing });
const automation = new AutomationPanel({
  run: (e, bar) => whenDrawn(() => { if (bar === undefined) return runRack(e); run(e, bar); laterWhilePlaying(); }),
  meter: (from, to) => { const s = staff(); if (!s) return; selectBeats(s.bars[from].voices[0].beats[0], s.bars[to].voices[0].beats.at(-1)!); setTimeout(() => $('meter').click()); },
  busy: () => !!recorder || preparing,
});
/** Volume of each track in the MIDI the player holds. */
let loadedVolume: number[] = [];
api.midiLoad.on(file => {
  const passes = (api.tickCache?.masterBars ?? []).map(m => ({ bar: m.masterBar.index, start: m.start, ticks: m.end - m.start }));
  if (!api.score || rack.tracks.length < api.score.tracks.length) return;
  playAutomations(file, api.score, rack, passes);
  loadedVolume = rack.tracks.map(levelOf);
});

function openScore(score: alphaTab.model.Score, name: string, found: Rack) {
  cancelCount();
  api.stop();
  history.clear();
  range = null;
  neck.lock(false);
  rack = found; fileName = name;
  takeOver(score, rack);
  automation.load(score, rack);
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
  showSound();
  updateScales();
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
  unmark();
  clearTimeout(drawingTimer);
  drawingTimer = window.setTimeout(drawn, 5000); // never lock the editor if a drawing gets lost
  render();
}

/** Lets the screen answer the key first; a hidden window never paints, so it does not wait for that. */
function afterPaint(action: () => void) {
  let done = false;
  const once = () => { if (!done) { done = true; action(); } };
  requestAnimationFrame(() => setTimeout(once));
  setTimeout(once, 60);
}

/** Editing during playback redraws at once, but the sound is rebuilt when the player pauses. */
function refresh(from?: number) {
  const score = api.score!;
  edit.uniqueIds(score);
  takeOver(score, rack);
  score.finish(api.settings);
  trackIndex = Math.min(trackIndex, score.tracks.length - 1);
  const sameTracks = $('tracks').children.length === score.tracks.length;
  // bars before the change stay as they are; the one before may hold a slur or a tie into it
  const firstChangedMasterBar = sameTracks && from !== undefined ? Math.max(0, from - 1) : undefined;
  const tracks = [score.tracks[trackIndex]];
  draw(() => afterPaint(() => api.renderTracks(tracks, { reuseViewport: true, firstChangedMasterBar })));
  if (!sameTracks || !navigator_.named(score)) navigator_.load(score); else navigator_.draw();
  updateScales();
  updateButtons();
  showMeasure();
  showSound();
  remakeMidi();
}
/** Sound edits leave the page as it is. */
function runRack(e: edit.Edit) {
  history.run(e);
  takeOver(api.score!, rack);
  navigator_.draw();
  showSound();
  updateButtons();
  remakeMidi();
  laterWhilePlaying();
}
function remakeMidi() {
  midiStale = true;
  clearTimeout(midiTimer);
  midiTimer = window.setTimeout(syncMidi, 300);
}
function syncMidi() {
  if (!midiStale || isPlaying()) return;
  midiStale = false;
  const at = api.tickPosition, last = api.score!.masterBars.at(-1)!;
  api.loadMidiForScore();
  api.changeTrackVolume(api.score!.tracks, 1); // the faders are part of the MIDI now
  api.tickPosition = at < last.start + last.calculateDuration() ? at : 0;
}

function run(e: edit.Edit | null, bar = cursor?.beat.voice.bar.index) {
  if (!e) return toast('That length does not fit here.');
  history.run(e);
  refresh(bar);
}
function travel(step: 'undo' | 'redo') {
  const bars = api.score?.masterBars;
  if (recorder || !history[step]()) return;
  if (api.score!.masterBars !== bars) api.pause(); // the playhead follows bars that are gone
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
  showMeasure();
  showSound();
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
  if (!drawing) caret.textContent = '';
  if (!b || !cursor || !s) return;
  if (!caret.isConnected) $('score').append(caret);
  const y = stringY(b.barBounds.visualBounds, s.tuning.length, cursor.string);
  const x = b.onNotesX || b.visualBounds.x;
  Object.assign(caret.style, { left: `${x - 9}px`, top: `${y - 9}px`, width: '18px', height: '18px' });
}

// ---------- selection ----------
function selectBeats(from: alphaTab.model.Beat, to: alphaTab.model.Beat) {
  api.highlightPlaybackRange(from, to);
  api.applyPlaybackRangeFromHighlight();
}
/** alphaTab keeps marking its last two beats and fails if they are no longer on screen; a single beat marks nothing. */
function unmark() {
  if (cursor) api.highlightPlaybackRange(cursor.beat, cursor.beat);
}
function clearSelection() {
  if (!range) return;
  unmark();
  api.playbackRange = null;
}
/** Edits and track changes replace the beats on screen: mark the same stretch of music again. */
let restoring = false;
function restoreSelection() {
  restoring = false;
  if (drawing) return;
  const beats = range && staff()?.bars.flatMap(b => b.voices[0].beats).filter(inRange);
  if (!beats?.length) return;
  restoring = true;
  api.highlightPlaybackRange(beats[0], beats[beats.length - 1]);
  restoring = false;
}
const inRange = (b: alphaTab.model.Beat) => !range || (b.absoluteDisplayStart >= range.from && b.absoluteDisplayStart < range.to);

let extendTo: alphaTab.model.Beat | null = null;
let shift = false;
let clickY = 0;
$('score').addEventListener('mousedown', e => { clickY = e.clientY - $('score').getBoundingClientRect().top; shift = e.shiftKey; }, true);
api.beatMouseDown.on(beat => {
  if (recorder || preparing) return;
  extendTo = shift ? beat : null;
  if (shift) return;
  const s = beat.voice.bar.staff, box = tabBounds(beat)?.barBounds.visualBounds;
  const n = s.tuning.length;
  setCursor(beat, box && n > 1 ? n - Math.round(((clickY - box.y) / box.h) * (n - 1)) : 1);
});
// alphaTab ends its own click first, which clears the selection
addEventListener('mouseup', () => setTimeout(() => {
  if (extendTo && cursor && extendTo !== cursor.beat) selectBeats(cursor.beat, extendTo);
  extendTo = null;
}));
api.noteMouseDown.on(note => { if (!shift && !recorder && !preparing && note.isStringed) setCursor(note.beat, note.string); });
api.postRenderFinished.on(() => {
  restoring = true;
  drawn();
  placeCaret();
  // alphaTab tidies up its own marks right after this event
  setTimeout(restoreSelection);
});

let typed = { fret: 0, at: 0, key: '' };
function typeFret(digit: number) {
  const s = staff();
  if (!cursor || !s) return;
  if (!edit.isWritable(s)) return toast('Drum and non-stringed tracks are view only for now.');
  const key = `${cursor.beat.id}:${cursor.string}`;
  const joined = typed.key === key && performance.now() - typed.at < 900 ? typed.fret * 10 + digit : digit;
  const fret = joined <= 24 ? joined : digit;
  typed = { fret, at: performance.now(), key };
  caret.textContent = String(fret); // seen at once, the score follows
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

const TOOLS: [string, string, (n: alphaTab.model.Note) => edit.Edit, (n: alphaTab.model.Note) => boolean, string][] = [
  ['H/P', 'Hammer-on or pull-off to the next note', n => edit.toggleNote(n, 'isHammerPullOrigin'), n => n.isHammerPullOrigin, 'hp'],
  ['Bend', 'Full bend', edit.toggleBend, n => n.hasBend, 'bend'],
  ['Vibrato', 'Vibrato', edit.toggleVibrato, n => !!n.vibrato, 'vibrato'],
  ['P.M.', 'Palm mute', n => edit.toggleNote(n, 'isPalmMute'), n => n.isPalmMute, 'pm'],
  ['Let ring', 'Let ring', n => edit.toggleNote(n, 'isLetRing'), n => n.isLetRing, 'ring'],
  ['Dead', 'Dead note (X)', n => edit.toggleNote(n, 'isDead'), n => n.isDead, 'dead'],
];
const toolButtons = TOOLS.map(([label, title, change, , drawing]) => {
  const b = el('button', { title, className: 'toggle labelled' }, icon(drawing), label);
  b.onclick = () => whenDrawn(() => onNote(change));
  return b;
});
const durationButtons = [1, 2, 4, 8, 16, 32, 64].map(d => {
  const b = el('button', { className: 'toggle labelled', title: 'Note length (+ shorter, - longer)' }, icon(`n${d}`), d === 1 ? '1' : `1/${d}`);
  b.onclick = () => whenDrawn(() => setValue({ duration: d }));
  return b;
});
$('noteTools').append(...toolButtons);
$('durations').append(...durationButtons);

let wasBusy = false;
function updateButtons() {
  const busy = !!recorder || preparing, note = currentNote();
  $<HTMLButtonElement>('undo').disabled = busy || !history.canUndo;
  $<HTMLButtonElement>('redo').disabled = busy || !history.canRedo;
  for (const id of ['tempo', 'meter', 'new', 'open', 'addBars', 'speed', 'customSpeed', 'source', 'dot', 'beatDynamics', 'addTrack']) { const control = document.getElementById(id) as HTMLButtonElement | null; if (control) control.disabled = busy; }
  durationButtons.forEach((b, i) => { press(b, 2 ** i === value.duration); b.disabled = busy; });
  toolButtons.forEach((b, i) => { press(b, !!note && TOOLS[i][3](note)); b.disabled = busy; });
  press($('dot'), value.dots > 0);
  if (busy !== wasBusy) { wasBusy = busy; showSound(); }
  if (cursor) $<HTMLSelectElement>('beatDynamics').value = String(cursor.beat.dynamics);
  void updateListener();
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
  press($('metronome'), prefs.metronome);
  press($('countIn'), prefs.countIn);
  press($('loop'), prefs.loop);
  if (!recorder) api.isLooping = prefs.loop;
}
const toggleMetronome = () => { setPref('metronome', !prefs.metronome); applyClicks(); };
$('metronome').onclick = toggleMetronome;
const toggleLoop = () => { setPref('loop', !prefs.loop); applyClicks(); };
$('loop').onclick = toggleLoop;
$('countIn').onclick = () => { setPref('countIn', !prefs.countIn); applyClicks(); };

/** The first start loads the synth's audio module, which takes long enough to miss a downbeat. */
let warm = false;
function warmUp() {
  if (warm || isPlaying() || !api.player) return;
  warm = true;
  api.player.output.play();
  api.player.output.pause();
}
for (const gesture of ['pointerdown', 'keydown']) addEventListener(gesture, warmUp, { capture: true });

/** Starts the player, after a bar of clicks when asked. The score stays still while counting. */
function startPlayer() {
  const go = () => {
    hideCount();
    const at = performance.now(), from = api.timePosition;
    const learn = api.playerPositionChanged.on(e => {
      if (e.isSeek || !isPlaying()) return;
      learn();
      learnStartDelay(performance.now() - at - (e.currentTime - from));
    });
    api.play();
  };
  if (!prefs.countIn) return go();
  const tick = api.tickPosition;
  const bar = api.tickCache?.masterBars.find(m => tick >= m.start && tick < m.end) ?? api.tickCache?.masterBars[0];
  if (!bar) return go();
  const { timeSignatureNumerator: beats, timeSignatureDenominator: unit } = bar.masterBar;
  $('play').querySelector('use')!.setAttribute('href', '#i-pause');
  warmUp();
  counting = new CountIn({
    beats, beatMs: (60000 / bar.tempo) * (4 / unit) / api.playbackSpeed, output: prefs.output, volume: prefs.volume / 100, start: go,
    onBeat: beat => {
      const c = $('count');
      c.textContent = String(beat + 1);
      c.hidden = false;
      c.classList.remove('beat');
      void c.offsetWidth; // restarts the animation
      c.classList.add('beat');
    },
  });
}
function hideCount() { counting = null; $('count').hidden = true; }
function cancelCount() {
  if (!counting) return;
  counting.cancel();
  hideCount();
  $('play').querySelector('use')!.setAttribute('href', '#i-play');
}

function togglePlay() {
  if (recorder) return void stopRecording();
  if (preparing) return;
  if (counting) return cancelCount();
  if (isPlaying()) return api.pause();
  if (!api.isReadyForPlayback) return toast('Sounds are still loading.');
  syncMidi();
  startPlayer();
}
$('play').onclick = togglePlay;
$('stop').onclick = () => { if (recorder) stopRecording(); else { cancelCount(); api.stop(); seek(0); } };
$('record').onclick = () => (recorder ? stopRecording() : void startRecording());

async function startRecording() {
  const s = staff(), t = track();
  if (preparing || !s || !t) return;
  if (!edit.isWritable(s)) return toast('Pick a stringed track to record on.');
  showTab('record');
  if (!prefs.source) return toast('Choose a source first. Allow MIDI or audio input in Settings.');
  if (!api.isReadyForPlayback) return toast('Sounds are still loading.');
  preparing = true;
  cancelCount();
  updateButtons();
  try {
    if (isPlaying()) api.pause();
    syncMidi();
    const opened = await Recorder.open(s, {
      source: prefs.source, grid: prefs.grid, dynamics: prefs.dynamics === 'auto' ? null : Number(prefs.dynamics), sensitivity: prefs.sensitivity,
      latency: prefs[latencyKey()], polyphony: prefs.polyphony, expression: prefs.expression, gate: prefs.gate, transpose: prefs.transpose, monitor: monitorOptions(),
    });
    clearSelection();
    api.playbackRange = null;
    api.isLooping = false;
    seek(cursor?.beat.voice.bar.index ?? 0);
    recorder = opened;
    mutedForTake = !t.playbackInfo.isMute;
    if (mutedForTake) api.changeTrackMute([t], true);
    document.body.classList.add('recording');
    $('live').hidden = false;
    startPlayer();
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
  api.isLooping = prefs.loop;
  document.body.classList.remove('recording');
  $('live').hidden = true;
  setLevel('meter', 0);
}

function stopRecording() {
  const take = recorder;
  if (!take) return;
  recorder = null;
  if (counting) { cancelCount(); take.close(); leaveRecording(); return updateButtons(); }
  // the repeats are unrolled here, exactly as they were heard
  const passes = (api.tickCache?.masterBars ?? []).map(m => ({ bar: m.masterBar.index, start: m.start }));
  const startBar = cursor?.beat.voice.bar.index ?? 0;
  const from = passes.findIndex(p => p.bar === startBar);
  if (isPlaying()) api.pause();
  leaveRecording();
  const result = take.finish(passes.slice(Math.max(0, from)));
  if (result.edit) {
    whenDrawn(() => { run(result.edit, startBar); selectTrack(trackIndex, startBar); seek(startBar); });
    toast(`${result.notes} notes written.${result.dropped ? ` ${result.dropped} did not fit on the neck.` : ''} Ctrl+Z removes the take.`);
  } else toast('Nothing was heard. Check the source and the noise gate in Settings.');
  updateButtons();
}

const levels = new Map<string, string>();
function setLevel(id: string, level: number) {
  const text = `${Math.round(level * 100)}%`;
  if (levels.get(id) === text) return; // called every frame
  levels.set(id, text);
  $(id).style.setProperty('--level', text);
}
function tick() {
  if (!recorder) return;
  setLevel('meter', recorder.level());
  drawLive(recorder);
  requestAnimationFrame(tick);
}

api.playerPositionChanged.on(e => {
  if (recorder && !e.isSeek && isPlaying()) recorder.position(e.currentTime, e.currentTick);
  const m = api.tickCache?.masterBars.find(x => e.currentTick >= x.start && e.currentTick < x.end);
  if (!m) return;
  $('position').textContent = `${m.masterBar.index + 1} / ${api.score!.masterBars.length}`;
  navigator_.playhead(m.masterBar.index);
  automation.playhead(m.masterBar.index);
  if (isPlaying()) { showBar(m.masterBar.index); showMeasure(m.masterBar.index, m.masterBar.start + e.currentTick - m.start); }
});
api.playerStateChanged.on(e => {
  const playing = e.state === alphaTab.synth.PlayerState.Playing;
  $('play').querySelector('use')!.setAttribute('href', playing ? '#i-pause' : '#i-play');
  if (!playing) { showBar(null); showMeasure(); neck.setPlaying([]); if (recorder && !preparing) stopRecording(); syncMidi(); }
});

// ---------- files ----------
const FORMATS: Record<string, string> = { gp3: 'Guitar Pro 3', gp4: 'Guitar Pro 4', gp5: 'Guitar Pro 5', gpx: 'Guitar Pro 6' };
async function rackFor(bytes: Uint8Array, score: alphaTab.model.Score, name: string) {
  const plain = rackOf(score, FORMATS[name.split('.').pop()!.toLowerCase()] ?? null);
  return (await readRack(bytes, plain).catch(e => { console.warn('The studio sounds could not be read', e); return null; })) ?? plain;
}
async function openFile(file: File) {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, api.settings);
    openScore(score, file.name.replace(/\.[^.]+$/, ''), await rackFor(bytes, score, file.name));
    const full = edit.overfullBars(score);
    if (full) toast(`${count(full, 'bar')} ${full === 1 ? 'holds' : 'hold'} more notes than the time signature allows: the playhead will jump there.`);
  } catch {
    toast(`${file.name} could not be read. Supported: Guitar Pro 3 to 8 and MusicXML.`);
  }
}
$('open').onclick = () => $('file').click();
$<HTMLInputElement>('file').onchange = e => { const i = e.target as HTMLInputElement; if (i.files?.[0]) void openFile(i.files[0]); i.value = ''; };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer?.files[0]; if (f && !recorder && !preparing) void openFile(f); });
type SavePicker = (o: object) => Promise<{ name: string; createWritable(): Promise<{ write(data: BlobPart): Promise<void>; close(): Promise<void> }> }>;
/** Asks where to save. Browsers without that window put the file in the downloads folder. */
$('save').onclick = async () => {
  const { score } = api;
  if (!score) return;
  const name = `${fileName || 'Untitled'}${/\((Narcissolo|GuitarBro)\)/.test(fileName) ? '' : ' (Narcissolo)'}.gp`;
  const pick = (window as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  try {
    // the window must open before any slow work, or the browser refuses it; it remembers the last folder
    const file = pick && await pick({ id: 'narcissolo', suggestedName: name, types: [{ description: 'Guitar Pro file', accept: { 'application/octet-stream': ['.gp'] } }] });
    edit.uniqueIds(score);
    const data = await writeRack(new alphaTab.exporter.Gp7Exporter().export(score, api.settings), score, rack);
    if (file) {
      const out = await file.createWritable();
      await out.write(data);
      await out.close();
      fileName = file.name.replace(/\.[^.]+$/, '');
    } else {
      const url = URL.createObjectURL(new Blob([data]));
      el('a', { href: url, download: name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    toast(`Saved${file ? ` as ${file.name}` : ' in your downloads'}.`);
  } catch (e) {
    if ((e as Error).name !== 'AbortError') toast(`Not saved: ${(e as Error).message}`);
  }
};

// not submit buttons: Enter must confirm, and would press the first one
for (const b of document.querySelectorAll<HTMLButtonElement>('dialog [value=cancel]')) b.onclick = () => b.closest('dialog')!.close('');
const newDialog = $<HTMLDialogElement>('newDialog');
for (const id of ['newInstrument', 'trackInstrument']) $(id).append(...Object.entries(INSTRUMENTS).map(([k, i]) => new Option(i.label, k)));
$('new').onclick = () => { newDialog.returnValue = ''; newDialog.showModal(); };
newDialog.onclose = () => {
  if (newDialog.returnValue !== 'create') return;
  const v = (id: string) => $<HTMLInputElement>(id).value;
  const within = (id: string, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number(v(id))) || min));
  const [numerator, denominator] = v('newTime').split('/').map(Number);
  const title = v('newTitle') || 'Untitled';
  const tex = newScoreTex({ title, tempo: within('newTempo', 30, 300), numerator, denominator, bars: within('newBars', 1, 300), instrument: v('newInstrument') });
  openTex(tex, title);
};
const trackDialog = $<HTMLDialogElement>('trackDialog');
$('addTrack').onclick = () => { trackDialog.returnValue = ''; $<HTMLInputElement>('trackName').value = ''; trackDialog.showModal(); };
trackDialog.onclose = () => whenDrawn(() => {
  const score = api.score;
  if (trackDialog.returnValue !== 'create' || !score) return;
  const instrument = $<HTMLSelectElement>('trackInstrument').value;
  const blank = newScoreTex({ title: '', tempo: 120, numerator: 4, denominator: 4, bars: score.masterBars.length, instrument });
  const source = alphaTab.importer.ScoreLoader.loadAlphaTex(blank, api.settings);
  trackIndex = score.tracks.length;
  run(edit.combine(edit.appendTrack(score, source, $<HTMLInputElement>('trackName').value.trim() || INSTRUMENTS[instrument].label), addTrackRack(rack, source.tracks[0])));
  selectTrack(trackIndex, cursor?.beat.voice.bar.index ?? 0);
});
$('addBars').onclick = () => whenDrawn(() => { if (api.score) run(edit.appendBars(api.score, 4)); });

// ---------- tempo, time signature, sound ----------
/** Tempo and time signature at the playhead, the start of the selection or the cursor. */
function showMeasure(bar?: number, tick?: number) {
  const score = api.score;
  if (!score) return;
  const at = bar ?? (range ? range.bars[0] - 1 : cursor?.beat.voice.bar.index ?? 0), m = score.masterBars[at];
  if (!m) return;
  const tempo = measures.tempoAt(score, tick ?? (range ? range.from : cursor?.beat.absoluteDisplayStart ?? m.start));
  // called a hundred times a second during playback: touch the page only for a change
  const write = (id: string, text: string) => { if ($(id).textContent !== text) $(id).textContent = text; };
  write('tempoValue', String(Math.round(tempo * 100) / 100));
  write('meter', `${m.timeSignatureNumerator}/${m.timeSignatureDenominator}`);
}
const barsText = ([a, b]: [number, number]) => (a === b ? `bar ${a}` : `bars ${a} to ${b}`);
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Opens a dialog on the selection as it is now, or on the whole song. */
function ask(id: string, fill: (part: Part) => void, apply: (part: Part, score: alphaTab.model.Score) => void) {
  const dialog = $<HTMLDialogElement>(id);
  let part = null as Part;
  dialog.onclose = () => whenDrawn(() => { if (dialog.returnValue === 'apply' && api.score) apply(part, api.score); });
  return () => {
    if (!api.score) return;
    part = range;
    dialog.returnValue = '';
    fill(part);
    dialog.showModal();
  };
}
const laterWhilePlaying = () => { if (isPlaying()) toast('Written. You will hear it after a pause.'); };

const tempoInput = $<HTMLInputElement>('tempoInput');
$('tempo').onclick = ask('tempoDialog', part => {
  const score = api.score!, others = measures.tempoChanges(score, part?.from, part?.to);
  tempoInput.value = $('tempoValue').textContent!;
  $('tempoScope').textContent = (part
    ? `Only the selection changes (${barsText(part.bars)}). After it the music goes back to ${Math.round(measures.tempoAt(score, part.to) * 100) / 100}.`
    : 'The whole song changes, on every track. To change a part of it, select that part first.')
    + (others ? ` ${count(others, 'tempo change')} written inside will be removed.` : '');
  $('tempoApply').textContent = part ? 'Change the selection' : 'Change the whole song';
  setTimeout(() => tempoInput.select());
}, (part, score) => {
  const bpm = Math.round(Number(tempoInput.value) * 100) / 100;
  if (!(bpm >= 20 && bpm <= 400)) return;
  run(measures.setTempo(score, bpm, part), part ? part.bars[0] - 1 : 0);
  laterWhilePlaying();
});

const meterTop = $<HTMLInputElement>('meterTop'), meterBottom = $<HTMLSelectElement>('meterBottom');
const meterModes = [...document.querySelectorAll<HTMLInputElement>('[name=meterMode]')];
const chosenMeter = () => ({ numerator: Math.round(Number(meterTop.value)), denominator: Number(meterBottom.value) });
const barsOf = (part: Part, score: alphaTab.model.Score): [number, number] => (part ? [part.bars[0] - 1, part.bars[1] - 1] : [0, score.masterBars.length - 1]);
let meterPart = null as Part;
/** Says what each choice does, and proposes the one that loses nothing. */
function describeMeter() {
  const score = api.score!, meter = chosenMeter(), valid = meter.numerator >= 1 && meter.numerator <= 32;
  $<HTMLButtonElement>('meterApply').disabled = !valid;
  if (!valid) return;
  const [from, to] = barsOf(meterPart, score), plan = measures.planMeter(score, from, to, meter);
  $<HTMLButtonElement>('meterApply').disabled = plan.same;
  const cut = [plan.lost && `${count(plan.lost, 'note')} removed`, plan.shorter && `${count(plan.shorter, 'note')} shortened`].filter(Boolean).join(', ');
  $('meterBars').textContent = cut ? `What no longer fits is cut: ${cut}, counting all tracks.` : 'All notes fit. Rests fill what is left of each bar.';
  $('meterNotes').textContent = `The bar lines move: ${count(plan.before, 'bar')} ${plan.before === 1 ? 'becomes' : 'become'} ${plan.after}. ${plan.parts > 1 ? `Repeats and jumps split the music into ${plan.parts} parts: rests complete the last bar of each.` : 'Rests complete the last one.'}`;
  meterModes.forEach(m => { m.checked = m.value === (plan.lost ? 'notes' : 'bars'); });
}
for (const text of ['4/4', '3/4', '2/4', '5/4', '6/8', '7/8', '9/8', '12/8']) {
  const b = el('button', { type: 'button', textContent: text });
  b.onclick = () => { [meterTop.value, meterBottom.value] = text.split('/'); describeMeter(); };
  $('meterPresets').append(b);
}
meterTop.oninput = meterBottom.onchange = describeMeter;
$('meter').onclick = ask('meterDialog', part => {
  meterPart = part;
  [meterTop.value, meterBottom.value] = $('meter').textContent!.split('/');
  $('meterScope').textContent = part
    ? `Only ${barsText(part.bars)} ${part.bars[0] === part.bars[1] ? 'changes' : 'change'}, on every track. The music after goes on in its own time signature.`
    : 'The whole song changes, on every track. To change some bars only, select them first.';
  $('meterApply').textContent = part ? `Change ${barsText(part.bars)}` : 'Change the whole song';
  describeMeter();
}, (part, score) => {
  const [from, to] = barsOf(part, score), mode = meterModes.find(m => m.checked)!.value as measures.MeterMode;
  let change: ReturnType<typeof measures.setMeter>;
  try { change = measures.setMeter(score, api.settings, from, to, chosenMeter(), mode); }
  catch (e) { return toast(`These bar lines cannot move: ${(e as Error).message}. Choose Keep the bars.`); }
  api.pause();
  clearSelection();
  run(edit.combine(change, moveRack(rack, change.move)), 0);
  selectTrack(trackIndex, from);
});

/** The side panel and the automation lane follow the cursor. */
function showSound() {
  const t = track(), bar = cursor?.beat.voice.bar.index ?? 0;
  if (!t || !rack.tracks[trackIndex]) return;
  soundPanel.show({ rack, index: trackIndex, name: t.name, drums: t.staves.some(s => s.isPercussion), bar });
  automation.update(trackIndex, bar);
}
function showAutomation(open: boolean) {
  setPref('automationOpen', open);
  $('automation').hidden = !open;
  press($('automationToggle'), open);
  automation.draw();
}
window.addEventListener('resize', () => navigator_.draw());
$('automationToggle').onclick = () => showAutomation(!prefs.automationOpen);
function showTab(tab: 'sound' | 'record') {
  setPref('sideTab', tab);
  for (const t of ['sound', 'record'] as const) { $(`${t}Tab`).setAttribute('aria-selected', String(t === tab)); $(t === 'sound' ? 'gear' : 'recording').hidden = t !== tab; }
}
$('soundTab').onclick = () => showTab('sound');
$('recordTab').onclick = () => showTab('record');
showTab(prefs.sideTab);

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
bind('volume', () => String(prefs.volume), v => setPref('volume', Number(v)), () => { api.masterVolume = prefs.volume / 100; });
bind('view', () => prefs.view, v => setPref('view', v as 'ScoreTab' | 'Tab'), () => {
  if (api.settings.display.staveProfile === StaveProfile[prefs.view]) return;
  api.settings.display.staveProfile = StaveProfile[prefs.view];
  api.updateSettings();
  draw(() => api.render());
});

bind('page', () => prefs.page, v => setPref('page', v as 'dark' | 'light'), () => {
  const changed = (document.documentElement.dataset.page ?? prefs.page) !== prefs.page;
  document.documentElement.dataset.page = prefs.page;
  if (!changed) return;
  const { resources } = api.settings.display;
  for (const [key, color] of Object.entries(pageColors())) Object.assign(resources, { [key]: alphaTab.model.Color.fromJson(color) });
  api.updateSettings();
  draw(() => api.render());
});

const ACCESS: Record<Access, string> = { on: 'Allowed', ask: 'Not allowed yet', blocked: 'Blocked: change it from the address bar', unsupported: 'Not supported by this browser' };
async function fillSources() {
  const [sources, access] = await Promise.all([listSources(), inputAccess()]);
  for (const kind of ['midi', 'audio'] as const) {
    const state = access[kind], count = sources.filter(s => s.kind === kind).length;
    $(`${kind}Dot`).className = state;
    $(`${kind}State`).textContent = state !== 'on' ? ACCESS[state] : count ? `Allowed, ${count} device${count > 1 ? 's' : ''}` : 'Allowed, no device found';
    $(kind === 'midi' ? 'enableMidi' : 'enableAudio').hidden = state !== 'ask';
  }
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
  monitorBox.checked = prefs[monitorKey()];
  $<HTMLInputElement>('latency').value = String(prefs[latencyKey()]);
  sourceReady = access[isAudioSource() ? 'audio' : 'midi'] === 'on' && sources.some(s => s.id === prefs.source);
  void updateListener();
}
for (const id of ['source', 'defaultSource']) $<HTMLSelectElement>(id).onchange = e => { setPref('source', (e.target as HTMLSelectElement).value); stopCalibration?.(); stopTest(); void fillSources(); };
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
// ---------- hearing yourself ----------
const isAudioSource = () => prefs.source.startsWith('audio:');
let stopCalibration: (() => void) | null = null;
const monitorKey = () => (isAudioSource() ? 'monitorAudio' : 'monitorMidi');
/** Audio and MIDI arrive with different delays. */
const latencyKey = () => (isAudioSource() ? 'latency' : 'midiLatency');
bind('latency', () => String(prefs[latencyKey()]), v => setPref(latencyKey(), Number(v) || 0));
const monitorVolume = () => (prefs[monitorKey()] ? prefs.monitorVolume / 100 : 0);
const programHere = () => { const r = rack.tracks[trackIndex]; return r ? soundAt(r, cursor?.beat.voice.bar.index ?? 0).program : 29; };
const monitorOptions = (program = programHere()) => ({ program, output: prefs.output, volume: monitorVolume(), response: prefs.response });
/** Takes effect at once, on whatever is listening. */
function applyMonitor() {
  recorder?.setMonitorVolume(monitorVolume());
  listener?.setMonitorVolume(monitorVolume());
}
const monitorBox = $<HTMLInputElement>('monitor');
monitorBox.onchange = () => {
  setPref(monitorKey(), monitorBox.checked);
  if (monitorBox.checked && isAudioSource()) toast('Use headphones: a microphone near the speakers will whistle. If your audio interface already lets you hear yourself, leave this off.');
  applyMonitor();
};
bind('monitorVolume', () => String(prefs.monitorVolume), v => setPref('monitorVolume', Number(v)), applyMonitor);

// ---------- scales and live notes ----------
/** The strings under the player's fingers: the track's own, or those of another instrument. */
function myInstrument(): { open: number[]; program?: number } {
  const s = staff(), key = prefs.neckInstrument;
  if (key in INSTRUMENTS) return { open: instrumentStrings(key), program: INSTRUMENTS[key].program };
  return { open: s && edit.isWritable(s) ? edit.openStrings(s) : instrumentStrings('guitar') };
}
const musicStaves = () => (prefs.scaleScope === 'all' ? api.score!.tracks : [track()!]).flatMap(t => t.staves).filter(s => !s.isPercussion);

/** Pitches of the bar being played, so the notes to aim for change with the music. */
function showBar(bar: number | null) {
  if (!prefs.neckOpen || bar === shownBar) return;
  shownBar = bar;
  neck.setBar(bar === null || !api.score ? null : new Set(musicStaves().flatMap(s => s.bars[bar].voices).flatMap(v => v.beats).flatMap(b => b.notes).filter(n => !n.isDead).map(n => n.realValue % 12)));
}

/** Notes of the dragged range, or of the whole song, on this track or on all of them. */
function updateScales() {
  const s = staff();
  if (!prefs.neckOpen || !s) return;
  const notes = musicStaves().flatMap(x => x.bars).flatMap(b => b.voices).flatMap(v => v.beats).filter(inRange)
    .sort((a, b) => a.absoluteDisplayStart - b.absoluteDisplayStart).flatMap(b => b.notes.filter(n => !n.isDead).map(n => ({ pitch: n.realValue, ticks: b.playbackDuration })));
  const where = !range ? prefs.scaleScope === 'all' ? 'whole song' : 'whole track' : range.bars[0] === range.bars[1] ? `part of bar ${range.bars[0]}` : `bars ${range.bars[0]} to ${range.bars[1]}`;
  neck.setMusic(notes, where, myInstrument().open);
}
neck.onUnlock = updateScales;

/** Notes of the shown track as the playhead reaches them, on their own strings when the neck is the track's. */
api.activeBeatsChanged.on(e => {
  if (!prefs.neckOpen) return;
  const s = staff();
  if (!s || s.isPercussion) return neck.setPlaying([]);
  const own = String(myInstrument().open) === String(edit.isWritable(s) ? edit.openStrings(s) : []);
  neck.setPlaying(e.activeBeats.filter(b => b.voice.bar.staff.track.index === trackIndex).flatMap(b => b.notes).filter(n => !n.isDead).map(n => ({ pitch: n.realValue, string: own ? n.string : 0 })));
});
api.playbackRangeHighlightChanged.on(({ startBeat: a, endBeat: b }) => {
  if (restoring || drawing) return; // while redrawing, alphaTab drops marks on beats that are gone
  if (!a || !b) range = null;
  else {
    const [first, last] = a.absoluteDisplayStart <= b.absoluteDisplayStart ? [a, b] : [b, a];
    // a plain click is not a selection
    range = first === last ? null : { from: first.absoluteDisplayStart, to: last.absoluteDisplayStart + edit.beatTicks(last), bars: [first.voice.bar.index + 1, last.voice.bar.index + 1] };
  }
  showMeasure();
  updateScales();
});

/** While the panel is open the source stays on, except when a take or a test is using it. */
async function updateListener() {
  const s = staff();
  const wanted = prefs.neckOpen && !recorder && !preparing && !test && prefs.source && s;
  const { open, program } = myInstrument();
  const monitor = monitorOptions(program);
  const key = wanted ? JSON.stringify([prefs.source, prefs.gate, prefs.transpose, prefs.polyphony, monitor.program, monitor.output, monitor.response, open, sourceReady]) : '';
  if (key === listenerKey) return;
  listenerKey = key;
  listener?.close();
  listener = null;
  const status = $('listening');
  status.textContent = prefs.source ? '' : 'Choose a source to see your notes';
  if (!wanted) return;
  // never pop up a permission question just because the panel is open
  if ((await inputAccess())[isAudioSource() ? 'audio' : 'midi'] !== 'on') { status.textContent = 'Allow the source in Settings to see your notes'; return; }
  try {
    const session = await openSource(prefs.source, { polyphony: prefs.polyphony, gateDb: prefs.gate, expression: false, lowestPitch: open[0], highestPitch: open[open.length - 1] + 24, rolling: true }, prefs.transpose, monitor);
    if (listenerKey !== key) return session.close();
    listener = session;
    status.textContent = 'Listening';
  } catch (e) { if (listenerKey === key) status.textContent = `Not listening: ${(e as Error).message}`; }
}
function watch() {
  if (!prefs.neckOpen) return;
  neck.setLive((recorder ?? listener)?.sounding() ?? []);
  if (!recorder) setLevel('meter', listener?.level() ?? 0);
  requestAnimationFrame(watch);
}
function showNeck(open: boolean) {
  const was = !$('neck').hidden;
  setPref('neckOpen', open);
  $('neck').hidden = !open;
  press($('neckToggle'), open);
  if (open && !was) requestAnimationFrame(watch);
  if (!open) setLevel('meter', 0);
  updateScales();
  void updateListener();
}
$('neckToggle').onclick = () => showNeck(!prefs.neckOpen);
$('neckInstrument').append(new Option("Track's neck", 'track'), new Option('Keyboard', 'keyboard'), ...Object.entries(INSTRUMENTS).map(([k, i]) => new Option(i.label, k)));
bind('neckInstrument', () => prefs.neckInstrument, v => setPref('neckInstrument', v), () => {
  neck.view = prefs.neckInstrument === 'keyboard' ? 'keyboard' : 'neck';
  $('neckSide').hidden = neck.view === 'keyboard';
  updateScales();
  void updateListener();
});
bind('neckSide', () => prefs.neckSide, v => setPref('neckSide', v as 'player' | 'tab'), () => { neck.lowOnTop = prefs.neckSide === 'player'; neck.draw(); });
bind('scaleFrom', () => prefs.scaleScope, v => setPref('scaleScope', v as 'track' | 'all'), () => { shownBar = -1; updateScales(); });
bind('neckLabels', () => prefs.neckLabels, v => setPref('neckLabels', v as 'names' | 'degrees'), () => { neck.labels = prefs.neckLabels; neck.draw(); });
for (const id of ['gate', 'transpose', 'polyphony', 'output']) $(id).addEventListener('change', () => void updateListener());

// ---------- device test ----------
function stopTest() {
  test?.close();
  test = null;
  $('testInput').textContent = 'Test input';
  $('testText').textContent = '';
  $('testGate').hidden = true;
  setLevel('testMeter', 0);
  void updateListener();
}
$('testGate').hidden = true;
$('testInput').onclick = async () => {
  if (test) return stopTest();
  const { source } = prefs;
  if (!source) { $('testText').textContent = 'Choose a source first.'; return; }
  try {
    const session = await openSource(source, { polyphony: 'mono', gateDb: prefs.gate, expression: false, lowestPitch: 28, highestPitch: 88 }, prefs.transpose);
    if (test || source !== prefs.source || !$<HTMLDialogElement>('settings').open) return session.close();
    test = session;
    void updateListener();
    $('testInput').textContent = 'Stop test';
    const audio = source.startsWith('audio:');
    $('testGate').hidden = !audio;
    const show = () => {
      if (test !== session) return;
      $('testGate').style.left = `${((prefs.gate + 60) / 60) * 100}%`;
      setLevel('testMeter', session.level());
      $('testText').textContent = session.describe() ?? (audio && session.level() > 0 ? 'Below the noise gate' : 'No signal, play something');
      requestAnimationFrame(show);
    };
    show();
  } catch (e) { $('testText').textContent = `Could not open it: ${(e as Error).message}`; }
};
// ---------- latency ----------
const CLICKS = 8, CLICK_MS = 600;
/** Plays clicks, listens to the answer and sets the compensation to the usual distance between them. */
async function calibrate() {
  if (stopCalibration) return stopCalibration();
  stopTest();
  const text = $('calibrateText'), button = $('calibrate');
  if (!prefs.source) { text.textContent = 'Choose a source first.'; return; }
  let session: InputSession | null = null, clicks: CountIn | null = null, timer = 0;
  const finish = (message: string) => {
    clicks?.cancel(); clearTimeout(timer); session?.close();
    stopCalibration = null; button.textContent = 'Measure it'; text.textContent = message;
  };
  stopCalibration = () => finish('Stopped.');
  button.textContent = 'Stop';
  text.textContent = 'Get ready';
  try {
    const opened = await openSource(prefs.source, { polyphony: 'mono', gateDb: prefs.gate, expression: false, lowestPitch: 28, highestPitch: 88 }, prefs.transpose);
    if (!stopCalibration) return opened.close();
    session = opened;
  } catch (e) { return finish(`Could not open it: ${(e as Error).message}`); }
  const heardFrom = session;
  clicks = new CountIn({
    beats: CLICKS, beatMs: CLICK_MS, output: prefs.output, volume: prefs.volume / 100, onBeat: b => { text.textContent = `Play: ${b + 1} of ${CLICKS}`; },
    start: () => {
      const zero = performance.getEntriesByName('downbeat').at(-1)!.startTime - CLICKS * CLICK_MS;
      timer = window.setTimeout(() => {
        const delay = clickDelay(heardFrom.notes().map(n => n.onMs - zero), CLICKS, CLICK_MS);
        if (delay === null) return finish('Not clear enough. Play one short note on each click.');
        setPref(latencyKey(), delay);
        $<HTMLInputElement>('latency').value = String(delay);
        finish(`Set to ${delay} ms.`);
      }, 400);
    },
  });
}
$('calibrate').onclick = () => void calibrate();
$<HTMLDialogElement>('settings').addEventListener('close', () => { stopCalibration?.(); stopTest(); });
async function testOutput() {
  const button = $<HTMLButtonElement>('testOutput'), text = $('delay');
  button.disabled = true;
  text.textContent = 'Measuring';
  try {
    const total = await measureDelay(prefs.output, prefs.response, prefs.volume / 100);
    text.textContent = `Delay ${total} ms${total > 110 ? ', too long to play along: is it Bluetooth?' : total > 25 ? ', you may feel it: see the guide' : ''}`;
  } catch (e) { text.textContent = `Could not play: ${(e as Error).message}`; }
  button.disabled = false;
}
$('testOutput').onclick = () => void testOutput();
bind('response', () => prefs.response, v => { setPref('response', v as Response); void updateListener(); void testOutput(); });

$('openSettings').onclick = () => { void fillSources(); void fillOutputs(); $<HTMLDialogElement>('settings').showModal(); };

// ---------- keyboard ----------
addEventListener('keydown', e => {
  const target = e.target as HTMLElement;
  if (target.matches('input:not([type=range],[type=checkbox]), select') || document.querySelector('dialog[open]')) return;
  if (e.code === 'Space') { e.preventDefault(); return togglePlay(); }
  if (e.key.toLowerCase() === 'm' && !e.ctrlKey) return toggleMetronome();
  if (e.key.toLowerCase() === 'l' && !e.ctrlKey) return toggleLoop();
  if (e.key.toLowerCase() === 'h' && !e.ctrlKey) return monitorBox.click();
  if (e.key.toLowerCase() === 'n' && !e.ctrlKey) return showNeck(!prefs.neckOpen);
  if (e.key.toLowerCase() === 'a' && !e.ctrlKey) return showAutomation(!prefs.automationOpen);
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
    Escape: clearSelection, k: () => { if (prefs.neckOpen) neck.lock(); },
    ArrowLeft: () => step(-1), ArrowRight: () => step(1),
    ArrowUp: () => cursor && setCursor(cursor.beat, cursor.string + 1), ArrowDown: () => cursor && setCursor(cursor.beat, cursor.string - 1),
    Delete: () => onNote(edit.deleteNote), Backspace: () => onNote(edit.deleteNote),
    '+': () => value.duration < 64 && setValue({ duration: value.duration * 2 }), '-': () => value.duration > 1 && setValue({ duration: value.duration / 2 }),
    '.': () => setValue({ dots: value.dots ? 0 : 1 }), x: () => onNote(n => edit.toggleNote(n, 'isDead')),
  };
  if (actions[e.key]) { e.preventDefault(); whenDrawn(actions[e.key]); }
});
addEventListener('beforeunload', e => { if (history.canUndo) e.preventDefault(); });

if (navigator.language.startsWith('it')) $<HTMLAnchorElement>('guide').href = './guida.html';

// ---------- installed app ----------
type InstallPrompt = Event & { prompt(): Promise<void> };
let installPrompt: InstallPrompt | null = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e as InstallPrompt; $('install').hidden = false; });
addEventListener('appinstalled', () => { $('install').hidden = true; });
$('install').onclick = () => { void installPrompt?.prompt(); installPrompt = null; $('install').hidden = true; };
if (import.meta.env.PROD) navigator.serviceWorker?.register('./sw.js').catch(e => console.warn('Offline use is not available', e));

// ---------- start ----------
api.error.on(e => { console.error(e); toast(`Something went wrong: ${e.message}`); });
api.playerReady.on(() => { applyClicks(); applySpeed(); api.masterVolume = prefs.volume / 100; if (prefs.output) applyOutput(prefs.output).catch(() => {}); });
applyClicks();
const openTex = (tex: string, name: string) => { const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex, api.settings); openScore(score, name, rackOf(score)); };
showAutomation(prefs.automationOpen);
void fetch('./demo.gp').then(async r => {
  if (!r.ok) throw new Error('The demo could not be loaded.');
  const bytes = new Uint8Array(await r.arrayBuffer()), demo = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, api.settings), found = await rackFor(bytes, demo, 'demo.gp');
  if (!api.score) openScore(demo, demo.title, { ...found, source: null });
}).catch(e => {
  console.warn(e);
  if (!api.score) openTex(newScoreTex({ title: 'Untitled', tempo: 120, numerator: 4, denominator: 4, bars: 16, instrument: 'guitar' }), 'Untitled');
});
void fillSources();
showNeck(prefs.neckOpen);
// reconnect silently when permission was already granted
navigator.permissions?.query({ name: 'midi' as PermissionName }).then(p => { if (p.state === 'granted') void enableMidi(); }).catch(() => {});
Object.assign(window, { narcissolo: { api, history, neck, openTex, openFile, rack: () => rack, idle: () => !drawing && !waiting.length, sounding: () => (recorder ?? listener)?.sounding() ?? null } }); // handy in the console and for end-to-end tests
