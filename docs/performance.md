# Performance

How the map is kept responsive, what was measured, and what is left.

## Measuring

`e2e/perf.mjs` is a repeatable browser benchmark (Chromium on the real GPU through ANGLE, with a 4x CPU and a slow-network profile, plus a phone profile). It builds nothing: run `npm run build` first.

```
node e2e/perf.mjs [--profile desktop|throttled|phone|all] [--scenario cold-load,zoom,pan,hover,interactions,idle,memory] [--runs N]
```

It prints each scenario against its threshold and writes JSON next to the run. Interaction limits follow Web Vitals INP (200 ms desktop, 500 ms throttled); frame limits are 20 ms (desktop) and 33 ms (throttled) at p95. `warm-load` uses CDP `Fetch` to intercept only external hosts so the browser's HTTP cache stays active for the site itself, and section `10. planner` re-opens the collapsed form behind `.plan-edit`.

## What mattered

- **Tapers are rebuilt when the view settles, not per frame** (`refreshSmoothTapers` in `src/main.ts`). Reading every rail tile back and re-tiling a GeoJSON source on each frame was the drag lag. It now waits for the rail source to finish loading, only rebuilds for new tiles or an uncovered area, works in 8 ms slices and discards features on their properties before decoding geometry.
- **The style is final before the first tile is parsed.** Filters, visibility and selection are applied on `style.load`, and `lines.json` is awaited before the map exists. Applied on `load`, every rail tile was parsed twice. The station index is fetched after `load`.
- **Any filter or layout change re-parses all tiles of the source.** Filters are built to be small (the station operator filter lists the shorter side once the index arrives, and leaves stations unfiltered until then instead of naming every visible line), validation is skipped (`validate: false` on `stationOf` and `train-lane.ts`), and hover and selection use feature-state or constant paint where they can.
- **Offsets are linear `interpolate` expressions, not lookup tables** (`badgeOffsetFor` and `centreTable` in `src/style.ts`). Replacing the two 145-entry `match` tables with two-stop `interpolate` shrank `style.layers` from 751 KB to 195 KB (-74%) and lifted the ±36 band limit so outer corridors (e.g. Munich z11.6, up to 41 bands) place their badges on the right track. With the operator fallback fix, the first operator click on the throttled Hannover z11 view fell from 5.6 s to 1.0 s (worst long task 2.6 s → 0.16 s), and subsequent clicks dropped by 30–40%.
- **Live trains query each mode's bands once per view** (`src/train-lane.ts`). Bands are read with `validate: false` into a 24 px screen grid per mode, cleared on `move`, `resize`, `styledata`, `sourcedata` for `rail` or `smooth-tapers`, and the first `render` after `moveend`. On the recorded Berlin z12 replay (185 trains, 176 matched), main-thread blocking fell from 87% (worst 2,208 ms) to 8% (worst 82 ms) on the 4x-CPU profile, and from 27% (worst 581 ms) to 0% on desktop.
- **Tile-parse cost scales with layers x features.** The six highlight layers became one invisible `route-count` layer for the legend, and the hover overlay exists only from z11 and only on devices that can hover.
- **Tapers have a source layer of their own** (`tapers`, cut in `pipeline/tiles.sh`). They were about half the route features of a city view, and every line layer's filter ran over them although none draws them. The app reads only that layer, with no filter.
- **Matching features are merged below z9.** `lenM` and `taperFallback` are read only by the badges, which start at z9, and kept every stretch a feature of its own. Without them the z7 national view went from 112k route features and 1036 KB (gzip) to 23.5k and 733 KB. z9 and above are unchanged.
- **Closures are only in the tiles of zooms that draw them** (`pipeline/tiles.sh`). `closures` starts at `CLOSURE_MINZOOM` (6), while z4–z5 carry a tiny `closuredays` layer (one point per z5 tile) so the snapshot date stays readable. On the 16 Dec 2026 extract, z4 shrank by 47.3% compressed (42.7% decoded) and z5 by 35.0% compressed (36.2% decoded). Shared `?diversion=` links jump to z6 when opened below it.
- **Rail archive byte ranges bypass the HTTP cache and are stored by ETag** (`src/tile-source.ts`). Chromium serialises parallel range requests to one URL through the HTTP cache and drops them on slow links. `CachedSource` fetches ranges with `cache: 'no-store'` and keeps them in Cache Storage (`openrail-tiles-v1`, 40 MB FIFO limit, cleared when the strong ETag changes). On the slow-phone repeat-visit check (3 runs), lines painted in median 1.96 s (was 4.12 s) with 78 KB fetched (was 400 KB); first visits went from median 8.36 s to 7.44 s.
- **The cold load gets one early taper pass**, over the tiles that have arrived. The first curves follow the first lines by about 0.2 s on a desktop and 0.25-0.4 s on the phone profile (before: 0.5-1.0 s and 1.3-4 s). They can be as few as a fifth of the view's curves; the rest come with the settled pass, when they did before.
- **Tracks are conflated per corridor before bundling** (`pipeline/lib/corridor.ts`). Far fewer short segments and tapers: `rail.pmtiles` went from 95.6 MB to 74.7 MB on the same extract.
- **Modes are only in the tiles of zooms they are drawn at.** `build.ts` writes the `MODE_SPECS` gates as a tippecanoe filter. Before, about 60% of the route features at z4 and z5 were trams, coaches and regional trains nothing drew.
- **Station search loads a split columnar index on focus** (`shared/station-index.ts`). `stations-search.json` (199 KB gzip, 666 KB raw) holds names, ranks, delta-coded coordinates and shared line sets; `stations-details.json` (164 KB gzip, 743 KB raw) follows for OSM ids, stop ids and UIC numbers, keyed together so mismatched builds reload. On the phone profile, waiting after the last keystroke dropped from median 4.52 s (603 KB) to 8 ms (199 KB).
- **An open line loads its own data.** Its scores come from `punctuality/<line>.json` (about 0.6 KB instead of 790 KB for the whole country) and its stations from `line-stations/<line>.json` (instead of the nationwide index). The planner loads the scores of the lines in its journeys, plus one file with every long-distance line, because a long-distance train is matched against all of them. The national index is left to search, the operator filter and live trains.
- **MapLibre runs three tile workers** (its default is one).
- **The legend recount** runs in idle time, one screen cell at a time.
- **The sidebar** lays out only visible rows and does not rebuild an unchanged line list.

