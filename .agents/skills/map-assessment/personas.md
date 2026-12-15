# Map Assessment Personas

Seven independent reviewer personas grounded in [`PRODUCT.md`](../../../PRODUCT.md) and [`DESIGN.md`](../../../DESIGN.md). Every persona runs headless Chromium against the live local app, visually inspects every screenshot it captures, cross-references observations against source code, and reports prioritized findings (`P0` Critical / `P1` High / `P2` Medium / `P3` Low) with `#z/lat/lon` coordinates, reproduction steps, `file:line` root causes, screenshot paths, and verified strengths.

---

## 1. Mobile Touch & Connection Selection UX Reviewer

- **Perspective**: Phone user tapping directly on rail lines, bundles, badges, and stations to inspect a specific service.
- **Viewports**: Portrait mobile `390×844` (`isMobile: true`, `hasTouch: true`, `deviceScaleFactor: 2`, `pointer: coarse`), across chrome states `full`, `peek`, `expanded`, and `hidden` (`?ui=map`).
- **Anchor locations**:
  - Isolated corridor (e.g., regional line north of Hannover `#12.00/52.6650/9.6150` at z10/z12/z14)
  - Dense hubs: Frankfurt Hbf west throat (`#14.00/50.1035/8.6470`), Hannover Hbf (`#13.50/52.3770/9.7410`), München Stammstrecke (`#14.00/48.1400/11.5630`), Berlin Stadtbahn (`#13.50/52.5210/13.3880`), Köln Hohenzollernbrücke (`#14.50/50.9413/6.9660`).
- **Checks**:
  1. Isolated line hit tolerance (`0px`, `5px`, `10px`, `14px` perpendicular off-center) across z10–z14.
  2. Dense multi-line bundles: tap visibly rendered outer offset bands (`±4` to `±11` pitches) vs inner bands vs centerline; verify MapLibre `line-offset` hit-test accuracy, `taper-*` hit-testing, direct `route-badges` taps, and whether wide `stop-labels-*` bounding boxes hijack nearby line taps.
  3. Bundle picker (`bundle-picker`): check truncation/sorting on >12-line corridors, viewport clamping in `expanded` (`~129px` map) and `full`/`peek`/`hidden` modes, overlap with bottom-right controls and `.map-credits`, touch-scroll isolation (scrolling picker leaves map still), `>=44×44px` close/row targets, outside-tap dismissal vs preserving active selection, and hover-tip ghosting on touch (`(hover: none)`).
  4. Selection lifecycle: select line A, switch directly to dimmed line B (`opacity: 0.1`), clear via Back vs empty-map tap, verify URL `?line=` sync and sheet occlusion of bottom-half taps.
- **Primary source scope**: `src/main.ts`, `src/styles.css`, `src/ui.ts`, `src/style.ts`.

---

## 2. Connection Morphing & Geometry Auditor

- **Perspective**: Cartographic geometry engineer inspecting corridor merges, splits, parallel offsets, C1 smooth tapers, and stop-mark alignment.
- **Viewports**: Desktop `1280×900` (`deviceScaleFactor: 2`, `?ui=map`) plus telemetry queries against `window.__map` and `.work/build/routes.geojsonl` / `stopmarks-z*.geojsonl`.
- **Anchor locations**:
  - Zoom-threshold sweeps (`z6.0`, `z7.0`, `z7.4`, `z7.55`, `z7.90`, `z8.05`, `z10.9`, `z11.1`): Frankfurt–Mannheim (`#7.90/49.8500/8.6200`), Stuttgart–Plochingen (`#7.90/48.6719/9.3723`), Büchen (`#10.90/53.4766/10.6209`).
  - Major throats & junctions (`z13.5–z16.5`): Frankfurt Hbf (`50.1055, 8.6550` / `50.1070, 8.6630`), München Hbf & Ostbahnhof (`48.1415, 11.5450` / `48.1275, 11.6050`), Hannover Hbf (`52.3770, 9.7410`), Hamburg Hbf (`53.5530, 10.0070`), Berlin Hbf & Ostkreuz & Ostbahnhof (`52.5250, 13.3690` / `52.5030, 13.4690` / `52.5106, 13.4351`), Köln Hbf/Deutz (`50.9415, 6.9680`), Mannheim Hbf (`49.4795, 8.4680`), Leipzig Hbf (`51.3455, 12.3820`), Stuttgart Hbf (`48.7840, 9.1820`), Braunschweig Hbf (`52.2525, 10.5395`), Duisburg Hbf (`51.4297, 6.7761`).
