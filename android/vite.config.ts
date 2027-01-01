import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: fileURLToPath(new URL('./web', import.meta.url)),
  base: './',
  publicDir: false,
  define: { __BUNDLE_BASEMAP__: JSON.stringify(process.env.EVERYLINE_BUNDLE_BASEMAP === '1') },
  build: {
    target: 'chrome89',
    outDir: fileURLToPath(new URL('../.codex-tmp/android-assets', import.meta.url)),
    emptyOutDir: true,
  },
});