## The build

- **A code-only push reuses the last data build.** `build.yml` keys it on everything the data is made from in the repository. The nightly run and manual builds always rebuild, and so does a push that finds only a build older than 36 hours. A build that had to do without one of its upstreams (`pipeline/check-data.ts`) is deployed but not kept.
- **Merged tracks are cached** (`pipeline/lib/corridor-cache.ts`), keyed on every coordinate that goes in and on the source of `corridor.ts` and `track.ts`. If the algorithm grows another module, add it to the key. This was 148 s of a 197 s data build in CI; delete `.work/cache` to time it.
- **CI keeps the osmium extract, not the source** (about 100 MB against 4.6 GB). `extract/source-stamp` carries the source's date, so `fetch.sh` downloads only something newer.
- **The source is filtered twice, not five times** (`pipeline/extract.sh`).
- **The nightly refreshes the extract outside the `pages` group** (`osm.yml`), so a push does not wait for it to deploy.
- **Workflows cache `node_modules`** (`.github/actions/npm-install`), keyed on OS, architecture, `ImageOS`, Node version and `package-lock.json`; `npm ci` runs only on a miss. Used by `ci.yml`, `build.yml` and `closures.yml`. Verified on GitHub Actions: exact hit on `ci.yml` run `51109488201` (33 MB restored in 1.3 s, `npm ci` skipped vs 48.9 s on the cold `main` run `51099524752`).

## What is left

A reader who zooms within the first second or so of a cold load pays for the early pass: in a zoom to z10 fired as the first lines appeared, the last rail tile arrived 0.6-0.8 s later than without it (desktop). The pass is already spent by then; its curves are dropped so they are not re-tiled on the way.

Tile weight, still. At z9 and z10 the taper features are about three quarters of a dense tile's bytes, mostly their four unclipped endpoints (`ax`, `ay`, `bx`, `by`), which are unique doubles and do not compress. Sending those as integers would save about a tenth of the taper layer. Coarser tile detail below z9 (`-D 11`) would take another fifth off a national view but quantises every line, so it was not taken.

Handing the curves to their source (`setData`) is one main-thread task of 0.2-0.3 s at a city view on the phone profile, because MapLibre copies the whole object graph to its worker.
