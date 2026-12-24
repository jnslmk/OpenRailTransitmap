# Live vehicle positions on the map

Research date: 2026-12-18

## Answer

Start with an opt-in overlay of **estimated positions** for regional rail, S-Bahn and long-distance rail in a small viewport. Transitous supplies stop-to-stop shapes and times. The browser can animate along those shapes between refreshes. Long-distance estimates need a lower-precision display when the timing points are far apart. Add **reported positions** where a provider publishes fresh coordinates and the trip can be identified. Germany-wide coordinate coverage is unverified. [MOTIS map trips API](https://github.com/motis-project/motis/blob/v2.11.4/openapi.yaml#L3044-L3139), [GTFS Realtime reference](https://gtfs.org/documentation/realtime/reference/#vehicleposition)

## Evidence

| Position source | What the map can show | Evidence |
| --- | --- | --- |
| Reported coordinates | Last reported position and its age. Use “GPS” only where the provider confirms how it measures positions. | GTFS-RT `VehiclePosition.position` can carry coordinates, and the entity can carry a measurement timestamp. [GTFS Realtime reference](https://gtfs.org/documentation/realtime/reference/#vehicleposition) |
| Real-time stop times | An estimate between the departure from the previous stop and the expected arrival at the next. | MOTIS provides times and a segment polyline. Its `realTime` flag refers to the departure or arrival. gtfs.de publishes trip updates and service alerts. A checked gtfs.de snapshot from 2026-12-17 18:05:14 UTC contained 87,577 trip updates, 381 alerts and zero vehicle-position entities. Deutsche Bahn’s data-stream documentation describes operational updates and leaves coordinate coverage unverified here. [MOTIS segment schema](https://github.com/motis-project/motis/blob/v2.11.4/openapi.yaml#L4684-L4729), [gtfs.de feed](https://gtfs.de/en/realtime/), [Snapshot provenance](construction-notices.md), [DB data streams](https://developer-docs.deutschebahn.com/doku/datenstroeme/stroeme-gtfs-10582270) |
| Scheduled stop times | A timetable estimate that can remain available as an explicit option. | MOTIS also returns scheduled departure and arrival. A timetable alone cannot establish whether the vehicle is running. [MOTIS segment schema](https://github.com/motis-project/motis/blob/v2.11.4/openapi.yaml#L4684-L4729) |

### Hannover check

One `/api/v6/map/trips` request returned HTTP 200 from MOTIS v2.11.4 at 09:51:50 UTC. Bounds were 52.30,9.62 to 52.44,9.83, zoom 12, precision 5, and the time window was 09:50:49–09:53:49 UTC. The response took 0.89 seconds and transferred 283 kB gzipped (985 kB decoded). It advertised wildcard CORS.

- 669 segments had polylines. Of these, 286 were rail and 214 of those had real-time stop timing. At the response timestamp, 114 rail segments had traversal windows containing that time, 88 with real-time timing. These are segment counts. They do not measure unique vehicles or positional accuracy.

| Pilot mode | Segments with real-time timing | Time between segment endpoints |
| --- | ---: | ---: |
| Regional rail | 4 of 5 | 4–13 min |
| S-Bahn | 12 of 13 | 2–9 min |
| Long-distance rail, including high-speed | 21 of 25 | 30–361 min |

- Long-distance example: ICE 1088 had 161 minutes between the Nürnberg Hbf and Hannover Hauptbahnhof timing points. Interpolating over a gap of that size assumes an average speed across the whole segment. A fresh ETA at either end can still leave the position highly uncertain.
- All 669 trip entries lacked `routeShortName`. Some regional `displayName` values resembled the line reference, such as RE60. For ICE, it carried train numbers such as ICE 1088. The documented v6 query has no mode parameter, so dropping buses and coaches client-side still transfers those segments. [MOTIS endpoint and trip schemas](https://github.com/motis-project/motis/blob/v2.11.4/openapi.yaml)
- At this sample size, a 60-second refresh would transfer about 17 MB per viewer-hour before reuse or caching. This is a single sample with a smaller bounding box than the 2026-08-17 probe. It establishes neither typical demand nor nationwide coverage. [Earlier probe](live-data.md#2-trains-moving-along-the-lines--apiv1maptrips)

## Proposed pilot

1. **Render on the trip shape.** Fetch through the existing Transitous request wrapper. Use distance along the segment shape and the two stop times for the estimate. Keep a marker at the stop when arrival and next departure establish a dwell. Cull inactive markers on a successful refresh and expire estimates when usable timing goes stale. Deduplicate overlapping segments per feed trip before rendering. Use a separate MapLibre overlay, leaving the static network independent of live requests. [Request wrapper](../src/live.ts), [MapLibre source setup](../src/main.ts), [GTFS-RT freshness guidance](https://gtfs.org/documentation/realtime/best-practices/)
2. **Skip long segments.** The overlay shows a capsule only when the available timing points are at most 20 minutes apart. Wider ICE and IC samples would help assess where that limit leaves gaps.
3. **Verify line identity before snapping.** The map’s OSM geometry can be offset into parallel service bands. For selected-line mode, match direction and ordered stops with mapped Transitous stop IDs, plus service name and mode where useful. Fetch trip details only where needed and cache them. If the match is ambiguous, omit the marker from the selected-line view. A diverted train or an offset bundle can make proximity alone misleading. Check RE50, a shared Hannover S-Bahn corridor, and ICE and IC services. Verify that a long-distance train number alone does not trigger a line match. [Line offsets](../src/style.ts), [Existing service matching](../src/timetable.ts), [Stop-ID mapping](live-data.md#matching-a-map-station-to-a-motis-stop--not-the-freebie-it-looked-like)
4. **Bound request volume.** Offer the overlay at city zoom with a viewport-size cap, refresh about once a minute only while enabled and visible, reuse the fetched area during nearby pans, and animate locally. Transitous accepts browser `Referer` with published contact information and requires visible source attribution. Coordinate sustained polling with Transitous before rollout. A shared cache is an option if measured demand warrants it. [Transitous usage policy](https://transitous.org/api/)

Before release, measure transfer sizes and match rates across several time windows, verify the displayed path against the map on shared tracks and known diversions, and find an operator feed with documented coordinate provenance for a reported-position pilot. The Hannover check verifies the API response only. It does not measure how close the estimated marker is to a vehicle.

## Tram coverage

At 12:15:43 UTC on 2026-12-18, the overlay algorithm produced these estimates from one Transitous response per city. Each query used a city bounding box, zoom 12 and a three-minute window from one minute before the sample time. The counts cover that snapshot and those bounds. Multiple feeds can describe the same trip. [MOTIS map trips API](https://github.com/motis-project/motis/blob/v2.11.4/openapi.yaml#L3044-L3139), [Transitous sources](https://transitous.org/sources/)

| City | Estimates from live stop times | Timetable estimates |
| --- | ---: | ---: |
| Braunschweig | 0 | 29 |
| Berlin | 132 | 0 |
| Dresden | 116 | 0 |
| Leipzig | 114 | 0 |
| München | 78 | 0 |
| Karlsruhe | 44 | 0 |

Hannover's Stadtbahn came back as `SUBWAY`, with live timing on 188 of 250 segments in its sample. The overlay reads `SUBWAY` as well as `TRAM` for tram positions, and shows a subway vehicle only where it matches a tram line the map draws, so U-Bahn trains stay off. [Transitous sources](https://transitous.org/sources/)

Braunschweig's Transitous response included 92 scheduled tram segments from the VBN feed. VRB's departure board did return live stop timing for BSVG, including a line 10 departure from Schloss scheduled at 12:16 UTC and estimated at 12:18:48 UTC. The EFA response allowed cross-origin access from `https://auskunft.vrb-online.de` when queried with the map's GitHub Pages origin. See the upstream check below for timing data already available through VBN. [VRB journey planner](https://auskunft.vrb-online.de/), [Schloss departure endpoint](https://bsvg.efa.de/vrbstd_relaunch/XML_DM_REQUEST?type_dm=stop&name_dm=Schloss&place_dm=Braunschweig&mode=direct&useRealtime=1&outputFormat=rapidJSON)

### Braunschweig upstream check

On 2026-12-18, the VBN GTFS Realtime snapshot at 12:25:30 UTC contained 14,522 trip updates. Of those, 27 trip IDs also appeared on Braunschweig tram segments in a Transitous map query for 12:25:48–12:28:48 UTC. For example, VBN trip `542965714` (line 2) carried stop delay updates, while Transitous returned Ludwigstraße → Schützenplatz as scheduled at 12:25–12:27 UTC. All 91 tram segments in that query had `realTime: false`. Matching the trip ID establishes overlap, while the cause of the missing live timing remains unverified. Transitous already configures VBN's static and realtime feeds and excludes BSVG from the duplicate DELFI timetable. [German feed configuration](https://github.com/public-transport/transitous/blob/main/feeds/de.json), [VBN realtime snapshot source](https://gtfsr.vbn.de/gtfsr_connect.bin), [MOTIS map trips API](https://github.com/motis-project/motis/blob/v2.11.4/openapi.yaml#L3044-L3139)

The VBN snapshot and the DELFI service-alert snapshot at 12:21:50 UTC contained zero GTFS Realtime `VehiclePosition` entities. The VRB departure monitor supplied stop timing. A public source of reported BSVG tram coordinates remains unverified. [DELFI service-alert source](https://stc.traines.eu/mirror/german-delfi-gtfs-rt/latest.original.gtfs-sa.pbf), [GTFS Realtime VehiclePosition reference](https://gtfs.org/documentation/realtime/reference/#vehicleposition)

Report the VBN overlap to the Transitous maintainers before adding another source. For a genuinely new realtime feed, the region configuration pairs the realtime entry with its static timetable by name. The provider's trip identifiers must also match the timetable. [Transitous realtime feed instructions](https://transitous.org/doc/#realtime-feeds), [Transitous contribution policy](https://github.com/public-transport/transitous/blob/main/AI_POLICY.md)
