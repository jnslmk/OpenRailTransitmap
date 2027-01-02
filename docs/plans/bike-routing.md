# Phased Implementation Plan: Shared Bike-Commute Routing (BRouter)

Detailed implementation plan for adding shared, commuter-friendly bicycle routing to **Everyline Maps** (`OpenRailTransitmap`, MIT) across the **web backend** and **offline Android**, using **[BRouter](https://github.com/abrensch/brouter)** (MIT) as the single routing engine.

> **Companion research:** Based on the engine selection note (`docs/research/bike-routing.md`, evaluating BRouter vs. Valhalla, GraphHopper, OsmAnd, CoMaps, OSRM, ORS, and MOTIS `osr`) and aligned with [`docs/android-offline.md`](../android-offline.md), [`docs/research/routing-alternatives.md`](../research/routing-alternatives.md), [`PRODUCT.md`](../../PRODUCT.md), and [`DESIGN.md`](../../DESIGN.md).

---

## Executive Summary & Architectural Boundaries

Everyline Maps keeps **public transit** and **whole-trip cycling** cleanly separated behind their own seams:

- **Transitous / MOTIS 2 (`src/routing.ts` → `src/live.ts`, called directly from the browser today) remains unchanged for:**
  - **Transit** itineraries (`travelMode === 'transit'`), where MOTIS/Nigiri routes public transit and `osr` handles short first/last-mile bike-to-transit access legs (`preTransitModes=BIKE` / `postTransitModes=BIKE`, `BikeProfile.maxRideSeconds`, `BikeProfile.carriage`).
  - **Walk** itineraries (`travelMode === 'walk'` and the walk row in `compare`, via `osr`).
  - Geocoding / reverse-geocoding on web.
- **BRouter (`src/bike-routing.ts` → dedicated web bike-routing proxy on web, `brouter-core` on Android) takes over:**
  - Standalone **Bike** mode (`travelMode === 'bike'`) — eliminating Transitous's 1-hour `maxDirectTime=3600` cap and avoiding transit-routing load for pure bicycle queries.
  - The whole-trip cycling row in **Compare** mode (`travelMode === 'compare'`), fetched in parallel with Transitous transit/walk results and merged into `PlanResult.itineraries`.
- **Single routing contract across platforms:** Both web (`VITE_BIKE_API_URL`, e.g., a dedicated bike-routing proxy or isolated route alongside `rail-api.lemke.dev`) and Android (`https://appassets.androidplatform.net/api/bike-route`, intercepted in `MainActivity.kt`) serve the **exact same JSON HTTP contract**, driven by one canonical parameter schema (`shared/bike-routing.ts` + `shared/brouter/bike-profiles.json`) and curated MIT `.brf` templates.

```mermaid
flowchart LR
  subgraph UI["Shared Planner UI (src/planner.ts, src/main.ts)"]
    Schema["Canonical BikeRouteOptions\n(shared/bike-routing.ts)"]
    Client["BikeRoutingClient\n(src/bike-routing.ts)"]
  end

  subgraph Web["Web Deployment (GitHub Pages + VPS)"]
    Proxy["Hardened Bike Proxy\n(standalone or alongside proxy/server.ts)\nGET /bike-route\nValidate · Cap · Cache · Rate-limit"]
    Server["brouter-server sidecar\n(private Docker net :17777)\nCurated MIT .brf + Germany .rd5"]
    Proxy --> Server
  end

  subgraph Android["Offline Android (android/, no INTERNET permission)"]
    Bridge["MainActivity.kt\nshouldInterceptRequest\n/api/bike-route & /api/bike-coverage"]
    Core["brouter-core (JVM/JDK 17)\nSame curated MIT .brf + local .rd5\n(filesDir/brouter/segments4)"]
    Bridge --> Core
  end

  Schema --> Client
  Client -- "Web (HTTPS)" --> Proxy
  Client -- "Android WebView (local origin)" --> Bridge
```

---

## 1. Shared Parameter Schema & URL / UI Contract

### 1.1 Canonical TypeScript Schema (`shared/bike-routing.ts`)

Keep `BikeProfile` in `src/routing.ts` dedicated to **bike-to-transit access** (`maxRideSeconds`, `carriage`) so transit access semantics and whole-trip cycling style never collide. Introduce a new shared module `shared/bike-routing.ts` (automatically included in both Vite bundles and `proxy/Dockerfile`, which already runs `COPY shared shared/`):

```ts
export const BIKE_PRESETS = ['commute', 'shortest', 'road', 'gravel'] as const;
export type BikePreset = (typeof BIKE_PRESETS)[number];

export const BIKE_SURFACES = ['paved', 'mixed', 'gravel'] as const;
export type BikeSurface = (typeof BIKE_SURFACES)[number];

export const BIKE_ROUTE_PREFS = ['ignore', 'prefer', 'stick'] as const;
export type BikeRoutePref = (typeof BIKE_ROUTE_PREFS)[number];

export const BIKE_AVOID_MODES = ['normal', 'avoid'] as const;
export type BikeAvoidMode = (typeof BIKE_AVOID_MODES)[number];

/** Resolved, fully-populated cycling preferences sent to BRouter adapters. */
export interface BikeRouteOptions {
  preset: BikePreset;
  surface: BikeSurface;
  bikeRoutes: BikeRoutePref;
  avoidSignals: BikeAvoidMode;
  avoidHills: BikeAvoidMode;
}

/** Preset defaults; selecting a preset resets overrides to these values. */
export const BIKE_PRESET_DEFAULTS: Record<BikePreset, Omit<BikeRouteOptions, 'preset'>> = {
  commute:  { surface: 'mixed',  bikeRoutes: 'prefer', avoidSignals: 'normal', avoidHills: 'normal' },
  shortest: { surface: 'mixed',  bikeRoutes: 'ignore', avoidSignals: 'normal', avoidHills: 'normal' },
  road:     { surface: 'paved',  bikeRoutes: 'ignore', avoidSignals: 'normal', avoidHills: 'normal' },
  gravel:   { surface: 'gravel', bikeRoutes: 'prefer', avoidSignals: 'normal', avoidHills: 'normal' },
};

export const DEFAULT_BIKE_ROUTE_OPTIONS: BikeRouteOptions = {
  preset: 'commute',
  ...BIKE_PRESET_DEFAULTS.commute,
};
```

**Design rules:**
- `BikeRouteOptions` is always normalized through `normalizeBikeRouteOptions(partial)` — unknown enum values fall back safely to the preset default (never throwing or widening privileges), matching `src/state.ts`'s defensive parsing pattern.
- **No raw `.brf`, no arbitrary numeric weights, and no free-form strings** cross the schema boundary.

### 1.2 Integration with `TRAVEL_MODES` & `src/routing.ts`

Today `src/routing.ts` defines `TRAVEL_MODES = ['transit', 'bike', 'walk', 'compare']` and `plan()` always calls Transitous `/plan` with `directModes=WALK,BIKE` and `maxDirectTime=3600`.

Update the orchestration boundary in `src/routing.ts` (or a thin coordinator called by `src/planner.ts` `runPlan()`):

| Active `travelMode` | Transitous `/plan` call | BRouter `/bike-route` call | Result merging & `syncTravelDurations` |
| --- | --- | --- | --- |
| `transit` | Normal transit call (`directModes=WALK` or `WALK,BIKE` for short-trip chip hint) | **Not called** (zero extra backend traffic for transit-only riders) | Transit itineraries only; existing `bikeMinutes`/`carriage` slider drives `preTransitModes`/`postTransitModes` |
| `walk` | Transitous `/plan` (`directModes=WALK`) | **Not called** | Direct walk itinerary |
| `bike` | **Not called** (unless geocoding an unresolved text field) | **Called directly** with `from`, `to`, `bikeRoute: BikeRouteOptions` | Wrapped as a single `direct: true` `Itinerary` with `mode: 'BIKE'` and `bikeSummary` metadata; removes 1-hour `maxDirectTime` cap |
| `compare` | Called with `directModes=WALK` (omit `BIKE` from Transitous so we never race or duplicate bike rows) | Called **in parallel** with `AbortSignal` | BRouter `Itinerary` merged into `PlanResult.itineraries`; transit results still render even if BRouter fails/exceeds distance cap |

**`PlanQuery` & `PlannerState` extensions:**
- `PlannerState` (`src/planner.ts`): add `bikeRoute: BikeRouteOptions` (initialized to `DEFAULT_BIKE_ROUTE_OPTIONS`).
- `PlanQuery` (`src/routing.ts`): add `travelMode: TravelMode` and `bikeRoute?: BikeRouteOptions`.
- `planCache` key (`src/routing.ts`): include `travelMode` and serialized `bikeRoute` when `travelMode` is `'bike'` or `'compare'`; note that pure `bike` queries are time-independent (so changing departure time only shifts `start`/`end` clock display without re-querying BRouter!).
- `journeyIdentity()` (`src/routing.ts`): for a BRouter direct bike leg, include `['BIKE', 'brouter', profileFingerprint]` so shared URLs and saved journeys distinguish a `gravel` route from a `commute` route.

### 1.3 URL Serialization (`src/state.ts`)

Follow `src/state.ts`'s existing convention: **omit any parameter that matches its default**, never coerce typos into destructive filters, and keep URLs readable.

| Query Param | Values | Default (omitted) | Notes |
| --- | --- | --- | --- |
| `travel` | `transit` \| `bike` \| `walk` \| `compare` | `transit` | Existing parameter |
| `bpreset` | `commute` \| `shortest` \| `road` \| `gravel` | `commute` | Written only when `travel` is `bike` or `compare` (or when non-default) |
| `bsurface` | `paved` \| `mixed` \| `gravel` | `BIKE_PRESET_DEFAULTS[bpreset].surface` | Written only when overriding preset default |
| `broutes` | `ignore` \| `prefer` \| `stick` | `BIKE_PRESET_DEFAULTS[bpreset].bikeRoutes` | Written only when overriding preset default |
| `bsignals` | `avoid` | `normal` | Omitted when `normal` |
| `bhills` | `avoid` | `normal` | Omitted when `normal` |

Examples:
- Default bike commute: `?from=...&to=...&travel=bike` (zero extra params!)
- Gravel + avoid hills: `?from=...&to=...&travel=bike&bpreset=gravel&bhills=avoid`
- Commute + paved + avoid signals: `?from=...&to=...&travel=bike&bsurface=paved&bsignals=avoid`

**Persistence (`src/saved-journeys.ts` & `src/recents.ts`):**
- Add optional `bikeRoute?: BikeRouteOptions` to `SavedJourney` and `RecentTrip`.
- Older `localStorage` records without `bikeRoute` cleanly default to `DEFAULT_BIKE_ROUTE_OPTIONS` in `parseSavedJourney()` and `loadRecentTrips()` (no migration break).

### 1.4 Route Response & Display Metadata Contract

Define one compact, engine-owned JSON response returned by both `proxy/server.ts` and `MainActivity.kt` (`shared/bike-routing.ts`):

```ts
export interface BikeSurfaceBreakdown {
  pavedPct: number;      // asphalt, concrete, paving_stones
  compactedPct: number;  // compacted, fine_gravel, gravel
  unpavedPct: number;    // dirt, grass, sand, cobble, mud
  unknownPct: number;    // untagged surface
}

export interface BikeRouteSummary {
  engine: 'brouter';
  profileVersion: string;          // e.g. "2026-01-v1"
  options: BikeRouteOptions;
  distanceM: number;
  durationS: number;
  ascentM: number;                 // BRouter "filtered ascend"
  descentM: number;                // computed from filtered elevation profile
  surface: BikeSurfaceBreakdown;
  bikeRoutePct: number;            // % of distance on cycleway=* or icn/ncn/rcn/lcn
  signalCount: number;             // traffic_signals / stop nodes crossed (from messages)
  dataTimestamp?: string;          // ISO date of newest .rd5 tile used
}

export interface BikeRouteResponse {
  summary: BikeRouteSummary;
  /** Precision-5 or GeoJSON [lon, lat] coordinates (elevation optional/downsampled). */
  geometry: [number, number][];
}
```

**Mapping into existing `Itinerary` / `Leg` (`src/routing.ts`):**
- Add optional `bikeSummary?: BikeRouteSummary` on `Leg` (or `Itinerary`).
- Construct a standard `Itinerary` with `direct: true`, `transfers: 0`, `seconds: summary.durationS`, `bikeSeconds: summary.durationS`, `fare: null`, and one `Leg` (`mode: 'BIKE'`, `transit: false`, `metres: summary.distanceM`, `seconds: summary.durationS`, `path: response.geometry`, `bikeSummary: response.summary`).
- If `arriveBy` is set, compute `start = new Date(time - durationS * 1000)` and `end = time`; otherwise `start = time`, `end = new Date(time + durationS * 1000)`.
- Every existing downstream consumer (`itineraryData()` in `src/main.ts`, `journeyView()` in `src/itinerary.ts`, `itineraryRow()` in `src/planner.ts`, saved journeys, URL sharing) continues working with minimal branching.

---

## 2. Curated `.brf` Template Strategy & Cross-Platform Parity

### 2.1 License Provenance & Clean-Room Rule

Everyline Maps is **MIT-licensed**. To keep the repository legally clean:
- **Allowed bases:** BRouter's own upstream profiles in `abrensch/brouter` (`misc/profiles2/`: `trekking.brf`, `fastbike.brf`, `shortest.brf`, `safety.brf`, and `lookups.dat`), all covered by `abrensch/brouter`'s **MIT License**.
- **Prohibited copying:** Do **not** copy third-party profiles (e.g., `bikerouter.de` / `poutnikl` / GPL or CC-BY-SA profiles) into the repo unless explicitly verified as MIT/CC0/public-domain. Domain ideas (e.g., OSM tag combinations for `tracktype=grade1..5`, `smoothness`, `rcn/ncn`) may be written fresh in Everyline's own templates.
- Store an explicit `shared/brouter/PROVENANCE.md` listing the pinned upstream `abrensch/brouter` commit/tag, `lookups.dat` version, and MIT license notice.

### 2.2 Template Architecture (`shared/brouter/`)

Store all BRouter profile definitions in one versioned directory consumed by both the web proxy Docker build and the Android Gradle asset build:

```text
shared/brouter/
├── PROVENANCE.md              # Upstream BRouter tag + MIT license provenance
├── lookups.dat                # Pinned BRouter tag lookup table matching .rd5 build
├── bike-profiles.json         # Canonical mapping: BikeRouteOptions -> profile file + keyValues
└── profiles/
    ├── everyline-commute.brf  # Derived from MIT trekking.brf (balanced commuter default)
    ├── everyline-shortest.brf # Derived from MIT shortest.brf (distance-first, legal cycling)
    ├── everyline-road.brf     # Derived from MIT fastbike.brf (fast paved road/cycleway)
    └── everyline-gravel.brf   # Derived from MIT trekking.brf (gravel/compacted tracks preferred)
```

**Why 4 curated templates + `keyValues` instead of 1 giant monolithic `.brf` or runtime string templating:**
1. Each preset's baseline road/way hierarchy stays readable, auditable, and close to its upstream MIT ancestor (easier diffs and tuning).
2. Both `brouter-server` (`profile:<var>=<val>` query params) and Android `brouter-core` (`RoutingContext.keyValues`) natively override `assign <var> = <default>` declarations in `---context:global`!
3. **Zero runtime `.brf` code generation or `POST /brouter/profile` uploads** are needed — the server runs with read-only profile files and custom uploads disabled.
4. *(Phase 0 verification item)* Confirm that `brouter-server` 1.7.10 applies `profile:<key>=<val>` overrides identically to `RoutingContext.keyValues` in `brouter-core` (including numeric formatting and cache isolation between requests with different overrides). If any caching quirk exists in `brouter-server`, fall back to pre-compiling the finite matrix (`4 × 3 × 3 × 2 × 2 = 144` static `.brf` files, ~1.2 MB total) at build time via a shared script from the same 4 templates — still zero runtime upload!

### 2.3 Exact Variable Mapping (`assign <var> = <value>` in `---context:global`)

Every template declares the same 4 global variables via `assign <var> = <default>` in `---context:global` (any `# %var%` comments are optional documentation/UI metadata annotations only, not execution syntax):

| Override | Value | BRouter `keyValues` | Effect inside `.brf` |
| --- | --- | --- | --- |
| `surface` | `paved` | `surface_mode=0` | Heavy costfactor penalty (`+3.0..8.0`) on `surface=gravel\|fine_gravel\|compacted\|unpaved\|dirt\|grass\|sand` and `tracktype=grade2..5`; prefer `asphalt\|concrete\|paved` |
| `surface` | `mixed` | `surface_mode=1` | Baseline commuter costs: paved preferred slightly, `compacted`/`fine_gravel`/`tracktype=grade1..2` acceptable, rough `grade4..5`/`sand`/`mud` penalized |
| `surface` | `gravel` | `surface_mode=2` | Lower costfactor on `tracktype=grade1..3`, `surface=compacted\|fine_gravel\|gravel\|unpaved`, `highway=track\|bridleway`; mild penalty on busy `primary`/`secondary` asphalt |
| `bikeRoutes` | `ignore` | `bike_route_pref=0` | No bonus for `route_bicycle_icn\|ncn\|rcn\|lcn=yes` or `lcn/rcn/ncn/icn` network tags |
| `bikeRoutes` | `prefer` | `bike_route_pref=1` | Moderate costfactor discount (~15–25%) on signed `icn`/`ncn`/`rcn`/`lcn` routes and dedicated `cycleway=track\|lane` / `highway=cycleway` |
| `bikeRoutes` | `stick` | `bike_route_pref=2` | Strong costfactor discount (~35–45%) on signed bike networks and separated cycleways (still obeying legal access & one-way rules) |
| `avoidSignals` | `normal` | `avoid_signals=0` | Standard mild intersection cost (`traffic_signals`: ~100–150 m equivalent; `stop`: ~50 m) |
| `avoidSignals` | `avoid` | `avoid_signals=1` | High `---context:node` `initialcost` penalty (`highway=traffic_signals` / `crossing=traffic_signals`: ~450–600 m equivalent; `highway=stop`: ~250 m; `railway=level_crossing`: ~300 m) — tunes router to pick greenways, underpasses, and side streets |
| `avoidHills` | `normal` | `avoid_hills=0` | Standard preset `uphillcost` (e.g. `60`–`80`) and `uphillcutoff` (`1.5`) |
| `avoidHills` | `avoid` | `avoid_hills=1` | Elevated `uphillcost` (`160`–`220`), lowered `uphillcutoff` (`0.5`), and moderate `downhillcost` (`60`) so router favours river valleys and flat detours |

*Note on `shortest` preset:* Even when `preset=shortest`, legal access restrictions (`bicycle=no`, `highway=motorway`, `footway` without `bicycle=yes`) remain enforced; overrides still layer cleanly on top if the user explicitly toggles e.g. `surface=paved` or `avoidSignals=avoid`.

### 2.4 Cross-Platform Parity Test Fixtures

Add `shared/brouter/fixtures/` with two tiers of automated parity checks:

1. **Parameter & mapping unit parity (fast, runs in CI on every PR):**
   - `shared/brouter/fixtures/option-cases.json`: 25+ test cases covering all 4 presets, single overrides, combined overrides, URL round-trips, and invalid/malformed inputs.
   - Asserted identically by Node tests (`shared/bike-routing.test.ts`) and JVM unit tests (`android/app/src/test/.../BikeRoutingSchemaTest.kt`).
2. **Engine route parity (runs in spike & whenever `.brf` templates or `brouter` version change):**
   - `shared/brouter/fixtures/route-cases.json`: 8 fixed coordinate pairs inside Germany (urban Hannover signal-dense corridor, Hamburg cycleway/veloroute, rural Niedersachsen gravel/track pair, Harz/Weserbergland hilly pair, 25 km regional commute, 80 km long ride, river-crossing/ferry edge case, border-crossing pair).
   - Run the same frozen `.rd5` tile(s) + templates through `brouter-server` (Docker) and JVM `brouter-core` (Gradle test): assert **byte-for-byte or ≤ 1 m identical** `distanceM`, `durationS`, `ascentM`, `signalCount`, and coordinate arrays.

---

## 3. Web Backend & API Proxy

### 3.1 Hosting & Deployment Topology

GitHub Pages is static. Today `src/routing.ts` calls Transitous directly from the browser (via `src/live.ts`); `proxy/server.ts` (`https://rail-api.lemke.dev`, built via `.github/workflows/proxy.yml` and `.github/workflows/proxy-staging.yml`) proxies DB disruptions, VBN live trips, OpenStation metadata, DB Timetables, and fare quotes — it does **not** proxy routing today.

Because bike routing has different CPU/memory and deployment characteristics from live rail feeds, keep the web client behind its own `VITE_BIKE_API_URL` seam in `src/bike-routing.ts` and deploy **`brouter-server` as a private sidecar container** behind a hardened bike-routing proxy:

- **Deployment choice (separate vs. co-located proxy):**
  - **Recommended:** Run a small dedicated bike-routing Node proxy container (sharing `shared/bike-routing.ts` and the same CORS/timeout patterns as `proxy/server.ts`, routed under e.g. `https://bike-api.lemke.dev/bike-route` or `/bike-route` behind Traefik) paired 1:1 with its private `brouter-server` sidecar so bike routing scales, restarts, and deploys independently of rail disruptions/timetables.
  - **Low-overhead alternative:** Mount the hardened `/bike-route` handler inside `proxy/server.ts` with a strict concurrency semaphore so it shares the existing container/workflow (`proxy.yml`), forwarding to `BROUTER_URL` (`http://brouter:17777`) on the private Docker network (and returning `503 { error: "bike routing not configured", configured: false }` when `BROUTER_URL` is unset, matching `dbApi.configured`).
- **Internal Docker network only:** `brouter-server` (`:17777`) is **never** exposed to the public internet.
- **`brouter-server` container (`proxy/brouter/Dockerfile` or compose service):**
  - Base: `eclipse-temurin:17-jre-alpine` (ARM64 native, matching the `linux/arm64` VPS & `proxy.yml` runner).
  - Pinned upstream `abrensch/brouter` release JAR (e.g. `1.7.10`, verified by SHA-256 checksum).
  - JVM flags (tuned after Phase 0 benchmark): `-Xms128m -Xmx512m -XX:+UseG1GC -DmaxRunningTime=10`.
  - Runs `btools.server.RouteServer /segments /profiles /profiles/custom 17777 <threads>` with `/profiles` mounted **read-only** from `shared/brouter/profiles/` + `lookups.dat`, and custom-profile uploads blocked (neither exposed to the internet nor called by the proxy).
  - Bind-mounts `/segments` read-only from host volume `/srv/everyline/brouter-segments` (outside container image so `.rd5` updates never require rebuilding Docker images).

### 3.2 `.rd5` Coverage & Automated Refresh Pipeline

Germany spans roughly `5.86°E–15.05°E`, `47.27°N–55.06°N`. Full Germany spans **four** main 5°×5° `.rd5` tiles totaling **~760 MB** (including cross-border neighbor spillover — ~6–8× smaller than Valhalla's ~4.6–6.4 GB), plus optional northern/eastern tip border tiles:

| Tile | Coverage | Approx. Size | Scope |
| --- | --- | --- | --- |
| `E5_N50.rd5` | 5–10°E, 50–55°N (NRW, Hesse, Lower Saxony, Bremen, Frankfurt, Hannover) | ~183 MB | Core North/West Germany |
| `E10_N50.rd5` | 10–15°E, 50–55°N (Berlin, Hamburg-E, Saxony, Thuringia, MV, SH-S) | ~126 MB | Core North/East Germany |
| `E5_N45.rd5` | 5–10°E, 45–50°N (Baden-Württemberg, Saarland, western Bavaria, Alps/border spillover) | ~254 MB | Full Germany (South-West) |
| `E10_N45.rd5` | 10–15°E, 45–50°N (Eastern Bavaria, Munich, Regensburg, Alps/border spillover) | ~200 MB | Full Germany (South-East) |
| `E5_N55.rd5`, `E10_N55.rd5`, `E15_N50.rd5` | Northern Schleswig-Holstein/Sylt (>55°N), Fehmarn/Rügen, Görlitz tip (>15°E) | Optional border tiles | Border completeness |

*(Exact byte sizes for the chosen snapshot measured and logged in Phase 0.)*

**Refresh pipeline (weekly cron / systemd timer on host):**
1. **Initial approach (low-ops):** Sync the pinned tile list weekly from upstream BRouter segments (`https://brouter.de/brouter/segments4/`) using conditional HTTP (`If-Modified-Since` / `ETag`) into a staging directory.
2. Verify each downloaded `.rd5` file (non-zero, valid `.rd5` header/CRC via a quick BRouter check or test route) and write a `manifest.json` with tile filenames, byte sizes, SHA-256 hashes, and `updatedAt` timestamps.
3. Atomically swap files into `/srv/everyline/brouter-segments` (`mv` on same filesystem) and verify whether `brouter-server` picks up replaced `.rd5` files cleanly or needs a graceful restart (validated in Phase 0).
4. **Keep the previous set on failure:** Never delete working `.rd5` files if download/verification fails.
5. **Future independence option (Phase 5):** If upstream `brouter.de` cadence or reliability becomes an issue, build `.rd5` directly from Everyline's existing Geofabrik Germany `.osm.pbf` + SRTM/LiDAR DEM using BRouter's `MapCreator`.

### 3.3 Hardened Parameter-Only Endpoint (`proxy/bike-route.ts` + `proxy/server.ts`)

Add `GET /bike-route` (preferred over `POST` because scalar query params avoid CORS `OPTIONS` preflight, support HTTP `Cache-Control`, and match `proxy/server.ts`'s existing `GET` endpoints):

```text
GET /bike-route?from=52.37590,9.73200&to=52.40120,9.81450&preset=commute&surface=paved&routes=prefer&signals=avoid&hills=normal
```

**Security & abuse controls in `proxy/bike-route.ts`:**
1. **Origin / CORS enforcement:** Reuse `proxy/server.ts`'s `ALLOWED_ORIGINS` check (`403` on disallowed `Origin` if desired, or CORS header omitted as on existing `GET` routes).
2. **Strict parameter validation (`400` on invalid input):**
   - `from`, `to`: parse `lat,lon`, reject NaN/Infinity/out-of-range, reject identical points (`< 25 m`).
   - **Bounding box check (`422 out-of-coverage`):** Must fall within the installed `.rd5` tiles' coverage bounds (e.g. Germany + border buffer `47.0..55.3 N, 5.5..15.3 E`).
   - **Straight-line distance cap (`422 too-far`):** Reject queries exceeding `BIKE_MAX_DISTANCE_KM` (default **150 km** straight-line, tunable after Phase 0 benchmarks) so uncached cross-continent A* queries cannot stall BRouter worker threads.
   - **Whitelist-only options:** `preset`, `surface`, `routes`, `signals`, `hills` validated strictly against `shared/bike-routing.ts` enums. Unknown params ignored; raw `.brf` strings never accepted.
3. **Concurrency & rate limiting:**
   - Per-IP sliding-window / token-bucket limiter (e.g., 30 req/min burst 10, `429 Retry-After: 5`) keyed on trusted client IP header (`X-Real-IP` / `X-Forwarded-For` from Traefik).
   - Global in-flight semaphore (e.g. max 4 concurrent BRouter calculations, short queue or immediate `503` when saturated) so traffic spikes never starve `/disruptions` or `/timetables/`.
4. **Timeout & cancellation:**
   - Per-request `AbortController` with `BIKE_ROUTE_TIMEOUT_MS` (default **8 000 ms**, matching `brouter-server`'s `maxRunningTime`), also hooked to `res.once('close')` exactly like `/fare-quotes` in `proxy/server.ts`.
5. **Caching & response shaping:**
   - Quantize `from`/`to` to 5 decimal places (~1.1 m) in the cache key alongside resolved `BikeRouteOptions` and `.rd5` manifest version.
   - In-memory LRU cache (e.g., 500 entries, ~15–25 MB max, TTL 24 h or until `.rd5` refresh) + `Cache-Control: public, max-age=3600` header + existing `gzip` compression in `proxy/server.ts`.
   - Proxy parses BRouter's GeoJSON (`format=geojson`) and `messages` table server-side, computes `BikeRouteSummary` (`ascentM`, `descentM`, `surface`, `bikeRoutePct`, `signalCount`), strips verbose per-segment debug tables, rounds coordinates to 5 decimals, and returns compact `BikeRouteResponse` JSON (~3–15 KB gzipped vs. ~80–250 KB raw BRouter GeoJSON).
6. **Health reporting:** Extend `/healthz` in `proxy/server.ts` with `bikeRoutingConfigured: boolean` (liveness stays `200` even if BRouter sidecar restarts, matching the comment in `proxy/server.ts:238`).

### 3.4 Fallback, Error UX & Attribution

- Extend `LiveDataReason` in `src/live.ts` (or dedicated `BikeRouteError` mapped in `src/plan-failure.ts`) with:
  - `too-far`: *"Bike routes are limited to 150 km. Try a shorter distance or combine with transit."* (`statusRetry = false`)
  - `out-of-coverage`: *"Bike routing is not available for this area yet."* (`statusRetry = false`)
  - `timeout`: *"Bike route calculation took too long. Try a shorter trip or fewer avoidances."* (`statusRetry = true`)
  - `rate-limit` / `unreachable` / `offline` / `server`: reuse existing `planFailure()` messaging with Retry.
- **No silent preference lying:** If BRouter fails in `bike` or `compare` mode, **do not silently substitute** an unparameterized Transitous `osr` bike route while the user has `gravel` or `avoidSignals` selected. Show the honest error + Retry in the street-routes section; in `compare` mode, transit and walk results stay fully interactive.
- **Attribution (ODbL + MIT):**
  - Web `Sources & info` disclosure (`src/ui.ts`): add `bikeRoutingAttribution` (`Bike routing by BRouter (MIT) using © OpenStreetMap contributors (ODbL)` + elevation attribution if SRTM/Sonny LiDAR is bundled in `.rd5`), revealed once a bike route renders (same one-way session flag pattern as `routingAttribEl`).
  - Map attribution strip (`src/main.ts`): OSM ODbL is already permanently visible; add BRouter credit when a bike route is active.

---

## 4. Android Offline Integration

### 4.1 Gradle & `brouter-core` Integration (`android/`)

Current Android host (`android/app/build.gradle.kts`, `android/settings.gradle.kts`):
- AGP `8.7.3`, Kotlin `2.0.21`, JDK `17`, Gradle `8.9`, `minSdk = 26`, `compileSdk = 35`, `targetSdk = 34`.
- `RepositoriesMode.FAIL_ON_PROJECT_REPOS` with `google()` and `mavenCentral()`.
- `AndroidManifest.xml` has **no `INTERNET` permission** (asserted by `android/e2e/offline.mjs`).

**Embedding `brouter-core`:**
`brouter-core` is **not published on Maven Central**, so it must come from JitPack or a local Gradle module built from source:
- **Option A (Phase 0 spike & fast start):** Add `maven("https://jitpack.io")` (scoped via `content { includeGroup("com.github.abrensch.brouter") }`) to `android/settings.gradle.kts` and depend on `implementation("com.github.abrensch.brouter:brouter-core:1.7.10")` with Gradle dependency verification (`gradle/verification-metadata.xml` SHA-256 lock).
- **Option B (Recommended for production reproducibility):** Include a pinned MIT `brouter-core` local Gradle module (`:brouter-core`, built from tagged upstream source) so builds never depend on JitPack availability and ProGuard/R8 rules stay self-contained.
- **Check JDK 17 / Android API 26 desugaring:** `brouter-core` is pure Java (originally written for Android!). Verify zero `java.awt` or desktop-only classes leak into `brouter-core` during `:app:assembleDebug` and `:app:lintDebug` in Phase 0.
- **Bundle templates:** Copy `shared/brouter/profiles/*.brf`, `shared/brouter/lookups.dat`, and `shared/brouter/bike-profiles.json` into Android assets during `android/prepare-assets.sh` (tiny: < 150 KB total).

### 4.2 `.rd5` Filesystem Constraint & Packaging Strategy

> **Key technical constraint:** `brouter-core`'s `DataFile` / `SegmentsCache` reads `.rd5` tiles using `RandomAccessFile` over a `File` directory (`segmentDir`). Unlike `rail.pmtiles` (which `MainActivity.kt` streams via `assets.openFd()` positional reads), `brouter-core` cannot read directly from compressed or in-APK `AssetManager` streams without either storing `.rd5` files in app-private storage (`context.filesDir/brouter/segments4/`) or patching `brouter-core`'s file reader.

**Phased storage strategy (aligned with `docs/android-offline.md`):**
1. **Dev / Phase 0 & 4a prototype:**
   - Support an optional 4th argument to `android/prepare-assets.sh` (a directory of `.rd5` files) for local emulator/device testing, pushed via `adb push` into `/sdcard/Android/data/maps.everyline.offline/files/brouter/segments4/` or app-private `filesDir/brouter/segments4/` — keeping the base APK small (~51 MiB, never bloating the APK to 360+ MiB).
   - *(Optional dev flag)* If a single test `.rd5` is bundled in a debug build, extract it once lazily on first bike route to `filesDir/brouter/segments4/` with version stamp verification.
2. **Production offline Android (aligned with `docs/android-offline.md` optional downloads):**
   - Treat bike routing tiles as **optional regional packs** stored in `context.filesDir/brouter/segments4/` with a companion `manifest.json` (tile name, bounds, byte size, SHA-256, source date, ODbL attribution).
   - **Zero-internet import path (works even with no `INTERNET` permission):** Support importing verified `.rd5` files (or a `.zip` regional pack) via Android Storage Access Framework (`ACTION_OPEN_DOCUMENT`), streaming into a staging file, verifying SHA-256/header, and atomically renaming into `segments4/`.
   - **Future connected pack manager (when `docs/android-offline.md` adds WorkManager downloads):** Download the same regional `.rd5` packs independently from rail/basemap packs: e.g. North-West (`E5_N50`, ~183 MB), North-East (`E10_N50`, ~126 MB), South-West (`E5_N45`, ~254 MB), and South-East (`E10_N45`, ~200 MB) — ~760 MB combined for all four main Germany tiles.
   - **Honest coverage reporting:** `BikeRoutingEngine.installedCoverage()` scans `segments4/*.rd5` and derives exact 5°×5° bounding boxes. Queries outside installed tiles return structured `422 { reason: "out-of-coverage", missingTiles: ["E10_N45"] }` so the UI tells the rider exactly which region pack is missing.

### 4.3 JS ↔ Kotlin Bridge Contract (`MainActivity.kt`)

Reuse `MainActivity.kt`'s existing `WebViewClient.shouldInterceptRequest` pattern on the trusted local HTTPS origin `https://appassets.androidplatform.net`:

| Local Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/bike-coverage` | `GET` | Returns `{ available: boolean, tiles: string[], bounds: [minLon, minLat, maxLon, maxLat][], updatedAt?: string }` |
| `/api/bike-route` | `GET` | Exact same query params & `BikeRouteResponse` JSON as `proxy/server.ts` (`from`, `to`, `preset`, `surface`, `routes`, `signals`, `hills`, plus optional `reqId`) |
| `/api/bike-route/cancel` | `GET` (or `WebMessageListener`) | Cancels an in-flight `reqId` via `RoutingEngine.terminate()` |

**Why `shouldInterceptRequest` + cancel hook (instead of `@JavascriptInterface`):**
- Zero changes to `src/bike-routing.ts`: the TypeScript client simply configures `BIKE_API_URL = 'https://appassets.androidplatform.net/api'` in the Android Vite build (`android/vite.config.ts`) and uses standard `fetch()`.
- Keeps `settings.blockNetworkLoads = true`, `allowFileAccess = false`, and `isBundled()` origin enforcement intact.
- **Android WebView cancellation gotcha:** Aborting a JS `fetch()` does not immediately interrupt the Java `shouldInterceptRequest` thread. Sending a lightweight `cancel` signal (via `WebViewCompat.addWebMessageListener` on the trusted origin, or a quick `/api/bike-route/cancel?reqId=...` call on `signal.addEventListener('abort', ...)`) calls `engine.terminate()` on the active `RoutingEngine`, freeing CPU & memory within milliseconds when the user drags a pin or switches presets!

**Kotlin engine architecture (`android/app/src/main/java/maps/everyline/offline/routing/`):**
- `BikeRoutingEngine.kt` (interface) — allows swapping/adding `AidlBRouterEngine` later without touching the bridge.
- `EmbeddedBRouterEngine.kt` — implements `BikeRoutingEngine` using `brouter-core`:
  - **Lazy initialization:** Does not read `lookups.dat` or touch `.rd5` files until the first `/api/bike-route` call (zero Explore startup penalty).
  - **Single-flight serialized executor:** `Executors.newSingleThreadExecutor()` + `AtomicReference<RoutingEngine?>` — starting a new route immediately calls `terminate()` on any previous run, guaranteeing at most one active A* search in memory.
  - **Memory cap:** Configure `RoutingContext.memoryclass = 32` (or `48`, tuned in Phase 0) and enforce `maxRunningTime` (e.g. 10 s).
  - **Shared summary computation:** `BRouterTrackSummarizer.kt` computes `ascentM`, `descentM`, `surface`, `bikeRoutePct`, and `signalCount` from `OsmTrack` using the exact same OSM tag classification table in `shared/brouter/bike-profiles.json` as `proxy/bike-route.ts`.

### 4.4 Memory, Startup & Latency Budgets (4 GB Android Device)

| Metric | Target Budget (4 GB phone) | Verification Method |
| --- | --- | --- |
| Explore cold start delta | **≤ 20 ms** (lazy init; zero BRouter work at boot) | `adb shell am start -W` before/after |
| Base APK size delta | **≤ 2 MB** (`brouter-core` + `.brf` templates; `.rd5` external) | `stat -c%s app-debug.apk` |
| Peak JVM heap delta during route | **≤ 64 MB** (single-flight + `memoryclass=32..48`) | `adb shell dumpsys meminfo maps.everyline.offline` |
| Combined app + WebView PSS | No WebView `onRenderProcessGone` OOM kills on 10 consecutive routes | Stress test in `android/e2e/offline.mjs` |
| 5 km urban commute latency | **≤ 500 ms** (warm) | Instrumented benchmark on device/KVM emulator |
| 25 km regional commute latency | **≤ 1.5 s** (warm) | Instrumented benchmark |
| 100 km long ride latency | **≤ 5.0 s** (warm, within 10 s timeout cap) | Instrumented benchmark |
| Network isolation | **0** external requests, **0** `INTERNET` permissions | Manifest inspection + airplane-mode E2E |

### 4.5 Optional Future Note: `IBRouterService.aidl`

Embedded `brouter-core` is the primary offline engine so Everyline works standalone with no third-party app install. In a later phase, because `EmbeddedBRouterEngine` sits behind `BikeRoutingEngine.kt`, we can optionally add an advanced setting **"Use installed BRouter app"** binding to `btools.routingapp.IBRouterService` via AIDL. That lets power cyclists who already download continental `.rd5` tiles for OsmAnd/Locus reuse their existing `.rd5` storage without duplicating ~760 MB (full Germany) on device.

---

## 5. Map & UI Integration

### 5.1 Design Alignment (`DESIGN.md` & `PRODUCT.md`)

All bike UI strictly follows Everyline's **"Railway Workbench"** design system (`DESIGN.md`):
- Light ground (`#f2f2f2`), white panel cards (`#fff`), fine grey borders (`#dadad9`), `#014895` blue accent for active controls/focus rings, and `#3b5266` (`--bike-colour` / `BIKE_LEG_COLOUR`) for cycling routes.
- No separate page, no dark theme, no modal wizard, no raw `.brf` terminology.
- Fits the 288 px default floating desktop Plan card and the 390 px phone bottom sheet, keeping 44 px minimum touch targets on coarse pointers.
- Explore ↔ Plan switching remains untouched: switching back to Explore keeps the drawn bike route visible while restoring normal rail network emphasis.

### 5.2 Bike Controls Visibility by Travel Mode (`src/planner.ts`)

| `travelMode` | Shown Options Controls | Hidden Options Controls |
| --- | --- | --- |
| `transit` | Ticket/Modes, BahnCard, **Bike to or from transit** (`bikeMinutes` slider + `carriage`) | **Cycling style** (BRouter) |
| `walk` | *(none)* | Transit options, Bike-to-transit, Cycling style |
| `bike` | **Cycling style** (4 preset chips + collapsible *Customize* overrides) | Ticket/Modes, BahnCard, Bike-to-transit |
| `compare` | Ticket/Modes, BahnCard, Bike-to-transit, **Cycling style** (collapsed disclosure with summary, e.g. `Commute` or `Gravel · Avoid hills`) | *(none)* |

**Cycling style UI anatomy (inside `src/planner.ts`, extracted to a small helper `src/planner-bike-controls.ts` so `android/web/` can reuse it too):**
1. **Preset chip row** (`role="group"`, `aria-label="Cycling style"`):
   - Uses existing `button.chip` + `.on` + `aria-pressed` styling: **Commute** (default) · **Shortest** · **Road** · **Gravel**.
   - Clicking a preset resets the 4 overrides to `BIKE_PRESET_DEFAULTS[preset]`, persists URL state, and triggers `query()` if `from` and `to` are set.
2. **Customize disclosure** (`<details class="plan-bike-style-options">`):
   - Summary shows active non-default overrides concisely (e.g., `Customize` when default, or `Paved · Avoid signals` when modified).
   - Inside:
     - **Surface:** 3-way segmented control (`Paved` | `Mixed` | `Gravel`)
     - **Bike routes:** 3-way segmented control (`Ignore` | `Prefer` | `Stick`)
     - **Traffic lights & stops:** checkbox/toggle (`Avoid traffic lights & stops`)
     - **Hills:** checkbox/toggle (`Avoid steep hills`)
   - Changing any override persists URL state and immediately re-queries BRouter (cancelling any in-flight request via `AbortController`).

### 5.3 Route Row, Detail View & Map Rendering

- **Summary row (`itineraryRow` in `src/planner.ts`):**
  - Keeps existing `.itin.itin-direct` layout: bike icon + label (`Cycle` or `Cycle · Gravel`), duration (`42 min`), and compact subtitle (`12.4 km · ↗ 145 m`).
- **Expanded detail (`plan-street-detail` in `src/planner.ts`):**
  - Duration, distance, elevation (`↗ 145 m · ↘ 130 m`).
  - Compact **Surface bar** (inline horizontal bar using muted neutral tones, echoing `.punct-bands` accessibility pattern with text labels: `84% paved · 14% compacted · 2% unpaved`).
  - **Route facts:** `62% cycleways & signed bike routes`, `4 traffic lights / stops` (shown only when non-null).
  - Standard save/bookmark button (`saved-journeys.ts`) works identically.
- **MapLibre rendering (`src/main.ts`):**
  - Reuses the existing `ITINERARY_SOURCE`, `itinerary-casing` (bold white casing), `itinerary-bike` (`BIKE_LEG_COLOUR = #3b5266`), `itinerary-origin`, and `itinerary-dest` layers — zero new MapLibre sources or tile re-parses.
  - Because `src/main.ts` already hides coloured rail bands when a journey is active in Plan, the neutral basemap streets and waterways stay crisp underneath the cycling route.
  - In `compare` mode, the BRouter bike route participates in `ITINERARY_ALT_SOURCE` and `drawAltLabels()` (distinct corridor callout e.g. `Cycle · 42 min`) automatically when a transit itinerary is selected, and switches to foreground when clicked.
- **Android UI path (`android/web/`):**
  - Today `android/web/main.ts` is an Explore-only prototype. Rather than duplicating `src/planner.ts` (4,870 lines) prematurely before offline transit exists, Phase 4 extracts the reusable bike planner controls (`src/planner-bike-controls.ts`) and MapLibre itinerary layer helper so `android/web/` mounts a compact **Offline Bike Plan** panel (picking origin/destination from bundled stations or long-press map pins) wired to `/api/bike-route` — and later plugs directly into the full shared `src/planner.ts` once offline transit milestones (`docs/android-offline.md` M3–M4) land.

---

## 6. Phased Milestones, Benchmarks & Verification Plan

### Phase 0: Spike & Benchmarks *(Go / No-Go Gate — no production edits)*

**Goal:** Validate latency, `.rd5` sizing, `keyValues` parity, and 4 GB Android memory before committing to full implementation.

1. **Web / Server spike:**
   - Run `brouter-server` `1.7.10` locally in Docker (`linux/arm64` or host arch) with Germany `.rd5` tiles (`E5_N50`, `E10_N50`, `E5_N45`, `E10_N45`, `E5_N55`, `E10_N55`, `E15_N50`).
   - Record exact byte sizes on disk for core (2 tiles) vs. full Germany (6–7 tiles).
   - Verify whether `GET /brouter?...&profile:avoid_signals=1` reliably overrides `---context:global` variables without cross-request cache pollution; if not, confirm static 144-profile pre-compilation works cleanly.
   - Benchmark **cold** (first query after boot) and **warm** (p50 / p95 / max over 20 runs) latency + peak RSS for:
     - **5 km urban** (Hannover / Hamburg / Berlin) — `avoidSignals=normal` vs `avoid`
     - **25 km regional commute** — all 4 presets × `avoidSignals` × `avoidHills`
     - **100 km inter-city** — `commute`, `road`, `gravel` × `avoidSignals` × `avoidHills`
   - Test atomic `.rd5` file replacement (`mv`) against a running `brouter-server` to determine whether live swap works or a graceful container restart is needed.
2. **Android spike (throwaway branch):**
   - Add `brouter-core:1.7.10` to `android/app/build.gradle.kts` (JDK 17 / Gradle 8.9); confirm `:app:assembleDebug` and `:app:lintDebug` pass cleanly and measure APK size delta.
   - Run the same 5 / 25 / 100 km routes inside `MainActivity` against a pushed `E5_N50.rd5` in `filesDir/brouter/segments4/` on a KVM emulator / 4 GB phone while MapLibre WebView is active.
   - Measure cold-start delta, peak JVM heap & WebView PSS (`dumpsys meminfo`), route latency, and `engine.terminate()` cancellation latency.
   - Compare output geometry & totals against `brouter-server` on the same `.rd5` tile.

**Phase 0 Exit Criteria:**
- Warm p95 latency meets targets: 5 km ≤ 300 ms (server) / ≤ 500 ms (Android); 25 km ≤ 1.0 s / ≤ 1.5 s; 100 km ≤ 4.0 s / ≤ 5.0 s (or distance cap adjusted based on measured numbers).
- `avoidSignals=avoid` measurably reduces signalized intersections on urban test pairs without pathological detours (> 35% distance blowup) or > 2× latency regression.
- Zero WebView OOM crashes on a 4 GB memory profile during 10 sequential bike queries.
- Confirmed parity between `brouter-server` and `brouter-core`.

---

### Phase 1: Shared Schema, Curated MIT `.brf` Templates & Parity Suite

**Deliverables:**
- `shared/bike-routing.ts` (types, defaults, validation, URL codec, BRouter `messages` summarizer).
- `shared/brouter/PROVENANCE.md`, `lookups.dat`, `bike-profiles.json`, and 4 curated MIT `.brf` templates (`everyline-commute.brf`, `everyline-shortest.brf`, `everyline-road.brf`, `everyline-gravel.brf`).
- `shared/brouter/fixtures/option-cases.json` and `route-cases.json`.
- Unit tests (`shared/bike-routing.test.ts`) wired into `npm test`.

**Exit Criteria:**
- `npm test`, `npm run typecheck`, `npm run lint` pass.
- All 4 presets and all override combinations produce distinct, sensible routes on the 8 German fixture corridors (inspected manually on a map):
  - `commute` vs `shortest` favours bike lanes/cycleways over busy arterial shortcuts.
  - `road` stays on paved surfaces; `gravel` actively picks compacted/gravel tracks.
  - `avoidSignals=avoid` routes around dense signalized arterials.
  - `avoidHills=avoid` avoids steep climbs on hilly fixtures (e.g. Harz / Weserbergland / Stuttgart).

---

### Phase 2: Web Backend (Bike Routing Proxy + `brouter-server` Sidecar) & `.rd5` Refresh

**Deliverables:**
- `proxy/bike-route.ts` (validation, bbox/distance cap, rate limiter, concurrency gate, LRU cache, BRouter HTTP client, `messages` summarizer) exposed either as a standalone bike-routing proxy service (recommended, keeping routing isolated from `proxy/server.ts`) or mounted alongside `proxy/server.ts` (`GET /bike-route`, `/healthz` field).
- `proxy/bike-route.test.ts` covering: invalid coords, out-of-coverage bbox (`422`), distance cap (`422`), enum injection/arbitrary profile attempts (`400`), rate limiting (`429`), timeout & client-disconnect abort (`504`/`502`), cache hit/miss, CORS origin rejection.
- Sidecar `brouter-server` container spec & weekly `.rd5` sync/verify script + runbook.
- Staging deploy & smoke test before production rollout.

**Exit Criteria:**
- Staging `GET /bike-route` passes smoke & load tests (concurrent 25 km queries stay under p95 budget; existing `/disruptions` and `/timetables/` latency on `rail-api.lemke.dev` unaffected).
- Zero unvalidated inputs reach `brouter-server`; `brouter-server` port is unreachable from outside the Docker network.

---

### Phase 3: Web Map & Planner UI Integration (MVP Web)

**Deliverables:**
- `src/bike-routing.ts` (client seam reading `VITE_BIKE_API_URL`, calling `GET /bike-route`, normalizing to `Itinerary`).
- `src/planner-bike-controls.ts` (reusable preset chips + Customize disclosure).
- Integration in:
  - `src/routing.ts` (parallel BRouter dispatch for `bike` and `compare`; skip Transitous in `bike` mode; `directModes=WALK` in `compare` mode; `journeyIdentity` + cache key).
  - `src/planner.ts` (show cycling style controls only in `bike`/`compare`; render distance, ascent/descent, surface breakdown, cycleway share, and error states).
  - `src/state.ts` (`bpreset`, `bsurface`, `broutes`, `bsignals`, `bhills` URL round-trip).
  - `src/saved-journeys.ts`, `src/recents.ts`, `src/plan-failure.ts`, `src/strings.ts`.
  - `src/main.ts` & `src/ui.ts` (MapLibre rendering reuse + BRouter/ODbL attribution).
- Feature flag / safe rollout: if `VITE_BIKE_API_URL` is explicitly disabled, fall back gracefully to existing Transitous behavior in `bike` mode with cycling-style controls hidden.

**Verification & Exit Criteria:**
- Unit tests: `src/state.test.ts`, `src/routing.test.ts`, `src/saved-journeys.test.ts`, `src/plan-failure.test.ts`, `src/bike-routing.test.ts`.
- Playwright `e2e/` tests covering:
  - Switching `Transit → Bike → Compare → Explore` without losing endpoints or breaking rail filters.
  - Changing presets (`Commute → Gravel`) and toggling `Avoid traffic lights & stops` updates URL, re-fetches route, and updates summary metadata.
  - Reloading a shared `?travel=bike&bpreset=gravel&bhills=avoid` URL restores exact controls and drawn route.
  - BRouter error in `compare` mode still displays transit itineraries + honest inline bike error.
  - Desktop (288 px Plan card) and mobile (390×844 bottom sheet) before/after visual review with 44 px touch targets and keyboard focus accessibility.

---

### Phase 4: Android Offline Integration

**Deliverables:**
- `android/app/build.gradle.kts` & `android/settings.gradle.kts`: pinned `brouter-core` (with verified checksums or vendored module) + Gradle unit test suite (`BikeRoutingSchemaTest.kt`, `BRouterTrackSummarizerTest.kt`, `EmbeddedBRouterParityTest.kt`).
- `android/app/src/main/java/maps/everyline/offline/routing/`:
  - `BikeRoutingEngine.kt`, `EmbeddedBRouterEngine.kt`, `BikeProfileResolver.kt`, `BRouterTrackSummarizer.kt`, `Rd5PackStore.kt`.
- `MainActivity.kt`: intercept `/api/bike-route`, `/api/bike-coverage`, and cancellation signal; add SAF `.rd5` pack import action (keeping **zero `INTERNET` permission**).
- `android/prepare-assets.sh` & `android/vite.config.ts`: bundle `shared/brouter/` templates + configure `BIKE_API_URL = 'https://appassets.androidplatform.net/api'`.
- `android/web/`: mount offline Bike Plan panel reusing `src/bike-routing.ts`, `src/planner-bike-controls.ts`, and MapLibre `ITINERARY_SOURCE` layers; show missing-region notice when `.rd5` coverage is absent; include ODbL + BRouter attribution in `AttributionControl`.
- Extend `android/e2e/offline.mjs` to push a regional `.rd5`, assert no `INTERNET` permission in APK manifest, plan an offline bike route in airplane mode, switch presets (`Commute → Gravel`), toggle `Avoid signals`, verify route renders on MapLibre, and verify selection survives force-stop.

**Exit Criteria:**
- `gradle -p android :app:testDebugUnitTest :app:assembleDebug :app:lintDebug` passes.
- `android/e2e/offline.mjs` passes in airplane mode on KVM emulator / target device.
- Parity test confirms identical routes between Android `brouter-core` and web `brouter-server` on frozen `.rd5` fixtures.
- Memory, APK size, and latency budgets from §4.4 met.

---

### Phase 5: Optional Follow-Ups (Post-MVP)

- **Alternative bike routes (`alternativeidx=1`):** Add an optional second corridor when Phase 0/3 latency shows headroom, rendered via existing `ITINERARY_ALT_SOURCE` callouts.
- **Surface-highlighted route overlay:** Subdivide the rendered bike GeoJSON into paved vs. gravel/unpaved segments (subtle solid vs. dashed styling in `--bike-colour`, zero extra tile parses).
- **Optional `IBRouterService.aidl` provider on Android:** Advanced toggle for power users with pre-installed BRouter `.rd5` folders.
- **Self-built `.rd5` pipeline:** Automated `MapCreator` build from Everyline's existing Geofabrik extract if upstream `brouter.de` tiles ever lag or become unavailable.

---

## 7. Key Risks & Mitigations

| Risk | Severity | Mitigation |
| --- | --- | --- |
| **Slow long-distance / high-penalty BRouter queries** (no CH; `avoidSignals` + `avoidHills` widens A* search) | High | Phase 0 latency matrix across 5/25/100 km; enforce 150 km straight-line cap, 8–10 s `maxRunningTime`, concurrency semaphore (max 4), and 5-decimal LRU cache on proxy; cancel stale queries on Android via `engine.terminate()`. |
| **Profile override caching or behavior mismatch** between `brouter-server` (`profile:k=v`) and `brouter-core` (`rc.keyValues`) | Medium | Test explicitly in Phase 0; maintain automated parity suite (`route-cases.json`); pre-compile static 144-profile matrix as clean fallback if `brouter-server` caches unkeyed overrides. |
| **WebView + `brouter-core` OOM on 4 GB Android phones** | High | WebView renders in a separate process, while `brouter-core` stays in app JVM; cap `RoutingContext.memoryclass`, enforce single-flight serialized executor, lazy-init on first bike query, stress-test 10 consecutive routes in Phase 0 & 4. |
| **APK bloat from `.rd5` data (~760 MB for full Germany)** | High | Never bundle `.rd5` in release APK; store externally in `filesDir/brouter/segments4/` as optional regional packs (matching `docs/android-offline.md`) with clear missing-coverage UI and offline SAF import. |
| **License contamination in `.brf` profiles** | High | Derive templates solely from MIT `abrensch/brouter` profiles; prohibit copying third-party non-MIT `.brf` files; track origin in `shared/brouter/PROVENANCE.md`. |
| **Public backend abuse / DoS against the bike routing proxy** | Medium | No arbitrary `.brf` uploads; strict enum + bbox + distance validation; per-IP rate limiting; isolated service or concurrency pool so `/disruptions` and `/timetables/` cannot be starved. |
| **Upstream `brouter.de` `.rd5` outage or format drift** | Low–Med | Pin `lookups.dat` alongside `.rd5` sync; verify checksums/smoke-route before atomic swap; keep last good tiles on failure; keep `MapCreator` self-build documented as Phase 5 escape hatch. |
| **Stale `directModes=BIKE` duplication in Compare mode** | Low | Omit `BIKE` from Transitous `directModes` when `travelMode === 'compare'` and BRouter is enabled; never silently swap in unparameterized Transitous routes when custom bike options are active. |
