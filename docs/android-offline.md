# Everyline Maps for Android

Proposed delivery plan against main at `5bd1eec`. Germany is the initial coverage area. Keep the web app shipping from the same repository.

**First-install promise.** Install the app, switch to airplane mode before opening it, search for a station, follow a line across Germany, and inspect its historical punctuality and dated construction restrictions. No account, prior visit or first-run download. Make full scheduled journeys possible with additional downloads.

## What travels with the user

| Availability | Capabilities | Limits shown to travellers |
| --- | --- | --- |
| Included in the app | Nationwide passenger network, basic geographic context, station and line search, calling services, mode and operator filters, line and station punctuality, construction snapshot and recent changes, map-only mode, recents and favourites | Show observation periods, sample coverage and construction build date. Missing evidence stays unknown. |
| Included after saving a trip | Complete itinerary, intermediate stops, scheduled times, change instructions, route geometry, walking and cycling legs, known bicycle rules and last received updates | Keep the original schedule separate from timestamped observations. A saved trip remains readable after timetable expiry or removal. |
| Optional downloads | Detailed regional streets and place search, local bus map, extended construction history, scheduled boards and line timetables, new route searches, walking and cycling directions | List geographic extent, modes, dates and installed size for each. Map detail and routing coverage are independent. |
| Connected enhancements | Current delays, cancellations, platform changes, disruptions, vehicle positions, lift status, refreshed journey checks and wider Transitous searches | When disconnected, stop polling and moving vehicles. Show the last observation with its time where useful. Never infer on-time operation or working lifts from silence. Booking links require connectivity. |

Keep Explore and Plan on the shared map. Accept existing Everyline URLs and generate them locally. Open available selections even if a linked journey needs another pack. Offer foreground location when permitted and a fix is available. Manual endpoints and map navigation always work. Keep saved data on the device, with individual deletion and an option to clear history.

A traveller who loses signal halfway through a trip should still see where to change, the scheduled connection and the route to the destination. If that connection is missed, search installed schedules from the interchange. Without coverage, show the saved trip and identify the missing area or date. Never present an incomplete search as proof there is no service.

## Architecture to prove first

Use a Kotlin Android host with the bundled Vite application and MapLibre GL JS in a WebView. This preserves the existing line bands, station symbols, filters, English interface and original station names, journey comparison and mobile sheet. Keep Android responsible for durable files, downloads, app links, location and eventually routing. Test this choice on a lower-memory phone before committing to it.

