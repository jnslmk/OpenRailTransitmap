# DB station groups, departure boards and observed times

Checked 30 December 2026 against DB's published schemas and Everyline at
`2cdb2ce`. Keep Transitous as the board and routing fallback. RIS::Stations
could supply candidate stop crosswalks, OpenBoards could provide a documented
heavy-rail board, and RIS::Journeys could supply better evidence for reliability
analysis. An authorized sample is needed before adopting any of them.
The [MRMCD 2025 slides][slides] are historical leads. Access and limits below
come from DB's current documentation. The probes sent no credentials.

## Station identity

RIS::Stations separates the managed station (Bahnhof) from the stop place
(Haltestelle). A stop place can belong to station, sales transfer and
metropolitan groups. The schema documents `groupIdentifier` on
`StopPlaceGroup`, foreign keys including EVA, IBNR, RL100 and DHID/IFOPT,
and validity ranges. Query `/stop-places/{evaNumber}/multi-groups` for memberships
and `/stop-places/{evaNumber}/keys` for aliases. DB deprecates the older
`/groups` operation. Sales groups can include local transit and metropolitan
groups span a wider area. Keep group type, identifier and member EVAs together
when testing a join. [Stations schema][stations-schema]

Everyline's build-time Transitous resolver tests an IFOPT-derived DELFI candidate
against the returned ID, location, name and mode. It falls back to grouped
spatial search and leaves ambiguous matches unresolved. The committed v7 cache
contains 18,055 resolved entries, 53 empty entries and 14 ambiguous entries.
These are cache counts. The IRIS lookup starts with nearby map EVA candidates, checks each against
DB’s station name and distinguishes the requested station from nearby stations.
It also tries a name lookup with a shared-name guard and expands a hard-coded
list of station parts. Frankfurt Hbf, for example, expands EVA `8000105` to
include the lower platforms at `8098105`. Bremen Hbf illustrates the crosswalk
problem. The earlier live-data probe recorded OSM IFOPT
`de:04011:13925` and the Transitous group `de-DELFI_de:04011:13927_G`.
A RIS group identifier would supply another candidate whose members still need
validation against the map feature and the feed's stop. [Stop resolver](../stop-id-coverage.md)
[IRIS lookup](../../src/iris.ts#L662) · [Bremen example](../live-data.md#matching-a-map-station-to-a-motis-stop--not-the-freebie-it-looked-like)

## Board and journey access

| Product | Documented scope and semantics | Published access |
| --- | --- | --- |
| [RIS::Stations][stations] | Stop metadata and aliases. The catalogue includes current and former stops, local transit and some foreign stops. | Signed-in subscription. Trial up to two months, 10 requests/s and 10,000/month. Paid XS lists 100/s and 150,000/month. |
| [RIS::Boards InfraGO][boards-netz] and [DB Transporteure][boards-db] | InfraGO covers services on its network. Transporteure covers DB Fernverkehr and the listed DB Regio operations. The board can include sales-group members and reports scheduled and forecast times and platforms, with cancellation and additional-stop status. | Paid, subject to DB eligibility. Published XS is 100 requests/s and 5,000/day. |
| [OpenBoards][open-plan] | German heavy-rail board, including eligible sales-group members. The [schema][open-schema] describes forecast and scheduled times and up to 30 days of past data. It excludes buses, trams and subways. | Free subscription with API credentials, 10 requests/s. The catalogue links usage and attribution terms. Confirm display, cache and retention terms before deployment. |
| [RIS::Journeys InfraGO][journeys-netz] and [DB Transporteure][journeys-db] | Journey details with arrival and departure events. The [event schema][journeys-schema] distinguishes scheduled, forecast and real times. It supports matching by stop events or start/end. | Paid, subject to product access. Published XS is 100 requests/s and 5,000/day. |

A small interactive board and a continuously polled archive have different
budgets. Polling one station once per minute would already use 1,440 calls per
day for departures alone. Confirm batch size, historical retention, eligible
operators and public-display terms with DB before designing a shared server-side
cache. Keep a Transitous result when an RIS request or individual match fails.

## Reproducible spot check

At about 18:51 CET the two Transitous stop queries each returned 15 rows.
Hannover had 11 rows marked realtime and included Transdev S-Bahn, WestfalenBahn,
DB Regio and DB Fernverkehr. Bremen had 14 rows marked realtime and included
NordWestBahn, metronom, FlixTrain, DB Regio and DB Fernverkehr. None of the 30 rows
included a departure timestamp reason. Hannover IRIS returned 646 changed train
records, with `ct` on 460 departure elements. Its change feed spans a different
window and has different inclusion rules from the Transitous board. These are
payload checks. They establish neither relative coverage nor observed-event rates.

```sh
transitous=https://api.transitous.org/api/v1
for stop in de-DELFI_de:03241:31_G de-DELFI_de:04011:13927_G; do
  curl -fsSG "$transitous/stoptimes" \
    --data-urlencode "stopId=$stop" --data-urlencode 'n=15' \
    --data-urlencode 'mode=HIGHSPEED_RAIL,LONG_DISTANCE,REGIONAL_RAIL,SUBURBAN' |
    jq '[.stopTimes[] | {agencyName, realTime, departureTimestampReason}]'
done
curl -fsS 'https://iris.noncd.db.de/iris-tts/timetable/fchg/8000152'
```

All four credential-free requests below returned HTTP 401. The empty OpenBoards
body checks the authentication boundary only. No authorized RIS station, board
or journey payload was available, so the published coverage claims and event
fields remain unmeasured.

```sh
db=https://apis.deutschebahn.com/db-api-marketplace/apis
for path in ris-stations/v1/stop-places/8000152/multi-groups \
  ris-boards-netz/v1/public/departures/8000152 ris-journeys-netz/v2/find; do
  curl -sS -o /dev/null -w '%{http_code}\n' "$db/$path"
done
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'Content-Type: application/json' --data '{}' "$db/open-boards/v1/departures"
```

## Reliability and a bounded comparison

Everyline joins IRIS planned and changed records by IRIS event ID. The board
then matches rail departures by train identity and call context, retains
unmatched Transitous rows and protects a Transitous departure with a valid
timestamp and reason `OBSERVED` from forecast overrides. Transitous
`realTime` alone supplies no observation flag. IRIS `ct` can carry a forecast
before departure and a final time afterward. The existing delay study
describes the confirmation and sampling bias this creates.
[Board merge](../../src/db-live.ts#L331) ·
[Transitous decoder](../../src/transitous-times.ts) ·
[IRIS confirmation study](delay-propagation.md#can-the-changed-time-be-trusted)

With authorized access, start with Hannover and Bremen, the upper and lower
Frankfurt Hbf stops, and a smaller non-DB regional stop. Include a nearby
tram or bus stop as a control for group leakage and fallback. Record the
member EVAs and key validity, then compare the same planned time window on each
source. Join by service day, operator, train number, member stop and planned
call time. Track missing and ambiguous matches by operator and mode. Include
cancelled and added calls and a window across local midnight.

Collect paired responses before and after the planned call. Store scheduled,
forecast and provider-marked real event times separately, along with query time
and cancellation status. Verify what DB considers a real event and how
corrections arrive before counting it as observed. Report the share of matched
eligible calls with confirmed times as well as punctuality on that subset.
Leave forecast-only and unmatched calls out of the measured delay denominator
and report their counts. OpenBoards is the first board candidate. Test
RIS::Journeys separately for the extra observation evidence it can provide.

[slides]: https://de.slides.com/marudor/bahn-apis-wer-hat-mehr-chaos-wir-oder-die/fullscreen
[stations]: https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-stations
[stations-schema]: https://developers.deutschebahn.com/db-api-marketplace/apis-test/product/87475/api/ris-stations
[boards-netz]: https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-boards-netz
[boards-db]: https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-boards-transporteure
[open-plan]: https://developers.deutschebahn.com/db-api-marketplace/apis/product/open-boards
[open-schema]: https://developers.deutschebahn.com/db-api-marketplace/apis/product/open-boards/api/open-boards-v1
[journeys-netz]: https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-journeys-netz
[journeys-db]: https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-journeys-transporteure
[journeys-schema]: https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-journeys-netz/api/ris-journeys-netz
