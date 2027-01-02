# DB train formations and carriage accessibility

Checked 30 December 2026. Keep this as a research finding. The documented DB
formation API requires approved access, and Everyline has no verified live
coverage or layout catalogue for this feature.

## Access and coverage

DB's RIS::Transports lists separate endpoints for arrivals and departures.
There are journey-wide lookups and event-specific lookups. The event-specific
paths are `GET /vehicle-sequences/arrivals/{journeyID}/{arrivalID}` and
`GET /vehicle-sequences/departures/{journeyID}/{departureID}`. DB describes
ordered vehicles, platform sectors, coupled services and carriage equipment
such as boarding aids and accessible toilets. The selected stop and event
direction matter. A train can split or join there, and a terminating service
can have an arrival without a departure.
[DB API Marketplace](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-transports)

The Marketplace reserves access, including the trial, for railway operators
and selected third parties acting on their behalf. DB approves eligibility and
agrees terms by contract. No authenticated API call was made. DB describes
`GET /vehicle-sequences/administrations` as a list of administrations with
potential data. Even an operator on that list can have missing events.
Coverage by operator, direction and time before or after a stop remains
unmeasured. DB's passenger documentation shows day-of-travel formation in
Navigator and describes coverage for most DB Regio services. That describes
the passenger product and supplies a comparison point for future API checks.
[Marketplace access and coverage](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-transports) ·
[DB Navigator](https://www.bahn.de/service/zug/fahrtinformationen) ·
[DB Regio accessibility information](https://www.bahn.de/service/individuelle-reise/barrierefrei/eingeschraenkte-mobilitaet)

The community `db-vendo-client` inventory documents a departure-keyed coach
sequence used by DB's passenger clients. The direct probe on 30 December 2026
is recorded in [DB Vendo / Movas passenger data](db-vendo.md#formation-accessibility-and-occupancy).
Keyless `GET /mob/zuglaeufe/{train}/halte/by-abfahrt/{eva}_{planned departure}/wagenreihung`
(`wagenreihung.v3`) returned an empty 404 for ICE 572, RE8 4428 and RE2 82836,
despite `wagenreihung: true` on the departure board. Reproducing ICE 572 with
literal `risZuglaufId` and `risAbfahrtId` values also returned 404; the cause
remained unknown.

The newer `GET https://www.bahn.de/web/api/reisebegleitung/wagenreihung/vehicle-sequence`
returned `403 OPS_BLOCKED` to a direct anonymous request for ICE 572. In the
bahn.de website session, the same route returned HTTP 200 JSON for ICE 1284
with `departureID`, `departurePlatform`, `groups[].transport` and
`groups[].vehicles[]` carrying `type.category`, `vehicleID`, `orientation`,
`status`, `platformPosition.start/end/sector` and `amenities[].type/status`.
The rendered view for Hannover Hbf platform 8 showed seven coaches numbered
21–28 in sectors B–E, direction BACKWARDS, a first-class control car in
sector E, a dining car in D and bicycle spaces on coach 24. ICE 1176 showed no
formation and `Sitzplätze aktuell nicht reservierbar`. Access therefore
depended on the website session. Production access, reuse terms and arrival
support remain unverified.
[DB API inventory](https://github.com/public-transport/db-vendo-client/blob/main/docs/db-apis.md)

## ICE 1 layout variants

In the MRMCD 2025 deck, read the notes under **Wagenreihung**, then the two JSON
examples under **Layouts**. The notes report three wheelchair spaces for
`401.LDV` and one for `401.9`. The JSON separately shows `401` and `401.LDV`
sharing the same ICE 1 construction label. This is historical evidence that the
generic construction label can lose layout distinctions.
[MRMCD 2025 slides](https://de.slides.com/marudor/bahn-apis-wer-hat-mehr-chaos-wir-oder-die)

DB's fleet page confirms three wheelchair spaces for the modernised ICE 1 as a
whole, and a published drawing served under the `401.LDV` filename identifies
that drawing as modernised ICE 1. The DB fleet page describes the other ICE 1
configuration as having two wheelchair spaces plus a shared overflow
wheelchair/pram space. It does not assign that configuration a layout ID.
The `401.9` count remains a slide observation, with its mapping and scope
unconfirmed. In particular, a whole-train capacity must never be attached to
each coach that carries a layout identifier.
[DB ICE 1 fleet page](https://www.bahn.de/service/ueber-uns/zugtypen/ice-1) ·
[401.LDV drawing](https://beta.bahn.expert/WRSheets/401.LDV.pdf#page=3)

## Reproduce the live check with approved access

1. Confirm with DB that the subscription permits passenger display and any
   intended caching. Record the API version and eligible administrations.
2. Select current RIS journeys from DB long-distance, DB Regio and another
   operator if available. Include an intermediate stop with both events, a
   terminus, and a join or split. Resolve the matching RIS journey and event
   IDs first. Use service date, operator, stop, scheduled event time and
   direction to check the match against the Everyline trip. Train numbers
   alone can recur.
3. Request both event directions where they exist. Record query time, operator,
   event direction and response status, then distinguish a returned sequence,
   an empty result, an authorization failure and a lookup failure. Compare
   coach order, sectors and equipment against the same event in the passenger
   product where displayed. Repeat near the event and around a known change.
   Report successful sequences over valid requests separately by operator
   and direction, with the time window and sample size.
4. Compare the exact returned layout IDs, their scope and any equipment
   annotations against a current source that documents each variant. Keep
   unknown IDs and missing or conflicting fields unknown. Verify carriage
   identity, wheelchair capacity, boarding aids and accessible toilets
   separately. Capacity describes the configuration. Reservation availability
   and boarding at the selected platform need their own evidence.

With approved access and matching evidence, the first useful display would be
the ordered coaches and explicitly reported equipment for a selected arrival or
departure. Keep layout-derived detail conditional on a verified exact-ID match.
