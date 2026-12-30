# Punctuality scores

Per-connection punctuality: how often trains on a line run on time, with
per-station granularity, shown when a line is selected. **Built and verified**
against the real dataset; this document is now the record of how it works and
what the data turned out to be, not a plan.

## Locked decisions (from the user)

| Decision | Choice |
|---|---|
| Score unit | **Station-pair segment** — per-line, per-station *departure* punctuality |
| Display | **Line detail panel** (`ui.ts:setLinePunctuality`) |
| Window | **Rolling 12 months** |

A "station-pair segment" reduces to *departure punctuality at the segment's
origin station*: the delay dataset is per train-stop, so a train's delay at
station A **is** the on-time-ness of the A→B segment. No route-ordering of
stations is needed.

## What it is

| Piece | Where |
|---|---|
| Per-line station lists (the join key) | `pipeline/build.ts` → `data/line-stations.json` |
| Which timetable line each long-distance train runs as | `pipeline/train-lines.ts` → `data/train-lines.json` |
| Recorded scores (rail) | `pipeline/punctuality.ts` → `data/punctuality.json` |
| Positions of the long-distance stations, to match journey legs | `pipeline/long-distance-stations.ts` → `data/long-distance-stations.json` |
| Sampled estimates (tram, U-Bahn, operators outside DB's record) | `pipeline/punctuality-local.ts` → `data/punctuality-local.json` |
| Short departure prediction samples (FlixBus coach network and Hannover tram 12) | `pipeline/punctuality-flixbus.ts` → `data/punctuality-samples.json` |
| Tests | `pipeline/punctuality*.test.ts`, `pipeline/train-lines.test.ts`, `src/punctuality.test.ts` |
| Client lookup | `src/punctuality.ts` (an index of scored lines, then one file per line; recorded scores win over rolling estimates; the inspector can also use bundled short samples) |
| Rendering | `src/main.ts:refreshCoverage` supplies the list and inspector through `src/ui.ts:setCoverage` |
| Refresh | see [Refreshing](#refreshing) |
| Publish | `npm run publish:data` (`pipeline/publish.ts`; CI step "Publish committed data to the site"): merges both score files and splits them into `public/punctuality/` |

## Data source

`piebro/deutsche-bahn-data` on HuggingFace — the maintained successor to Daniel
Kriesel's 36C3 "BahnMining" dataset. Polls DB's Timetables + StaDa APIs and
publishes monthly Parquet. License **CC BY 4.0**, so Deutsche Bahn is credited
in the sidebar footer and in the map's attribution control when coverage loads.

Files `monthly_processed_data/data-YYYY-MM.parquet`, 2024-07 onwards. ~100 MB
each to 2025-10 (**top-100 stations only**), ~600 MB from 2025-11 (**all
stations**).

## What the data turned out to be (measured, not assumed)

Probed against `data-2026-07.parquet` — 14,052,153 rows, 115 row groups,
591 MB. The files were SNAPPY then; they have since been republished with
**ZSTD**, which needs `hyparquet-compressors`.

- **`delay_in_min` is the departure delay.** It matched
  `departure_change_time − departure_planned_time` exactly on every sampled
  row, and differed from the arrival delay on several (21 vs 22, 3 vs 1,
  61 vs 60). The old open question is answered — but the pipeline still
  computes from the two explicit timestamp columns, because "it matched on the
  day someone checked" is weaker than reading columns that say what they are.
- **A null `departure_planned_time` is a terminus arrival**, not a missing
  value: every row with a planned departure also had a change time.
- **`train_type` is mostly an operator abbreviation** — real values include
  `CAN`, `BRB`, `TL`, `ag`, `NX`, `AVG`, `NBE`, `RSM`, `ENO`, `ARV`, and `Bus`
  against an `S46`. It is only trusted to supply a mode prefix when
  `line_number` is a bare number.
- **`line_number` is usually already prefixed** (`S3`, `RB55`, `RE5`) and is
  0% populated for every long-distance `train_type` — measured on a full
  month (`data-2025-12.parquet`, 15,463,467 rows): ICE, IC, EC, ECE, NJ, RJ,
  RJX, EN, TGV and IR all read empty. FLX alone is 100% populated, but it's a
  bare corridor number ("10"/"20"/"30"), not a train ref.
- **`train_line_ride_id` and `train_line_station_num` are 100% populated for
  every long-distance row**, and identify something more useful than one
  physical trip: sampled against ICE 618 (München Hbf → Kiel Hbf) in
  `data-2025-01.parquet`, one ride id covered 31 different calendar days of
  that same train number in the month, `train_line_station_num` restarting at
  1 and increasing monotonically each day. A "ride" is one scheduled service's
  stops accumulated over the whole month, not one train's one journey — see
  Long-distance matching below.
- **Column projection is the whole ballgame.** The seven columns needed
  (six plus `train_line_ride_id`, added for long-distance) sum to 127.56 MB of
  the file's 591 MB (measured across all 115 row groups of the same
  `data-2026-07.parquet` quoted above — not a per-row-group estimate), so a
  monthly file costs ~128 MB rather than ~591 MB and the 12-month window
  ~1.5 GB rather than 5.7 GB, with no disk used. `train_line_ride_id` alone is
  51.11 MB of that — a high-entropy per-ride identifier compresses far worse
  than the booleans and timestamps it joins. `train_line_station_num` is *not*
  read: long-distance matching (below) is set-based, and station order
  carries no information the set doesn't already have for that purpose.

### A station with no realtime looks perfect

The Swiss S27 and S36 scored **1.00 on time, 0.0 min mean, standard deviation
exactly 0** across 569 departures at Waldshut — while still reporting
cancellations. That is not a punctual service, it is a station DB publishes no
realtime for, so the change time is only ever the planned time echoed back.
`Aggregator.hasRealtime` drops any line or station whose delays are *all*
exactly zero. A genuinely excellent line still records the odd late minute:
rural RB 60 at Rottenbach scores 1.00 with a standard deviation of 0.3 and is
kept.

### Delay is not normally distributed, so no curve is drawn

Measured over 1,116,649 matched departures:

```
mean 3.91   sd 7.76

exactly 0 min  30.4%  ████████████████████
1-2 min        32.5%  ██████████████████████
3-5 min        17.1%  ███████████
6-10 min       10.8%  ███████
11-15 min       4.0%  ███
16-30 min       3.6%  ██
31-60 min       1.2%  █
60+ min         0.3%          max observed 291 min

p50 1   p75 4   p90 10   p95 16   p99 37
```

The distribution is zero-inflated, floored at zero and long-tailed to the
right. Three consequences, all of which changed the design:

- **A fitted Gaussian would be a lie.** A normal curve on that mean and
  standard deviation places **31% of departures at a negative delay**, which
  cannot happen. No bell curve is drawn anywhere.
- **The mean is not "typical".** It sits at the **70th percentile** — worse
  than the trip 70% of riders actually take. The median is 1 minute. `meanDelay`
  was removed in favour of `median`.
- **The standard deviation describes symmetry that is not there.** `sdDelay`
  was removed outright; it was the least useful number in the file.

What replaced them is a bucketed histogram per line and per station —
per-minute to 20 minutes, coarsening through the tail (`BUCKET_EDGES`). It
yields exact percentiles where the mass is, the shares the band bar draws, and
costs a few dozen integers per line. The line-level histogram is published in
full even though the panel currently draws only four bands from it: it is ~50 KB
across the whole file, against a 13-minute rate-limited pass to recompute it.

### HuggingFace meters the download, and says so

A 12-month pass is ~8,300 range requests, and the first unthrottled attempt
died with 429s six months in. Every response carries the budget:

```
ratelimit-policy: "fixed window";"resolvers";q=3000;w=300
ratelimit: "resolvers";r=0;t=52
```

3,000 requests per 300 s. `politeFetch` reads `r` off every response and parks
all workers until the window resets when the allowance runs low, rather than
discovering the limit by being refused. Blind exponential backoff is not enough
on its own — it capped out at 31 s against a window with 52 s left to run,
which is exactly how the second attempt died. `HF_TOKEN` raises the ceiling if
set; nothing requires it.

## Matching — the crux

The map's line `ref` (`RE1`, `RB58`, `S6`) is joined to the feed's
`line_number` + `train_type`. Ref alone is hopeless — **132 of 285 regional
refs collide (539 lines), 19 of 81 suburban refs (145 lines)**, `RE7` alone
across ten lines — and the feed has no network field. The only disambiguator is
the station name.

A row matches a line when **both** hold:

1. `rowRef(line_number, train_type)` equals the line's normalised `ref`; and
2. the row's `station_name` matches one of that line's station names
   (qualifier-preserving exact names first, then equal-base and fuzzy matches
   with geographic qualifier checks and an ambiguity guard).

Operator and platform qualifiers such as `(KVG)` are not geographic, and a
different base name cannot be rescued by them. Named geographic aliases are
accepted only for the same base town, including the historical Münster
`(b Dieburg)` / `(Hessen)` alias. Fuzzy matches also check the winning
candidate's town and directional suffix: a north, south, east or west stop is
not substituted for another town or the opposite direction, and a bare generic
`Bahnhof` cannot stand in for a named town. Explicit line-station aliases cover
real stops omitted from an OSM line relation (RE2 Geisingen, RE72 Aichstetten)
without suffix-matching a different town's station.

Where two lines with the same ref genuinely call at the same station, the row is
**dropped, not guessed at** — a wrong attribution silently corrupts a published
score in a way nothing downstream can detect.

Measured over the full 12-month window (2025-12 … 2026-11): **145,541,224 of
160,360,265 rows with a usable ref attributed (91%)**, 498 distinct
`(ref, station)` pairs left ambiguous, **732 of 899** regional and suburban
lines scored from the record.

## Long-distance matching — by train, not by route

Long-distance rows carry no line: `line_number` is empty for every ICE, IC,
EC, NJ, EN and RJ row (FLX alone has one). What identifies a service is its
type and train number, so `data/train-lines.json` says which timetable line
each number ran as.

`npm run build:train-lines` builds it from dated snapshots of gtfs.de's
long-distance GTFS (DELFI e.V., CC BY 4.0), taken from the Wayback Machine and
the Mobility Database. GTFS carries no train numbers, so a timetable trip is
matched to delay rows by station and planned departure minute, and a number is
assigned a line when at least 90% of its matched trips agree.

`buildLongDistanceIndex` then joins a train to a map line:

- FLX by its line number, WESTbahn by train type `WB`;
- map lines named after train numbers (EC 80–89, EC 112–115, NJ, EN) directly;
- otherwise by timetable line, if the two share at least half of the map
  line's stations. A line filed as IC that the timetable runs as ICE is
  accepted.

**Why the old join was dropped.** It attributed a whole month's "ride" to the
one line whose stations contained all of its stops. Checked against the
timetable on 2025-12 and 2026-07, of the departures that could be checked it
got 25,069 right and 18,095 wrong: ICE 49 was built mostly from ICE 41 trains,
and IC 50 entirely from IC 51. Some lines therefore **lost** a score in this
change (IC 26.1, IC 30, IC 32, IC 50, ICE 39, ICE 83, RJ 27, EC 378).

Still unscored, and why:

- the timetable has no line of that number this year (ICE 2, 8, 39, 84; IC
  26.1, 30, 32, 37, 50; IC 4, 5, 81);
- the number was reused for another route (ICE 16), or the map's station list
  does not fit the timetable line (ICE 83, EC 62);
- RJ and RJX trains are published without a line number;
- the line's numbers ran too rarely to reach the reporting floor (EC 378, most
  EN and several NJ);
