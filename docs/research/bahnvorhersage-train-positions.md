# Bahn-Vorhersage and train positions

Research and live checks on 30 December 2026, with a live follow-up probe on 2 January 2027. DB's web client returned live positions for two ICE services. Everyline's browser request was blocked by CORS, and a request from the VPS host using a fresh ID was rejected by DB. The selected-train lookup is implemented in the `rail-api` proxy (`proxy/train-position.ts`) and the map (`src/live-trains.ts`). After the deployed container's bahn.de board request returned HTTP 403, the proxy switched to DB's Vendo mobile API, the same host and TLS transport already used by `/fare-quotes`.

## Finding

The public evidence does not establish that Bahn-Vorhersage discovered or uses an undocumented train-position API. Its own FAQ says it lacks access to the real-time train positions available to DB and describes the project as a journey planner that scores transfer reliability. On 24 November 2026, maintainer Theo Döllmann announced a broker for **DB OpenBoards**, a documented station-board API. Separately, DB’s own Navigator release dated 24 November introduced current positions for individual trains on its map when position data is available. These are two announcements about different products. [Bahn-Vorhersage FAQ](https://bahnvorhersage.de/#:~:text=Uns%20fehlen%20die%20Daten), [Döllmann’s broker announcement](https://mastodon.social/@mctoel/117672419648862376), [DB OpenBoards documentation](https://developer-docs.deutschebahn.com/doku/apis/Open-API-Baustein-OpenBoards-14071662), [DB Navigator release history](https://apps.apple.com/de/app/db-navigator/id343555245)

## The position endpoint in DB’s web client

The [bahn.de departure board](https://www.bahn.de/buchung/abfahrten-ankuenfte) provides a `journeyId`. The client uses that ID to load `/web/api/reiseloesung/fahrt?journeyId=…&poly=true`. It reads `echtzeitPositionDetails.riFahrtId` from the journey response and calls `GET /web/api/reiseloesung/position/{encodeURIComponent(riFahrtId)}`. The observed position IDs are date-prefixed UUIDs. Whether they are interchangeable with IDs from RIS::Journeys remains unverified. [Journey details and polling implementation](https://www.bahn.de/web/assets/getTransportChipInfo.632438dc.js), [DB URL builder](https://www.bahn.de/web/assets/uriProvider.20900c36.js), [RIS::Journeys documentation](https://developer-docs.deutschebahn.com/doku/apis/ris-journeys-10582266)

The position poller reads a top-level `position` object, uses `position.timestamp` to track freshness, and passes `lat`, `lon` and `bearing` to the map. The client polls every five seconds when live tracking is active and stops polling after HTTP 404. These fields describe what the client consumes. A successful response may contain additional fields. [Journey details and polling implementation](https://www.bahn.de/web/assets/getTransportChipInfo.632438dc.js), [DB map component](https://www.bahn.de/web/assets/GoogleMaps.10421351.js)

### Captured response

The Hannover Hbf departure board led to successful same-origin requests for ICE 941 and ICE 947. The ICE 941 response included a top-level `riFahrtId` and a `position` object. The later ICE 947 request returned HTTP 200 for `20261230-0644312d-fd34-3e7f-a88b-a3824582c60d`. Its `position` object contained these values.

```json
{
  "lat": 52.411159999999995,
  "lon": 9.4204416667,
  "speed": 153.89,
  "timestamp": "2026-12-30T21:52:47Z"
}
```

The timestamp is UTC. Both captured position objects omitted `bearing`. The speed unit remains unverified. These were per-train requests. Coverage beyond the tested trains and bulk availability remain unverified. [DB position FAQ](https://www.bahn.de/faq/echtzeit-position-zug), [DB freshness FAQ](https://www.bahn.de/bahnbusiness/faq/echtzeit-position-aktuell)

### Access from Everyline

| Request path | Observed result |
| --- | --- |
| Everyline origin to bahn.de in Chromium | Chromium blocked access to the ICE 941 response because DB omitted `Access-Control-Allow-Origin`. The same URL returned HTTP 200 from bahn.de in the same browser. |
| VPS host to bahn.de | DB returned HTTP 403 `OPS_BLOCKED` for the Hannover departure board. A plain Node request to the position endpoint using the same fresh ICE 947 ID that worked in the browser also returned HTTP 403 `OPS_BLOCKED`. |
| Everyline origin to `rail-api.lemke.dev` | The existing disruptions route returned `Access-Control-Allow-Origin: https://jnslmk.github.io`, and `/healthz` returned `{"ok":true}`. These checks cover the deployed proxy and its browser-facing CORS configuration. |
| Inside the deployed `rail-api` container to bahn.de | The probe could not run. The VPS account was denied access to the Docker socket, and sudo authentication was unavailable. The DB response from inside the container remains unknown. |

### Proxy implementation and live probe

Implemented on 2 January 2027 in `proxy/train-position.ts` (`GET /train-position`). The browser asks for one selected train at one scheduled stop: it reads the stop's EVA number and name from the map's nearby-station data (`src/iris.ts`), and sends the train label, mode, scheduled stop time, board side (`ar` for the stop the train is approaching, `dp` for the stop it is waiting at) and the station on the other side of that stop.

The first implementation used bahn.de's web client API (`/web/api/reiseloesung/...`). A probe from the development host matched ICE 547 and ICE 7, but from the deployed `rail-api` host the board request answered HTTP 403 while station lookup still passed. The proxy now uses DB's Vendo mobile API (`https://app.services-bahn.de/mob`) over the shared transport in `shared/db-vendo.ts` (the P-256-first TLS profile and Navigator correlation headers already used for fare quotes):

1. `POST /location/search` (`location.v3`) resolves the station's full `locationId` and EVA number when the returned station matches the queried stop. If the EVA number does not resolve to that stop (map station data can carry a wrong or neighbouring number), the proxy searches the stop name instead and picks the matching station.
2. `POST /bahnhofstafel/abfahrt` or `/ankunft` (`bahnhofstafeln.v2`) reads the board five minutes before the scheduled stop, with the local date, `HH:mm` query time and explicit rail product groups for the mode (`HOCHGESCHWINDIGKEITSZUEGE`, `INTERCITYUNDEUROCITYZUEGE`, `INTERREGIOUNDSCHNELLZUEGE` for long-distance; `NAHVERKEHRSONSTIGEZUEGE` for regional; `SBAHNEN` for suburban). One entry must match by train number (long-distance) or line plus number (regional/suburban), stop minute within five minutes and station.
3. `GET /zuglauf/{encodeURIComponent(zuglaufId)}` (`zuglauf.v2`) yields the full `halte` path and the current position. `beyond` must lie after the queried stop on a departure path or before it on an arrival path. More than one surviving candidate is rejected; where DB's path omits `beyond`, a lone candidate is accepted. The position is `echtzeitposition.position` (`latitude`, `longitude`, `letzteAktualisierung`), and is ignored when `echtzeitPositionVorhanden` is false.

A report is kept only when its `letzteAktualisierung` is at most 120 seconds old and no more than 60 seconds in the future. Missing, stale or malformed reports answer `200 {"position":null}`. Station lookup, board and run failures answer `502`. Results are cached 15 seconds; at most four lookups run at once with 24 waiting. The Vendo transport keeps certificate verification and HTTP/1.1 while advertising the P-256-first supported-groups order.

On 2 January 2027, a live probe of the Vendo lookup returned a fresh position for ICE 1275 (Hannover Hbf 18:53 toward Göttingen) and ICE 554; an earlier web-API probe had returned fresh positions for ICE 547 and ICE 7, while RB38 (14422), RE70 (95829) and S5 returned `null`, so regional report coverage is still unestablished.

### Integration status

The first selected-train integration is now wired: for an unambiguous match with a fresh report, the map moves the marker to DB's coordinates and shows the report's age in the train popup; otherwise the Transitous estimate remains. A map-wide integration would still need a supported bulk feed. Container-side verification of the switched route after release and regional coverage remain open.

## What the public client uses

- The web client sends journey search, arrival-board, and journey-refresh requests to its own backend. The mobile journey path requests locations, journeys, trip details, and refreshes through the `dbnav` profile of `db-vendo-client`, then sends journey and trip data to Bahn-Vorhersage for scoring. The published frontend routes and these request paths show a journey planner and station boards. The inspected code yielded no map-position request or vehicle-marker renderer. [Frontend routes at `c8dd323`](https://gitlab.com/bahnvorhersage/bahnvorhersage_frontend/-/tree/c8dd3238e93efce361592eb24206347481f3c09a/app/pages), [web request code](https://gitlab.com/bahnvorhersage/bahnvorhersage_frontend/-/blob/c8dd3238e93efce361592eb24206347481f3c09a/app/stores/main.ts#L54-99), [mobile request code](https://gitlab.com/bahnvorhersage/bahnvorhersage_frontend/-/blob/c8dd3238e93efce361592eb24206347481f3c09a/app/utils/appDataGathering.ts), [backend handlers at `5c0e41e`](https://gitlab.com/bahnvorhersage/bahnvorhersage/-/blob/5c0e41e7f0d4d41d56d12c8c56563898b0305d45/webserver/api.py#L83-202)
- The frontend declares an optional `currentTripPosition` field and an optional `radar` method in its vendor types. The maintainer’s client fork has example payloads mentioning `currentTripPosition`, while its own API reference lists radar as unsupported. These declarations and examples establish vocabulary only. The backend’s `LiveMaps` reference labels the source of a table of construction and disruption codes. [Frontend position type](https://gitlab.com/bahnvorhersage/bahnvorhersage_frontend/-/blob/c8dd3238e93efce361592eb24206347481f3c09a/app/types/vendoClientTypes.d.ts#L704-708), [client fork examples](https://github.com/McToel/db-vendo-client/blob/c228bff/docs/departures.md), [client fork API reference](https://github.com/McToel/db-vendo-client/blob/c228bff/docs/api.md#L5-L18), [backend disruption helper](https://gitlab.com/bahnvorhersage/bahnvorhersage/-/blob/5c0e41e7f0d4d41d56d12c8c56563898b0305d45/helpers/ObstacleOlly.py#L15-30)

## Upstream data and access

| Source | What it provides | Access |
| --- | --- | --- |
| Bahn-Vorhersage’s OpenBoards broker | DB publishes scheduled and real-time station arrivals and departures, platforms, cancellations, and related journey information. The broker republishes those boards over MQTT with a scrape timestamp. Its documentation reported long-distance coverage only at the time checked. [DB documentation](https://developer-docs.deutschebahn.com/doku/apis/Open-API-Baustein-OpenBoards-14071662), [broker documentation](https://bahnvorhersage.de/open-data/open-boards/), [scraper at `e113046`](https://gitlab.com/bahnvorhersage/easy_open_boards/-/blob/e11304618130f38d5ec2bcfffba64ce22fb97cc7/scraper/src/main.rs) | The maintainer offers broker credentials on request. [Broker access](https://bahnvorhersage.de/open-data/open-boards/) |
| Bahn-Vorhersage’s historical delay archive | Raw station timetable and change records come from DB Timetables. Parsed rows describe station arrivals and departures and contain **stop coordinates**. The project reports near-national coverage since September 2021 with collection gaps, and forecast histories since September 2023. `is_final` identifies the last update received, so earlier timestamps are forecasts. [Raw schema](https://bahnvorhersage.de/open-data/raw-data/), [parsed schema and coverage](https://bahnvorhersage.de/open-data/parsed-train-delays/) | Annual archives are available through Mobilithek under ODbL. The publisher names Bahn-Vorhersage and DB for raw data, plus Trainline and DELFI for parsed data. The project’s FAQ declines third-party use of its production journey API. [Raw archive licence](https://bahnvorhersage.de/open-data/raw-data/#:~:text=Lizenz), [parsed archive licence](https://bahnvorhersage.de/open-data/parsed-train-delays/#:~:text=Lizenz), [API FAQ](https://bahnvorhersage.de/#:~:text=Darf%20ich%20die%20API) |
| DB Navigator and bahn.de | DB shows the route and, for an individual train with available data, its current position. DB says GPS contributes to the position estimate. Its FAQ does not specify the sensor mix, update cadence, accuracy, or full operator coverage. [DB position FAQ](https://www.bahn.de/bahnbusiness/faq/echtzeit-position-zug), [DB Navigator release history](https://apps.apple.com/de/app/db-navigator/id343555245) | DB documents a passenger feature. The sources reviewed document no bulk position feed for that feature. [DB position FAQ](https://www.bahn.de/bahnbusiness/faq/echtzeit-position-zug), [DB developer data-stream catalogue](https://developer-docs.deutschebahn.com/doku/datenstroeme/stroeme-gtfs-10582270) |
| DB InfraGO LiveMaps | An operational map combining timetable, actual operations data, and rail geodata. Its product description says the data is fed from DB operations systems and updated about once a minute. [DB LiveMaps product description, pp. 3–5](https://www.dbinfrago.com/resource/blob/12613260/29016fdd95d608b4d0505ecdf56f683f/Produktbeschreibung-LiveMaps-2024-data.pdf#page=3) | DB InfraGO requires registration for LiveMaps. [Network Statement 2027](https://www.dbinfrago.com/resource/blob/13706110/9c14729d7145e42705e98d499eec4b0a/INB-2027_EN_final-data.pdf#page=139) |

Döllmann also published a separate Transitous timetable and real-time data archive announcement on 30 December. The project’s write-up describes using Transitous agency feeds for transfer reliability research. That announcement gives no evidence of a newly discovered DB position feed. [Archive announcement](https://mastodon.social/@mctoel/117875561623479877), [Bahn-Vorhersage plans for Transitous](https://gitlab.com/bahnvorhersage/bahnvorhersage_frontend/-/blob/c8dd3238e93efce361592eb24206347481f3c09a/app/pages/blog/transitous-plans.vue#L10-32)

## Relevance to this map

A real-time arrival or departure supplies timing at a known stop. A marker animated between those stops using elapsed time and route geometry is a **modeled position**, even with fresh forecasts. A **reported position** needs coordinates tied to a vehicle observation, ideally with the measurement timestamp. DB’s description supports calling its own passenger feature GPS-informed where available. It gives no basis to assign that provenance to an interpolated marker on this map. [Existing position research](../live-vehicle-positions.md), [GTFS Realtime vehicle position](https://gtfs.org/documentation/realtime/reference/#vehicleposition), [DB position FAQ](https://www.bahn.de/bahnbusiness/faq/echtzeit-position-zug)