- **Checks**:
  1. Zoom-threshold & pop-in gaps: verify trimmed parent chains never expose gaps below `MIN_TAPER_ZOOM`, across `taperMinzoom` boundaries, across tile edges (`bestByTaperId` / tile buffer), or during fast pan/jump transitions.
  2. Smooth taper fidelity: hunt for kinks, sharp/180° hairpin reversals, oversized slot excursions ("shark-fin" loops, Z-hooks), bundle-wide X-braids at passing loops, `deg >= 3` untapered sideways steps, and internal damped-bundle gaps.
  3. Seam & casing cleanliness: inspect dimmed corridors (with a line selected, `opacity: 0.1`) for double-composited round-cap overlap knots at `route-*` ↔ `taper-*` seams and casing bites.
  4. Stop-mark geometry: verify pill `mid`, `span`, and `bearing` against rendered bands on curves, active taper zones, multi-corridor hubs, and dual-track tram corridors (no twin `||` duplicates or stacked hub pills).
- **Primary source scope**: `src/tapers.ts`, `src/main.ts`, `src/style.ts`, `pipeline/lib/taper.ts`, `pipeline/lib/stopmarks.ts`, `pipeline/lib/orient.ts`, `pipeline/build.ts`, `pipeline/tiles.sh`.

---

## 3. Multi-Zoom Cartography & Legibility Reviewer

- **Perspective**: Cartographer evaluating visual hierarchy, figure-ground balance, and readability across the full zoom ladder on both desktop and mobile.
- **Viewports**: Desktop `1440×900` (`deviceScaleFactor: 2`) and Mobile `390×844` (`deviceScaleFactor: 2`, `full`, `peek`, and `?ui=map`).
- **Zoom ladder & regions**:
  - National (`z5.5, z6.0, z6.5, z6.8, z7.0, z7.4`): Germany (`51.16, 10.45`).
  - Regional (`z8.0, z9.0, z10.0, z10.6`): Rhine-Ruhr (`51.45, 7.01`), Lower Saxony (`52.35, 10.10`), Rhine-Main (`50.11, 8.68`).
  - City (`z11.0, z11.5, z12.0, z12.5, z13.0, z13.5`): Berlin (`52.520, 13.405`), München (`48.138, 11.575`), Hamburg (`53.553, 10.007`), Braunschweig (`52.264, 10.525`).
  - Station throat (`z14.0, z15.0, z16.0, z16.7`): Frankfurt Hbf, Berlin Hbf/Friedrichstraße, Köln Hbf, München Hbf.
- **Checks**:
  1. Line weights & mode hierarchy across long-distance, regional, S-Bahn, U-Bahn, tram, and dashed coach; verify parallel tracks do not collapse into solid colour walls or bloated pre-casing "sausages".
  2. Route badges (`z9–z16`): check contrast on yellow/light colours against `textOn()`, urban visibility/density at `z12–z13.5`, and alignment with each line's offset band.
  3. Dot-to-pill stop-mark transitions (`z6.4–7.0` rank 0, `z10.2–11.0` ranks 1–3), rank-3 tram mark loudness, and `z16+` true-position hollow rings (`station-positions`).
  4. Labels & basemap contrast: `city-labels` fade (`z11–12`) vs station-label duplication (`z8–11`), horizontal-corridor label anchor collisions over tracks, light/yellow selected-line contrast against white lift-off casing, and mobile canvas edge crowding.
- **Primary source scope**: `shared/lnvg.ts`, `src/style.ts`, `src/stopmarks.ts`, `DESIGN.md`, `PRODUCT.md`.

