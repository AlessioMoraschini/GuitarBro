import type { Polyphony } from './core/audioAnalysis';

const DEFAULTS = {
  source: '', output: '', volume: 80, latency: 0, gate: -50, transpose: 0,
  grid: 16, dynamics: 'auto', sensitivity: 50, polyphony: 'auto' as Polyphony, expression: false,
  metronome: true, countIn: true, view: 'ScoreTab' as 'ScoreTab' | 'Tab', page: 'dark' as 'dark' | 'light',
};
const KEY = 'guitarbro';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } };

export const prefs: typeof DEFAULTS = { ...DEFAULTS, ...load() };
export function setPref<K extends keyof typeof DEFAULTS>(key: K, value: (typeof DEFAULTS)[K]) {
  prefs[key] = value;
  localStorage.setItem(KEY, JSON.stringify(prefs));
}
