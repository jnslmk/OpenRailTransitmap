import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: fileURLToPath(new URL('./web', import.meta.url)),
  base: './',
  publicDir: false,
  build: {
    target: 'chrome89',
    outDir: fileURLToPath(new URL('../.codex-tmp/android-assets', import.meta.url)),
    emptyOutDir: true,
  },
});