- the map entry is not a DB service (IR, D and private charter lines).

A new timetable year starts each December. Update `TIMETABLE` and `SNAPSHOTS`
in `pipeline/train-lines.ts` then; the current table covers 2025-12-14 to
2026-12-12.

## Design

- **Modes:** regional + suburban join ref-first (`SCORED_MODES`, `buildIndex`).
  Long-distance is scored by train instead (`LONGDISTANCE_TRAIN_TYPES`,
  `buildLongDistanceIndex`). DB's record has no trams or U-Bahn; those come
  from sampled live predictions, below.
- **The headline and station rows** measure departures that ran. A departure
  counts as on time when it left less than six minutes late. The median and
  90th percentile also use departures that ran.
- **The bar** divides each count by all scheduled departures (`n`). Its bands
  cover zero minutes late, 1–5 minutes, 6–15 minutes, 16 minutes or more, and
  cancellations. The first two bands therefore show the share of the whole
  timetable that ran on time. For example, if 80 out of 100 departures ran
  and 60 were on time, the headline reads 75% and those bands total 60%.
- **Cancellations** have no departure delay. The client subtracts the histogram
  total from `n` to recover their exact count. The file also provides a rounded
  `cancelRate` for the line as a whole.
- **Early departures clamp to zero** — a minute-resolution artefact must not net
  off real lateness.
