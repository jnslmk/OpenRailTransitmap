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
| Download, join, aggregate | `pipeline/punctuality.ts` → `data/punctuality.json` |
| Tests | `pipeline/punctuality.test.ts` and `src/punctuality.test.ts` (`npm test`) |
| Client seam | `src/punctuality.ts` |
| Rendering | `src/main.ts:refreshCoverage` supplies the list and inspector through `src/ui.ts:setCoverage` |
| Refresh | `npm run build:punctuality`, then commit `data/punctuality.json` |
| Publish | `npm run publish:data` (CI step "Publish committed data to the site") |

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
591 MB, **SNAPPY only** (so `hyparquet` alone decodes it; no
`hyparquet-compressors`).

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

Measured over the full 12-month window (2025-08 … 2026-07): **110,787,442 of
122,717,388 rows with a usable ref attributed (90%)**, 477 distinct
`(ref, station)` pairs left ambiguous, **730 of 899** regional and suburban
lines scored. Weighted mean on-time share across them is **85.0%**, which sits
where DB's own published regional figures do.

## Long-distance matching — a different join, not the same one widened

Long-distance has no ref to join on at all (see above), so it cannot go
through `buildIndex`. What it has instead is a *ride*: every long-distance row
carries `train_line_ride_id`, and a ride's rows, taken together, are the
itinerary of one scheduled service — see the ICE 618 finding above.
`buildLongDistanceIndex` attributes the **whole ride** to the one
long-distance line in `data/line-stations.json` whose station list contains
**every** stop the ride touched.

Full containment of the ride's stops, not overlap count and not overlap of
the line's own stops, is the rule. A candidate wins only if every station the
ride touched is on its list, however much of the candidate's own route that
leaves untouched — which is what makes a **partial ride** attributable (a
train that only ran part of its route this month still has every one of its
real stops explained by its real line) while keeping a large line from
winning just by being large: a trunk line that happens to contain two or
three of a ride's stops gets no credit for the ones it's missing, because it
is disqualified the moment it's missing any of them. Plain overlap *count*
does not have that property — scored by count, a big line that coincidentally
contains most of a small ride's stops can outscore the true, smaller line.

**The failure mode this rule accepts, silently, is a single bad day taking
down a whole month.** A ride pools every calendar day of one scheduled
service into one station set, so one anomalous day — a reroute, a
rail-replacement bus leg, a feed glitch that logs the wrong station once —
adds a stop the real line does not serve, and full containment then fails
for *every* day that ride covers, not just the bad one. The ride is dropped
as if the line were never seen that month at all, indistinguishable from a
service genuinely missing from `data/line-stations.json` — the same shape of
silence as the Waldshut passage above (a station with no realtime looking
perfect rather than unmeasured). There is no cheap way to tell "one bad day"
apart from "this line's OSM route is genuinely incomplete" from the station
set alone, so nothing here tries to. What *is* measurable: of the 991 rides
`data-2025-12.parquet` left unmatched, 442 (45%) missed full containment by
exactly one station and another 369 (37%) by two or three — most "no line
covers this ride" verdicts are near misses, not wild ones, which is
consistent with (but does not prove) a single contaminating stop rather than
a wrong month.

Ties are dropped rather than guessed at — the same call `buildIndex` makes for
two lines sharing a ref at one station — and here they are common by
construction: long-distance lines share corridors for real (IC 30/31/32 down
the Rhine), and **16 of the 110 long-distance entries in
`data/line-stations.json` are *exactly* the same three stations** (München
Hbf, München Ost, Rosenheim) — a clutch of EC services whose OSM route
relation stops at the Austrian border. Nothing in a month's ride data can tell
those 16 apart, so rides that only ever touch that shared remainder stay
unattributed, permanently, until the underlying route data improves.

Measured on two full months (`data-2025-12.parquet`, `data-2026-01.parquet`),
of rides with 2+ distinct stations: **18–24% attribute** (346/1,910 and
246/1,450), 30–35% tie between two or more lines and are dropped, and the rest
touch no long-distance line's stations in `data/line-stations.json` at all
(not necessarily wrong — the candidate pool is only the 110 lines that have a
station list, not every long-distance service DB operates). Distinct lines
reached: 24/110 and 18/110 in those two months. A throwaway single-month
verification run (`PUNCTUALITY_MONTHS=1` against `data-2026-07.parquet`, not
committed) scored **15 long-distance lines** with real on-time/median/p90
figures that had never had any before (on-time shares 19.7–71.8%, sample
sizes 217–9,747 departures — the low end is EC 378 at 19.7%/n=300, the high
end ICE 49 at n=9,747/53.1% on time). The committed `data/punctuality.json`
still needs a
real 12-month re-run (`npm run build:punctuality`) to pick this up; the
rolling window sees more months and more calendar variation than either
single-month probe above, so the true reach is at least what's measured here.

## Design

- **Modes:** regional + suburban join ref-first (`SCORED_MODES`, `buildIndex`).
  Long-distance carries no `line_number` at all, so it is scored separately by
  whole-ride itinerary instead (`LONGDISTANCE_TRAIN_TYPES`,
  `buildLongDistanceIndex` — see Long-distance matching above). Tram and
  subway refs are bare numbers against an operator-abbreviated `train_type`,
  which collides far too readily to attribute safely; that one stays
  deferred — the data model is not mode-specific, so widening scope means
  solving its ref problem, nothing else.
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

## Why it is not in the nightly build

The upstream files are published monthly, so a nightly recompute would re-read
~1.5 GB for the same answer. CI runs with `contents: read` and cannot push, so —
exactly like `data/stop-ids.json` — the output is committed and CI only copies
it into `public/`. A human runs `npm run build:punctuality` when a new month
lands. `PUNCTUALITY_MONTHS=1` shortens the window for a development run.

## Remaining

- **Coverage skew.** Files before 2025-11 only cover the top 100 stations, so
  regional lines through small stations have ~9 months of real data in a
  12-month window, not 12. Self-correcting from 2026-11 onwards.
- **Tram and subway** are unscored — see `SCORED_MODES`. Long-distance is now
  scored (see Long-distance matching above), but only reaches a minority of
  the 110 candidate lines: 16 of them are permanently indistinguishable from
  each other on the data `data/line-stations.json` currently has (identical
  truncated station lists), and more share enough of a corridor that most
  months tie rather than attribute. Improving the underlying OSM route
  relations (so a shared-corridor line's unique endpoints are actually in its
  station list) would raise this without any change here.
- **Time of day is not split.** "My 07:42" is a different question from "this
  line on average", and `departure_planned_time` makes a peak/off-peak or
  hour-of-day profile computable. Deliberately deferred.
- **The full histogram is published but only four bands are drawn from it.** A
  histogram or exceedance chart in the panel needs no pipeline change.
- The 169 regional/suburban lines that score nothing are mostly below the
  reporting floors or run entirely through stations without realtime; no one
  has walked the list to confirm there is no matcher bug hiding in it.
- A full pass takes ~13 min wall clock, most of it parked on rate-limit
  windows rather than transferring.
