# Performance

How the map is kept responsive, what was measured, and what is left.

## Measuring

`e2e/perf.mjs` is a repeatable browser benchmark (Chromium on the real GPU through ANGLE, with a 4x CPU and a slow-network profile, plus a phone profile). It builds nothing: run `npm run build` first.

```
node e2e/perf.mjs [--profile desktop|throttled|phone|all] [--scenario cold-load,zoom,pan,hover,interactions,idle,memory] [--runs N]
```

It prints each scenario against its threshold and writes JSON next to the run. Interaction limits follow Web Vitals INP (200 ms desktop, 500 ms throttled); frame limits are 20 ms (desktop) and 33 ms (throttled) at p95.

## What mattered

- **Tapers are rebuilt when the view settles, not per frame** (`refreshSmoothTapers` in `src/main.ts`). Reading every rail tile back and re-tiling a GeoJSON source on each frame was the drag lag. It now waits for the rail source to finish loading, only rebuilds for new tiles or an uncovered area, works in 8 ms slices and discards features on their properties before decoding geometry.
- **The style is final before the first tile is parsed.** Filters, visibility and selection are applied on `style.load`, and `lines.json` is awaited before the map exists. Applied on `load`, every rail tile was parsed twice. `stations.json` (3 MB) is fetched after `load`.
- **Any filter or layout change re-parses all tiles of the source.** Filters are built to be small (the station operator filter lists the shorter side), validation is skipped, and hover and selection use feature-state or constant paint where they can.
- **Tile-parse cost scales with layers x features.** The six highlight layers became one invisible `route-count` layer for the legend, and the hover overlay exists only from z11 and only on devices that can hover.
- **MapLibre runs three tile workers** (its default is one).
- **The legend recount** runs in idle time, one screen cell at a time.
- **The sidebar** lays out only visible rows and does not rebuild an unchanged line list.

## What is left

Tile weight. A national view is about 1 MB of tiles and a dense city step about 3 MB, so a cold zoom into the Ruhr area takes 3-4 s to finish and a mid-range phone loads in 7-8 s. Thinner z7-z10 tiles from `pipeline/tiles.sh` would help most; that change needs the full data pipeline to validate. Junction tapers also draw 0.5-1.2 s after the first idle on a cold load.
