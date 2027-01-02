# Bike Commute Routing for Everyline Maps (Android and Web)

Research assessment comparing OpenStreetMap-based bicycle routing engines for Everyline Maps, matching the [Android offline prototype](../../android/README.md) (MIT, Kotlin + `WebViewAssetLoader`, JDK 17, no Internet permission) and the web app's [journey planner](../../src/routing.ts) (currently calling Transitous/MOTIS 2, see [routing-alternatives.md](./routing-alternatives.md)). No engine was deployed or benchmarked for this note.

## Requirements

- **Shared routing mechanism** across an offline **Android** client and a **server-side web** backend so routes stay consistent.
- **Parameterized riding styles** exposed through a simple UI (not raw profile scripting):
  - Shortest route
  - Official bike lanes, signed bike networks, and veloroutes
  - Off-road and gravel preference vs. paved-only (depending on the bike)
  - Avoiding traffic stops and traffic signals (`highway=traffic_signals`, `highway=stop`)
  - Optional hill/climb avoidance
- **License compatibility** with the MIT-licensed [Everyline Maps repository](../../LICENSE) (OSM data remains ODbL with attribution).

## Recommendation

**Use [BRouter](https://github.com/abrensch/brouter) (MIT) as the single shared bike-routing engine** (`brouter-core` embedded in the Kotlin/Gradle Android app + `brouter-server` on the web backend), sharing the same `.rd5` segments and curated `.brf` templates.

Keep [MOTIS/Transitous](../../src/routing.ts) handling public transit (with `osr` for short first/last-mile bike access legs). Route standalone **Bike** mode and whole-trip bike legs in **Compare** through BRouter.

Hide `.brf` complexity behind a small Everyline UI so users never see `.brf` syntax.

## Engine Comparison

| Engine | License | Same Engine: Offline Android + Server? | Germany Offline Data | Dynamic Per-Request Tuning | Traffic Signals / Stops | Veloroutes / Bike Lanes | Gravel vs. No Gravel |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [BRouter](https://github.com/abrensch/brouter) | **MIT** | **Yes** (`brouter-core` in JVM/Android + `brouter-server` HTTP; or IPC via `IBRouterService.aidl`) | **~760 MB** across 4 main 5°×5° tiles (incl. neighbor spillover; varies by snapshot) | **Full** (`.brf` templates + global `assign` vars; custom upload via `POST /brouter/profile`) | **Native** (`---context:node` `initialcost` on `highway=traffic_signals`, `crossing=traffic_signals`, `highway=stop`) | **Native** (`route=bicycle`, `icn`/`ncn`/`rcn`/`lcn`, `cycleway=*`) | **Native** (`surface=*`, `tracktype=*`, `smoothness=*`, `mtb:scale=*`) |
| [Valhalla](https://github.com/valhalla/valhalla) | **MIT** | **Yes** ([`Rallista/valhalla-mobile`](https://github.com/Rallista/valhalla-mobile) MIT JNI/Kotlin + Docker server) | **~4.6–6.4 GB** uncompressed `valhalla_tiles.tar` (mmap'd; ~3 GB compressed) | **Good** (JSON `costing_options`: `bicycle_type`, `cycling_speed`, `use_roads`, `use_hills`, `avoid_bad_surfaces`, `shortest`) | **No runtime knob** (`src/sif/bicyclecost.cc` *reduces* turn stress at traffic signals: `0.4` vs `1.0`) | Partial (reads OSM cycle tags via `use_roads`; no runtime veloroute toggle) | Partial (`bicycle_type` + `avoid_bad_surfaces`; weaker for *seeking* gravel) |
| [GraphHopper](https://github.com/graphhopper/graphhopper) | **Apache 2.0** | **No official Android** (`forMobile()` deprecated/removed after [issue #1940](https://github.com/graphhopper/graphhopper/issues/1940)) | Server-side graph cache | **Very good** (JSON `custom_model` in flexible mode with `ch.disable: true`) | **Not in `custom_model`** (node tags require custom Java import/turn-cost extensions) | **Native** (`bike_network`, `bike_priority` encoded values) | **Good** (`surface`, `track_type`, `road_class` rules) |
| [OsmAnd](https://github.com/osmandapp/OsmAnd) | **GPL-3.0** (+ CC BY-NC-ND assets) | **Android-only** (no official HTTP server; online mode delegates to OSRM/GH/BRouter/ORS) | Regional `.obf` maps | Medium (`routing.xml`: `driving_style`, `avoid_unpaved`, `avoid_stairs`, `allow_motorway`, `relief_smoothness`) | Limited | Yes in XML | Yes (`avoid_unpaved` / style) |
| [CoMaps](https://codeberg.org/comaps/comaps) (Organic Maps fork) | **Apache 2.0** | **Android-only** (C++ A* core, no HTTP server API) | Compact regional maps | **Low** (fixed C++ weights; basic avoidances like unpaved, stairs, ferries, tolls) | **No** | Weak (leans toward direct/fast paths) | Avoid unpaved only |
| [OSRM](https://github.com/Project-OSRM/osrm-backend) (incl. *cycle.travel* pattern) | **BSD-2** | **Server-only** (no practical offline Android library) | Server-side CH/MLD | **No** (Lua profiles baked at `osrm-extract` preprocessing time) | Baked in Lua | Baked in Lua | Baked in Lua |
| [OpenRouteService](https://github.com/GIScience/openrouteservice) | **GPL-3.0** | **Server-only** (heavy Spring Boot/Docker stack) | Server-side graph | Medium (mostly graph-build config + GH-style rules) | Requires backend graph rebuild | Yes | Yes |
| [MOTIS `osr`](https://github.com/motis-project/osr) *(already in stack)* | **MIT** | Server + possible C++ NDK | Compact mmap format | **No** (compile-time C++ profiles) | Not user-tunable | Basic multimodal | Basic |

## Engine Notes

### BRouter (`abrensch/brouter`, `brouter-web`, `bikerouter.de`)

- **Data format:** Packs OSM geometry, tags, and elevation (SRTM/LiDAR) into 5°×5° binary `.rd5` segments. Sizes vary slightly by OSM snapshot date; full Germany spans four main tiles — `E5_N50.rd5` (~183 MB) and `E10_N50.rd5` (~126 MB) in the north/center, plus `E5_N45.rd5` (~254 MB) and `E10_N45.rd5` (~200 MB) in the south — totaling **~760 MB** (which also covers neighboring border regions, with tiny edge tiles like `E5_N55` / `E15_N50` if full perimeter coverage is needed).
- **Per-query evaluation:** Evaluates `.brf` scripts across `global`, `way`, and `node` contexts with no Contraction Hierarchies (CH). Every parameter change works immediately without rebuilding the graph.
- **Stop and signal avoidance:** Handled natively in `---context:node` via `initialcost`, assigning an equivalent-distance penalty when crossing `highway=traffic_signals`, `crossing=traffic_signals`, or `highway=stop`.
- **Android integration:** Embed `brouter-core` directly (via JitPack or a local Gradle module built from source, since it is not published on Maven Central) inside the existing JDK 17 Kotlin host ([android/README.md](../../android/README.md)) so offline routing requires no external app and no Internet permission. Optionally, an advanced setting can talk to a user-installed BRouter app via `IBRouterService.aidl`.
- **Web integration:** Run `brouter-server` (`btools.server.RouteServer`) behind the web API using the exact same `.rd5` segments and `.brf` base templates.
- **Trade-offs:**
  - Without CH, long cross-country bike queries (>100–200 km) are noticeably slower than OSRM or CH GraphHopper, though urban and regional commutes are fast. Plan distance caps, timeouts, and caching on the public web server.
  - Raw `.brf` profiles and `brouter-web` / `bikerouter.de` editors are too complex for everyday commuters; Everyline should own a simplified parameter schema instead.

### CoMaps / Organic Maps

- Community Apache 2.0 fork of Organic Maps, written in C++ (inherited from Maps.me) with compact offline maps and local A* routing.
- Bicycle routing relies on fixed C++ cost weights plus coarse avoidances (unpaved, stairs, ferries, tolls). Its default configuration favors direct/fast roads over signed bike paths, with no runtime tuning for veloroutes, gravel-seeking, or traffic signals, and no standalone HTTP server.

### OsmAnd

- Offline-first Android app using `.obf` maps and XML rules (`routing.xml`). Bicycle options cover `driving_style`, `avoid_unpaved`, `avoid_stairs`, `allow_motorway`, and `relief_smoothness`.
- Not a fit here for two reasons: **GPL-3.0** (plus CC BY-NC-ND artwork) blocks embedding core code into an MIT repository, and there is no official standalone HTTP server (online mode calls external engines like OSRM, GraphHopper, ORS, or BRouter). In practice, OsmAnd users commonly install BRouter as a plugin for better bike routing.

### Valhalla (`valhalla-mobile`)

- Strong runner-up and also **MIT** on both server (`ghcr.io/valhalla/valhalla`) and Android (`io.github.rallista:valhalla-mobile`, Kotlin + JNI, pairs cleanly with [Ferrostar](https://github.com/stadiamaps/ferrostar) for turn-by-turn navigation).
- Offers the cleanest built-in JSON parameter API (`bicycle_type`, `use_roads`, `use_hills`, `avoid_bad_surfaces`, `cycling_speed`, `shortest`).
- Loses to BRouter for this brief on three points:
  1. **Offline size:** Uncompressed Germany `valhalla_tiles.tar` is ~4.6–6.4 GB depending on OSM snapshot date (**~6–8× larger** than BRouter's ~760 MB four-tile Germany set), unless shipping smaller regional extracts.
  2. **Traffic signals:** Upstream `valhalla/src/sif/bicyclecost.cc` lowers turn stress at signalized intersections (`0.4` vs `1.0`) to reflect safer crossings, with no runtime option to avoid stopping at lights.
  3. **Veloroutes & gravel:** No direct per-request toggle to stick to signed bike routes or actively prefer gravel over asphalt.

### GraphHopper, OSRM, ORS, and MOTIS `osr`

- **GraphHopper:** Excellent server-side JSON `custom_model` with `bike_network` and `bike_priority`, but official offline Android embedding (`forMobile()`) was deprecated/removed after issue #1940, and node-level traffic signals/stops are not exposed in standard JSON `custom_model` rules.
- **OSRM / *cycle.travel*:** Extremely fast server engine and great proof of what hand-tuned Lua bike logic can achieve, but no runtime parameterization (requires graph rebuilds) and no practical offline Android library.
- **OpenRouteService:** Heavy Spring Boot/Docker wrapper over GraphHopper; server-only.
- **MOTIS `osr`:** Already powers Transitous bike legs. Keep it for transit first/last-mile access/egress, not customizable whole-trip bike-commute routing (profiles are compile-time C++).

## Proposed Shared Design Direction

1. **One canonical parameter schema** (TypeScript + Kotlin mirror, serialized to URL params on web and local requests on Android):
   - **Presets:** `commute` (bike lanes & balanced, default), `shortest`, `road` (fast paved), `gravel` (off-road / compacted tracks).
   - **Simple overrides:**
     - `surface`: `paved` | `mixed` | `gravel`
     - `bikeRoutes`: `ignore` | `prefer` | `stick` (`icn`/`ncn`/`rcn`/`lcn`, `cycleway=*`)
     - `avoidSignals`: `boolean` (or `normal` | `avoid`) — raises `node` `initialcost` on traffic lights/stops
     - `avoidHills`: `boolean` (or `normal` | `avoid`) — raises `uphillcost` / adjusts `uphillcutoff`
2. **Deterministic `.brf` generation from curated MIT templates:**
   - Maintain a small versioned template directory (e.g., based on BRouter's built-in MIT profiles; verify licenses before taking ideas from third-party profiles such as `bikerouter.de`).
   - Map the canonical schema to global `assign <var> = <value>` declarations in `---context:global` identically in `brouter-core` (Android) and behind a routing proxy (server, separate from the current `proxy/server.ts` feeds). Optional `# %var%` comments are only UI metadata annotations for clients like BRouter-Web/Locus.
   - On the public web server, **do not accept arbitrary user-uploaded `.brf` scripts** — compile only from the validated parameter schema (or whitelist variable values) and bound distance/timeouts.
3. **Boundary with transit routing:**
   - Keep [src/routing.ts](../../src/routing.ts)'s MOTIS/Transitous calls for **Transit**, **Walk**, and short bike-to-transit access legs.
   - Use BRouter for standalone **Bike** mode and the whole-trip bike option in **Compare**.
   - Plan an optional elevation/surface summary from BRouter's response (distance, ascent/descent, surface/waytype breakdown if enabled).

## Open Risks to Validate Before Shipping

- **Latency & resource budget:** Benchmark `brouter-server` cold/warm latency for 5 km, 25 km, and 100 km urban/regional routes (with `avoidSignals` on/off) and decide public timeouts and caching.
- **Android APK/pack size & memory:** Verify `brouter-core` packaging with JDK 17/Gradle 8.9, peak RAM alongside MapLibre/WebView on a 4 GB device, and whether `.rd5` segments should be bundled regionally or downloaded on demand (separate from the core rail PMTiles pack).
- **Data freshness & ODbL attribution:** Decide automated refresh cadence for `.rd5` segments (self-built from Geofabrik extracts vs. upstream BRouter segments) and ensure OSM/ODbL attribution covers both map and route outputs.
- **Web deployment topology:** GitHub Pages is static, so `brouter-server` needs a separate small host behind a routing proxy (similar to `proxy/server.ts`, with rate limiting and CORS/origin controls), mirroring the separation discussed in [routing-alternatives.md](./routing-alternatives.md).
- **When to reconsider Valhalla:** Only if traffic-signal avoidance, veloroute preference, and compact offline tile size are dropped in favor of a turnkey JSON API or C++/Ferrostar turn-by-turn navigation.
