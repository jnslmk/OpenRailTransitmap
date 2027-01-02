# Current disruptions

Unplanned disruptions from DB InfraGO's strecken.info (`Störungen`), drawn live
over the map. Construction possessions are a separate, nightly overlay
(`closures.md`).

## Why a proxy

The API answers only `https://strecken-info.de` (CORS), and many disruptions are
over within hours, so neither the browser nor the nightly build can show them.
`proxy/server.ts` is a small service in between, at
`https://rail-api.lemke.dev/disruptions`.

It asks DB at most once a minute however many visitors there are, keeps serving
the last good answer when DB is unreachable (`fetchedAt` says how old it is),
and sends CORS headers for the map's origin only. CORS does not stop scripts;
the rate limit in front of it does.

The same service hands on VBN's tram delays at `/trip-updates`; see
[`live-data.md`](live-data.md#8-braunschweig-trams-vbns-delays), and serves one
selected train's reported position at `/train-position` from DB's Vendo mobile
API. The browser sends the stop's EVA number, the train label, its mode, the
scheduled stop time, the board side (`ar` for arrivals, `dp` for departures),
the stop's name and the stop beyond the queried stop. The proxy resolves the
station with `POST /mob/location/search` by EVA number, retrying by name when
DB's search does not return that station. It reads the departure or arrival
board with `POST /mob/bahnhofstafel/abfahrt` or `/ankunft`, requests only the
product groups for the train's mode, matches entries by train number
(long-distance) or line plus number (regional/suburban), stop minute within
five minutes and station, then fetches each candidate's run from
`GET /mob/zuglauf/{zuglaufId}`. The run's stop path decides the direction:
`beyond` must come after the queried stop for a departure or before it for an
arrival. More than one surviving candidate is rejected; where the path omits
`beyond`, a lone candidate is accepted. The position comes from the run's
`echtzeitposition.position` (`latitude`, `longitude` and
`letzteAktualisierung`, dropped when `echtzeitPositionVorhanden` is false).
Reports older than two minutes or more than one minute in the future are
dropped. Missing, stale or ambiguous matches return `200 {"position":null}`;
malformed queries return `400` and upstream failures `502`. Results are cached
for 15 seconds, with at most four concurrent lookups and 24 queued. The request
uses the shared Vendo TLS workaround in `shared/db-vendo.ts` (P-256 first and
HTTP/1.1), because DB classifies the default Node ClientHello and because
bahn.de's web API answers `403 OPS_BLOCKED` for board requests from the proxy
host. The map shows a fresh report in place of its Transitous estimate and
names the report's age; otherwise the estimate stays. See
[`live-vehicle-positions.md`](live-vehicle-positions.md) for the policy and the
2027-01-02 live probe.

## Placing a record on the map

Many records name only RIL 100 station codes. The nightly build publishes
`disruption-network.json.gz` (`pipeline/disruption-network.ts`): heavy-rail
track, and the position of every OSM node with a `railway:ref`. The proxy reads
it every six hours and routes each section with the same router as the closures
(`pipeline/lib/railpath.ts`). In a probe of 23 December 2026, OSM had 67 of the
75 codes the feed named.

- A section whose ends have no track between them is marked at its ends, never
  drawn as a straight line.
- DB's own coordinates are used only when no code can be placed.
- What still cannot be placed is counted in the panel.
- U-Bahn and tram stops do not count, since city operators have codes of their
  own: `HB` is Bremen Hbf, but also the U-Bahn at Nürnberg Hbf.

Freight-only and finished records are left out.

## Disruptions on a journey

The planner names a disruption on a train that is due to pass it
(`src/journey-disruptions.ts`). All of these must hold:

- The train's path runs along the disrupted track (within 80 m) for 500 m or half
  the section, or passes a disrupted station within 250 m. Crossing it is not enough.
- The train is there while the disruption lasts, by the times now expected.
- The disruption affects that kind of train, long-distance or regional.

The register names track, not trains. So the text says "Disruption on this
route", never that it is why the train is late, and adds that the train may not be
affected. DB's message is shown as it is, in German.

## Terms

As with the closures, DB InfraGO publishes this as information with no licence
grant. The map credits it wherever it is shown. Unlike the closures, the proxy
republishes a live copy of the current records.

## Running it

| Variable          | Default                                  |
| ----------------- | ---------------------------------------- |
| `PORT`            | `8080`                                   |
| `ALLOWED_ORIGINS` | `https://jnslmk.github.io` (comma list)  |
| `NETWORK_URL`     | the published `disruption-network.json.gz` |
| `DB_CLIENT_ID`    | *(optional)* DB API Marketplace Client-ID  |
| `DB_API_KEY`      | *(optional)* DB API Marketplace API-Key    |
| `DB_API_BASE`     | `https://apis.deutschebahn.com/db-api-marketplace/apis` |

- `GET /stations/:eva` and `GET /stations?evas=...` serve DB InfraGO [OpenStation](https://github.com/dbinfrago/openstation-docs) station accessibility and lift/escalator status without credentials. The proxy streams and indexes the public CC0 NeTEx delivery, refreshes the catalog at most every 12 hours on success, and shares a one-minute cache of the SIRI feed. Live status is omitted when the SIRI snapshot is unavailable or more than 20 minutes old. A missing equipment status in a fresh snapshot is reported as unknown. OpenStation does not populate the previous bike parking, lockers and Wi-Fi fields.
- `GET /timetables/plan/:eva/:date/:hour`, `/timetables/fchg/:eva` and `/timetables/station/:pattern` serve the optional DB Timetables v1 fallback behind `iris.noncd.db.de`. They return `503` when DB Marketplace credentials are unset. When configured, StaDa RIL100 coordinates also supplement OSM operating-point lookups for disruptions.
- `GET /train-position` serves one selected train's fresh reported position from DB's Vendo mobile API (`proxy/train-position.ts`), or `{"position":null}` when DB has no unambiguous fresh report. This consumer route is subject to DB's terms, not an approved partner interface.
- `GET /disruptions` serves live unplanned disruptions routed onto the rail graph, including computed rail `bypasses` around severe/cancelled/diverted sections.
- `GET /disruptions/bypasses` (optional `?id=<key>`) serves the computed rail bypasses and intermediate `via` stations.
- `POST /fare-quotes` is the server-side DB fare comparison adapter (`proxy/fare-quotes.ts`). It accepts the browser quote request with station names and coordinates, validates bounded JSON bodies, answers allowed-origin CORS preflights, and asks DB Vendo for list prices. Responses are `Cache-Control: no-store`; upstream failures answer `502` and the client drops stale or unmatched quotes. The DB search endpoint exposes list minima or partial prices without a named product, so quotes carry `coverage: "list" | "partial"` and `omission: "unknown"`, never `full`. It uses the same TLS workaround as the CLI oracle (`shared/db-vendo.ts`); this consumer endpoint is subject to DB's terms, not an approved partner interface.

Local development:

```bash
ALLOWED_ORIGINS=http://localhost:5173 npm run proxy
VITE_RAIL_API_URL=http://localhost:8080 \
  VITE_DISRUPTIONS_URL=http://localhost:8080/disruptions \
  VITE_TRIP_UPDATES_URL=http://localhost:8080/trip-updates \
  VITE_RAIL_FARE_QUOTES_URL=http://localhost:8080/fare-quotes npm run dev
```

The site build sets `VITE_RAIL_FARE_QUOTES_URL` to
`https://rail-api.lemke.dev/fare-quotes` in `.github/workflows/build.yml`;
the other routes default to `https://rail-api.lemke.dev`.

`/healthz` is liveness only: a DB outage must not restart the container and
lose the last good answer.

## Release

`.github/workflows/proxy.yml` pushes `ghcr.io/jnslmk/openrail-disruptions` from
`main`, tagged with `proxy/VERSION`. To release, merge a new
`MAJOR.MINOR.PATCH` version into `main`. A manual run on `main` can publish
a missing tag. An existing tag is left alone.

Release tags point to a single image index for `linux/amd64` and `linux/arm64`.
The workflow applies the version tag after verifying both descriptors in GHCR
and starting the AMD64 image on a GitHub-hosted runner to check `/healthz`.
The workflow summary records the index digest, platform digests, and smoke-test result.

The hourly Forgejo Renovate workflow checks the public GHCR tags and proposes
the latest eligible version for `rail_api_version` in `nas-ansible`. Patch and minor updates
merge after Forgejo CI passes. Major updates follow the existing review gate.
The VPS auto-deploy controller applies the merged pin.

To reconcile sooner, run **Renovate** on `nas-ansible`'s `main` with
`rail_api_release` enabled. Check the pin PR, then verify the deployed image tag
and request `https://rail-api.lemke.dev/healthz` and the changed route.
GitHub uses its existing package-publish token. Forgejo keeps the merge and
deployment credentials.
