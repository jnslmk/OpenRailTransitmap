# DB journey railway sections and diversion geometry

Checked on 30 December 2026. Keep these endpoints out of Everyline's diversion
pipeline until DB confirms reuse and live samples establish what paths they
represent. The [existing diversion rules](../closures.md) distinguish reviewed
diversions from timetable-based candidates.

## Current access and request flow

The [2025 MRMCD slides](https://de.slides.com/marudor/bahn-apis-wer-hat-mehr-chaos-wir-oder-die)
show a two-element list of section identifiers. Both are on VzG route 6100 and
the first ends at the operating unit where the second starts. The example
contains no coordinates. The slides separately mention
`/railways/sections/by-journeyid` and
`/railways/sections/between-operating-units`. Their host, access and response
contract were not established by this check.

The [Verkehrslage frontend](https://verkehrslage.db.info/de) loaded
[bundle CJeVCnvY.js](https://verkehrslage.db.info/_nuxt/CJeVCnvY.js) at the
time of the check. Search the bundle for `getJourneyRailwaySections` and
`getFeatureCollectionBySections` to trace these requests:

| Step | Request on `verkehrslage.db.info` | What the client expects |
| --- | --- | --- |
| Journey lookup | GET `/api/journey-railway-sections/internal/railway-sections/{journeyID}`, with optional `startEva` and `endEva` | A `sections` array for the requested journey or span |
| Geometry lookup | POST `/api/pathfinder-routing/railway/sections/between-operating-units`, with JSON `{ "sections": [...] }` and `Accept: application/geo+json` | `railwaySectionsResponses` and optional `unresolvableSections` |
| Fallback when no journey sections are available | Pathfinder `/api/pathfinder-routing/railway/sections/between-stop-places` | Geometry derived from the supplied stops |

The frontend supplies configured DB client ID and API key headers for both
lookup calls. DB's [Verkehrslage terms](https://verkehrslage.db.info/en/imprint)
require prior written consent for uses beyond the listed website functions.
No public API contract or reuse permission was found for this flow. DB's
[documented RIS::Journeys](https://developer-docs.deutschebahn.com/doku/apis/ris-journeys-10582266)
describes journey events such as added and cancelled stops. The
[restricted ISR Data Service](https://developers.deutschebahn.com/db-api-marketplace/apis/product/isr-data-service)
documents infrastructure sections. Neither establishes the contract for the
Verkehrslage geometry flow.

## Credential-free reproduction

Run the following from a network that can reach the two hosts. The ID is the
historical cross-border EC example from the slides. It tests HTTP behavior
only, since the journey's age also prevents any inference about live coverage.

```bash
current=https://verkehrslage.db.info
endpoint=/api/journey-railway-sections
id=20250913-1803f2f7-87c3-3753-a085-ca6ce3337616

curl -sS --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}\n' \
  "https://karte.bahn.de$endpoint"
curl -sS --max-time 15 -o /dev/null -w '%{http_code}\n' \
  "$current$endpoint"
curl -sS --max-time 15 -w '\n%{http_code}\n' \
  "$current$endpoint/internal/railway-sections/$id"
curl -sS --max-time 15 -o /dev/null -w '%{http_code}\n' \
  -H 'Accept: application/geo+json' -H 'Content-Type: application/json' \
  --data '{"sections":[{"route":"6100","operatingUnitStart":"AA","operatingUnitEnd":"A118A"}]}' \
  "$current/api/pathfinder-routing/railway/sections/between-operating-units"
```

The old host returned 301 to the same path on the current host. The three
current-host requests returned 500. The journey-specific response included
`data: []` inside an error response, so it cannot count as a successful empty
route. The response did not distinguish missing credentials from other
failures. No slide or frontend credentials were used.

## Evidence needed before integration

- **Ordered geometry.** Use an ordinary domestic train with a current RIS
  journey ID. Compare the section sequence with independently known operating
  points. Verify that each returned geometry can be matched to its requested
  section and oriented in travel direction, including for a reverse journey.
  Preserve repeated sections and test whether a start/end EVA query clips the
  path as expected. Array order alone does not establish feature order or
  coordinate direction.
- **Current diversions.** Compare an ordinary run and a confirmed diverted run
  of the same service, using journey IDs for their respective operating dates.
  Choose a diversion that bypasses a known closed alignment and independently
  verify which corridor the train used. Record lookup time and whether the
  geometry came from journey sections or stop-based routing. A path through
  the advertised stops can still follow the normal alignment between them.
- **Foreign and missing sections.** The 2025 slides describe gaps for
  non-adjacent operating units, foreign track and some other pairs. The
  frontend's `unresolvableSections` handling shows that partial results are
  anticipated, without defining their causes. With authorized access, compare
  a domestic control, a current cross-border run, and a batch that combines a
  resolvable domestic pair and an unresolvable pair. Record which sections
  were returned, omitted or flagged. Keep verified segments disjoint across
  any gap and treat that part of the diversion path as unknown.