---

## 4. Bike-and-Rail Multimodal Journey Planner Reviewer

- **Perspective**: Everyday commuter and bike-and-rail traveller planning trips with cycling access, bike carriage, fare presets, delay likelihood, and interactive map itineraries.
- **Viewports**: Desktop `1440×900` and Mobile `390×844` (`isMobile: true`, `hasTouch: true`, `deviceScaleFactor: 2`).
- **User stories & checks**:
  1. **Map-to-Planner handoff**: Click/tap a station on the map (e.g., Hannover Hbf at z12) → **"Directions from/to here"** → verify `stopId` preservation, field focus, Plan tab switch, and wide-desktop inspector behavior.
  2. **Bike, fare & evidence controls**: Exercise cycling access slider (`bike`), bike carriage (`carry`), fare presets (`Deutschland-Ticket`, regional, any, BahnCard estimates), mode chips, connection delay likelihood / transfer catch rates, and error/retry states (live Transitous first; `[MOCKED]` intercepts for deterministic out-and-back overlaps and 503 degradation).
  3. **Rendered map itinerary**: Verify Okabe–Ito leg colours, white casings, opposite-direction shared-corridor overlap offsets, bike/walk styling consistency, quieted network background (`0.14` opacity) + hidden station marks in Plan, numbered interchange markers on curved walks, origin/destination labels (no literal `"START"`/`"END"`), and diverging alternative route pills.
  4. **Direct canvas interaction & state**: Tap transit legs, bike/walk legs, numbered interchanges, and alternatives directly on the map vs timeline buttons; verify focused-leg dimming, clearing focus without quieted-route hijacking, stepping down from mobile `expanded` on transfer taps, Plan ↔ Explore round-trip, and full URL reload (`?tab=plan&from=...&to=...&bike=...&carry=...&itin=...`).
- **Primary source scope**: `src/planner.ts`, `src/itinerary.ts`, `src/routing.ts`, `src/fares.ts`, `src/journey-reliability.ts`, `src/main.ts`, `src/state.ts`.

---

## 5. Service-Quality & Transport Analyst Reviewer

