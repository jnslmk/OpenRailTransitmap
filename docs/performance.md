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
- **Tapers have a source layer of their own** (`tapers`, cut in `pipeline/tiles.sh`). They were about half the route features of a city view, and every line layer's filter ran over them although none draws them. The app reads only that layer, with no filter.
- **Matching features are merged below z9.** `lenM` and `taperFallback` are read only by the badges, which start at z9, and kept every stretch a feature of its own. Without them the z7 national view went from 112k route features and 1036 KB (gzip) to 23.5k and 733 KB. z9 and above are unchanged.
- **The cold load gets one early taper pass**, over the tiles that have arrived. The first curves follow the first lines by about 0.2 s on a desktop and 0.25-0.4 s on the phone profile (before: 0.5-1.0 s and 1.3-4 s). They can be as few as a fifth of the view's curves; the rest come with the settled pass, when they did before.
- **Tracks are conflated per corridor before bundling** (`pipeline/lib/corridor.ts`). Far fewer short segments and tapers: `rail.pmtiles` went from 95.6 MB to 74.7 MB on the same extract.
- **Modes are only in the tiles of zooms they are drawn at.** `build.ts` writes the `MODE_SPECS` gates as a tippecanoe filter. Before, about 60% of the route features at z4 and z5 were trams, coaches and regional trains nothing drew.
- **An open line loads its own data.** Its scores come from `punctuality/<line>.json` (about 0.6 KB instead of 790 KB for the whole country) and its stations from `line-stations/<line>.json` (instead of the 640 KB `stations.json`). The planner loads the scores of the lines in its journeys, plus one file with every long-distance line, because a long-distance train is matched against all of them. The national index is left to search, the operator filter and live trains.
- **MapLibre runs three tile workers** (its default is one).
- **The legend recount** runs in idle time, one screen cell at a time.
- **The sidebar** lays out only visible rows and does not rebuild an unchanged line list.

## The build

- **A code-only push reuses the last data build.** `build.yml` keys it on everything the data is made from in the repository. The nightly run and manual runs always rebuild, and so does a push that finds only a build older than 36 hours. A build that had to do without one of its upstreams (`pipeline/check-data.ts`) is deployed but not kept.
- **Merged tracks are cached** (`pipeline/lib/corridor-cache.ts`), keyed on every coordinate that goes in and on the source of `corridor.ts` and `track.ts`. If the algorithm grows another module, add it to the key. This was 148 s of a 197 s data build in CI; delete `.work/cache` to time it.
- **CI keeps the osmium extract, not the source** (about 100 MB against 4.6 GB). `extract/source-stamp` carries the source's date, so `fetch.sh` downloads only something newer.
- **The source is filtered twice, not five times** (`pipeline/extract.sh`).

## What is left

A reader who zooms within the first second or so of a cold load pays for the early pass: in a zoom to z10 fired as the first lines appeared, the last rail tile arrived 0.6-0.8 s later than without it (desktop). The pass is already spent by then; its curves are dropped so they are not re-tiled on the way.

Tile weight, still. At z9 and z10 the taper features are about three quarters of a dense tile's bytes, mostly their four unclipped endpoints (`ax`, `ay`, `bx`, `by`), which are unique doubles and do not compress. Sending those as integers would save about a tenth of the taper layer. Coarser tile detail below z9 (`-D 11`) would take another fifth off a national view but quantises every line, so it was not taken.

Handing the curves to their source (`setData`) is one main-thread task of 0.2-0.3 s at a city view on the phone profile, because MapLibre copies the whole object graph to its worker.
