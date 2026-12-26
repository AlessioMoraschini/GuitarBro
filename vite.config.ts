import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { alphaTab } from '@coderline/alphatab-vite';
import { defineConfig } from 'vitest/config';

const STATIC = ['./', 'icon.svg', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest', 'font/Bravura.woff2', 'soundfont/sonivox.sf2', 'demo.gp',
  'guide.html', 'guida.html', 'guide/guide.css', ...['main', 'record', 'scales', 'settings', 'sound'].map(n => `guide/${n}.png`)];

/** Writes a service worker that knows this build's files, so the installed app works offline. */
const offline = () => ({
  name: 'offline',
  apply: 'build' as const,
  generateBundle(this: { emitFile(f: object): void }, _: unknown, bundle: Record<string, unknown>) {
    const files = [...STATIC, ...Object.keys(bundle).filter(f => f.startsWith('assets/'))];
    // names in assets/ change with their content, the others need a look inside
    const hash = createHash('sha256').update(files.join());
    for (const f of ['index.html', ...STATIC.slice(1).map(x => `public/${x}`)]) if (existsSync(f)) hash.update(readFileSync(f));
    const version = hash.digest('hex').slice(0, 10);
    this.emitFile({ type: 'asset', fileName: 'sw.js', source: `const CACHE = 'narcissolo-${version}';
const FILES = ${JSON.stringify(files)};
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: f.startsWith('assets/') ? 'default' : 'no-cache' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(keys => Promise.all(keys.filter(k => /^(narcissolo|guitarbro)-/.test(k) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  // the page itself comes from the network when possible, so updates arrive at the next opening
  e.respondWith(e.request.mode === 'navigate'
    ? fetch(e.request).catch(async () => await caches.match(e.request) ?? caches.match('./'))
    : caches.match(e.request).then(hit => hit ?? fetch(e.request)));
});
` });
  },
});

export default defineConfig({
  base: './', // works from any folder, GitHub Pages included
  plugins: [alphaTab(), offline()],
  build: { chunkSizeWarningLimit: 2000 },
  test: { include: ['test/**/*.test.ts'] },
});