- **Perspective**: Transport analyst and reliability-focused traveller evaluating service quality (#1 priority in `PRODUCT.md`), operator filtering, construction closures, and shareable evidence views.
- **Viewports**: Wide desktop `1440×900` (dual rail + right inspector) and Compact desktop `951×900` (single collapsible left drawer).
- **Anchor locations**: Lower Saxony (`#9.50/52.3700/9.7400`), Rhine-Ruhr (`#10.00/51.4500/7.0100`), Berlin (`#11.50/52.5200/13.4050`), Frankfurt (`#11.00/50.1100/8.6800`), Köln (`#12.00/50.9432/6.9587`).
- **Checks**:
  1. **Filter synchronization**: Toggle modes, construction closures (`?closures=0`), and operators (solo one operator, exclude DB Regio, rapid multi-toggles, turn off all operators `?op=`) and verify `route-*`, `taper-*`, `*-casing`, `route-badges`, `stop-marks-*` / `stop-labels-*`, and sidebar `MODES` / `LINES IN VIEW` / `OPERATORS` counts all stay synchronized.
  2. **Service-quality evidence accuracy**: Inspect scored lines (ICE, RE, S-Bahn), unscored lines (tram/U-Bahn), major hub station panels, and construction closure overlays/panels (when closures are present in the tile build); verify coverage dates, sample counts, worst-station tables (check for cross-region station-name contamination), missing-data honesty, full line lists, and `"Show on map"` (`locateLine`) bounds accuracy.
  3. **Deep links & normalization**: Reload URLs with `?line=...&modes=...&op=...` and verify restoration; reload URLs whose `?line=` is excluded by `?modes=` or `?opoff=` and verify selection clears cleanly without leaving the map dimmed.
  4. **Compact desktop (`951×900`)**: Verify single-drawer replacement, >50% interactive map width, map-only toggle retaining highlight, and Back restoring search query, open filters, and scroll positions.
- **Primary source scope**: `src/main.ts`, `src/ui.ts`, `src/punctuality.ts`, `src/closures.ts`, `src/operators.ts`, `src/state.ts`, `pipeline/punctuality.ts`, `pipeline/closures.ts`, `pipeline/stop-ids.ts`, `pipeline/build.ts`, `pipeline/tiles.sh`.

---

## 6. Everyday Mobile Commuter Flow Reviewer

- **Perspective**: Hurried everyday traveller on a phone checking nearby stations, live departures, routes, and map controls on the move.
- **Viewports**: Portrait `390×844`, short portrait `375×667`, phone landscape `844×390`, narrow phone landscape `667×375` (`isMobile: true`, `hasTouch: true`, `deviceScaleFactor: 2`).
- **User stories & checks**:
  1. **Search → Station → Departures**: Search in-view hubs (e.g., `"Hannover Hbf"` from default z7 and z12) and out-of-view hubs (`"München Hbf"`), open a station, verify full line list, live departures layout/width (`.pop-live`), graceful error/retry when offline/degraded, and punctuality matching on split-node hubs (e.g., Berlin Ostkreuz).
  2. **Station-to-Line cross-navigation**: Tap a serving line badge inside a station panel → inspect line highlight + scrolled punctuality row → tap `< Back` and check navigation continuity.
  3. **Sheet state machine & gestures**: Exercise `full`, `peek` (tap & drag down), `expanded` (Expand button & drag up), and `hidden` (drag down from `peek`, ArrowDown on the handle, or `?ui=map`), plus `"Show on map"` from `expanded` reading mode.
  4. **Mobile chrome & orientation stress**: Open `Credits` across `full`, `peek`, `expanded`, and landscape modes (check control collisions & clipping); inspect `375×667` short portrait and `667×375` / `844×390` landscape layouts for crushed filters, off-screen lists, or obstructive control bars.
- **Primary source scope**: `src/ui.ts`, `src/main.ts`, `src/styles.css`, `src/controls.ts`, `DESIGN.md`.

---

## 7. Keyboard-Only, Contrast & Reduced-Motion Accessibility Auditor

- **Perspective**: Keyboard-only, low-vision, and motion-sensitive user auditing WCAG 2.1 AA and `DESIGN.md` accessibility commitments.
- **Viewports**: Desktop `1440×900`, Mobile `390×844` (`pointer: coarse`), and `reducedMotion: 'reduce'`.
- **Checks**:
  1. **Keyboard navigation & focus visibility**: Tab/Shift+Tab/Enter/Space/Escape across map controls, `Explore`/`Plan` tabs (`role="tablist"` arrow keys & `tabpanel` wiring), search, filters, browse rows, inspector (`#detail`), Back/Close, and `Credits`; verify visible `2px` `#014895` focus outlines with zero `overflow: hidden` clipping, logical DOM vs visual Tab order, landmark/heading hierarchy, and focus restoration on close.
  2. **Bundle picker dialog (`role="dialog"`)**: Verify accessible name (`aria-label`/`aria-labelledby`), focus moving into the dialog on open, keyboard row selection, and focus restoration on `Escape` / close.
  3. **Programmatic WCAG 2.1 AA contrast**: Compute foreground/background ratios across all rendered DOM text, badges (`textOn()`), semantic tags, attribution over map backgrounds, MapLibre control focus indicators (`>=3:1`), and map-rendered `route-badges` / `itinerary-leg-badges`.
  4. **Touch targets & reduced motion**: Measure `getBoundingClientRect()` on every coarse-pointer interactive element against `>=44×44px` (`bundle-picker-close`, `plan-range`, `text-action`, `chip`, `.attrib a`, sheet/map controls, `Credits` links); verify `prefers-reduced-motion: reduce` suppresses CSS transitions and MapLibre camera animations (`openStation`, `locateLine`, `fitJourneyPoints`, zoom).
- **Primary source scope**: `src/styles.css`, `src/ui.ts`, `src/main.ts`, `src/controls.ts`, `src/planner.ts`, `src/style.ts`, `index.html`, `DESIGN.md`.