- **Reporting floors.** A line needs `MIN_LINE_SAMPLES = 200`. A station needs
  `MIN_STATION_SAMPLES = 100` **and** at least `MIN_STATION_SHARE = 10%` of its
  line's *median* station sample — because the breakdown is read as a ranking,
  and the thinnest samples land at the top of it by construction: a handful of
  diverted runs are late almost by definition. Measured on the 12-month window,
  78 of 730 lines had their worst-ranked station drawn from under a tenth of the
  line's typical sample (RE 1 (RRX) read "worst at Köln Süd, 23% on time" from
  **39** departures, against 11,014 per station elsewhere). A flat floor cannot
  separate that from a rural branch where 300 departures is a full year of
  service, which is why the second floor is relative; raising the flat floor to
  200 instead fixes only 33 of the 78. Together they drop 4.6% of station rows
  and empty exactly one line's breakdown.

### Output shape

```json
{
  "generated": "2026-08-18",
  "source": "https://huggingface.co/datasets/piebro/deutsche-bahn-data",
  "attribution": "Delay data: Deutsche Bahn, via piebro/deutsche-bahn-data (CC BY 4.0)",
  "window": { "from": "2025-08", "to": "2026-07", "months": 12 },
  "onTimeThresholdMin": 6,
  "bucketEdges": [0, 1, 2, "…", 20, 21, 31, 46, 61, 91],
  "lines": {
    "<lineId>": {
      "aggregate": { "onTime": 0.83, "median": 1, "p90": 10, "cancelRate": 0.02, "n": 12345 },
      "hist": [3812, 2104, "…"],
      "stations": { "<stationName>": { "onTime": 0.9, "median": 1, "p90": 6, "n": 400 } }
    }
  }
}
```

