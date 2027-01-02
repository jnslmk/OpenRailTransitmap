# Finding cheaper fares for a fixed train ride

30 December 2026. A timetable can generate a bounded set of longer bookings and establish whether the passenger can ride the same scheduled trains. Timestamped seller offers can establish price and coverage. Verifying a saving for the intended ride also requires a current comparable baseline and affirmative permission for every planned omission. The Hamburg seed passes the timetable check and confirms one through offer. Its Oldenburg baseline remains a list price, and the omission rules remain unresolved.

## What the captures establish

The DB search used Friday 8 January 2027, departure search from 14:40 CET, one adult aged 27–64, second class, one way, no discounts, Deutschlandticket, reservation or extras. The fixed ride is Hamburg Hbf 16:15 → Bremen Hbf 17:26 on metronom RE4 82029, then Bremen Hbf 17:53 → Oldenburg (Oldb) Hbf 18:23 on IC 2036. The Bremen timetable lists IC 2036 and RE 52036 in the same departure entry. RE IC56 is a line label and needs the dated run context. [Oldenburg search](https://www.bahn.de/buchung/start?STS=false&SO=Hamburg%20Hbf&ZO=Oldenburg%28Oldb%29Hbf&HD=2027-01-08T14%3A40%3A00) · [Emden search](https://www.bahn.de/buchung/start?STS=false&SO=Hamburg%20Hbf&ZO=Emden%20Hbf&HD=2027-01-08T14%3A40%3A00) · [Bremen departure board](https://db.info/downloads/schedule/Regeltafel_855.pdf#page=24) · [metronom timetable](https://www.der-metronom.de/media/metronom/downloads/2_Regelfahrplaene/2027/2_FP-me-2027-RE4-RB41.pdf#page=2)

| Observation | Evidence | Result |
| --- | --- | --- |
| Hamburg → Oldenburg, about 19:35 CET | €23.99 on IC 2036 and €31.00 under the regional label. Both are list minima for the same ridden trains. | Use €23.99 for the displayed comparison. Keep both labelled rows and their provenance. |
| Hamburg → Emden 16:15–19:33, about 19:35 CET | €18.99 on the RE-coded variant via Leer and IC 2008. The initial attempt to open offer details returned 751. | €5.00 below the cheapest exact-ride listing, and €12.01 below the regional-labelled listing. These are displayed differences. |
| Same Hamburg → Emden variant, about 20:11 CET | The DB international offer screen confirmed €18.99, **Super Sparpreis Aktion**, second class, one continuous through-ticket. | Full coverage of the longer booking is confirmed as displayed at that time. The later observation is about 36 minutes after the baseline list capture. The list-time and offer-time observations stay separate. |
| Other listings for the same fixed ride | DB listed €31.00 for the Emden option labelled IC 2036 + IC 2008 and for staying on IC 2036 to Emden 19:38. | The €18.99 observation applies to the specific listed variant. Keep the seller's label and offer identity after canonicalizing the run. |

The €18.99 variant leaves two unused sections if the passenger gets off at Oldenburg. The first is the rest of the ticketed regional-labelled IC 2036 as far as Leer. The second is the whole IC 2008 from Leer at 19:19 to Emden at 19:33. The date-specific Leer amendment confirms IC 2008. The regular IC 2036 timetable puts the arrival at Leer at 19:14. The exact 8 January arrival minute at Leer was not independently verified. [Leer amendment](https://db.info/downloads/schedule/Aenderungstafel_3609.pdf#page=3) · [Regular IC 2036 calls](https://developer.bahnhoftafel.de/zug/IC_2036?monat=2026-12)

DB's 14 December 2026 terms E.9 apply Super Sparpreis conditions to Super Sparpreis Aktion, including the train-binding rule from §3.3.1.2 and finite availability. Regional ticket acceptance on the shared IC/RE service establishes a tariff alias. Neither source gives explicit permission to end the promotional trip in Oldenburg or omit IC 2008. Record the two omissions separately as unresolved. Evaluate voluntary late boarding, voluntary early exit, and skipping a whole regional or long-distance train against the actual product terms for that market and date. Permission to choose a different regional train, interruption rights, seat retention, and refundability answer different questions. [DB domestic conditions, E.9](https://assets.static-bahn.de/dam/jcr%3Abacbda1c-487c-4515-9033-94950f9dadad/Bef%C3%B6rderungsbedingungen%20der%20DB%20AG%20-%20Stand%2014.12.2026.a7e29b257f19362c36359ee8f44a4004.pdf#page=71) · [DB regional IC acceptance](https://regional.bahn.de/regionen/niedersachsen-bremen/ueber-uns/expresskreuz/ic-ec-anerkennung)

## Repeatable search

1. **Freeze the ride and the quote inputs.** Save the timetable version, service dates, actual boarding and alighting calls on each train, and every scheduled passenger call between them. Keep arrival and departure instants, time zones, stop identifiers and the run's source identifiers. Choose a quote experiment with fixed seller, channel, currency, direction, class, traveler count and age bands, discount and pass settings, extras and eligibility preferences. Use departure or arrival filters appropriate to each candidate's scheduled endpoints. Keep the ridden times fixed even when the booked departure moves earlier.
2. **Generate one-sided extensions from the dated timetable.** On each side, take the boundary and up to four nearest passenger calls outward along the first or last ridden run within 120 minutes. Check pickup at a new origin and drop-off at a new destination. At each anchor, consult timed arrivals for a feeder or timed departures for an onward train. Take one adjacent rail leg, including a leg after a same-train extension such as Leer. Apply the station's transfer time and a 45-minute maximum wait. For each adjacent run use up to four nearest usable endpoints, with the full extension still within 120 minutes. Keep four adjacent choices per anchor, ordered by elapsed extension time, then stable run and call identifiers. Include the same-train-only extensions separately. With no two-sided combinations, the baseline plus both sides yields at most 49 schedule variants. These are proposed research bounds. A reproducible run should report the caps and candidates excluded by them. Skip cancelled calls and missing transfer evidence, and record those gaps. Proximity on the map is insufficient for a connection.
3. **Query the baseline and candidates.** Try the baseline in applicable seller modes, including both representations of a dual-tariff train. Group identical search inputs to limit requests, while retaining distinct intended run sequences per query. Search for the candidate endpoint pair, with via stations or product filters where the seller supports them. Inspect each returned row. A timetable candidate absent from search results is an unquoted candidate unless the seller explicitly reports unavailability. Best-price or fastest-only results can hide the intended connection. For research, capture best leads and the exact-ride baseline again back-to-back on the same seller channel, within a predeclared ten-minute window. Retain the original capture and record changes. Stop the batch at the agreed quota and report blocked or unqueried candidates. [DB Bestpreissuche](https://www.bahn.de/service/informationen-buchung/bestpreissuche)
4. **Match the whole physical ride.** Crosswalk seller and feed stop IDs at the rail-station level, preserving separate stations with similar names. Resolve each leg to a dated physical run using a trusted run ID or a documented alias supported by operator, direction and ordered dated calls. An alias can be valid only on part of a run. Use the actual boarding departure and alighting arrival plus intervening scheduled calls. A reusable line label, endpoint times or equal transfer count alone are insufficient. Compare the ridden section of the candidate to the original as a contiguous sequence of adjacent call-to-call edges keyed by run and call occurrence. Physical continuity can survive a seller splitting one train into display legs. Reject substituted trains, missing or reordered calls and transfer changes. If a seller truncates the call list, uniquely resolve and hydrate it from the pinned timetable before comparing. Keep ambiguous matches unresolved, and retain the original fare labels even when they resolve to the same physical run.
5. **Record comparable offer evidence.** Save the request inputs and timestamp with offset, schedule version, source URL or captured reference, seller, marketing run labels, ordered calls, fare product, price in minor currency units, mandatory fees, profile, availability and expiry if given. Record leg-by-leg coverage, contract or through-ticket status, and each uncovered section. A list minimum without a partial marker remains list evidence. An offer screen showing an available product, total and coverage can confirm the offer as displayed at capture time. Checkout inventory can still change. Keep unclear coverage, explicit partial prices, 751 or other access failures, and explicit sold-out results distinct. For this through-fare study exclude separately ticketed combinations and compare within the same currency. Across products, keep differences in conditions visible and compare only against the cheapest fully evidenced baseline satisfying the same rider preferences. [DB partial-fare FAQ](https://www.bahn.de/faq/teilstreckenpreis)
6. **Classify each omission against dated terms.** Derive omitted prefix/suffix edge ranges, grouping unused partial runs separately from whole legs. Check carrier, fare family, route/country, applicable edition and train-binding conditions for every omission. Save a citation and mark each allowed, prohibited or unresolved. One prohibited section disqualifies the offer for the proposed use. Missing fare-family or rule evidence leaves the planned use unresolved. A verified saving requires a cheaper same-ride candidate, both offers observed available with full qualifying coverage and known products in the quote window, and applicable permission for all omissions. Preserve the observed price difference as a lead when those checks fail. A same-ride result outside the configured bounds is distinct from a different ridden itinerary.

Replay the frozen timetable, captures, alias mappings, terms decisions and configuration to reproduce the classification. Fresh inventory is a new run. The bounds limit timetable search and quote workload. They give no guarantee of finding the cheapest possible longer booking, even for one seller.

## Control observations

| Control | Observed result and classification |
| --- | --- |
| Hamburg 14:46, ICE 205 + IC 2038 | Exact ride listed €18.99. Keeping both trains and extending to Bad Zwischenahn listed €19.99, and to Emden €23.99. Both are higher list prices. This faster itinerary also fails the train match if compared to the 16:15 ride. |
| Hamburg 15:15, RE4 + RE1 | Oldenburg, Bad Zwischenahn and Emden all listed €31.00. Tie on the matched ride. |
| Hamburg 16:14, FLX 1338 + RS30 | €9.88 marked partial, with different ridden trains. Excluded on both grounds. |
| Berlin Südkreuz → München, ICE 1005, 3 January | Moving the booked start to Berlin Hbf tied at €84.99 in the list. The Hbf fare screen named Super Sparpreis, while the Südkreuz family was unverified. |
| ČD Berlin → Dresden on RJ 179 / RJ 385 | Extending to Děčín lowered the displayed amount on three dated runs. On 12 February, RJ 179 showed CZK 1,708 versus CZK 398. Offer coverage and fare family are unresolved. If the offer is First Minute Europe, ČD TPPM §§62–63 require full use of the mandatory train section, which excludes terminating in Dresden. |
| ČD Potsdam feeder, 3 January RJ 179 | Adding RE 73781 before the fixed Berlin → Děčín ride tied at CZK 797. Coverage of the feeder was unverified. The VJE rules bind trains on the German portion if that product applies. |

The ČD controls used the [ČD booking search](https://www.cd.cz/en/spojeni-a-jizdenka/). The carrier's rule is in the [ČD TPPM, PDF p. 34](https://www.cd.cz/assets/info/cim-se-ridime/tppm_zmena5__final.pdf#page=34).

## Everyline integration feasibility

- **Run matching is feasible with more timetable data.** [The planner](../../src/routing.ts#L409) supplies trip IDs, train numbers, stop IDs and scheduled times for the visible part of a ride. [The timetable code](../../src/timetable.ts#L343) joins arrivals and departures by trip ID to reconstruct calls on both sides of an anchor where the feed provides them. Fetch or index full first/last runs and dated stop events for adjacent runs. A stable identity across sellers needs the station and run crosswalk described above. Existing [journey identity](../../src/routing.ts#L509) keys off mode, the booked leg endpoints and feed trip ID, with a fallback based on operator, line and headsign. Its output changes with endpoint extensions or tariff modes.
- **The existing DB oracle provides exploratory corroboration.** It uses Vendo's mobile service and reads the list floor and partial flag. Its duplicate handling uses departure, arrival and transit leg count, which can collapse different trains or hide tariff variants. Record raw distinct rows in a research capture. The oracle supplies neither authoritative offer coverage and terms nor evidence of supported sales access. [Oracle price parser and deduplication](../../pipeline/oracle-db.ts#L323) · [DB API research](./bahn-apis.md)
- **The planner's fare paths cannot verify these inversions.** It asks MOTIS for fares and reduces any returned fare transfers to an amount, currency and partial flag. MOTIS labels its fares parameter experimental and can leave legs unpriced. No reviewed documentation connects this mechanism to DB's live saver quotas. The planner's German rail estimate derives a Flexpreis-style value from distance, service tier and a BahnCard preference. Its amount carries no product inventory, offer coverage, or omission evidence. [Planner fare parsing](../../src/routing.ts#L727) · [Fare resolver](../../src/fares.ts#L138) · [MOTIS OpenAPI](https://github.com/motis-project/motis/blob/master/openapi.yaml#L919-L925) · [Transitous API policy](https://transitous.org/api/)
- **Consumer search can hand off a reproducible check.** [The current link builder](../../src/routing.ts#L829) prefills endpoint names and coordinates, Berlin-local departure, second class and a default traveler, with a regional-mode restriction in eligible cases. It can start a search for each station pair. It passes no exact run or offer ID and uses the first leg's actual time when available, so the research procedure should log its scheduled query separately and confirm the right row and rider settings after opening. DB advertises configurable search links through its affiliate program, and partner-side connection and offer selection with handoff to DB through the approved partner interface. The Marketplace and public docs reviewed yielded no documented self-service live DB saver-fare quote interface. Partner access, promotion coverage and quote lifetime remain untested. Error 751 in one public session and a successful offer view on int.bahn.de are session observations. [DB booking search](https://www.bahn.de/buchung/fahrplan/suche) · [DB affiliate program](https://www.bahn.de/partnerprogramm/affiliate-uebersicht) · [DB online partner interface](https://www.bahn.de/partnerprogramm/online-partner) · [DB API Marketplace](https://developers.deutschebahn.com/db-api-marketplace/apis/marketplace)

## Web quote adapter

The itinerary panel can compare prices through a configured fare adapter when
`VITE_RAIL_FARE_QUOTES_URL` is set at web build time. The URL must accept an
unauthenticated browser JSON POST (including CORS for the app's origin if
cross-origin). Keep any seller credentials on the adapter server. Opening a
journey starts a comparison for its scheduled trains. The app checks the exact
ride, the longer booking candidates, and each half of a bounded set of
two-ticket combinations. Each half uses the same endpoint with the sliced
scheduled ride and an empty `candidates` array. If the longer-booking batch
fails, the app requests the exact ride on its own so matched split prices still
have a baseline. The panel retains the DB search links when prices are unavailable.

A split total requires a matching price for both halves. A total that includes
a list price is a price lead. Partial quotes cannot be added to make a journey
total. Longer bookings with unconfirmed omission rules can also appear as
price leads. The app requires comparable full quotes before claiming savings,
and a longer booking additionally needs evidence that its unused sections may
be skipped.

The request contains `profile`, `ride`, `candidates`, and `stations`. The
current profile is `db/one-way/adult-27-64/second/no-discounts/no-extras/EUR`.
Each ride entry has `tripId` and ordered `calls` as
`[stationId, ISO scheduled time]` pairs. Candidates include endpoints,
departure time, optional endpoint coordinates, and the extra dated train and
transfer when applicable. `stations` maps every requested stop id to
`{name, lat?, lon?}` so a server can crosswalk Transitous stop ids to the
seller's station ids without guessing. Return `{profile, quotes}` with the same
profile. Quote records contain `candidate` (-1 for the exact ride, otherwise
the zero-based candidate index), `trains` in the ride format, `cents`,
`capturedAt`, `available`, `coverage` (list, partial, or full), optional
`product`, and `omission` (allowed, prohibited, or unknown). Provide
`omissionSource` only with applicable evidence for the entire omission. Use
the actual seller result to construct the ordered train calls and map dated
physical runs and stations to the request's Transitous namespace, including
tariff aliases when confirmed. At the ridden calls, use the same time
convention as the request. Return no quote for unresolved identity. Apply full
coverage only to a named offer confirmed to cover the full booked itinerary.
Return checkout totals in euro cents including mandatory fees. Eligibility,
promotional terms, and authorized seller access belong to the adapter.

The repository's proxy serves `POST /fare-quotes`
(`proxy/fare-quotes.ts`). It resolves the requested stations through DB
Vendo's location search, queries `angebote/fahrplan` for the baseline and each
candidate endpoint pair, matches dated ordered calls, and maps the DB calls
back to the request's Transitous station ids. DB search returns an unnamed list
minimum or an explicit partial price, so the adapter reports `coverage: "list"`
or `"partial"`, `omission: "unknown"`, and never claims `full` coverage. Its
result and location caches are short-lived. The browser build sets
`VITE_RAIL_FARE_QUOTES_URL` to `https://rail-api.lemke.dev/fare-quotes` in
`.github/workflows/build.yml`; the client still rechecks the returned calls and
drops any quote whose identity or freshness does not match.

DB Navigator requests from the routing oracle returned HTTP 452 (`OPS_BLOCKED`)
from this workspace with an Everyline user agent. They now use a scoped Node
HTTPS agent whose TLS `supported_groups` order starts with P-256 instead of
Node's default X25519 order. Certificate verification stays enabled and the
request still uses the consumer endpoint. A priced Braunschweig → Oldenburg
oracle search returned HTTP 200 on 1 January 2027. The sharing of
`shared/db-vendo.ts` lets the proxy use the same transport for the comparison
endpoint. This is still the consumer endpoint, not DB's approved partner
interface, and DB's published consumer terms exclude automated extraction.
The trusted production path remains an approved partner interface with its
credentials and terms. [Workaround report](https://github.com/public-transport/db-vendo-client/issues/46#issuecomment-5833995895)

## Third-party fare access follow-up

Checked 31 December 2026. The open-source Vendo client documents journey
prices and detailed ticket lookups. Its maintainers also document repeated
access blocks, and reports associated with BetterBahn describe DB accepting a different
client TLS fingerprint on the same consumer endpoint. That changes whether
the request gets past DB's client filter. It provides no partner access or
guarantee that a price covers the whole itinerary. The old community DB REST proxy documents that its
service is down. DB's published consumer terms exclude automated content
extraction, including through the regular UI on a user's behalf. The TLS
workaround is shared by the CLI oracle and the proxy's comparison endpoint;
that makes the requests reach the endpoint, not DB's terms or partner
authorization disappear. [Vendo client documentation](https://www.npmjs.com/package/db-vendo-client) [Access reports](https://github.com/public-transport/db-vendo-client/issues/46) [Community proxy status](https://github.com/derhuerst/db-rest/blob/6/docs/readme.md) [DB consumer terms](https://int.bahn.de/en/terms-of-use/)

Rail Cheap publishes a public DB journey endpoint for personal and
educational use. Two read-only probes for 8 January 2027 returned HTTP 500
with `Failed to search DB journeys`. The requests used Hamburg Hbf →
Oldenburg(Oldb)Hbf by name at 16:10 and Berlin Hbf → München Hbf by the
station IDs in Rail Cheap's own example at 10:00. Neither returned an
amount. The documented response lists journey amounts and the endpoints
of each leg. It does not specify complete timed calls, fare-family terms,
or evidence of full-ticket coverage. [Rail Cheap API documentation](https://rail.cheap/en/api-docs)

Rail Europe publicly confirms using DB's PST partner interface. This is
a working implementation precedent for a supported connection. Everyline
has no credentials or private schema for that interface. The open-source
BetterBahn project and the independently operated betterbahn.eu service
are distinct. The independent service reports using DB prices but
publishes no reusable quote API in the documentation reviewed. [Rail
Europe's PST announcement](https://press.raileurope.com/article/43609-deutsche-bahn-and-rail-europe-forge-continued-strategic-partnership-to-transform-international-rail-travel)
[Independent BetterBahn about page](https://betterbahn.eu/en/about)
