---
name: map-assessment
description: Multi-persona visual and functional audit of OpenRailTransitmap. Use when assessing map connections, mobile touch selection, corridor/taper geometry, multi-zoom cartography, multimodal journey planning, service-quality evidence, commuter flows, or accessibility.
---

Run an evidence-backed, multi-persona audit of the live OpenRailTransitmap web app in headless Chromium across desktop and mobile viewports.

## Procedure

1. **Verify dependencies, build fresh local assets, and start the dev server.**
   Ensure dependencies, `public/tiles/rail.pmtiles`, `public/fonts/`, and `public/logos/` are ready for the checked-out revision:
   - Confirm `node_modules/`, `e2e/node_modules/`, and a Playwright Chromium binary exist (symlink from a sibling checkout whose lockfiles match, or run `npm ci`, `npm --prefix e2e ci`, and `npx --prefix e2e playwright install chromium`).
   - Reuse a shared `.work/extract`, `public/fonts`, and `public/logos` via symlinks when available; otherwise run `npm run fetch && npm run extract` and `npm run build:fonts && npm run build:logos`.
   - Check `git status --short data/` first so pre-existing edits under `data/` are preserved (stash or record them beforehand). Run `STOP_ID_BUDGET=0 npm run build:data && npm run build:tiles && npm run publish:data`, then restore only the tracked `data/` files dirtied by the local build.
   - Start Vite on a dedicated port (`npx vite --host 127.0.0.1 --port 5179 --strictPort`).
   *Done when:* Playwright launches Chromium, `public/tiles/rail.pmtiles` reflects HEAD, `public/fonts/` contains glyph PBFs, and `http://127.0.0.1:5179/` returns HTTP 200.

2. **Select personas and dispatch independent reviewer subagents.**
   Read [`personas.md`](personas.md) for the seven specialized reviewer personas, their test matrices, hub coordinates, and deliverable contract. Run all seven for a full release audit, or select the relevant subset (Personas 1–3 for map rendering and touch selection; Personas 4–7 for user stories and accessibility). Stagger launches into waves of 3–4 subagents when provider rate limits apply.

   Give each subagent:
   - The live Vite URL and Playwright launch recipe below.
   - Its own scratch-script and screenshot output directories outside the repository working tree.
   - Read-only scope on repository files (edits belong in a separate fix pass).
   *Done when:* every dispatched persona returns its completed report matching the contract in [`personas.md`](personas.md).

3. **Visually inspect evidence and synthesize the report.**
   Inspect the highest-severity screenshots directly via image viewing to confirm rendered pixels match every reported defect rather than relying on DOM assertions alone. Deduplicate overlapping findings across personas, highlight cross-persona corroborations, stop the local Vite daemon, and confirm `git status` is clean.
   *Done when:* the consolidated `P0`–`P3` report includes visually verified screenshot paths (embedded inline when writing Markdown that renders local images), exact `#z/lat/lon` or URL repros, `file:line` root causes, and verified strengths, with no lingering background server or dirty tracked files.

## Environment gotchas

- **`STOP_ID_BUDGET=0`**: Keeps local `npm run build:data` offline against cached `data/stop-ids.json` instead of spending 500 live Transitous lookups.
- **Chromium `TMPDIR=/tmp`**: Launch Playwright Node scripts with `TMPDIR=/tmp` inside deep harness temp dirs to avoid Linux Unix-socket crashes (`SingletonSocket: Socket path too long`).
- **Headless WebGL flags**: Pass `args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist']` to `chromium.launch()` so MapLibre GL initializes WebGL2 reliably on headless Linux.
- **Playwright module resolution**: Playwright lives under `e2e/node_modules`. Node ESM (`import`) ignores `NODE_PATH` (and root `package.json` sets `"type": "module"`), so write scratch scripts as CommonJS `.cjs` outside the repo tree using `NODE_PATH="$PWD/e2e/node_modules"` with `require('playwright')`, or load via `createRequire` / direct path to `$PWD/e2e/node_modules/playwright`.
- **Map synchronization**: `window.__map` exposes the live MapLibre `Map` instance. Wait for `body.ready`, `window.__map.loaded()`, and a settled `idle` event plus ~200 ms before screenshotting so OpenFreeMap basemap tiles and client-side `smooth-tapers` finish painting.
- **Coarse-pointer emulation**: For mobile touch checks, pass `{ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }`, verify `matchMedia('(pointer: coarse)').matches === true`, and drive taps via `page.touchscreen.tap(x, y)`.
- **External API honesty**: Test live Transitous routing and departures first. Whenever mocking `/api/v1/plan` or `/api/v1/stoptimes` to exercise deterministic edge cases (such as out-and-back overlaps or 503 degradation), tag those findings and screenshots `[MOCKED]`.