## Journey catch estimates

Each change uses the scheduled time between the incoming arrival and onward
departure, less the routed walk. The published history supplies departure
distributions, so the incoming service's departure record at the interchange
stands in for its arrival. The estimate combines the two station-adjusted delay
distributions and both lines' cancellation rates, assuming independence within
the change. A positive onward delay helps only in the scenarios where the walk
then fits. Each side needs at least 100 station records and 200 line records.
Sampled prediction files are excluded from this calculation.

Recent endpoint-specific live times can show the estimated spare time after
walking. These estimates are a timing scenario. The historical probability
continues to describe the scheduled change. For multiple changes, complete
coverage is required to show a journey-wide range. With estimates `p₁ … pₙ`,
the range runs from `max(0, Σpᵢ − (n − 1))` to `min(pᵢ)`. It allows adjacent
changes to share a train or disruption. The bounds depend on the quality of the
individual estimates.

### Held-out historical check

The comparison rebuilt departure summaries from October 2026 DB archive
records with the existing line and station matcher. November records supplied
the outcomes at Hannover, Köln, Dortmund and München Hbf. At each hub it paired
an incoming train with the first scheduled departure per other regional or
S-Bahn line within 5–25 minutes. The test allowed a fixed five-minute walk and
counted cancellations as misses. For calls that ran, the archive had to include
a snapshot at or after the recorded arrival or departure time. The baseline
used an assumed boarding time 30 minutes before the planned incoming arrival
to supply its time-of-day context.

