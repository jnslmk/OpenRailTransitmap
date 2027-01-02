# DB Vendo / Movas passenger data

Research snapshot, 30 December 2026. Hannover Hbf (DB EVA 8000152), roughly
18:17–19:10 CET. This was a small, read-only sample. The companion
[Bahn API assessment](bahn-apis.md#train-positions) covers RIS::Maps and
third-party position feeds. This note verifies individual Vendo run payloads.

## Existing integration and upstream client

[`pipeline/oracle-db.ts`](../../pipeline/oracle-db.ts) already uses the DB
Navigator backend server-side as a benchmark for Everyline Maps routing.
Since 2 January 2027, `rail-api`'s `/train-position` route also uses
`/location/search`, `/bahnhofstafel/{abfahrt,ankunft}` and `/zuglauf/{id}`
over `shared/db-vendo.ts`.
It sends vendor JSON media types, fresh UUID pairs in `X-Correlation-ID`, and
a Navigator user agent to `app.services-bahn.de/mob`. It calls
`POST /location/search` and `POST /angebote/fahrplan` and parses selected
journey and fare fields. The published app gets journeys, run details and map
positions from Transitous, and overlays German stop-event updates from IRIS.
See [Everyline's live data integration](../live-data.md#7-german-trains-deutsche-bahns-iris).

The maintained [db-vendo-client source at c228bff](https://github.com/public-transport/db-vendo-client/tree/c228bffaa2796b814f1884237262c16d90f7df96)
reports version 6.11.3. Its [Navigator profile](https://github.com/public-transport/db-vendo-client/tree/c228bffaa2796b814f1884237262c16d90f7df96/p/dbnav)
covers search, boards, run details and journey refresh. The
[web profile](https://github.com/public-transport/db-vendo-client/tree/c228bffaa2796b814f1884237262c16d90f7df96/p/dbweb)
uses `int.bahn.de/web/api`, including `/reiseloesung/fahrt?journeyId=…&poly=true`
and `/reiseloesung/verbindung`. The client exposes stopovers, polylines and
load factors where present. Its public methods do not include coach formation
or radar. The raw Navigator response can contain fields outside the client’s
normalized output. See the [API reference](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/docs/api.md)
and [upstream endpoint notes](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/docs/db-apis.md).

## Requests and responses

The successful Navigator requests used the oracle's header pattern without an
API key, account or session cookie. The paths in the first six rows are relative
to `https://app.services-bahn.de/mob`. The body summary and field names record
the observed responses.

| Endpoint | Observed result |
| --- | --- |
| `POST /location/search` (`location.v3`) | 200. Exact Hannover Hbf result with `evaNr: "8000152"` and full `locationId`. |
| `POST /bahnhofstafel/abfahrt` (`bahnhofstafeln.v2`) | 200 with full `locationId` as `ursprungsBahnhofId`, local `datum` and `anfragezeit: "18:17"`, and an explicit list of rail product enums. Earlier shorthand request returned 400 `MOB/VALIDIERUNG`. Board rows give `zuglaufId`, `zugnummer`, direction, planned and expected time, platform and a `wagenreihung` flag. |
| `GET /zuglauf/{encoded zuglaufId}` (`zuglauf.v2`) | 200 for ICE 572, RE8 4428 and RE2 82836. All three returned calls and route shapes. Two contained a current position point. |
| `POST /angebote/fahrplan` (`verbindungssuche.v9`) | 200 for Hannover Hbf → Hamburg Hbf, second class, using the oracle body. The ICE 572 leg carried both classes' occupancy forecasts and the same `zuglaufId` as the departure board. |
| `POST /trip/recon` (`verbindungssuche.v9`) | 200 with the ICE 572 connection's opaque `kontext` sent as `reconCtx`. The leg returned three coordinate groups with 2, 410 and 2 points. The initial search response's ICE 572 leg had no `polylineGroup`. |
| `GET /zuglaeufe/{train}/halte/by-abfahrt/{eva}_{planned departure}/wagenreihung` (`wagenreihung.v3`) | Empty 404 for all three trains. For ICE 572, also reproduced with the literal `ICE_572` and `8000152_2026-12-30T18:20:00+01:00` supplied as `risZuglaufId` and `risAbfahrtId` on the journey leg. The board advertised `wagenreihung: true` for all three, so the flag alone did not establish availability through this path. An empty 404 leaves the cause unknown. |
| `GET https://int.bahn.de/web/api/reiseloesung/abfahrten` | 403, JSON `OPS_BLOCKED`. The direct sample stopped at that response. |
| `GET https://www.bahn.de/web/api/reisebegleitung/wagenreihung/vehicle-sequence` | Follow-up at 18:45 CET on 30 December 2026. A direct, unauthenticated GET for ICE 572 used `administrationId=80`, `category=ICE`, `date=2026-12-30`, `evaNumber=8000152`, `number=572` and `time=2026-12-30T17:20:00.000Z`. It returned HTTP 403 with JSON `status: "ERROR", code: "OPS_BLOCKED"`. It supplied no coach data and did not verify coverage for that train. The same route returned HTTP 200 JSON from the bahn.de website session for ICE 1284; see the website flow row and the [formation findings](train-formations.md). |
| `GET https://www.bahn.de/web/api/reiseloesung/fahrt` | Called by the www.bahn.de website session as `/web/api/reiseloesung/fahrt?journeyId=…&poly=true` and returned HTTP 200 JSON. Direct anonymous access was not tested in this sample. |
| `GET https://www.bahn.de/web/api/reiseloesung/position/{riFahrtId}` | Called by the www.bahn.de website session and returned HTTP 200 JSON with `lat`, `lon`, `speed` and `timestamp`. Direct anonymous access was not tested in this sample. |
| bahn.de passenger website flow | At 18:50 CET, the Hannover–Hamburg search in an automated fresh browser session redirected to an access-error page with code `751` and a bot-detection message. At about 19:09 CET, a server-side headless Chromium session on www.bahn.de (no login) loaded the Hannover Hbf → Hamburg Hbf results and coach-order view. For ICE 1284 (Hannover Hbf 19:22 → Hamburg-Altona), Fahrtinformationen → Wagenreihung called `GET https://www.bahn.de/web/api/reisebegleitung/wagenreihung/vehicle-sequence?administrationId=80&category=ICE&date=2026-12-30&evaNumber=8000152&number=1284&time=2026-12-30T18:22:00.000Z` and received HTTP 200 JSON. ICE 1176 showed no formation and the label `Sitzplätze aktuell nicht reservierbar`. |
| Transitous v6 `/stoptimes` and `/trip`, IRIS `/plan/8000152/261230/18` and `/fchg/8000152` | 200 for the matched queries below. The Transitous station request used stop ID `de-DELFI_de:03241:31` and a descriptive project user agent. IRIS returned XML. |

The media-type suffixes above use the prefix `application/x.db.vendo.mob.`
and suffix `+json`. Sources for the request shapes are the
[Navigator board formatter](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/p/dbnav/station-board-req.js),
[run formatter](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/p/dbnav/trip-req.js)
and [journey refresh formatter](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/p/dbnav/journeys-req.js).

## Stopovers, geometry and train position

`halte[]` gave ordered stop records with station EVA, planned and expected
arrival/departure when present, platform, additional-stop flag and notes.
ICE 572 had six calls from Frankfurt(M) Flughafen Regionalbf to Hamburg-Altona.
It was planned out of Hannover at 18:20 on platform 7 and expected at 18:21.
RE8 4428 had 13 planned calls and a Hannover cancellation under
`ersatzhaltNotiz.typ: "GECANCELT"`. RE2 82836 had 20 calls from Göttingen to
Uelzen. Its Hannover departure was planned and expected at 18:40 on platform 8.

The run response supplied `polylineGroup.polylineDesc[].coordinates` with
latitude/longitude objects and `delta: false` in the samples. There were 1,390,
401 and 448 points respectively for ICE 572, RE8 4428 and RE2 82836.
`echtzeitposition.fahrtverlauf` also carried a GeoJSON FeatureCollection of
route segments for each run, including the cancelled RE8. These are useful
for tracing a selected run. The sample did not validate the geometry against
track actually traversed. The [client polyline parser](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/parse/polyline.js)
keeps the longest coordinate description, so a client consumer should check
which route parts survive normalization.

The vehicle point is a separate field, `echtzeitposition.position`.
The timestamp is `letzteAktualisierung`. Coordinates below are latitude,
longitude as supplied by DB.

| Train | `echtzeitPositionVorhanden` | Point evidence |
| --- | --- | --- |
| ICE 572 | `true` | `52.3723441667, 9.756478` at 17:18:49 UTC, `quelle: "SENSOR"`, `geschwindigkeit: 0`. One repeat returned `52.3723456667, 9.7564865` at 17:19:29 UTC with the same source and speed. |
| RE2 82836 | `true` | `52.28656, 9.81868` at 17:17:35 UTC, `quelle: "SIGNALLING"`, `richtung: 336`. |
| RE8 4428 | `false` | The run had `fahrtId` and route geometry. The response omitted `position`. |

Vendo therefore can supply a timestamped, source-labelled train position for
an individual run. DB says onboard GPS is among its inputs and warns that
positions can lag or disagree with the real-time timetable. The payload does
not establish which sensor produced the ICE point, the precision of the
signalling point, coverage beyond this sample, or a supported area-wide
vehicle feed. [DB on where positions appear](https://www.bahn.de/faq/echtzeit-position-zug)
· [DB on position freshness](https://www.bahn.de/faq/echtzeit-position-aktuell).

## Formation, accessibility and occupancy

- **Coach order and sectors.** DB advertises same-day formation in Germany
  for ICE, IC and EC in Navigator, including travel direction, expected
  platform sector, class and equipment. Its regional FAQ also describes
  formation and accessibility details when available. The community client's
  December 2024 capture returned 200 for ICE 947 on the former mobile host.
  It showed `status: "MATCHES_SCHEDULE"`, `fahrtrichtung`,
  `gleis.sektoren[]`, and ordered `fahrzeuggruppen[].fahrzeuge[]` with
  `ordnungsnummer`, vehicle class/type, `positionAmGleis.sektor` and
  `ausstattungsmerkmale[]`. Coaches 24 and 25 were in sector B with
  `WHEELCHAIR_SPACE: AVAILABLE` and `TOILET_WHEELCHAIR: UNDEFINED`.
  This is historical schema evidence. The Hannover mobile calls supplied
  no current coach or sector records. On 30 December 2026, the newer bahn.de
  web UI returned ICE 1284's formation from its own session: HTTP 200 with
  `departureID`, `departurePlatform`, `groups[].transport` and
  `groups[].vehicles[]` carrying `type.category`, `vehicleID`,
  `orientation`, `status`, `platformPosition.start/end/sector` and
  `amenities[].type/status`. The rendered view for Hannover Hbf platform 8
  showed direction BACKWARDS and seven coaches numbered 21–28 in sectors B–E,
  including a first-class control car in sector E, a dining car in D and
  bicycle spaces on coach 24. A direct unauthenticated GET to the same route
  still returned `403 OPS_BLOCKED`, so access depended on the website session.
  The documented RIS::Transports routes and access constraints are in
  [DB train formations and carriage accessibility](train-formations.md).
  [Community report naming the route](https://github.com/marudor/bahn.expert/issues/1113).
  [DB formation guide](https://www.bahn.de/service/zug/fahrtinformationen)
  · [DB regional formation FAQ](https://www.bahn.de/faq/welche-informationen-zeigt-die-wagenreihungs-anzeige-fuer-nahverkehrszuege)
  · [Historical response capture](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/docs/dumps/PCAPdroid_16_Dec_19_49_08_coachseq.txt).
- **Bicycle and wheelchair facilities.** Run-level `attributNotizen` included
  `FB` (limited bicycle carriage) on both regional trains, `RO` (wheelchair
  space) on RE2, `EH` (onboard boarding aid) on RE8, and `EP` (arrange
  boarding with station staff) on ICE 572. The ICE 786 journey leg also
  had `FR` (bicycle reservations required), `FB` and `EH`. These support
  specific passenger notes at the level where DB reports them. A facility,
  transport condition, confirmed reservation and accessible boarding are
  distinct claims. For example, Transitous returned `bikesAllowed: false`
  for RE8 4428 while Vendo reported limited carriage on the run, which DB
  and IRIS both showed as cancelled at Hannover. Keep absent or conflicting
  data unknown. [Existing bike-carriage handling](../buses-and-routing.md#4-the-bike-which-is-the-whole-point)
  · [Client hint dictionary](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/parse/hints-by-code.js)
  · [DB accessible travel FAQ](https://www.bahn.de/faq/pk/service/individuelle-reise/barrierefrei-reisen).
- **Occupancy.** The ICE 572 journey had `verbindung.auslastungsInfos` plus
  the same field on its individual leg and stop rows. Its Hannover → Hamburg
  Hbf leg had `KLASSE_1/stufe: 1` (low) and `KLASSE_2/stufe: 2` (medium,
  per the response label). On the full run, second class was level 3 at
  Frankfurt(Main)Hbf and 2 at Hannover. RE2 had second-class level 2 at
  Hannover with no first-class entry. The cancelled RE8's Hannover records
  gave level 0 for both classes with an explicit unavailable label. Read
  the class and the relevant leg or stop segment, preserving zero or an
  omitted class as unknown. DB describes the indicator as a four-level
  forecast and the booking summary as reflecting the busiest segment. The
  regional observation establishes availability for one service only.
  [DB occupancy guide](https://www.bahn.de/service/informationen-buchung/auslastungsinformation)
  · [DB run timeline guide](https://www.bahn.de/service/zug/fahrtinformationen)
  · [Client's class-specific load-factor parser](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/parse/load-factor.js).

## Joining runs across sources

All three matched by verified station, service day, normalized train number,
local planned departure minute and destination. Hannover Hauptbahnhof in
Transitous corresponded to Hannover Hbf, EVA 8000152, at this location.
A line label alone would have missed ICE 572, whose `routeShortName` was
`4` and whose `tripShortName` was `ICE 572`.

| Run and planned Hannover departure (CET) | Transitous v6 `tripId` | IRIS `s@id` |
| --- | --- | --- |
| ICE 572, 18:20, Hamburg-Altona | `20261230_15:39_de-DELFI_3532960078` | `8492890482120243957-2612301539-3` |
| RE8 4428, 18:20, Bremerhaven-Lehe | `20261230_18:20_de-DELFI_3532849159` | `7511239805744604710-2612301820-1` |
| RE2 82836, 18:40, Uelzen | `20261230_17:04_de-DELFI_3532861657` | `-3354869694608438037-2612301704-12` |

The Vendo `zuglaufId` was a separate, opaque HAFAS-style string beginning
`2|#VN#1#ST#…`. The ICE 572 run also included a date-prefixed UUID in
`echtzeitposition.fahrtId`. Neither matched a Transitous or IRIS ID by
equality. Vendo's `risZuglaufId: "ICE_572"` and `risAbfahrtId` supplied
the train and station event components used in the historical formation
path. The latter is a station/time composite distinct from IRIS's event ID.
Keep each identifier in its own namespace. A bounded join should use the
same verified station, normalize markers such as `004428` and `082836`,
and require a unique match with direction or a corroborating stop. Use
scheduled time and account for service-day boundaries, coupled trains and
replacements. The current [IRIS matching code](../../src/iris.ts) and
[live-data notes](../live-data.md#7-german-trains-deutsche-bahns-iris) already
explain those ambiguities.

Vendo and IRIS agreed on ICE 572's 18:21 expected departure, and Transitous
agreed. For RE8 4428, IRIS `fchg` marked the departure `cs="c"` on the same
event ID and Vendo marked the stop cancelled. Transitous still returned the
18:20 Hannover call as uncancelled on the board and in trip detail, even
though the trip detail's top-level leg reported `realTime: true`. For RE2,
all three agreed on the 18:40 expected departure. IRIS expected arrival at
18:27 and Vendo at 18:29, and the Transitous board contained no platform.
The sample supports keeping the current IRIS overlay for station events.

## Access, reuse and smallest feature

Successful keyless requests establish technical reachability at the time of
the sample. The ISC license covers the client code. DB Fernverkehr's
December 2026 passenger terms restrict automated extraction, access outside
the passenger UI and downstream reuse, with exceptions for express approval
and separate agreements. They also reserve the ability to suspend access.
I found no published reuse grant for the sampled Navigator payloads. Treat
DB authorization for access, caching and display as a prerequisite for
shipping any Vendo-backed feature. The documented `RIS::Transports` product
covers coach sequence, sector and equipment, with plans restricted to rail
operators and their authorized representatives. DB's Timetables product is
a separate station-event interface. Transitous has its own usage policy.
[DB passenger terms](https://www.bahn.de/nutzungsbedingungen)
· [Client license](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/LICENSE.md)
· [RIS::Transports](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-transports)
· [DB Open Data and Timetables](https://data.deutschebahn.com/opendata)
· [Transitous usage policy](https://transitous.org/api/).

The client records lack of browser CORS, intermittent blocking, a mobile
hostname change and web API breakage. These point to an unstable app backend.
A production server-side proxy would still need permission. Versioned media
types, incomplete coverage and a successful probe provide no service
guarantee. [Client access and browser notes](https://github.com/public-transport/db-vendo-client/blob/c228bffaa2796b814f1884237262c16d90f7df96/readme.md)
· [Client releases](https://github.com/public-transport/db-vendo-client/releases)
· [Maintainer's 403 report](https://github.com/public-transport/db-vendo-client/issues/46).

The smallest shippable feature now is a DB passenger link for the selected
rail leg, using the planner's existing approach for bahn.de links, with guidance
to open Fahrtinformationen for formation and accessibility.
[Planner's booking link](../../src/routing.ts#L842).
With permission, start with a single optional run lookup on the opened
train or leg. Display one explicitly sourced bike or wheelchair note for a
unique match and leave it blank on missing data, ambiguity or errors. That
provides value to a traveller without a second coach lookup. Class-specific
occupancy and a source-labelled position with a visible update time can follow
once their coverage and freshness are measured. This sample supports no
background fleet polling.

## Alternate access for coach order and sectors

**For a passenger, use DB Navigator's Fahrtinformationen on the day of travel.**
DB also points passengers to db.info for coach plans and platform locations.
Those are passenger interfaces. [DB Navigator formation guide](https://www.bahn.de/service/zug/fahrtinformationen)
· [DB FAQ on viewing formation in advance](https://www.bahn.de/bahnbusiness/faq/wagenreihung-vorab-anzeigen).

**For an Everyline prototype, bahnhoftafel.de has a documented developer API.**
Bahnhoftafel is an independent passenger-information service run by
Thyrakles with train boards, journey search and a daily train-run archive.
It combines sources including DB InfraGO, ÖBB and VBB, and publishes them
through its own API schema. Vendo is DB's first-party passenger backend,
with journey offers and raw train-run data including the source-labelled
coordinates sampled above. Bahnhoftafel adds documented developer access
and historical runs. Its formation can still depend on DB data, and its
calculated positions do not establish the provenance of the raw Vendo points.
[Bahnhoftafel service terms](https://developer.bahnhoftafel.de/docs/nutzungsbedingungen.html)
· [Bahnhoftafel data sources](https://developer.bahnhoftafel.de/docs/datenquellen.html)
· [Vendo client endpoint inventory](https://github.com/public-transport/db-vendo-client/blob/main/docs/db-apis.md).

`GET /v1/formation` takes the station EVA, train category and number, and
planned departure in ISO 8601. For the Hannover sample these are `8000152`,
`ICE`, `572` and `2026-12-30T18:20:00+01:00`. It documents ordered cars,
class, sectors and bike and wheelchair equipment, with a specific
`formation_not_found` response when formation is unavailable. Use the
provider's current planned event time if its schedule differs. The provider
also documents run details and per-stop, per-class occupancy. Its run
position field is described as a calculated position. The public ICE 572
page showed trainset information, but no authenticated Hannover formation
response has been verified here. A Discord login to the developer portal
can create an app key with the `daten` scope.
[Formation API](https://developer.bahnhoftafel.de/docs/referenz/wagenreihung.html)
· [Run and occupancy API](https://developer.bahnhoftafel.de/docs/referenz/zuglaeufe.html)
· [Position field](https://developer.bahnhoftafel.de/docs/referenz/fahrten.html)
· [ICE 572 public page](https://developer.bahnhoftafel.de/zug/ICE_572)
· [Developer account and login](https://developer.bahnhoftafel.de/docs/konto.html).

The provider's terms permit keyed API use within its limits and explicitly
allow its published train-board embed with attribution. Its source list
credits DB InfraGO for coach formation and supplies no specific license in
that row. Before displaying or caching the JSON formation data in Everyline's
own interface, confirm the applicable rights with the provider. A passenger
link or the provider's published embed is available independently of a key.
[Provider terms](https://developer.bahnhoftafel.de/docs/nutzungsbedingungen)
· [Source and attribution list](https://developer.bahnhoftafel.de/docs/datenquellen).

**For a first-party feed, pursue RIS::Transports through an operator or a
mandate from one.** DB lists a time-limited test plan for eligible applicants
and directs access requests to its RIS team. The scope to confirm is
coach order, equipment and platform sectors at a selected departure, with
public display and short-lived caching rights. For source-labelled vehicle
points, pursue RIS::Maps separately. [RIS::Transports access and scope](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-transports)
· [RIS::Maps evidence](bahn-apis.md#train-positions).
