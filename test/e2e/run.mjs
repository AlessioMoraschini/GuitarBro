// End-to-end checks in a real headless Chrome, driven over CDP without extra packages.
// Usage: npm run build && npm run e2e [-- scenario ...] ; CHROME=path, SHOTS=dir, GP_FILE=path, APP_URL=running app are optional.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { pluck } from '../synth.ts';
import { RIFF } from '../riff.ts';

const CHROME = process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const ROOT = resolve('dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = createServer((q, r) => {
  try {
    const path = join(ROOT, q.url === '/' ? 'index.html' : decodeURIComponent(q.url.split('?')[0]));
    if (!path.startsWith(ROOT)) throw 0;
    const body = readFileSync(path);
    r.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body);
  } catch { r.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const URL_ = process.env.APP_URL ?? `http://127.0.0.1:${server.address().port}/`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const assert = (ok, message) => { if (!ok) throw new Error(message); };

function wav(samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => b.writeInt16LE(Math.max(-1, Math.min(1, v)) * 32000, 44 + i * 2));
  return b;
}

async function browser(name, flags, init, body) {
  const dir = mkdtempSync(join(tmpdir(), 'narcissolo-'));
  if (flags.wav) { writeFileSync(join(dir, 'in.wav'), flags.wav); }
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', '--mute-audio', '--window-size=1500,950',
    '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    ...(flags.wav ? [`--use-file-for-fake-audio-capture=${join(dir, 'in.wav')}`] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const closed = new Promise(r => chrome.on('exit', r));
  try {
    const port = await new Promise((ok, no) => { let log = ''; chrome.stderr.on('data', d => { const m = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(log += d); if (m) ok(m[1]); }); setTimeout(() => no(new Error('Chrome did not start')), 15000); });
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise(r => (ws.onopen = r));
    let id = 0; const waiting = new Map(), errors = [];
    ws.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
      if (m.method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept: true });
    };
    const send = (method, params = {}) => new Promise(r => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
    const js = async expression => {
      const { result, error } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (error) throw new Error(error.message);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    };
    const until = async (expression, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await js(`!!(${expression})`).catch(() => false)) return; /* the page may still be navigating */ throw new Error(`timeout: ${expression}`); };
    const idle = () => until('narcissolo.idle()');
    const key = async (key, extra = {}) => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key === ' ' ? 'Space' : undefined, ...extra }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key, ...extra }); };
    const shot = async label => { if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, `${label}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); };
    await send('Runtime.enable'); await send('Page.enable'); await send('DOM.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `${HELPERS};${init}` });
    await send('Page.navigate', { url: URL_ });
    const ready = until('window.narcissolo && narcissolo.api.isReadyForPlayback && narcissolo.api.boundsLookup');
    await ready.catch(async e => { await shot('not-ready'); throw new Error(`${e.message}\n${errors.join('\n')}\n${await js('JSON.stringify({ href: location.href, app: !!window.narcissolo, ready: window.narcissolo?.api.isReadyForPlayback, bounds: !!window.narcissolo?.api.boundsLookup })')}`); });
    if (!flags.demo) { await js(`narcissolo.openTex(${JSON.stringify(RIFF)}, 'Bro, Press Record')`); await idle(); await sleep(600); await until('narcissolo.api.isReadyForPlayback'); }
    const report = await body({ js, until, idle, key, shot, send });
    assert(!errors.length, `page errors: ${errors.join('\n')}`);
    console.log(`ok   ${name}${report ? `: ${report}` : ''}`);
  } catch (e) { console.log(`FAIL ${name}: ${e.message}`); process.exitCode = 1; }
  finally { chrome.kill(); await closed; await sleep(300); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* Chrome may hold it briefly */ } }
}

const PICKER = 'window.showSaveFilePicker = async o => { window.asked = o; return { name: "My song.gp", createWritable: async () => ({ write: async d => { window.saved = d; }, close: async () => {} }) }; };';
/** What the rack holds, without the keys that change at every opening. */
const RACK = `window.pure = () => { const r = narcissolo.rack(), fx = l => l.map(e => e && { id: e.id, off: e.bypassed, p: e.parameters }), lanes = o => ({ volume: o.volume, pan: o.pan, disabled: o.off });
  return { version: r.version, master: { fx: fx(r.master.effects), ...lanes(r.master) }, tempo: narcissolo.api.score.masterBars.map(m => m.tempoAutomations.map(a => [a.value, a.ratioPosition, a.isLinear])),
    tracks: r.tracks.map(t => ({ sounds: t.sounds.map(s => ({ name: s.name, path: s.path, program: s.program, patch: s.patch, fx: fx(s.effects) })), changes: t.changes.map(c => [c.bar, c.ratio, t.sounds.findIndex(s => s.key === c.value)]), ...lanes(t), studio: t.studio })) }; };
  window.save = async () => { window.saved = null; document.getElementById("save").click(); while (!window.saved) await new Promise(r => setTimeout(r, 50)); };
  window.reopen = () => narcissolo.openFile(new File([saved], "again.gp"));
  window.choose = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event("change")); };`;

const HELPERS = `window.tab = (track, from = 0, to = 99) => narcissolo.api.score.tracks[track].staves[0].bars.slice(from, to).map(b => b.voices[0].beats.map(x =>
  (x.notes.map(n => (n.isTieDestination ? 't' : '') + n.realValue).join('+') || 'r') + '/' + x.duration + '.'.repeat(x.dots)).join(' '));
