# Reference: Quervia

Research date 2026-12-23. Read at [`quervia/quervia@7a21e55`](https://github.com/quervia/quervia/tree/7a21e55). Gaps in this project were checked against `origin/main` at `7b24525`. They come from reading code, not from reproducing them in a browser.

## What it is

A free, non-commercial map and route planner for Germany: an Android app (with Android Auto) and a website. It covers search, bicycle, car and public transport with live delays. It runs only its own services: [MOTIS](https://github.com/motis-project/motis) for transit, GraphHopper for bike and car, Photon for search and Martin for tiles. Germany needs 32 GB RAM and about 250 GB SSD ([backend README](https://github.com/quervia/quervia/blob/7a21e55/backend/README.md)).

**Licence: AGPL-3.0.** This project is MIT. Take ideas from Quervia, not code.

## Worth adapting

All three are fixed, written for this project; no Quervia code was copied. The gaps they describe are as they were before the fix.

### 1. Flag a change that is shorter than its walk (fixed)

[`endangeredConnection`](https://github.com/quervia/quervia/blob/7a21e55/web/src/transit.ts) adds the walking time to the arrival and flags the next ride if it leaves before that.

Here, the journey row and the map label counted the walk as part of the change time and warned only when the onward service had left first. Both now name the walk (`changesState` in `src/journey-status.ts`), and no catch chance is claimed for such a change. The open journey already said how short it was.

### 2. Read the planner's date and time as German time (fixed)

Quervia reads every chosen time as Europe/Berlin, and refuses a time that the clock change skips or repeats (`planningInstant` in `web/src/transit.ts`).

Here, the picker built the instant in the browser's zone. It now reads and shows German time (`berlinInstant` in `src/timetable.ts`). A skipped time is refused. A repeated one searches the first of the two and says so.

### 3. Say what failed and what to do next (fixed)

[`failures.ts`](https://github.com/quervia/quervia/blob/7a21e55/web/src/failures.ts) sorts failures into fixed kinds (offline, rate limited, outside the timetable, nothing found). Each has one sentence and a recovery: retry, change the time, change an end, or none.

Here, the planner showed one message for every failure. It now tells offline, unreachable, too many requests, outside the timetable and a failing service apart (`src/plan-failure.ts`).

## Worth a look later

- **Cancelled trips beside running ones.** Quervia asks MOTIS twice, with `realtimeMode=REALTIME` and `REALTIME_ANNOTATION_ONLY`, so a cancelled trip stays visible without breaking the running connections ([`transit.py`](https://github.com/quervia/quervia/blob/7a21e55/backend/transit.py), `motis.py`). Not checked against Transitous. It doubles planning requests, which `src/routing.ts` tries to keep low.
- **DELFI realtime.** Already reaches us through Transitous. See below.
- **Filters for broken realtime.** `realtime.py` drops gtfs.de trips that leave more than 10 minutes early, or that cover long stretches implausibly fast. Relevant to the punctuality sampling in `pipeline/`, which reads the same feed.
- **A list of critical flows, each tied to a check** ([`feature-map.md`](https://github.com/quervia/quervia/blob/7a21e55/docs/feature-map.md)). The checks in `e2e/` here are run by hand.
- **Review rules** ([`REVIEW.md`](https://github.com/quervia/quervia/blob/7a21e55/REVIEW.md)). Good ones to borrow: late answers of an earlier request are discarded and a test shows it; scripts fail closed; no fixed calendar days or feed trip ids in tests.

## Not worth adopting

The self-hosted backend. This project ships static files and a small disruption proxy, and uses Transitous. Quervia's design answers different goals (no third parties, its own data releases, car routing) at a real running cost.

## What their backend costs

From [`hosting.md`](https://github.com/quervia/quervia/blob/7a21e55/docs/hosting.md), for all of Germany on a 32 GB VPS (about €31 a month):

| Part | Serving | Peak while building |
| --- | --- | --- |
| Bike routing (GraphHopper) | 4.1 GiB | 11.6 GiB more |
| Transit (MOTIS) | about 3 GiB | 15.2 GiB (DELFI import) |
| Everything else | under 1 GiB | search 5.5 GiB, car graph 5.4 GiB heap |

Disk goes mostly to the self-hosted world basemap (about 87 GB per weekly run, two side by side during a download). The 32 GB is for building and checking a new release beside the running one.

What it would buy this project: control over feeds and feed matching, no dependency on Transitous limits or outages, and no journey queries leaving for a third party. Bike routing with heights is a further difference, though how Transitous handles elevation was not checked. Car routing and the world basemap are of no use here; search would matter only if this project left Transitous, whose geocoder the planner uses.

## DELFI

DELFI is the German states' joint timetable and prediction service. Transitous already ingests its timetable, GTFS-Realtime trip updates and SIRI ([`feeds/de.json`](https://github.com/public-transport/transitous/blob/main/feeds/de.json)), so subscribing ourselves adds little to the planner and departures.

One snapshot on 2026-12-23 at about 20:40 UTC:

| Feed | Trips with updates |
| --- | --- |
| DELFI, as served at `germany.motis-project.org/gtfsrt` | 94,841 |
| gtfs.de free feed | 45,226 |

Coverage by city was not compared: DELFI stop ids carry a district code (`de:03101` is Braunschweig, 536 trips in this snapshot), gtfs.de's ids do not.

- **Punctuality sampling** is where it could help. `pipeline/` samples gtfs.de's free feed; [mirror.traines.eu](https://mirror.traines.eu/german-delfi-gtfs-rt/) also archives DELFI's, at about 2 GB a day. Not checked: how many more lines would get a score, and whether trip ids join to an archived DELFI timetable. CC BY-SA 4.0.
- **Braunschweig trams ([#62](https://github.com/jnslmk/OpenRailTransitmap/issues/62)): DELFI is not the fix.** Transitous drops Braunschweiger Verkehrs-GmbH from DELFI and takes it from VBN. In the same hour, VBN's realtime feed covered 12 of 13 tram trips visible on Transitous, with times at every listed stop, while Transitous marked all tram segments `realTime: false`. The data exists at VBN and is lost on the way; where is not yet known. A VBN fallback in `proxy/` is the other option.
- **A direct Mobilithek subscription** needs an account, a client certificate and a server. Quervia also reads 14 regional SIRI ET feeds that way; whether Transitous carries the same data was not checked.
