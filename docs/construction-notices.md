# Can we show which trains a construction site changes?

Research, 17 December 2026

**Pilot [gtfs.de Realtime](https://gtfs.de/en/realtime/) for dated train alerts and skipped stops.**
For explicit detours, evaluate [DB OpenBoards](https://developers.deutschebahn.com/db-api-marketplace/apis/product/open-boards)
once public display rights are clear. Neither source established a link to an
InfraGO work ID or supplied a verified replacement path in this investigation.
Keep train observations separate from the [track plan](closures.md) until that link exists.

## What the public feed actually contained

I decoded one [GTFS-RT snapshot](https://realtime.gtfs.de/realtime-free.pb)
with header time **2026-12-17 18:05:14 UTC**. I matched each alert's
`informed_entity.trip` to its update by `trip_id` and `start_date`, then
looked up trip IDs in the [regional](https://gtfs.de/en/feeds/de_rv/) and
[long-distance](https://gtfs.de/en/feeds/de_fv/) schedules, both version
`latest-free-20261214`. Field numbers and enums follow the [official protobuf](https://gtfs.org/documentation/realtime/proto/).
The live URL rolls forward. Snapshot SHA-256 was
`6272ef8c70d0d827d1300bd3fda0d67cac983604f424dc135b305ec736865d13`.

| Observation | Result |
| --- | --- |
| Entire feed, all modes | 87,577 trip updates and 381 alerts |
| Alerts with cause `CONSTRUCTION` | 4, all with effect `UNKNOWN_EFFECT`. Three described repairs and one described construction. |
| Distinct trips named by those four | 34, including 8 regional and 26 long-distance. All 34 had an update for 17 December. |
| Of those 34, trips with at least one `SKIPPED` call | 7. Two marked every reported call skipped. Neither pattern proves a whole-train cancellation or its cause. |
| Across the full feed | 0 `DETOUR` alerts, 0 real-time Shape entities and 0 TripModifications |

This is a single observation, not a coverage estimate. The alerts identified
trains, but their selectors did not identify work sites. A coincident skipped
stop cannot by itself identify which construction caused it. The
[provider](https://gtfs.de/en/realtime/) publishes updates every ten seconds
under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) without a
completeness guarantee. Preserve attribution and account for share-alike
when distributing adaptations. Process once upstream and publish a small
timestamped extract, rather than having each browser fetch the national stream.

## Can we draw the diversion?

All 26 long-distance trips matched the [schedule with shapes](https://gtfs.de/en/feeds/de_fv_shapes/).
Their 25 distinct shape IDs all had coordinates in `shapes.txt`. The
[regional equivalent](https://gtfs.de/en/feeds/de_rv_shapes/) also advertises
shapes. The provider identifies the geometry as OSM-derived under ODbL 1.0.
These are scheduled paths. The current timetable may already incorporate the
works. A verified usual path requires an independent baseline, such as an
earlier schedule for the same service pattern.

[GTFS Realtime](https://gtfs.org/documentation/realtime/reference/) supports
replacement shapes and trip modifications, both experimental. Draw a solid
detour only with a verified path tied to that departure. If an alert explicitly
says `DETOUR` without geometry, show “Rerouted, path unknown”. Never infer a
path from stop coordinates. Forecast lateness and a scheduled increase in
journey duration also need separate labels.

## What DB can add

- **OpenBoards** is the strongest documented candidate for explicit effects.
  In [OpenAPI 1.0.3](https://developers.deutschebahn.com/db-api-marketplace/apis/product/open-boards/api/open-boards-v1),
  follow the departure's `messages` IDs into `messages.disruptions`. Check for
  `CONSTRUCTION` and `DETOUR` on the same message. Distinguish call-level
  `cancelled` from `journeyCancelled`. No route polyline or documented equivalence
  between `disruptionID` and InfraGO's closure ID was found. Query [station boards](https://developer-docs.deutschebahn.com/doku/apis/open_boards.html)
  by EVA or DHID for at most eight hours per window. The [free plan](https://developers.deutschebahn.com/db-api-marketplace/apis/product/open-boards)
  allows ten requests per second and requires registration. Its linked
  [station board terms, section IV](https://db.info/nutzungsbedingungen-web-bahnhofstafel)
  restrict other uses. Confirm permission for map display, caching and public
  exports before integration. Schema checked, no authenticated response sampled.
- [DB GTFS and GTFS-RT](https://developer-docs.deutschebahn.com/doku/datenstroeme/stroeme-gtfs-10582270)
  offer stable identifiers across DB Fernverkehr and Regio schedules and their
  updates, with a 24-hour realtime horizon and credentials required.
  [RiFahrt](https://developer-docs.deutschebahn.com/doku/datenstroeme/RiFahrt-13745610)
  supports up to 14 days ahead. Neither overview established detour geometry
  or open redistribution rights.
- [RIS::Disruptions](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-disruptions-transporteure)
  can identify affected journeys, lines, stations and regions from 22 hours
  before travel. DB restricts this paid product to approved sales partners.
  [RIS::Journeys](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-journeys-transporteure)
  adds stop changes, predictions and replacements under contract.
- [DB Verkehrslage](https://bauinfos.deutschebahn.com/) is useful for manual
  checks. Its [terms](https://verkehrslage.db.info/de/impressum) restrict reuse.
  [DELFI](https://www.delfi.de/de/leistungen-produkte/daten-dienste/) provides the
  timetable context. The [earlier Transitous probes](live-data.md) saw no
  alerts at Hannover. Neither finding establishes nationwide alert coverage.

## Proposed pilot

The local comparison matched 29, 30 and 33 of the 34 trip records against the
23 November, 30 November and 7 December archives, respectively. It matched by
operator, line, departure minute, endpoints and service date. No matched trip
retained its current trip ID. For example, the 23 November timetable included
Plochingen and Fischen on ICE 55; the 14 December timetable omitted both, and
the realtime update marked Sonthofen skipped. The construction alert did not
establish the cause of those individual changes or provide a diversion path.

Sample one corridor for a week, retaining feed version, service date, trip
ID, stop sequence, source, observation time and alert validity. Check known
diversions against operator notices. Measure explicit detour effects,
verified geometry and unambiguous work-site matches separately.

The current [TrainNotice](../shared/construction.ts) requires a usual path and a
specific change, keyed to a [closure snapshot](../pipeline/build.ts). The four
sampled alerts alone satisfy neither condition. Show them as train-level
advisories first. Only promote a notice when the departure, section, work
window and effect can be independently verified. A shared track alone keeps
the impact unknown.