window.notes = (track, from = 0, to = 99) => narcissolo.api.score.tracks[track].staves[0].bars.slice(from, to).flatMap(b => b.voices[0].beats).flatMap(b => b.notes).filter(n => !n.isTieDestination);
window.pick = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('change')); };
window.bar = n => { const c = document.getElementById('bars').getBoundingClientRect(); document.getElementById('bars').dispatchEvent(new MouseEvent('click', { clientX: c.left + (n + 0.5) * c.width / narcissolo.api.score.masterBars.length, clientY: c.top + 25, bubbles: true })); };`;

const FAKE_MIDI = `(() => { const input = new EventTarget(); Object.assign(input, { id: 'k1', name: 'MIDI keyboard', state: 'connected', open: async () => input });
  navigator.requestMIDIAccess = async () => ({ inputs: new Map([['k1', input]]) });
  window.midi = (...data) => { const e = new Event('midimessage'); Object.defineProperty(e, 'data', { value: data }); Object.defineProperty(e, 'timeStamp', { value: performance.now() }); input.dispatchEvent(e); }; })();`;

/** Taps whatever reaches the speakers. */
const SPEAKER = `(() => { const taps = new Map(), connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to === this.context.destination) { let tap = taps.get(this.context); if (!tap) taps.set(this.context, tap = new AnalyserNode(this.context, { fftSize: 512 })); connect.call(this, tap); }
    return connect.call(this, to, ...rest); };
  window.speaker = () => Math.max(0, ...[...taps].filter(([c]) => c.state === 'running').map(([, t]) => { const d = new Float32Array(512); t.getFloatTimeDomainData(d); return Math.sqrt(d.reduce((s, v) => s + v * v, 0) / 512); })); })();`;

/** Plays [beat, length, pitch, velocity] against the real playback position. */
const PERFORM = `window.perform = (firstTick, notes) => new Promise(done => { let base = null;
  narcissolo.api.playerPositionChanged.on(e => { if (base !== null || e.isSeek || e.currentTick <= firstTick) return;
    const msPerBeat = 60000 / 96 / narcissolo.api.playbackSpeed; base = performance.now() - ((e.currentTick - firstTick) / 960) * msPerBeat;
    let left = notes.length; for (const [beat, length, pitch, velocity] of notes) {
      setTimeout(() => midi(0x90, pitch, velocity), base + beat * msPerBeat - performance.now());
      setTimeout(() => { midi(0x80, pitch, 0); if (!--left) done(); }, base + (beat + length) * msPerBeat - performance.now()); } }); });`;

const scenarios = {
  editing: () => browser('editing', {}, '', async ({ js, key, shot, until, idle }) => {
    await shot('start');
    await js('bar(3)');
    await key('1'); await key('2'); await idle();
    assert((await js('tab(0,3,4)[0]')).startsWith('76/4'), `typed fret: ${await js('tab(0,3,4)[0]')}`);
    await key('+'); await idle(); assert((await js('tab(0,3,4)[0]')).startsWith('76/8'), 'shorter');
    await key('ArrowRight'); await key('ArrowDown'); await key('5'); await idle();
    assert((await js('tab(0,3,4)[0]')).startsWith('76/8 64/'), `second note: ${await js('tab(0,3,4)[0]')}`);
    await until('!document.getElementById("caret").hidden'); await sleep(500); await shot('edited');
    for (let i = 0; i < 6; i++) await key('z', { modifiers: 2 });
    await idle();
    assert(await js('tab(0,3,4)[0]') === 'r/1', `undo: ${await js('tab(0,3,4)[0]')}`);
    // clicking a tab line selects that string
    const p = await js(`(() => { const a = narcissolo.api, b = a.boundsLookup.findBeats(a.score.tracks[0].staves[0].bars[0].voices[0].beats[1]).at(-1), r = document.getElementById('score').getBoundingClientRect();
      const box = b.barBounds.visualBounds; return [r.left + b.onNotesX, r.top + box.y + box.h * 0.6]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await js(`document.elementFromPoint(${p}).dispatchEvent(new MouseEvent('${type === 'mousePressed' ? 'mousedown' : 'mouseup'}', { clientX: ${p[0]}, clientY: ${p[1]}, bubbles: true, button: 0 }))`);
    await key('7'); await idle();
    assert(await js('narcissolo.api.score.tracks[0].staves[0].bars[0].voices[0].beats[1].notes.some(n => n.string === 3 && n.fret === 7)'), 'click picks the string');
  }),

  midi: () => browser('midi recording at 1x', {}, FAKE_MIDI + PERFORM, async ({ js, shot, until }) => {
    await js('document.getElementById("enableMidi").click()'); await until('document.querySelector("#source option[value=\'midi:k1\']")');
    await js('pick("source","midi:k1"); pick("grid","16"); pick("dynamics","auto"); bar(2)');
    await js('document.getElementById("record").click()');
    const done = js(`perform(2 * 3840, [[0,.9,64,100],[1,.45,67,100],[1.5,.45,69,100],[2,1.9,52,40],[2.02,1.9,59,40],[2.04,1.9,64,40],[4,2.9,71,110],[7,.9,69,110]])`);
    await until('document.getElementById("live").hidden === false'); await sleep(3500); await shot('recording');
    await done; await js('document.getElementById("record").click()'); await sleep(800); await shot('recorded');
    const got = await js('tab(0,2,5)');
    assert(got[0] === '64/4 67/8 69/8 52+59+64/2' && got[1] === '71/2. 69/4' && got[2] === 'r/1', `wrote ${JSON.stringify(got)}`);
    const dyn = await js('notes(0,2,4).map(n => n.dynamics)');
    assert(dyn[0] > dyn[3] && dyn.at(-1) > dyn[3], `dynamics ${dyn}`);
    return got.join(' | ');
  }),

  slow: () => browser('midi recording at 0.5x, metronome off, fixed fff', {}, FAKE_MIDI + PERFORM, async ({ js, until }) => {
    await js('document.getElementById("enableMidi").click()'); await until('document.querySelector("#source option[value=\'midi:k1\']")');
    await js('pick("source","midi:k1"); pick("grid","8"); pick("dynamics","7"); pick("speed","0.5"); document.getElementById("metronome").click(); bar(2)');
    assert(await js('narcissolo.api.metronomeVolume') === 0, 'metronome off');
    await js('document.getElementById("record").click()');
    await js('perform(2 * 3840, [[0,.9,60,30],[1,.45,62,90],[1.5,.45,64,60],[2,1.9,65,120]])');
    await js('document.getElementById("record").click()'); await sleep(500);
    const got = await js('tab(0,2,3)[0]');
    assert(got === '60/4 62/8 64/8 65/2', `wrote ${got}`);
    assert((await js('notes(0,2,3).map(n => n.dynamics)')).every(d => d === 7), 'fixed dynamics');
    return got;
  }),

  ending: () => browser('take that runs to the end of the song', {}, FAKE_MIDI + PERFORM, async ({ js, until, idle }) => {
    await js('document.getElementById("enableMidi").click()'); await until('document.querySelector("#source option[value=\'midi:k1\']")');
    await js('pick("source","midi:k1"); bar(6)');
    await js('document.getElementById("record").click()');
    await js('perform(6 * 3840, [[0,.9,60,90],[1,.9,62,90],[4,1.9,64,90]])');
    await until('!document.body.classList.contains("recording")'); await idle();
    const got = await js('tab(0,6,8)');
    assert(got[0].startsWith('60/4 62/4 r/') && got[1].startsWith('64/2 r/'), `wrote ${JSON.stringify(got)}`);
    assert(await js('!narcissolo.api.score.tracks[0].playbackInfo.isMute && document.getElementById("live").hidden'), 'recording state left behind');
    return got.join(' | ');
  }),

  countin: () => browser('count-in: still score, on the beat, safe to interrupt', {}, FAKE_MIDI, async ({ js, until, shot }) => {
    await js('document.getElementById("enableMidi").click()'); await until('document.querySelector("#source option[value=\'midi:k1\']")');
    await js(`pick("source","midi:k1"); bar(2); window.beats = []; window.starts = [];
      new MutationObserver(() => { const c = document.getElementById('count'); if (!c.hidden) beats.push([c.textContent, performance.now()]); }).observe(document.getElementById('count'), { childList: true });
      let from = null; narcissolo.api.playerPositionChanged.on(e => { if (e.isSeek) from = null; else if (from === null) { from = performance.now() - e.currentTime; starts.push(from + 5000); } });
      window.cursorX = () => document.querySelector('.at-cursor-beat').getBoundingClientRect().left`);
    const press = id => js(`document.getElementById('${id}').click()`);
    const errors = [];
    for (let i = 0; i < 3; i++) {
      await js('bar(2); beats.length = 0; starts.length = 0');
      await until('cursorX() > 0', 5000); await sleep(200); const x = await js('cursorX()');
      await press('play'); await sleep(1500);
      const moved = await js('cursorX()'); assert(moved === x, `cursor moved while counting, run ${i}: ${x} -> ${moved}`);
      if (!i) await shot('count-in');
      await until('starts.length', 4000); await sleep(200);
      const [beats, starts] = await js('[beats, starts]');
      assert(beats.map(b => b[0]).join('') === '1234', `beats ${beats.map(b => b[0])}`);
      errors.push(Math.round(starts[0] - await js(`performance.getEntriesByName('downbeat').at(-1).startTime`)));
      await press('play'); await sleep(200);
    }
    assert(errors.every(e => Math.abs(e) < 30), `downbeat off by ${errors} ms`);
    // the reported bug: stop while counting, switch the count-in off, play
    await press('record'); await until('!document.getElementById("count").hidden'); await sleep(400); await press('record');
    assert(await js('document.getElementById("count").hidden && !document.body.classList.contains("recording")'), 'count-in did not stop');
    await press('countIn'); await js('bar(2)'); await sleep(200); await js('starts.length = 0; beats.length = 0'); await press('play'); await until('starts.length', 1500);
    const a = await js('narcissolo.api.tickPosition'); await sleep(500);
    assert(await js('narcissolo.api.tickPosition') > a + 400 && !(await js('beats.length')), 'playback stuck after an interrupted count-in');
    await press('play');
    return `downbeat error ${errors.join(', ')} ms`;
  }),

  replay: () => browser('playback works after a take', {}, FAKE_MIDI + PERFORM, async ({ js, until, idle }) => {
    await js('document.getElementById("enableMidi").click()'); await until('document.querySelector("#source option[value=\'midi:k1\']")');
    await js('pick("source","midi:k1"); document.getElementById("countIn").click(); bar(2)');
    await js('document.getElementById("record").click()'); await js('perform(2 * 3840, [[0,.9,60,90],[1,.9,62,90]])');
    await js('document.getElementById("record").click()'); await idle();
    for (let i = 0; i < 2; i++) {
      await js('document.getElementById("play").click()'); await sleep(900);
      const at = await js('narcissolo.api.tickPosition'); assert(at > 2 * 3840 + 700, `position ${at}`);
      await js('document.getElementById("play").click(); bar(2)'); await sleep(500);
    }
  }),

  track: () => browser('add a track', {}, '', async ({ js, idle, key, shot }) => {
    await js('document.getElementById("addTrack").click(); document.getElementById("trackInstrument").value = "bass"; document.getElementById("trackName").value = "Low end"; document.querySelector("#trackDialog .primary").click()');
    await sleep(300); await idle();
    assert(await js('narcissolo.api.score.tracks.map(t => t.name).at(-1) === "Low end" && document.querySelectorAll(".track").length === 4 && document.querySelectorAll(".track")[3].classList.contains("on")'), 'track missing');
    await js('bar(0)'); await key('5'); await idle(); await sleep(400); await shot('track');
    // bar() clicks the first row, so go back to the new one
    await js('document.querySelectorAll(".track")[3].querySelector(".name").click()'); await idle(); await key('7'); await idle(); await sleep(500); await shot('track');
    assert((await js('tab(3,0,1)[0]')).startsWith('50/4') && await js('narcissolo.api.score.tracks[3].staves[0].bars.length') === 8, `wrote ${await js('tab(3,0,1)[0]')}`);
    const channels = await js('narcissolo.api.score.tracks.map(t => t.playbackInfo.primaryChannel)');
    assert(new Set(channels).size === 4, `channels ${channels}`);
    await js('document.getElementById("play").click()'); await sleep(3400);
    assert(await js('narcissolo.api.tickPosition') > 300, 'does not play'); await js('document.getElementById("play").click()');
    for (let i = 0; i < 3; i++) await key('z', { modifiers: 2 });
    await idle(); assert(await js('narcissolo.api.score.tracks.length === 3 && document.querySelectorAll(".track").length === 3'), 'undo keeps the track');
  }),

  settings: () => browser('device status and input test', { wav: wav(pluck([0, 1, 2, 3].map(i => ({ at: i * 0.5, length: 0.45, pitches: [45], gain: 0.8 })), 48000), 48000) }, FAKE_MIDI, async ({ js, until, shot }) => {
    const text = id => js(`document.getElementById('${id}').textContent`);
    await js('document.getElementById("openSettings").click()'); await sleep(400);
    const before = [await text('midiState'), await text('audioState')];
    await js('document.getElementById("enableMidi").click()'); await until('document.getElementById("midiState").textContent.startsWith("Allowed, 1")');
    await js('document.getElementById("enableAudio").click()'); await until('document.getElementById("audioState").textContent.startsWith("Allowed")');
    await js('pick("defaultSource","midi:k1"); document.getElementById("testInput").click()'); await sleep(300);
    assert((await text('testText')).startsWith('No signal'), await text('testText'));
    await js('midi(0x90, 60, 93)'); await until('document.getElementById("testText").textContent === "C4, velocity 93"', 1000);
    await js('pick("defaultSource", document.querySelector("#defaultSource optgroup[label=Audio] option").value)');
    assert(await text('testInput') === 'Test input', 'test must stop when the source changes');
    await js('document.getElementById("testInput").click()'); await until('/dB.*A2/.test(document.getElementById("testText").textContent)', 6000); await shot('settings');
    const heard = await text('testText');
    await js('document.getElementById("testOutput").click()'); await until('/^Delay \\d+ ms/.test(document.getElementById("delay").textContent)', 4000);
    const ms = async () => Number((await text('delay')).match(/\d+/)?.[0]), fast = await ms();
    await js('pick("response", "safest")'); await until('/^Delay \\d+ ms/.test(document.getElementById("delay").textContent)', 4000); assert(await ms() > fast + 30, `response: ${fast} then ${await ms()}`);
    await js('pick("defaultSource","midi:k1"); performance.clearMarks("downbeat"); document.getElementById("calibrate").click()'); await until('performance.getEntriesByName("downbeat").length', 4000);
    await js('(() => { const zero = performance.getEntriesByName("downbeat")[0].startTime - 8 * 600; for (let k = 0; k < 8; k++) setTimeout(() => midi(0x90, 60, 90), zero + k * 600 + 80 - performance.now()); })()');
    await until('/^Set to/.test(document.getElementById("calibrateText").textContent)', 8000); const set = await js('Number(document.getElementById("latency").value)'); assert(set >= 75 && set <= 110, `latency ${set}`);
    assert(await js('JSON.parse(localStorage.narcissolo).latency') === 0, 'measuring MIDI must leave audio alone');
    await js('document.querySelector("#settings .primary").click()'); await sleep(200);
    assert(await text('testInput') === 'Test input', 'test must stop with the dialog');
    return `${before.join(' / ')} -> ${heard}, latency measured ${set} for 80`;
  }),

  offline: () => browser('installable and offline', {}, '', async ({ js, until, send }) => {
    if (process.env.APP_URL?.includes('5199')) return 'dev server, skipped';
    await until('navigator.serviceWorker.ready.then(r => !!r.active)');
    const { result } = await send('Page.getInstallabilityErrors');
    assert(!result.installabilityErrors.length, JSON.stringify(result.installabilityErrors));
    await sleep(500); await send('Network.enable');
    // the old page keeps answering until the new one is in place
    const reload = async ready => { await js('window.old = true'); await send('Page.reload'); await until(`!window.old && ${ready}`); };
    await reload('window.narcissolo?.idle()');
    await js('navigator.serviceWorker.controller || Promise.reject(new Error("page not controlled"))' + '&& true');
    const cached = await js(`(async () => { const c = await caches.open((await caches.keys())[0]); return (await c.keys()).map(r => new URL(r.url).pathname); })()`);
    assert(cached.some(p => p.endsWith('.sf2')) && cached.some(p => p.includes('worklet')), `cached ${cached}`);
    await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await reload('window.narcissolo?.api.isReadyForPlayback && narcissolo.api.boundsLookup');
  }),

  scales: () => browser('scales of a selection, live notes on neck and keyboard', {}, FAKE_MIDI + SPEAKER, async ({ js, until, idle, shot, send, key }) => {
    await js('document.getElementById("enableMidi").click()'); await until('document.querySelector("#source option[value=\'midi:k1\']")');
    await js('pick("source","midi:k1"); document.getElementById("neckToggle").click()'); await until('document.getElementById("listening").textContent === "Listening"');
    const from = () => js('document.getElementById("neckFrom").textContent');
    const top = () => js('document.querySelector(".scale").textContent');
    assert(await from() === 'whole track', await from());
    await js('pick("scaleFrom", "all")'); const whole = await top(); assert(whole.startsWith('E minor') && whole.endsWith('95%'), `song scale: ${whole}`);
    await js('pick("scaleFrom", "track")');
    // drag over the first bar of the bass, E and G only
    await js('document.querySelectorAll(".track")[2].querySelector(".name").click()'); await idle(); await sleep(600);
    const at = (bar, beat) => js(`(() => { const a = narcissolo.api, x = a.boundsLookup.findBeats(a.score.tracks[2].staves[0].bars[${bar}].voices[0].beats.at(${beat})).at(-1), r = document.getElementById('score').getBoundingClientRect();
      return [r.left + x.onNotesX, r.top + x.barBounds.visualBounds.y + 10]; })()`);
    const mouse = (type, [x, y], modifiers = 0) => send('Input.dispatchMouseEvent', { type, x, y, modifiers, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    const click = async (p, modifiers) => { await mouse('mousePressed', p, modifiers); await mouse('mouseReleased', p, modifiers); await sleep(200); };
    const drag = async (p, q) => { await mouse('mousePressed', p); for (let k = 1; k <= 6; k++) await mouse('mouseMoved', [p[0] + (q[0] - p[0]) * k / 6, p[1] + (q[1] - p[1]) * k / 6]); await mouse('mouseReleased', q); await sleep(200); };
    const painted = () => js('(() => { const d = document.querySelector(".at-selection div"); return !!d && getComputedStyle(d).backgroundColor !== "rgba(0, 0, 0, 0)" && d.getBoundingClientRect().width > 20; })()');
    await click(await at(1, 0)); await click(await at(3, -1), 8);
    assert(await from() === 'bars 2 to 4' && await painted(), `shift+click: ${await from()}`);
    await shot('selection');
    await js('document.querySelectorAll(".track")[1].querySelector(".name").click()'); const t0 = Date.now(); await idle(); assert(Date.now() - t0 < 3000, 'drawing got stuck'); await sleep(400);
    assert(await from() === 'bars 2 to 4' && await painted(), `selection must survive a track change: ${await from()}, painted ${await painted()}, ${await js('document.querySelector(".at-selection").innerHTML')}`);
    await js('document.querySelectorAll(".track")[2].querySelector(".name").click()'); await idle(); await sleep(400);
    await key('Escape'); assert(await from() === 'whole track' && !(await painted()), 'Esc clears');
    await click(await at(1, 0)); await js('(() => { const c = document.getElementById("bars"), r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent("click", { shiftKey: true, clientX: r.left + 5.5 * r.width / narcissolo.api.score.masterBars.length, clientY: r.top + 25, bubbles: true })); })()');
    assert(await from() === 'bars 2 to 6', `shift+click on bars: ${await from()}`);
    await click(await at(1, 0)); assert(await from() === 'whole track', 'a click clears');
    await drag(await at(0, 0), await at(0, -1));
    assert(await from() === 'part of bar 1' && await painted(), `drag: ${await from()}`);
    assert((await top()).startsWith('E minor'), `scale: ${await top()}`);
    await js('midi(0x90, 45, 100); midi(0x90, 52, 100)'); await sleep(200);
    assert(JSON.stringify(await js('narcissolo.sounding()')) === '[45,52]', 'live notes');
    assert(await js('document.getElementById("neckCanvas").getBoundingClientRect().bottom <= document.getElementById("neck").getBoundingClientRect().bottom + 1'), 'neck is cut off');
    await shot('neck'); await js('pick("neckInstrument", "keyboard"); pick("neckLabels", "degrees")'); await sleep(150); await shot('keyboard');
    await js('midi(0x80, 45, 0); midi(0x80, 52, 0)'); await sleep(100);
    assert(!(await js('narcissolo.sounding()')).length, 'released notes');
    await js('document.getElementById("neckToggle").click()'); await sleep(200);
    assert(await js('narcissolo.sounding()') === null, 'must stop listening when closed');
    return `whole song: ${whole}; bass bar 1: ${await top()}`;
  }),

  lock: () => browser('locked scale, notes of the track while it plays', {}, '', async ({ js, idle, key, shot }) => {
    const shown = () => js('narcissolo.neck.shown'), show = async i => { await js(`document.querySelectorAll(".track")[${i}].querySelector(".name").click()`); await idle(); await sleep(200); };
    await js('document.getElementById("neckToggle").click(); document.getElementById("countIn").click()'); await sleep(200);
    await js('[...document.querySelectorAll(".scale")].find(b => b.textContent.startsWith("E minor pentatonic")).click()');
    await js('document.getElementById("lockScale").click()');
    for (const i of [1, 2, 0]) { await show(i); assert((await shown()).scale === 'E minor pentatonic', `track ${i}: ${(await shown()).scale}`); }
    await js('pick("neckInstrument", "keyboard"); pick("neckInstrument", "track")'); assert((await shown()).scale === 'E minor pentatonic', 'instrument');
    await js('bar(0)'); await show(2); await js('window.log = []; narcissolo.api.activeBeatsChanged.on(e => { const s = narcissolo.neck.shown, own = e.activeBeats.filter(b => b.voice.bar.staff.track.index === 2).flatMap(b => b.notes); log.push([own.map(n => n.realValue).join(), s.playing.join(), own.map(n => (n.string - 1) + ":" + n.fret).join(), s.places.join()]); }); document.getElementById("play").click()');
    await sleep(3000); await shot('playing');
    const log = await js('log'); assert(log.length > 4 && log.some(x => x[0]) && log.every(([a, b, c, d]) => a === b && c === d), JSON.stringify(log.slice(0, 5)));
    await js('pick("neckInstrument", "guitar")'); await sleep(1500);
    const moved = (await js('log')).filter(x => x[0]).at(-1); assert((moved[1] - moved[0]) % 12 === 0 && moved[1] >= 40 && moved[3], `on a guitar: ${moved}`);
    await js('document.getElementById("play").click()'); await sleep(300); assert(!(await shown()).playing.length, 'cleared on pause');
    await key('k'); assert(await js('document.getElementById("lockScale").textContent') === 'Lock', 'K unlocks');
    return `${log.length} beats`;
  }),

  measures: () => browser('tempo, time signature and sound', {}, '', async ({ js, idle, key, shot, until }) => {
    const meters = () => js('narcissolo.api.score.masterBars.map(m => m.timeSignatureNumerator + "/" + m.timeSignatureDenominator).join(" ")'), text = id => js(`document.getElementById('${id}').textContent`);
    const change = async (id, set, apply = 'apply') => { await js(`document.getElementById('${id}').click()`); await sleep(100); await js(set); const said = await js(`document.getElementById('${id}Dialog').innerText`); await shot(`${id}-dialog`); await js(`document.querySelector('#${id}Dialog [value=${apply}]').click()`); await sleep(100); await idle(); await sleep(500); return said; };
    const select = (a, b) => js(`(() => { const s = narcissolo.api.score.tracks[0].staves[0]; narcissolo.api.highlightPlaybackRange(s.bars[${a}].voices[0].beats[0], s.bars[${b}].voices[0].beats.at(-1)); narcissolo.api.applyPlaybackRangeFromHighlight(); })()`);
    const length = () => js('narcissolo.api.endTime'), notes = () => js('narcissolo.api.score.tracks.map(t => t.staves[0].bars.flatMap(b => b.voices).flatMap(v => v.beats).flatMap(b => b.notes).filter(n => !n.isTieDestination).length).join()');
    await js('document.getElementById("countIn").click()');
    assert(await text('tempoValue') === '96' && await text('meter') === '4/4', 'shown');
    const t0 = await length();
    await change('tempo', 'document.getElementById("tempoInput").value = 192', 'cancel'); assert(await text('tempoValue') === '96', 'cancel');
    assert((await change('tempo', '0', 'cancel')).includes('whole song'), 'asks');
    await js('document.getElementById("tempo").click(); document.getElementById("tempoInput").value = 192'); await sleep(100); await key('Enter', { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }); await idle();
    await sleep(500); assert(await text('tempoValue') === '192' && Math.abs(await length() / t0 - 0.5) < 0.05, `length ${t0} then ${await length()}`);
    await key('z', { modifiers: 2, code: 'KeyZ' }); await idle(); await sleep(400); assert(await text('tempoValue') === '96', 'undo tempo');
    await select(2, 3); assert((await change('tempo', 'document.getElementById("tempoInput").value = 60')).includes('bars 3 to 4'), 'part');
    assert(await js('narcissolo.api.score.masterBars.map(m => m.tempoAutomations.map(a => a.value).join()).join("|")') === '96||60||96|||', 'part of the song');
    const before = await notes(), said = await change('meter', '[...document.querySelectorAll("#meterPresets button")].find(b => b.textContent === "7/8").click(); document.querySelector("[name=meterMode][value=notes]").click()');
    assert(said.includes('bars 3 to 4') && await meters() === '4/4 4/4 7/8 7/8 7/8 4/4 4/4 4/4 4/4' && await notes() === before, `${said} ${await meters()}`);
    await sleep(300); await js('document.getElementById("play").click()'); await sleep(700); await key('z', { modifiers: 2, code: 'KeyZ' }); await idle(); await sleep(500);
    assert(await meters() === Array(8).fill('4/4').join(' ') && await js('narcissolo.api.playerState') === 0, 'undo while playing');
    await key('Escape'); await change('meter', 'document.getElementById("meterTop").value = 3; document.getElementById("meterTop").dispatchEvent(new Event("input")); document.querySelector("[name=meterMode][value=bars]").click()');
    assert(await meters() === Array(8).fill('3/4').join(' '), await meters());
    await js('document.querySelectorAll(".track")[1].querySelector(".name").click()'); await idle(); await sleep(200);
    await js('pick("sound", "48")'); await idle(); await sleep(500);
    assert(await js('narcissolo.api.score.tracks[1].playbackInfo.program') === 48, 'sound'); await shot('measures');
    await js('bar(0)'); await key('7'); await idle(); await js('document.getElementById("play").click()'); await sleep(1500); assert(await js('narcissolo.api.tickPosition') > 500, 'plays on');
    await js('document.getElementById("play").click()');
  }),

  start: () => browser('demo, playhead, renaming and saving', { demo: true }, PICKER, async ({ js, idle, key, shot }) => {
    const names = () => js('narcissolo.api.score.tracks.map(t => t.name).join("|")'), written = () => js('narcissolo.api.score.tracks.map(t => t.staves[0].bars.map(b => b.voices[0].beats.map(x => x.notes.map(n => n.fret + "@" + n.string).join("+") + "/" + x.duration).join(" ")).join("|")).join("#")');
    assert(await js('narcissolo.api.score.title') === 'TestUntitled' && await names() === 'Guitar, standard|Guitar, standard', await names()); await shot('demo');
    await js('document.getElementById("countIn").click(); window.beats = []; narcissolo.api.playedBeatChanged.on(b => beats.push(b.voice.bar.index * 100 + b.index)); document.getElementById("play").click()'); await sleep(9000);
    const beats = await js('beats'); await js('document.getElementById("play").click()'); await sleep(300);
    assert(beats.length > 8 && beats.every((b, i) => !i || b >= beats[i - 1]), `the playhead goes back: ${beats}`);
    const type = async (text, end) => { await js(`document.activeElement.value = ${JSON.stringify(text)}`); await key(end, { code: end }); await sleep(100); await idle(); await sleep(400); };
    await js('document.querySelectorAll(".track .name")[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))'); await type('No', 'Escape'); assert(await names() === 'Guitar, standard|Guitar, standard', 'Esc');
    await js('document.querySelectorAll(".track .name")[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))'); await type('Organ', 'Enter');
    assert(await names() === 'Guitar, standard|Organ' && await js('document.querySelectorAll(".track .name")[1].textContent') === '2. Organ', await names());
    await key('z', { modifiers: 2, code: 'KeyZ' }); await idle(); await sleep(300); assert(await js('document.querySelectorAll(".track .name")[1].textContent') === '2. Guitar, standard', 'undo');
    await js('document.querySelector("#gear .title button").click()'); await type('Lead', 'Enter'); assert((await names()).includes('Lead'), 'pencil'); await shot('renamed');
    await js('document.getElementById("addTrack").click(); document.querySelector("#trackDialog .primary").click()'); await sleep(200); await idle(); await sleep(500);
    await key('7'); await idle(); await js('bar(3)'); for (const k of ['ArrowRight', '5', 'ArrowRight', '+', '6']) { await key(k); await idle(); } await sleep(400);
    // beats sharing an id send the playhead back and mix the tracks of a saved file
    assert(await js('(() => { const ids = narcissolo.api.score.tracks.flatMap(t => t.staves[0].bars).flatMap(b => b.voices).flatMap(v => v.beats).map(b => b.id); return new Set(ids).size === ids.length; })()'), 'every beat needs its own id');
    const before = await names() + await written();
    await js('document.getElementById("save").click()'); await sleep(500);
    assert(await js('asked.suggestedName') === 'TestUntitled (Narcissolo).gp' && (await js('document.getElementById("toast").textContent')).startsWith('Saved as My song.gp'), 'asks where');
    await js('(() => { const d = new DataTransfer(); d.items.add(new File([saved], "My song.gp")); const i = document.getElementById("file"); i.files = d.files; i.dispatchEvent(new Event("change")); })()'); await sleep(500); await idle(); await sleep(500);
    assert(await js('document.getElementById("undo").disabled') && await names() + await written() === before, 'saved and opened again');
    return `${new Set(beats).size} beats in order`;
  }),

  improvise: () => browser('improvise over a looped part without recording', {}, FAKE_MIDI + SPEAKER, async ({ js, until, shot }) => {
    await js('document.getElementById("enableMidi").click()'); await until('document.querySelector("#source option[value=\'midi:k1\']")');
    await js('pick("source","midi:k1"); for (const id of ["countIn", "metronome", "loop", "neckToggle"]) document.getElementById(id).click(); pick("neckInstrument", "guitar"); document.querySelectorAll("#tracks .track").forEach(t => t.querySelector("[title=Mute]").click())');
    await until('document.getElementById("listening").textContent === "Listening"');
    // loop the third bar
    await js('narcissolo.api.playbackRange = { startTick: 7680, endTick: 11520 }; window.ticks = []; narcissolo.api.playerPositionChanged.on(e => ticks.push(e.currentTick)); document.getElementById("play").click()');
    await sleep(500);
    await js('midi(0x90, 64, 100)'); await sleep(250);
    const heard = await js('speaker()'); await shot('improvise');
    await js('document.getElementById("monitor").click()'); await sleep(250);
    const muted = await js('speaker()'), still = await js('narcissolo.sounding().join()');
    await js('document.getElementById("monitor").click()'); await sleep(150);
    const again = await js('speaker()'); await js('midi(0x80, 64, 0)');
    assert(heard > 0.005 && muted < 0.0005 && still === '64' && again > 0.002, JSON.stringify({ heard, muted, still, again }));
    await sleep(2400);
    const ticks = await js('ticks'), state = await js('narcissolo.api.playerState');
    assert(state === 1 && Math.min(...ticks.slice(5)) >= 7600 && Math.max(...ticks) <= 11600 && ticks.some((t, i) => i && t < ticks[i - 1] - 2000), 'loop');
    assert(!(await js('document.body.classList.contains("recording") || document.getElementById("undo").disabled === false')), 'nothing must be written');
  }),

  hear: () => browser('hear yourself over MIDI while recording', {}, FAKE_MIDI + SPEAKER, async ({ js, until, idle }) => {
    await js('document.getElementById("enableMidi").click()'); await until('document.querySelector("#source option[value=\'midi:k1\']")');
    await js('pick("source","midi:k1"); document.getElementById("countIn").click(); document.getElementById("metronome").click(); document.querySelectorAll("#tracks .track").forEach(t => t.querySelector("[title=Mute]").click()); bar(2)');
    const take = async () => {
      await js('document.getElementById("record").click()'); await until('document.body.classList.contains("recording") && narcissolo.api.tickPosition > 7900'); await sleep(300);
      const quiet = await js('speaker()'), at = await js('narcissolo.api.tickPosition');
      const delay = await js(`new Promise(r => { const t = performance.now(); midi(0x90, 64, 100); const f = () => { if (speaker() > 0.005) r(performance.now() - t); else if (performance.now() - t > 1000) r(null); else setTimeout(f, 1); }; f(); })`);
      await sleep(300); const loud = await js('speaker()'); await js('midi(0x80, 64, 0)'); await sleep(900);
      const after = await js('speaker()'), moved = await js('narcissolo.api.tickPosition') - at;
      await js('document.getElementById("record").click()'); await idle(); await sleep(400);
      return { quiet, delay, loud, after, moved };
    };
    const on = await take();
    assert(on.quiet < 0.001 && on.delay !== null && on.loud > 0.005 && on.after < 0.001, JSON.stringify(on));
    assert(on.moved > 1200, 'playback must keep going');
    await js('document.getElementById("monitor").click(); bar(2)');
    assert((await take()).delay === null, 'monitor off must be silent');
    return `first sound after ${Math.round(on.delay)} ms, level ${on.loud.toFixed(3)}`;
  }),

  hearAudio: () => browser('hear yourself over audio, off by default', { wav: wav(pluck([0, 1, 2, 3].map(i => ({ at: i * 0.5, length: 0.45, pitches: [45], gain: 0.8 })), 48000), 48000) }, SPEAKER, async ({ js, until }) => {
    await js('document.getElementById("enableAudio").click()'); await until('document.querySelector("#source optgroup[label=Audio] option")');
    await js('pick("source", document.querySelector("#source optgroup[label=Audio] option").value); document.getElementById("neckToggle").click()');
    await until('(narcissolo.sounding() ?? []).join() === "45"', 6000);
    const loudest = () => js('new Promise(r => { let m = 0; const t = performance.now(), f = () => { m = Math.max(m, speaker()); if (performance.now() - t > 900) r(m); else setTimeout(f, 20); }; f(); })');
    assert(await loudest() < 0.001, 'must be silent by default');
    await js('document.getElementById("monitor").click()'); await until('(narcissolo.sounding() ?? []).join() === "45"', 6000);
    assert(await loudest() > 0.01, 'input not heard');
  }),

  // writes the pictures of the user guide: GUIDE=public/guide npm run e2e -- guide
  guide: () => !process.env.GUIDE ? console.log('skip guide: set GUIDE') : browser('guide pictures', {}, FAKE_MIDI + PERFORM, async ({ js, until, idle, send }) => {
    const save = async name => writeFileSync(join(process.env.GUIDE, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
    await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false }); await sleep(800);
    await js('document.getElementById("enableMidi").click()'); await until('document.querySelector("#source option[value=\'midi:k1\']")'); await js('pick("source","midi:k1"); bar(0)'); await sleep(400); await save('main');
    await js('document.getElementById("openSettings").click(); document.getElementById("testInput").click()'); await sleep(500); await js('midi(0x90, 60, 93)'); await sleep(120); await save('settings');
    await js('midi(0x80, 60, 0); document.querySelector("#settings .primary").click(); document.getElementById("countIn").click(); bar(2); document.getElementById("record").click()');
    await js('perform(2 * 3840, [[0,.9,64,100],[1,.45,67,100],[1.5,.45,69,100],[2,.9,71,90],[3,.9,69,90],[4,.45,67,90],[4.5,.45,69,90],[5,.6,71,90]])'); await save('record');
    await js('document.getElementById("record").click()'); await idle(); await sleep(400);
    await js('for (const id of ["neckToggle", "loop"]) document.getElementById(id).click(); pick("scaleFrom", "all"); pick("neckInstrument", "guitar"); document.querySelectorAll(".track")[1].querySelector(".name").click()'); await idle();
    await js('(() => { const s = narcissolo.api.score.tracks[1].staves[0]; narcissolo.api.highlightPlaybackRange(s.bars[0].voices[0].beats[0], s.bars[3].voices[0].beats[0]); narcissolo.api.applyPlaybackRangeFromHighlight(); })(); document.getElementById("play").click()');
    await sleep(3200); await js('midi(0x90, 67, 100)'); await sleep(150); await save('scales');
    await js('document.getElementById("play").click(); for (const id of ["neckToggle", "loop", "automationToggle", "soundTab"]) document.getElementById(id).click(); document.querySelectorAll(".track")[0].querySelector(".name").click()'); await sleep(300); await idle();
    const choose = async (id, v) => { await js(`(() => { const e = document.getElementById('${id}'); e.value = '${v}'; e.dispatchEvent(new Event('change')); })()`); await sleep(100); await idle(); };
    await choose('studio', 'Tele-Guitar'); for (const e of ['E03_OverdriveScreamer', 'A05_StackBritishVintage', 'M12_DelayDigitalDelay']) await choose('addEffect', e);
    await choose('laneSelect', 'volume'); for (const [b, v] of [[2, 60], [4, 90], [6, 90], [7, 30]]) { await js(`bar(${b})`); await sleep(80); await js('document.getElementById("pointAdd").click()'); await sleep(80); await choose('pointValue', v); }
    for (const b of [2, 6]) { await js(`bar(${b})`); await sleep(80); await js('document.getElementById("pointAdd").click()'); await sleep(80); await js('document.getElementById("pointGlide").click()'); await sleep(80); }
    await js('document.getElementById("toast").hidden = true'); await sleep(300); await save('sound');
  }),

  help: () => browser('guide pages', {}, '', async ({ js, until, send }) => {
    if (!process.env.APP_URL?.includes('5199')) await until('navigator.serviceWorker.ready.then(r => !!r.active)');
    const base = await js('new URL(".", location.href).href');
    for (const page of ['guide.html', 'guida.html']) {
      await send('Page.navigate', { url: base + page }); await until(`location.pathname.endsWith("${page}") && document.readyState === "complete"`);
      const bad = await js('[...document.querySelectorAll("nav a[href^=\'#\']")].filter(a => !document.querySelector(a.hash)).map(a => a.hash).concat([...document.images].filter(i => !i.naturalWidth).map(i => i.src))');
      assert(!bad.length, `${page}: ${bad}`);
      assert(await js('document.documentElement.scrollWidth <= innerWidth'), `${page} scrolls sideways`);
    }
  }),

  output: () => browser('output device', {}, '', async ({ js, until }) => {
    await js('document.getElementById("enableAudio").click()'); await sleep(500);
    await js('document.getElementById("openSettings").click()'); await sleep(1000);
    const options = await js('[...document.getElementById("output").options].map(o => [o.value, o.text])');
    if (options.length < 2) return 'only the default output here, NOT TESTED';
    await js(`pick('output', ${JSON.stringify(options.at(-1)[0])})`);
    await until(`narcissolo.api.getOutputDevice().then(d => d?.deviceId === ${JSON.stringify(options.at(-1)[0])})`, 5000);
    return options.map(o => o[1]).join(', ');
  }),

  audio: () => {
    // 96 bpm eighths and quarters; Chrome loops the file, so only order and rhythm are known
    const beat = 60 / 96, line = [[0, 1, 52], [1, 1, 57], [2, 0.5, 60], [2.5, 0.5, 62], [3, 1, 64], [4, 1, 67], [5, 1, 69], [6, 2, 55]];
    const tone = pluck(line.map(([at, length, p]) => ({ at: at * beat, length: length * beat * 0.92, pitches: [p], gain: 0.8 })), 48000);
    const samples = new Float32Array(Math.round(8 * beat * 48000)); samples.set(tone.subarray(0, samples.length));
    return browser('audio recording', { wav: wav(samples, 48000) }, '', async ({ js, until, shot }) => {
      await js('document.getElementById("enableAudio").click()'); await until('document.querySelector("#source optgroup[label=Audio] option")');
      await js('pick("source", document.querySelector("#source optgroup[label=Audio] option").value); pick("grid","16"); bar(2)');
      await js('document.getElementById("record").click()');
      await until('document.body.classList.contains("recording")'); await sleep(9000); await shot('audio-recording');
      await js('document.getElementById("record").click()'); await sleep(800); await shot('audio-recorded');
      const heard = await js('notes(0,2).map(n => n.realValue)');
      const cycle = line.map(l => l[2]), start = cycle.indexOf(heard[1]) - 1 + cycle.length;
      assert(heard.length >= 7, `too few notes: ${heard}`);
      assert(heard.slice(1).every((p, i) => p === cycle[(start + 1 + i) % cycle.length]), `heard ${heard}`);
      return `${heard.join(' ')} -> ${(await js('tab(0,2,5)')).join(' | ')}`;
    });
  },

  rack: () => browser('instruments, effects and automations: edit, undo, save, open', {}, PICKER + RACK, async ({ js, idle, key, shot, send, until }) => {
    const same = async (label, a) => { const b = JSON.stringify(await js('pure()')); if (a !== b) { const i = [...a].findIndex((c, k) => c !== b[k]); throw new Error(`${label}: ${a.slice(Math.max(0, i - 80), i + 80)} <> ${b.slice(Math.max(0, i - 80), i + 80)}`); } };
    const start = JSON.stringify(await js('pure()')); let steps = 0; const edit = async code => { await js(code); steps++; await sleep(40); await idle(); };
    await edit('choose("studio", "Tele-Guitar")'); await edit('choose("addEffect", "E03_OverdriveScreamer")'); await edit('choose("addEffect", "M12_DelayDigitalDelay")');
    await js('document.querySelector("[data-key=\\"track:0:1\\"]").focus()'); await key('ArrowUp'); await key('PageUp'); steps += 2;
    assert(JSON.stringify(await js('pure().tracks[0].sounds[0].fx[0].p.map(x => +x.toFixed(2))')) === '[0.8,0.61,0.8]' && await js('document.activeElement.dataset.key') === 'track:0:1', 'knob');
    await edit('document.querySelectorAll(".power")[1].click()'); assert(await js('pure().tracks[0].sounds[0].fx[1].off'), 'bypass');
    await edit('document.querySelectorAll(".pedal")[1].querySelector(".tools button").click()'); assert(await js('pure().tracks[0].sounds[0].fx[0].id') === 'M12_DelayDigitalDelay', 'order');
    await js('bar(4)'); await edit('document.getElementById("newSound").click()'); await edit('choose("sound", "81")');
    assert(JSON.stringify(await js('pure().tracks[0].changes')) === '[[0,0,0],[4,0,1]]', 'second sound');
    await js('document.getElementById("automationToggle").click()'); await sleep(100);
    const lane = async (name, bar, y, to) => { await js(`choose("laneSelect", "${name}")`); const b = await js('(() => { const r = document.getElementById("lane").getBoundingClientRect(); return { x: r.left, y: r.top, cell: r.width / narcissolo.api.score.masterBars.length }; })()'); const at = (type, bx, by) => send('Input.dispatchMouseEvent', { type, x: b.x + bx * b.cell + 3, y: b.y + by, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }); await at('mousePressed', bar, y); await at('mouseReleased', bar, y); steps++; if (to) { await sleep(100); await idle(); await at('mousePressed', bar, y); await at('mouseMoved', to[0], to[1]); await at('mouseReleased', to[0], to[1]); steps++; } await sleep(150); await idle(); };
    await lane('volume', 2, 46, [3, 80]); assert(JSON.stringify(await js('pure().tracks[0].volume.map(p => [p.bar, p.value])')) === '[[0,0.9375],[3,0]]' || (await js('pure().tracks[0].volume.length')) === 2 && await js('pure().tracks[0].volume[1].bar') === 3 && await js('pure().tracks[0].volume[1].value') < 0.05, `volume ${JSON.stringify(await js('pure().tracks[0].volume'))}`);
    await js('document.getElementById("lane").focus()'); await key('ArrowLeft'); await edit('document.getElementById("pointGlide").click()'); assert(await js('pure().tracks[0].volume[0].linear'), 'glide'); await shot('automation');
    await lane('tempo', 5, 30); await edit('choose("pointValue", "92.5")'); assert(await js('narcissolo.api.score.masterBars[5].tempoAutomations[0].value') === 92.5, 'tempo');
    await lane('masterVolume', 6, 80);
    // the player gets the same curve: silence by bar 4
    await until('!document.getElementById("undo").disabled'); await sleep(500);
    const cc = await js('(() => { let f; const off = narcissolo.api.midiLoad.on(m => f = m); narcissolo.api.loadMidiForScore(); off(); const c = narcissolo.api.score.tracks[0].playbackInfo.primaryChannel; return { volume: f.events.filter(e => e.channel === c && e.controller === 7).map(e => [e.tick, e.value]), sound: f.events.filter(e => e.channel === c && e.program !== undefined && e.controller === undefined).map(e => [e.tick, e.program]) }; })()');
    assert(cc.volume.length > 30 && cc.volume.at(-1)[1] < 6 && cc.volume.at(-1)[0] === 11520 && cc.sound.at(-1).join() === '15360,81', `midi ${JSON.stringify(cc).slice(0, 300)}`);
    await js('document.getElementById("addTrack").click(); document.querySelector("#trackDialog .primary").click()'); steps++; await sleep(300); await idle(); await sleep(300); assert(await js('pure().tracks.length') === 4, 'new track');
    const edited = JSON.stringify(await js('pure()')); await js('save()'); await js('reopen()'); await sleep(500); await idle(); await sleep(400); await same('saved and opened', edited); await shot('rack');
    await js('save()'); await js('reopen()'); await sleep(500); await idle(); await sleep(300); await same('second round', edited);
    return `${steps} edits, ${cc.volume.length} volume steps`;
  }),
  rackUndo: () => browser('undoing sound edits and time signature', {}, PICKER + RACK, async ({ js, idle, key }) => {
    const start = JSON.stringify(await js('pure()')), go = async code => { await js(code); await sleep(60); await idle(); };
    await go('choose("studio", "Pre-Bass")'); await go('choose("addEffect", "A10_StackClassic")'); await go('bar(6)'); await go('document.getElementById("newSound").click()');
    await go('document.getElementById("meter").click(); document.getElementById("meterTop").value = "2"; document.getElementById("meterTop").dispatchEvent(new Event("input")); document.querySelector("[name=meterMode][value=notes]").checked = true; document.getElementById("meterApply").click()'); await sleep(500); await idle();
    assert(JSON.stringify(await js('pure().tracks[0].changes')) === '[[0,0,0],[12,0,1]]', `moved ${JSON.stringify(await js('pure().tracks[0].changes'))}`);
    for (let i = 0; i < 4; i++) { await key('z', { modifiers: 2, code: 'KeyZ' }); await sleep(250); await idle(); }
    assert(await js('document.getElementById("undo").disabled'), 'steps'); const end = JSON.stringify(await js('pure()')); assert(end === start, `undo ${end.slice(0, 400)}`);
  }),
  redraw: () => browser('partial redraw equals a full one', {}, '', async ({ js, idle }) => {
    await js(`window.snap = () => [...document.querySelectorAll('.at-surface svg text')].map(t => { const r = t.getBoundingClientRect(); return t.textContent + Math.round(r.x) + ',' + Math.round(r.y); }).sort().join('|')`);
    for (const [b, k] of [[1, '7'], [5, '5'], [7, '+']]) {
      await js(`bar(${b})`); await sleep(100);
      const digit = await js(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true })); document.getElementById('caret').textContent`);
      assert(k === '+' || digit === k, 'the digit must show at once');
      await idle(); await sleep(500); const part = await js('snap()'); await js('narcissolo.api.render()'); await sleep(900);
      assert(part.length > 50 && part === await js('snap()'), `bar ${b + 1}`);
    }
  }),

  file: () => !process.env.GP_FILE ? console.log('skip file: set GP_FILE') : browser('Guitar Pro file: open, save, open', {}, PICKER + RACK, async ({ js, until, idle, shot, send }) => {
    const { result } = await send('Runtime.evaluate', { expression: 'document.getElementById("file")' });
    await send('DOM.setFileInputFiles', { files: [process.env.GP_FILE], objectId: result.result.objectId });
    await until('narcissolo.api.score.title !== "Bro, Press Record" && document.querySelectorAll(".track").length === narcissolo.api.score.tracks.length'); await sleep(2500); await idle(); await shot('file');
    const n = await js('narcissolo.api.score.tracks.length'), pedals = [];
    for (let i = 0; i < n; i++) { await js(`document.querySelectorAll('.track')[${i}].click()`); await idle(); pedals.push(await js('document.querySelectorAll(".pedal").length')); }
    const before = JSON.stringify(await js('pure()')); await js('save()');
    if (process.env.GP_OUT) writeFileSync(process.env.GP_OUT, Buffer.from(await js('(async () => { const b = new Uint8Array(saved.buffer ?? await saved.arrayBuffer()); let t = ""; for (let i = 0; i < b.length; i += 32768) t += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(t); })()'), 'base64'));
    await js('reopen()'); await sleep(1500); await idle(); const after = JSON.stringify(await js('pure()'));
    const at = [...before].findIndex((c, i) => c !== after[i]); assert(before === after, `not the same after saving: ${before.slice(Math.max(0, at - 120), at + 60)} <> ${after.slice(Math.max(0, at - 120), at + 60)}`);
    return `${n} tracks, effects per track (master included): ${pedals.join(' ')}`;
  }),
};

const wanted = process.argv.slice(2);
const chosen = Object.keys(scenarios).filter(k => !wanted.length || wanted.includes(k));
// a few browsers at a time; the one that measures milliseconds goes last, alone
const queue = chosen.filter(k => k !== 'countin');
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await scenarios[queue.shift()](); }));
if (chosen.includes('countin')) await scenarios.countin();
server.close();
