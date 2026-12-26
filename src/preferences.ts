import type { Polyphony } from './core/audioAnalysis';
import type { Response } from './input/monitor';

const DEFAULTS = {
  source: '', output: '', volume: 80, latency: 0, gate: -50, transpose: 0,
  grid: 16, dynamics: 'auto', sensitivity: 50, polyphony: 'auto' as Polyphony, expression: false,
  metronome: true, countIn: true, view: 'ScoreTab' as 'ScoreTab' | 'Tab', page: 'dark' as 'dark' | 'light',
  monitorMidi: true, monitorAudio: false, monitorVolume: 80, response: 'fastest' as Response,
  automationOpen: false, sideTab: 'sound' as 'sound' | 'record',
  neckOpen: false, /** 'track', 'keyboard' or one of the listed instruments */ neckInstrument: 'track', neckSide: 'player' as 'player' | 'tab', scaleScope: 'track' as 'track' | 'all', loop: false, neckLabels: 'names' as 'names' | 'degrees',
};
const KEY = 'narcissolo', OLD_KEY = 'guitarbro'; // the app's first name
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? localStorage.getItem(OLD_KEY) ?? '{}'); } catch { return {}; } };

export const prefs: typeof DEFAULTS = { ...DEFAULTS, ...load() };
export function setPref<K extends keyof typeof DEFAULTS>(key: K, value: (typeof DEFAULTS)[K]) {
  prefs[key] = value;
  localStorage.setItem(KEY, JSON.stringify(prefs));
}