- Serve bundled code and versioned data from a local HTTPS origin using [WebViewAssetLoader](https://developer.android.com/develop/ui/views/layout/webapps/load-local-content). Keep executable assets in the app. Restrict native messages to trusted local content and open external links outside the WebView. Skip the web service worker on Android. [Today's worker](../public/sw.js) provides a fallback page.
- Extend the [PMTiles source](../src/tile-source.ts) with bounded random reads from installed archives. Prototype an intercepted local path with explicit offset and length, returning only requested bytes. Test concurrent reads, cancellation and renderer recreation. The current 40 MiB browser cache can evict data. It cannot guarantee coverage.
- Replace the remote OpenFreeMap source in [the style](../src/style.ts) with a locally generated, compatible overview of water, land, settlements and major roads. Keep it visible at high zoom when detailed streets are absent. Bundle glyph ranges, fonts, symbols, logos where licensed, credits and a text fallback. Generate extracts from permitted sources without crawling public tiles.
- Put local and remote providers behind the existing TypeScript interfaces for station lookup, timetables, route queries and live observations. Keep the web providers as defaults. In Android's offline-only mode issue zero external requests, including prefetches, update checks and third-party assets. In automatic mode render local results immediately and apply fresh observations only to confidently matched trips.
- If WebView cannot sustain the map on target hardware after profiling, prototype MapLibre Native against the same archives. Verify the line rendering, labels, selection and mobile interactions before choosing a rewrite.

## Build and update the data

1. Add a packaging job after the existing data build. Inventory the actual output, including lazy assets. Group rail.pmtiles, line registry and bounds, both keyed station indexes, per-line stop lists, punctuality index and shards, closure geometry, change records and diversions into a compatible release. Keep bus.pmtiles and its registry together. Use a request trace and a build-time dependency check to catch omissions.
2. Measure compressed download, installed bytes, peak update space and change between two nightly builds per component. [An earlier rail archive measured 74.7 MB](performance.md). That excludes the basemap and other assets. If size is a problem, simplify overview detail and move older history out first. Keep national line inspection and service evidence in the install.
3. Publish immutable, content-addressed files and a signed manifest with schema, minimum app version, dependency IDs, bounds, modes, source dates, validity, sizes, hashes, licences and attribution. Verify redistribution rights per source before shipping, including logos and schedule derivatives. Keep required notices available offline.
4. Use app-private persistent storage. Offer manual updates, optional Wi-Fi refresh via [WorkManager](https://developer.android.com/develop/background-work/background-tasks/persistent), pause/resume, removal and verified file import for devices without connectivity. Show required free space before downloading. Reuse unchanged files and fetch frequently changing evidence separately from geography.
5. Stage and verify dependencies, then atomically switch the active manifest. Pin open sessions to one generation. Recover from interruption, corruption or low storage with the previous complete set or bundled baseline. Preserve user data separately. Let users remove optional packs without breaking dependent features silently.

## Scheduled travel without a server

The [line timetable](../src/timetable.ts) currently reconstructs runs from online stop queries. [Saved journeys](../src/saved-journeys.ts) store summaries and query identity. Neither supplies a local timetable. Build one schedule dataset for boards, line views and routing.

- **Start with a regional pilot.** Use Niedersachsen and a corridor across its border. Extend the existing [GTFS ingestion](../pipeline/bus.ts) to compile licensed [schedule feeds](https://gtfs.org/documentation/schedule/reference/) off-device. Include stops, station groups, trips, sequences, pickup and drop-off rules, calendars, exceptions, transfers, route shapes and bicycle restrictions. Namespace feed IDs, deduplicate overlapping services and audit matches to map stations and lines. Report unresolved stops.
- **Ship boards before routing.** Build a stop/time index and a line/run index. Handle times beyond 24:00, Europe/Berlin daylight changes and the existing 03:00 line-view boundary separately from GTFS service dates. Show only scheduled information for valid dates. Keep expired history inspectable with a warning and block new searches outside validity.
- **Route between stops.** Test Nigiri first and compare Mobroute if needed, following the [routing alternatives assessment](research/routing-alternatives.md). Benchmark on-device routing with precomputed footpaths and minimum change times. Support departure and arrival searches, mode filters and multiple alternatives. Return the existing itinerary model for comparison, map highlighting and reliability evidence. Flag overlapping construction separately unless the timetable explicitly encodes the change.
- **Expand coverage.** Target a nationwide intercity and regional timetable plus adjoining local packs for buses, tram, U-Bahn, ferries and coach where available. Preserve through trips and shared transfer points across boundaries. Stitch compatible packs before searching. Test a route leaving and re-entering the selected area. Offer a combined Germany download once resource measurements support it.
- **Add door-to-door planning.** Compile regional walk and cycle graphs and a local address index. Search multiple access stations using independent cycling limits at each end. Respect paths, barriers and transfer times. Keep riding to a station separate from taking a bike aboard. Unknown carriage stays unknown. Without streets, allow station-to-station planning and avoid invented directions.

## Delivery gates

| Milestone | Evidence needed to proceed |
| --- | --- |
| 0. Feasibility | Build a standalone Android prototype with real tiles and local basemap. On a 4 GB phone measure cold start, first useful map, search latency, pan smoothness, peak memory and bytes. Proposed initial targets are a usable map within 5 seconds and local search results within 250 ms. Record actuals before setting release budgets. |
| 1. Offline explorer | On a fresh install with networking blocked, inspect previously unseen areas, scores and restrictions, switch filters, reopen a shared URL and restart the app. Verify zero external requests and no missing labels. |
| 2. Travel companion | Save a complete connected itinerary, kill the process, reboot offline and reopen every leg. Test legacy summary migration, revoked location permission, signal loss, interrupted updates, rollback and pack deletion. Keep existing connected planning available. |
| 3. Scheduled departures | Validate the pilot against fixed feed fixtures for overnight trips, holidays, clock changes, branches and expired data. Distinguish missing coverage from an empty board. |
| 4. Offline planner | Compare results against an independent reference using the same frozen feed. Check legal transfers, missed connections, arrival deadlines, cross-border journeys and unsupported modes. Measure query time and memory before national rollout. |
| 5. Full travel coverage | Verify a rural bike–bus–rail journey, accessible manual alternatives when street data is missing, and a nationwide trip after a week without signal. Publish measured pack sizes, coverage gaps and update policy. |

The first engineering task is the milestone 0 vertical slice. It should answer whether the existing renderer and the bundled national dataset fit the device budget before building a download manager or committing to a routing engine.
