# Live data: departures, moving trains, disruptions

Two sources. **Transitous** finds journeys, lists departures and moves the trains
on the map. For trains in Germany, **Deutsche Bahn's IRIS** then has the last word
on platform, time and cancellation in the planner, on the departure board, at the
stop a line's timetable is listed from, and for a train tapped on the map; see
[section 7](#7-german-trains-deutsche-bahns-iris). The other stops of a timetable
and the positions of the trains still come from Transitous alone. Disruptions on
the track come from a third source; see [`disruptions.md`](disruptions.md).

Sections 1 to 6 are feasibility probes against the public Transitous MOTIS instance
(`https://api.transitous.org/api/`, server reports MOTIS v2.11.1). All three
requested features are supported; the constraint is request volume, not
capability.

Re-verified 2026-08-17. Everything below that says "measured" was measured on
that date; the numbers that changed since the first probe are marked.

## 1. Departures and delays — `/api/v1/stoptimes`

Works today. One call per station id returns the next *n* departures with both
scheduled and real-time values, so the delay is `departure - scheduledDeparture`.
Times come back as UTC with a `tz` field per place.

Live sample, Bremen Hbf (`de-DELFI_de:04011:13927_G`):

```
RS1      -> Verden(Aller)        sched 10:27Z  real 10:27Z  track 5   rt=true
ICE 1036 -> Ostseebad Binz       sched 09:53Z  real 10:29Z  track 10  rt=true   +36 min
RS3      -> Wilhelmshaven Hbf    sched 10:31Z  real 10:31Z  track 3   rt=true
```

Each entry carries `realTime`, `cancelled`, `tripCancelled`, `headsign`,
`scheduledTrack`/`track`, `agencyName`, `routeId` and `tripId`. ~12 KB for 6
departures.

**Correction to the first probe:** `routeShortName` (the line badge, e.g.
`ICE 1036`) sits on the stop-time entry itself, *not* under `trips[]` — that
array comes back empty on this endpoint. Read it from the entry.

**Always pass `mode`.** Without it, a query against a Hauptbahnhof returns mostly
buses departing from the forecourt ZOB, which is not what a rail map wants.
`mode=HIGHSPEED_RAIL,LONG_DISTANCE,REGIONAL_RAIL,SUBURBAN` gives rail. Note that
requesting `SUBURBAN` yields entries whose `mode` reads `METRO` — the request
vocabulary and the response vocabulary do not line up, so match on the set, not
on equality.

**Fit:** one request when a station popup opens. Negligible load. This is the
cheapest of the three and should be built first.

### Matching a map station to a MOTIS stop — not the freebie it looked like

The first probe assumed the preserved `ref:IFOPT` *is* the MOTIS stop id, minus a
feed prefix. It is not, reliably:

| | |
|---|---|
| Bremen Hbf in OSM | `ref:IFOPT=de:04011:13925` |
| Bremen Hbf in MOTIS | `de-DELFI_de:04011:13927_G` |

`de-DELFI_` + the OSM value returns an empty response. MOTIS serves the
**group-level** stop (the `_G` suffix), which aggregates the platform-level DHIDs
that OSM tends to carry; the two ids need not even share a number. Hannover Hbf
(`de:03241:31`) happens to work, which is what made the assumption look sound.

Two lookups do resolve correctly:

- `/api/v1/geocode?text=Bremen Hauptbahnhof` → `de-DELFI_de:04011:13927_G` as the
  first hit.
- `/api/v1/reverse-geocode?place=53.0834,8.8137` → the same stop, though mixed in
  with POIs (a shop in the station ranked above it), so results must be filtered
  to `type=STOP` and sanity-checked against the name.

Neither belongs at popup-open time — that is a second round-trip and a
geocoder query for every click. **Resolve the mapping once in the nightly
pipeline** and ship a `stopId` per station in the tiles, the same way `uic_ref`
is shipped now. Stations that fail to resolve simply get no departure board.

Resolution validates stop type, service, name and distance before considering
mode. If those checks leave nearby candidates tied, the resolver selects one
only when exactly one candidate serves the OSM feature's class: `tram_stop`
requires `TRAM`, while `station` and `halt` accept the rail-borne Transitous
modes. Multiple compatible candidates remain ambiguous rather than being
guessed between. Both the `/map/stops` sweep and geocoder fallbacks preserve
candidate modes for this decision.

### Stop-id cache ownership

CI builds use the committed `data/stop-ids.json` cache only:
`STOP_ID_BUDGET=0` makes `resolveStopIds` reuse cached mappings without making
Transitous requests for untried stations. The workflow deliberately retains
read-only repository contents permission, so it neither refreshes nor commits
the cache.

Refreshes are deliberate local maintenance. After producing the station
extract, run `npm run resolve:stop-ids`, review the cache diff, and commit the
updated cache. Ordinary local and CI builds should use `STOP_ID_BUDGET=0`.

Ids die when a feed renames its stops. See
[stop-id coverage](stop-id-coverage.md#dead-ids) for how the build repairs them.
The app copes with the rest: on an unknown id, the departure board asks for the
stops within 200 m of the station and the planner uses its coordinates.

## Data health check

Dead ids, live data that Transitous drops, and expired data files fail no build.
`npm run check:health` looks for all three, and
[data-health.yml](../.github/workflows/data-health.yml) runs it every day and
keeps one issue with the latest report. It samples eleven town centres and
compares the VBN, VBB and DELFI live feeds with what Transitous marks as live.

The app says so too: a departure board with no live time or cancellation reads
"Timetable times only, no live data", and the vehicle overlay names the
operators in view that have none.

Id coverage in OSM, measured over Germany via Overpass: 8,650
`railway=station|halt` nodes, of which 5,456 carry `uic_ref` (~63%). The
equivalent count for `ref:IFOPT` timed out twice and is still unknown — worth
measuring off the extract during the pipeline run instead, where the data is
already local.

### A line's whole day, from the same endpoint

Nothing in MOTIS answers "what does this line do on Saturday", but `/stoptimes`
comes close: with `fetchStops=true` every departure carries the rest of its run
(`nextStops`) and every arrival the part before (`previousStops`), scheduled
times included. `src/timetable.ts` asks one stop on the line - the *anchor* - for
a day of each and joins them on `tripId`. Measured 2026-12-15:

| line | requests | gzipped | what came back |
|---|---:|---:|---|
| RE50 Wolfsburg - Hildesheim | 2 | 11 KB | 39 runs, 11 stops |
| S8 München | 2 | 104 KB | 131 runs, 32 stops |
| U6 Berlin | 2 | 1.6 MB | 456 runs, 24 stops |

That is why the tab loads on a click rather than with the panel, and why a day
already seen is kept for the session. City metros are the expensive case.

What it took to make the answer trustworthy:

- **`v6`, not `v1`.** `v1` puts the train number in `routeShortName`, so every
  ICE 13 is an `ICE 791` and the line is nowhere in the answer. `v6` returns the
  line (`13`, without the product) and the train (`tripShortName`) separately.
- **`both=true` is not both halves.** A through train comes back once, as a
  departure, without its `previousStops`. Two requests are needed.
- **`n` is a minimum, not a cap**, and outranks `window`: an empty day returns
  the next event after it. Anything outside the day is dropped.
- **The stop's position goes along with its id** (`center`, `radius=200`). Ids
  in `stop-ids.json` go stale, and the neighbouring stop of another feed may
  publish further ahead: RE50 in September 2027 was only in VBN's.
- **The anchor is a quiet stop near the middle.** If the line is not found
  there, the busiest stop is asked, then the farthest. If it is found but stops
  are missing, one more is asked for the branch.
- **Two feeds file the same train.** A run whose every call is made by another
  within a minute is dropped.

Limits worth knowing: a short working that never reaches an anchor is not seen,
which is why the panel names the stops it asked; a line the feed files under
another number (`IC 30` at the time of writing) comes back empty, and the panel
says that this is one of the possible reasons; and `fetchStops` is marked
experimental upstream, so this is the first place to look if timetables vanish.

**Today's delays are a separate, smaller question** (`src/timetable-live.ts`).
The day stays the plan (`realtimeMode=OFF`), so it can be cached and its rows
do not move about. Over it, near now only (90 minutes back, three hours ahead):

- one `/v6/stoptimes` at the stop the departures are listed from, without
  `fetchStops`, with `realtimeMode=REALTIME_ANNOTATION_ONLY`: windowed and
  ordered by planned time, as the list is, but carrying `departure` and
  `cancelled` beside the plan;
- one `/v6/trip?tripId=…&detailedLegs=false` for the run on screen, about 8 KB,
  with expected times and cancellations at every stop.

Both are matched to the timetable on planned time, not on ids: the timetable
keeps one feed's copy of a train, and the live one is often the other feed's
(RE50: VBN's copy plans, DELFI's carries the delays). The trip asked about is
the one the stop answer named. Both are asked again after a minute while the
tab is on screen; a failure leaves the plan showing and is retried later.

Beside them, Deutsche Bahn is asked about the stop the departures are listed
from, and overrules Transitous there; see
[section 7](#7-german-trains-deutsche-bahns-iris).

## 2. Trains moving along the lines — `/api/v1/map/trips`

**Current overlay.** Explore's **Train & tram positions** control uses
`/api/v6/map/trips` to estimate positions from live stop times for regional rail,
S-Bahn, long-distance rail and trams. Vehicles appear as dots on nearby drawn
routes as soon as the route mode is visible. Full labels appear at the line's
stop tier, or the default stop tier for the mode when the line is unknown.
Hollow dots and **Scheduled** capsules use timetable estimates when live
timing is unavailable. The overlay checks the feed's line reference against
the segment's two stops. If an intercity train has only a train number, the
overlay looks for a unique line of the same product serving both stops.
A matched vehicle uses the line's color when it can be placed on that line,
highlights the lane on hover, and shows the line in its details. The overlay skips travel legs longer than
20 minutes for regional rail, S-Bahn and trams, or 60 minutes for intercity
trains. Click a dot or capsule for details. Positions follow the map's mode
filters and the drawn routes, including cross-border routes where the map
shows them.
See [the current probe and remaining coverage questions](live-vehicle-positions.md).

The following describes the August 2026 v1 probe.

Also works, and better than expected. Required parameters are `min`, `max`
(`lat,lon` corners), `zoom`, `startTime`, `endTime`.

Each returned segment carries everything needed to animate a vehicle **without
re-polling**:

| Field | Use |
|---|---|
| `polyline` | encoded shape of the segment — the path to move along |
| `departure` / `arrival` | real-time window for traversing it |
| `scheduledDeparture` / `scheduledArrival` | delay, by difference |
| `realTime` | whether the times are live or scheduled |
| `mode` | `HIGHSPEED_RAIL`, `REGIONAL_RAIL`, `SUBWAY`, `TRAM`, `BUS`, … |
| `trips[].routeShortName` | the line badge — populated here, unlike `/stoptimes` |

So position is interpolated client-side along the polyline between the two
timestamps, and a poll is only needed every minute or so to pick up new trips and
delay changes — the animation itself is local. That is what makes this viable at
all.

**Measured cost (revised upward).** A Hannover-area bbox
(`52.20,9.55` – `52.50,9.95`) at z12 over a 3-minute window returned **1,017
segments, 1.51 MB raw / 410 KB gzipped** — the first probe recorded 500 segments
/ 1.1 MB for the same shape of request, so treat this figure as variable with
time of day rather than fixed. Mode mix was `BUS` 659, `SUBWAY` 279, `METRO` 23,
`HIGHSPEED_RAIL` 22, `COACH` 21, `REGIONAL_RAIL` 7, `LONG_DISTANCE` 3. Keeping
only rail modes leaves 334 segments, about 630 KB raw — a two-thirds cut, and the
single most effective mitigation available.

**This is the one with a real constraint.** Half a megabyte per poll for one city
does not scale to a national viewport, and Transitous explicitly asks to be
contacted before sending many requests or using resource-intensive endpoints.
Mitigations, in order of importance:

1. Only fetch above a zoom threshold (say z10) — never for the whole country.
2. Filter to the modes the user has enabled.
3. Poll at ~60 s, interpolating locally in between; never on every frame.
4. Pause polling when the tab is hidden.
5. Ask Transitous first, and be ready to self-host MOTIS if the answer is no.

## 3. Disruptions, construction, closures

Two different things, from two different sources.

**Operational disruptions** come from MOTIS as GTFS-RT service alerts. The API has
a `withAlerts` parameter on `/stoptimes` and a full `Alert` schema:
`headerText`, `descriptionText`, `cause`, `effect`, `severityLevel`,
`effectPeriod`, `url`, `image`. Per-departure `cancelled` and `tripCancelled`
flags are always present.

Coverage remains the open question. The first probe at Hannover Hbf returned 41
departures, 7 delayed and **0 alerts**; a repeat with `withAlerts=true` returned
0 alerts again. Two samples are not evidence of absence, but nothing so far
suggests German feeds populate alerts densely. Worth observing over a few days
before designing UI around it. On the evening of 2026-12-23, 742 rail departures at
16 large German stations carried alerts for two trains, both of foreign operators.
The planner therefore takes its disruptions from DB InfraGO
([`disruptions.md`](disruptions.md)).

**Physical infrastructure state** is not live data at all — it is in OSM, and our
own pipeline can render it: `railway=construction`, `railway=proposed`,
`railway=disused`, `railway=abandoned`. Drawing those as dashed or greyed lines
needs only an extract change, no API.

**Resolved, and not this way.** Neither of the above is what a rider means by
"is the line shut this weekend". OSM's `railway=construction` describes the state
of the asset — a line rebuilt over one weekend is `railway=rail` before and
after — and a GTFS-RT alert is per *service*, so it cannot say which section is
closed. The answer turned out to be DB InfraGO's own possession register at
strecken.info, read at build time and drawn on the track it closes; see
[`closures.md`](closures.md), which also records why the alerts route was
dropped. Alerts remain worth revisiting for *unplanned* disruption, which is a
different question and a different endpoint.

## 4. Suggested build order

0. **Station → MOTIS stop id in the pipeline.** Nothing else works without it, and
   it is build-time work with no runtime cost.
1. **Departures on station click** — one cheap call, immediate payoff.
2. ~~**Construction/disused lines from OSM**~~ — done differently and better:
   construction possessions from DB InfraGO, in the pipeline, no runtime cost
   ([`closures.md`](closures.md)).
3. **Moving trains** — highest impact, highest care; zoom-gated and throttled,
   after checking in with Transitous.
4. **Alerts** — once there is evidence the feeds actually carry them.

## 5. Terms, and what a browser can and cannot honour

**Current policy.** Transitous accepts browser `Referer` identification when the
site publishes contact information. It also requires visible source attribution
and asks projects to coordinate significant load. The notes below record the
earlier policy assessment. [Transitous usage policy](https://transitous.org/api/)

Transitous is free for open-source, non-commercial use, requires a descriptive
`User-Agent` with contact details, requires visible attribution, and asks to be
contacted before heavy use.

Three of those four a static browser app can honour outright. The `User-Agent`
one it cannot: the header is on the Fetch spec's forbidden list, so a page cannot
set it, and requests arrive carrying the browser's own string. What the browser
*does* send unbidden is `Origin` (and `Referer`), which names the deployment
precisely — measured: `Origin: https://jnslmk.github.io` is accepted and the
response carries `access-control-allow-origin: *`, so cross-origin calls straight
from the page work.

Whether Origin-based identification is acceptable to Transitous in place of a
`User-Agent` is a question to put to them, and it is the only compliance question
that separates the two deployment shapes below.

## 6. Client-side, or a small server?

Live data is a runtime feature, and this project has no runtime: the deploy
artifact is static files on GitHub Pages, rebuilt nightly by `build.yml`.
Introducing a server is therefore not a refactor, it is a new category of thing —
uptime, a host, a deploy path, a second failure domain. The question deserves an
answer before any live code is written, because it decides where that code lives.

**The usual reason to proxy does not apply.** Transitous needs no API key, so
there is no secret to hide. That removes the single strongest argument for a
backend before the comparison starts.

**What the browser can do unaided.** CORS is `*`, so `/stoptimes`,
`/map/trips`, `/geocode` and the routing endpoints are all directly reachable.
Departures are one ~12 KB request per popup — a rounding error at any plausible
traffic. The trips poll is 410 KB gzipped per viewer per minute, zoom-gated and
mode-filtered, paused on a hidden tab. For a personal open-source map with
single-digit concurrent viewers, that is a few hundred KB a minute against a
service sized for a community of such apps.

**What a server would buy.**

- *Compliance.* It can send the exact `User-Agent` Transitous asks for. A browser
  cannot. This is the one genuine advantage, and it is worth exactly as much as
  their answer to the question in §5.
- *Coalescing.* One upstream poll per bbox per minute serves every viewer looking
  at the same city, instead of one per viewer. This matters only once concurrent
  viewers are plural — precisely the point at which Transitous asks to be
  contacted anyway.
- *Access to sources a browser cannot use.* The DB API Marketplace products need
  a key; the gtfs.de GTFS-RT stream is a 46 MB protobuf updated every 10 s and
  has to be decoded somewhere. Both are fallbacks, not the plan.

**What it would cost.** A service to keep alive for a map that is currently
indestructible — static files behind a CDN. If Transitous is down today, the map
loses departures; with a proxy in front, the map can lose departures *or* the
proxy can be down. It also splits local development, which today is `npm run dev`
and nothing else, and complicates `e2e/`, which drives a real browser against a
real deployment on the assumption that the deployment is one artifact.

**Decision: build it client-side.** The two arguments for a server are a
compliance question that has not been asked yet, and a scaling problem this
project does not have. Neither justifies standing up infrastructure now, and
neither is hard to retrofit later — a proxy that only adds a header and a cache
is a URL change in one module, provided every live call goes through a single
`LiveProvider` seam rather than being sprinkled through the UI. Build that seam;
it is the whole cost of keeping the option open.

Revisit the moment any of these fires:

- Transitous answers that `Origin` is not acceptable identification, or asks the
  map to reduce load.
- Concurrent viewers make the trips poll material rather than theoretical.
- A feature needs a keyed source or server-side feed decoding.

If that day comes, the cheapest adequate shape is an edge function (Cloudflare
Workers, Deno Deploy) that attaches the `User-Agent` and caches responses for
30–60 s. Stateless, free-tier, no database — a header and a cache, not a backend.

The one piece that is *not* runtime, and should be done on the server side
regardless, is the station → stop id mapping: it belongs in the nightly pipeline,
where a server already exists in the form of CI.

**Followed through.** For Transitous the seam exists and is two modules:
`src/live.ts` owns the one `request()` that talks to Transitous, and `src/routing.ts` — the journey
planner, which is far larger than a departure board and models a different set
of shapes — calls that function rather than `fetch()` of its own. So the day a
proxy is needed is still a one-line change to `BASE_URL`, with the planner
included. The planner also honours the two things §5 asks for that a browser
*can* do: it never calls the routing endpoint except on a deliberate act by the
user, and it answers repeated queries from a client-side cache.

Coach lines are the one place this reasoning was applied and came out the other
way. `/api/v1/map/trips` would have served them, but only for trips running in
the window asked for, at several megabytes a night against the endpoint
Transitous names as resource-intensive — for data that changes weekly. The
operator's own GTFS is complete, cheaper, better described and costs Transitous
nothing. See [`buses-and-routing.md`](buses-and-routing.md) §10.

## 7. German trains: Deutsche Bahn's IRIS

`https://iris.noncd.db.de/iris-tts/timetable` serves the station boards. No key,
XML, open to any origin. Checked 2026-12-23.

| Path | What it is |
|---|---|
| `/station/{name or number}` | a station's DB number (`eva`) and name |
| `/plan/{eva}/{YYMMDD}/{HH}` | the trains planned in one hour, German clock |
| `/fchg/{eva}` | every change now known at the station |

**Why it comes first.** On 2026-12-23 the departures of 11 large stations were
compared with IRIS, 110 trains in all:

| | Transitous, gaps filled from IRIS | IRIS first |
|---|---:|---:|
| right platform, of 98 running | 65 | 98 |
| another platform | 9 | 0 |
| right expected time, of 98 | 67 | 98 |
| shown as cancelled, of 12 | 9 | 12 |

The second column measures how many trains are found and matched, not how
often DB itself is right. A repeat run also checked the trains added to those
boards: 11, all of them departing according to IRIS.

**Who does what.** `src/live.ts` makes the requests, `src/iris.ts` reads the feed
and matches trains, `src/db-live.ts` lays the result over journeys and boards,
`src/timetable-live.ts` over a timetable, and `src/train-db.ts` asks about one
train on the map.

**Matching.** The number (`tripShortName` in Transitous, `tl@n` in IRIS) and the
planned minute must agree, and the line or a stop on the way too. If there is a
number that IRIS does not have, the train stays unmatched: the line alone once
picked the wrong train. Without a number, line, minute and
direction must fit exactly one train. Two S-Bahn trains coupled together share
all three, so they stay unmatched.

- *Plans apart.* The two sources can plan one train up to five minutes apart (4 of
  742 departures on 2026-12-23). It is then matched if number, line and direction
  all agree and DB has no other train of that number. DB's plan is the one shown
  on a board, since its delay is counted from it.
- *Replacements.* If DB runs another train in place of one, the original stays in
  the feed, cancelled, and the new one names its number in `ref`. The one that
  runs is taken; the original counts only if no replacement runs.
- *Spellings.* Regional feeds have their own names, such as `D-Benrath S` for
  `Düsseldorf-Benrath`. Where they do not fit, the map's name for the place is used.

**Stations.** The map's `uic_ref` is often not DB's number. Frankfurt Hbf carries
that of Bad Brambach. So a number counts only if DB's own name for it fits the
map's. Large stations have several numbers, listed in `PARTS`. A Transitous stop
id does not say which country a station is in: Berlin Hbf also comes under an
Austrian feed's id. Position and DB's `80…` numbers decide.

**Journeys** are looked up in full first and changed in one step, so the times,
walks, changes, duration and missed connections always belong together. An answer
that takes over 10 seconds is dropped. **Boards** also gain the trains Transitous
leaves out. If Transitous has no board at all, DB's trains are shown with a
button to try again.

**Timetable.** The departures of the last hour and the next three are looked up at
the stop the list is for. IRIS answers by station, so the other stops of a run
stay with Transitous. If the two disagree about a train, the tab says so.

**Trains on the map.** Only a tapped train is looked up, at the stop ahead or the
one it waits at, and again each minute while its details are open. Asking for all
would mean some 180 stations a minute in a view of the Ruhr. Its position stays
an estimate from Transitous.

**Reading the feed**

- A change belongs to the plan's stop with the same id. A train in `fchg` only,
  marked `ps="a"`, was added.
- `cs="c"` is cancelled, `cs="p"` is running again after all.
- Delay reasons are code numbers. The texts in `src/strings.ts` follow
  [Travel::Status::DE::IRIS](https://github.com/derf/Travel-Status-DE-IRIS/blob/main/lib/Travel/Status/DE/IRIS/Result.pm).
  A code not in that list is left out.
- Disruption messages carry a category, such as `BAUARBEITEN`, and no text.
- The plan ends less than a day ahead. An hour not out yet is a 404.

**Load.** Requests are made only for a journey found, a station or timetable opened
or a train tapped, six at a time. A plan is kept for the session and changes for a
minute. A failure is not asked about again for a minute. Only what is on screen,
a board, a timetable or a tapped train, is asked for again, once a minute.

**Risk.** IRIS is undocumented and comes without terms or guarantees. If it goes
away the app falls back to Transitous; `npm run test:db` tells.

### Our delay estimate

For regional and S-Bahn trains 5 to 60 minutes ahead, the planner also says how late
*we* expect a train to be ([how it works and how good it is](research/delay-propagation.md)).
`src/delay-estimate.ts` gathers the inputs from the feeds above and `src/likely-late.ts`
does the sum. The result sits beside DB's time in `Leg.estimate` and changes no time.

- *When.* After DB's live data is in the list: for the departure of the first service and the
  arrival of the last. An open journey gets every stop where the rider boards or
  leaves, again with each update. Arrivals only where the train ends or waits 2 minutes
  at most, because the model learned from departures.
- *What it asks for.* The last hour and a half of the rider's station, and one more
  station: where the train should have been about 3 minutes ago (if it is not there yet,
  10 minutes ago), or where it sets off. If the train it is formed from is still on its way,
  that one is looked for in the same manner. The same rules as above for keeping and
  repeating answers apply. On three lists at night this was 8 to 16 documents more than the 21 to 33
  without it, before the search for the incoming train was added.
- *The model* is a file of its own (257 kB, 93 kB compressed), fetched for the first train
  it is needed for. `build.yml` takes the newest one from the branch `delay-model` and
  checks that it fits the app (`pipeline/take-late-model.ts`); if not, or if
  there is none, the copy in `data/` is used.

## 8. Braunschweig trams: VBN's delays

Transitous returns Braunschweig's trams as planned only
([#62](https://github.com/jnslmk/OpenRailTransitmap/issues/62)), although VBN
publishes delays for them. Where a `de-VBN` tram has no live time from
Transitous, the map works one out. Once Transitous serves a trip as live, its
times are used and VBN's are ignored.

**Proxy.** VBN's feed (`http://gtfsr.vbn.de/gtfsr_connect.bin`, about 1.5 MB,
trip updates only) is plain HTTP, which an HTTPS page may not fetch. The
disruption proxy reads it at most every 30 seconds, on demand, and serves only
the trips asked for: `/trip-updates?trips=<VBN trip ids>`, 100 at most.

**Matching** (`src/vbn-live.ts`):

- Transitous's id, `20261223_21:35_de-VBN_542965015`, holds the service date,
  start time and VBN trip id. All three must match.
- `stop_sequence` is the stop's place in the trip as `/v6/trip` lists it. A delay
  holds until the next listed stop; `NO_DATA` ends it.
- Stop ids do not join: realtime `000001200365` is `de-VBN_000120365003` in the
  timetable, and some stations differ altogether. At least half of the listed
  stops must share their last three digits, or the trip is left as planned.
- The path comes from `/v6/trip` too, one request per tram, kept for the session.
  `/map/trips` returns only legs *planned* around now, which a late tram has left.

**Fallback.** The timetable estimate stays when the trip has no update, the match
fails, VBN's snapshot is over three minutes old or the proxy does not answer. A
trip VBN reports cancelled is not drawn.

**Limit.** Trams are found through Transitous's planned legs. One that is already
late when the map is opened, and whose planned run has ended, is not found.

**Checked** 2026-12-23 at 21:00 UTC against both live services: of 13 candidate
trams, 10 took VBN's times. The other three had no update, or one on a stop whose
number does not match.

**Terms.** VBN publishes the feed under
[CC BY-SA 4.0](https://www.vbn.de/service/entwicklerinfos/open-data-und-open-service).
The map names VBN, with the licence under Credits, while its delays are shown. The proxy
passes them on unaltered for the trips asked about.