| Held-out pairs scored by both versions | Pairs | Brier before | Brier after |
| --- | ---: | ---: | ---: |
| All four hubs | 352,668 | 0.1925 | 0.1848 |
| Less than five minutes of scheduled spare time | 96,583 | 0.2551 | 0.2343 |
| Köln Hbf | 227,167 | 0.1941 | 0.1804 |
| Dortmund Hbf | 72,520 | 0.2017 | 0.2039 |
| Hannover Hbf | 48,194 | 0.1723 | 0.1751 |
| München Hbf | 4,787 | 0.1800 | 0.2062 |

Lower Brier scores are better. The baseline scored 358,580 of 363,904
eligible pairs. Both versions scored 352,668. Several pairs share a train,
Köln contributes most of the pairs, and the walk and boarding time are modelled.
These are archive-based connection outcomes. The check measures the historical
estimate and provides no calibration for live forecasts or passenger behaviour.

## Sampled estimates — trams, U-Bahn and other operators

DB's record only covers its own stations, so it has no tram or U-Bahn line at
all. `pipeline/punctuality-local.ts` estimates those, and rail lines DB does
not score, from gtfs.de's Germany-wide GTFS-Realtime feed as archived by
[mirror.traines.eu](https://mirror.traines.eu/), with gtfs.de's weekly static
timetables from the same archive.

| Source | Licence | History | Access |
|---|---|---|---|
| gtfs.de GTFS-Realtime (trip updates) | CC BY-SA 4.0 | archived daily since April 2023 | open, no key |
| gtfs.de timetable (DELFI) | CC BY 4.0 | archived weekly since April 2023 | open, no key |

What a value is, and is not:

- It is the delay the feed **last predicted** for a stop, not a recorded
  departure. The panel says so on every such line.
- Every fifth day of the window is read (73 days, covering every weekday), one
  snapshot every 20 minutes. A prediction made more than 20 minutes before the
  departure is ignored.
- A delay carries forward to later stops until the feed states another, as the
  GTFS-Realtime specification defines.
- Delays of 12 hours or more are dropped: some trips are published a day out.
- A line needs departures on at least 20 sampled days spread over 6 months,
  besides the usual sample floors.

**Trip ids are plain sequence numbers**, so an id found in a timetable proves
nothing. Every update is checked against its trip's stop ids and clock times,
and a day is read only when at least 80% of updates agree with the timetable.
Weekend days usually need the following Monday's timetable.

These rules keep out what the feed does not really measure:

- A trip that never deviates from the timetable by a full minute is left out.
  Most are the feed echoing the timetable back.
- No score for a line with more than 20% of departures cancelled. Nuremberg's
  trams have about half of all stops flagged as skipped.
- No score for a line with more than 95% of departures at exactly zero delay.
- No score where a second route of the same number explains other stations of
  the map entry, so one figure would describe neither. Tram entries that joined
  several towns under one association are now split per town in
  `pipeline/build.ts` (`TRAM_SPLIT_M`); the rule still guards against remaining
  cases such as a same-number route explaining other stations of an entry.
- No score unless the station breakdown covers a quarter of the line.

**How far to trust it** (measured, 69 days, against DB's record on the rail
lines both cover, same window):

| On-time share, estimate minus record | S-Bahn (136 lines) | Regional (519 lines) |
|---|---|---|
| mean | +0.8 points | +1.4 points |
| typical (median) absolute difference | 1.3 points | 2.1 points |
| 9 in 10 lines within | 3.6 points | 5.4 points |
| median delay, mean difference | −0.1 min | −0.1 min |

There is no such check for trams and U-Bahn, which have no recorded source;
their accuracy is assumed to be similar, not measured.

Four of the 73 days (2026-07-29, 08-08, 09-12, 10-22) were skipped because no
archived timetable matched them.

Lines are matched by ref, mode and station names: at least three shared
stations, half of the map line's stations and 40% of the route's stops.

A recorded score always wins: `src/punctuality.ts:withSampled` only fills lines
`data/punctuality.json` does not have.

## Why it is not in the nightly build

The upstream files are published monthly, so a nightly recompute would re-read
~1.5 GB for the same answer. CI runs with `contents: read` and cannot push, so —
exactly like `data/stop-ids.json` — the output is committed and CI only copies
it into `public/`. A human refreshes them.

## Refreshing

1. Once per timetable year, in December: update `TIMETABLE` and `SNAPSHOTS` in
   `pipeline/train-lines.ts`, run `npm run build:train-lines`.
2. When a new month of DB data lands: `npm run build:punctuality` (about 15
   minutes). `PUNCTUALITY_MONTHS=1` shortens the window for a development run.
   Then `npm run build:long-distance-stations`, so that a newly recorded station
   gets a position. The journey planner matches a long-distance leg by where it
   stops, within 500 m, because Transitous merges feeds that spell one station
   many ways; names are only the fallback.
3. Then `npm run build:punctuality-local`, which takes its window from step 2.
   The first run downloads about 60 GB and takes some five hours; it resumes
   where it stopped, and `PUNCTUALITY_LOCAL_BATCH=n` bounds one run to n days.
4. For FlixBus coach samples: `npm run build:punctuality-flixbus` (about 7
   minutes for the default two complete Monday–Sunday weeks from
   `mirror.traines.eu/flixbus-gtfs-rt/` + `mirror.traines.eu/transitous-gtfs/`).
   Caches per-day extractions in `.work/flixbus/rt/` and preserves non-FlixBus
   entries (such as `tram|gvh|12`) in `data/punctuality-samples.json`.
5. Commit the changed files in `data/`.

## Coverage

Window 2025-12 … 2026-11.

| Mode | Lines | Recorded | Estimated | No score |
|---|---|---|---|---|
| Long-distance | 126 | 72 | 0 | 54 |
| Regional | 674 | 576 | 2 | 96 |
| S-Bahn | 196 | 157 | 18 | 21 |
| U-Bahn | 52 | 0 | 46 | 6 |
| Tram | 371 | 0 | 292 | 79 |
| Coach | 364 | 0 | 0 | 364 |
| **All** | **1783** | **805** | **358** | **620** |

The rolling estimates exclude coach. The line inspector also shows dated
departure prediction samples for 302 of the 364 FlixBus coach lines (two
complete weeks, 2026-12-07 … 2026-12-20; 28,617 of 89,420 scheduled pickup
departures predicted, 32.0% coverage; lines require at least 10 predicted
departures and 5% coverage) and Hannover tram 12. These show prediction counts
and, where known, their share of the timetable. They do not supply cancellation
bands, station scores or journey reliability. An available rolling score takes
precedence. Built by `pipeline/punctuality-flixbus.ts`; see the
[sample sources and method](research/hannover-route-punctuality.md).

Why the other non-long-distance lines have none (the counts below are
from the #49 measurement, when 223 lines were unscored, before the town split;
the main table above is from the post-split rebuild):

| Cause | Lines |
|---|---|
| In neither source (mostly heritage, private and foreign services) | 96 |
| Map entry's name or stations do not match the timetable | 26 |
| No station list on the map | 25 |
| Live data on too few sampled days | 24 |
| Entry blends same-number routes, or station breakdown too thin | 20 |
| Feed flags most stops skipped (mainly Nuremberg) | 16 |
| DB departures cannot be told apart from another line | 5 |
| In the timetable, no live data | 4 |
| Feed only echoes the timetable | 3 |
| DB publishes no realtime | 2 |
| Too few departures | 2 |

The long-distance reasons are listed under Long-distance matching.

## Remaining

- **Time of day is not split** beyond the bands in the data.
- **The full histogram is published but only four bands are drawn from it.**
