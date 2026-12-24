import { alphaTab } from '@coderline/alphatab-vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './', // works from any folder, GitHub Pages included
  plugins: [alphaTab()],
  build: { chunkSizeWarningLimit: 2000 },
  test: { include: ['test/**/*.test.ts'] },
});
