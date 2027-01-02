# Bahn API talks and follow-up research

Source check: 30 December 2026. Marudor's talks document examples encountered
while building the service now known as bahn.expert. Use the examples to design
comparisons. Provider documentation establishes advertised semantics and access,
while the linked project probes record what could actually be retrieved.
[Existing Bahn API research](research/bahn-apis.md) ·
[Vendo endpoint inventory](research/db-vendo.md)

## 2019 recordings

The timings refer to the original German YouTube auto-captions. Automatic
captions can misrecognize station and product names. The conference archives
identify the speaker and the talks. To repeat the caption check, run
`yt-dlp --skip-download --write-auto-subs --sub-langs de-orig --sub-format json3 URL`
for each YouTube recording, then inspect the cues around the linked time.
[GPN19 archive](https://media.ccc.de/v/gpn19-67-bahn-api-chaos),
[MRMCD 2019 archive](https://media.ccc.de/v/2019-188-bahn-api-chaos-jetzt-international)

| Recording | Historical observation | Relevance to Everyline |
| --- | --- | --- |
| [GPN19, 13:46](https://www.youtube.com/watch?v=r0bNIQWgvUE&t=826s) | The DB Navigator/HAFAS board reports delays to the minute. Updates can lag and delay reasons are sparse. | Compare freshness separately from precision, using the same stop and capture time. |
| [MRMCD 2019, 18:46](https://www.youtube.com/watch?v=WQkDY-beg88&t=1126s) | ÖBB's HAFAS knew the Essen long-distance departure but often lacked delay data. The speaker found weaker regional and local coverage. | A known schedule can coexist with unknown live status. Preserve missing delay separately from explicit zero. |
| [MRMCD 2019, 22:34](https://www.youtube.com/watch?v=WQkDY-beg88&t=1354s) | The IC 124 comparison across providers showed gaps in earlier stop delay values. | Preserve timestamped stop observations as they arrive. |
| [MRMCD 2019, 28:24](https://www.youtube.com/watch?v=WQkDY-beg88&t=1704s) | In the reverse direction, DB retained some past stop values and omitted others. The speaker did not test his hypothesized retention window. | A later missing field should leave earlier evidence intact. A stored forecast keeps its forecast label. |

## GPN21 and MRMCD 2025 slides

These findings come from the slide decks. Caption evidence for these claims
remains unverified.

- **GPN21 (2023), boards, journeys and stops.** The deck describes actual times
  in RIS::Boards and RIS::Journeys, cites a roughly 20-hour future horizon
  for Journeys, and shows station and interchange grouping in RIS::Stations.
  It also describes outages in IRIS and gaps across formation sources. Those
  observations are historical. [GPN21 slides](https://de.slides.com/marudor/bahn-api-chaos-der-dritte)
- **MRMCD 2025, positions.** The `journey-positions` samples contain coordinates,
  speed, `journeyID`, `timeInformation` and `timeCreated`. One EC sample is in
  Denmark. A replacement bus has `transportAtStart.type` set to `REGIONAL_TRAIN`.
  The emulated-position example combines `gpsBased: true` with estimated waypoint
  times. Treat mode, coordinate provenance and record age as separate fields.
  [MRMCD 2025 slides, Zugpositionen](https://de.slides.com/marudor/bahn-apis-wer-hat-mehr-chaos-wir-oder-die)
- **MRMCD 2025, railway sections.** The deck shows an ordered list of route numbers
  and start/end operating-unit IDs for a journey, and lists
  `/railways/sections/by-journeyid`. Its separate operating-unit lookup is
  described as limited to adjacent units, with gaps and missing foreign
  coverage. Whether the journey list reflects a live diversion remains open.
  [MRMCD 2025 slides, Polylines](https://de.slides.com/marudor/bahn-apis-wer-hat-mehr-chaos-wir-oder-die)
- **MRMCD 2025, formations and layouts.** The slides distinguish ICE 1 layout
  variants `401.LDV` and `401.9`, with three and one wheelchair spaces,
  respectively. A generic class label cannot identify the variant.
  [MRMCD 2025 slides, Wagenreihung and Layouts](https://de.slides.com/marudor/bahn-apis-wer-hat-mehr-chaos-wir-oder-die)

## Independent evaluations

| Area | Current evidence and access | Reproducible comparison |
| --- | --- | --- |
| **Reported vehicle positions** | DB documents optional positions in Navigator and bahn.de and names GPS as one possible input. The [project probe](research/bahn-apis.md#train-positions) reports anonymous RIS::Maps GET 405 and POST 401. The [Vendo run probe](research/db-vendo.md#stopovers-geometry-and-train-position) returned a source-labelled point for two of three sampled runs, but only for individual runs. Supported third-party access, point semantics and fleet coverage remain unverified. [DB position FAQ](https://www.bahn.de/faq/echtzeit-position-zug) | With authorized access, repeat paired captures on a long-distance corridor and a regional/S-Bahn corridor, including a replacement bus. Match on service day, operator, number and ordered stop calls. Count unmatched, ambiguous and stale points. Compare with [Everyline's position estimates](live-vehicle-positions.md) and record reported versus emulated provenance independently of mode. |
| **Railway sections and diversions** | The [project probe](research/bahn-apis.md#other-apis-worth-testing) recorded a redirect to Verkehrslage and HTTP 500 for a section request without parameters. The Marketplace's approval-gated InfraGO Journeys product documents stop events and journey relationships for its network. A live track-section contract remains unverified. [RIS::Journeys (InfraGO)](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-journeys-netz) | With a supported source, compare ordered route and operating-unit IDs for one regular train, one known diversion and one cross-border journey. Record service day and collection time, and compare the results with the planned path and independently known diversion corridor. [Everyline closures](closures.md) |
| **Station grouping, boards and actuals** | Keyed OpenBoards covers German heavy-rail station events, supports interchange-area expansion and documents planned and forecast calls, cancellations and extra stops. DB lists it as the Timetables successor. RIS::Stations documents group lookups and lists a limited trial and paid plans. The paid RIS::Boards and RIS::Journeys products are each split into DB-operator and InfraGO-network offerings, with access subject to DB approval. The RIS::Boards guide describes scheduled and forecast event values. Check the entitled schema and payload before treating any board field as an observation. The infrastructure API describes actual times at event level. Actual-time completeness, the future horizon and the mapping to Everyline stops remain unmeasured. [OpenBoards](https://developer-docs.deutschebahn.com/doku/apis/Open-API-Baustein-OpenBoards-14071662), [Timetables transition](https://developers.deutschebahn.com/db-api-marketplace/apis-test/product/228384), [RIS::Stations](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-stations), [RIS::Boards guide](https://developer-docs.deutschebahn.com/doku/apis/ris-boards-10686900), [RIS::Boards network access](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-boards-netz), [RIS::Boards operator access](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-boards-transporteure), [RIS::Journeys event schema](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-journeys-netz/api/ris-journeys-netz), [DB operator offering](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-journeys-transporteure) | Use Frankfurt Hbf's upper and lower stops plus a local-mode control. Capture overlapping arrival and departure windows from the supported API and [IRIS/Transitous](live-data.md#7-german-trains-deutsche-bahns-iris). Check membership, cancellations and additional calls. Revisit past calls and count scheduled, forecast, explicitly actual and missing values separately. [Stop IDs](stop-id-coverage.md), [Punctuality](punctuality.md) |
| **Carriage accessibility** | RIS::Transports documents formations at a specific arrival or departure and equipment attributes. Its Marketplace listing advertises a limited trial and restricts regular packages to rail operators and their agents. DB Navigator shows formations on the travel day. The [Vendo probe](research/db-vendo.md#formation-accessibility-and-occupancy) got an empty mobile formation 404, a direct `vehicle-sequence` 403 and one 200 from the bahn.de website session; direct access depended on that session. A supported layout-to-accessibility join and its coverage remain unverified. [RIS::Transports](https://developers.deutschebahn.com/db-api-marketplace/apis/product/ris-transports), [DB Navigator formation feature](https://www.bahn.de/service/zug/fahrtinformationen) | Compare a known ICE 1 variant, a substituted formation and a service with missing layout data. Join at the departure event and count variant-resolved, ambiguous and missing layouts. Keep missing wheelchair capacity unknown. |

Record the product and plan, terms, station or journey identifiers, acquisition
time, and match criteria for each comparison. Confirm display and caching rights
with the provider before integration. Use project-issued credentials for any
authenticated probe. This note uses public documentation and previously recorded
probes. It establishes no authenticated coverage measurements.
