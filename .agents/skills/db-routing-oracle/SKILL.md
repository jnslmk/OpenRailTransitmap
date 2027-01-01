---
name: db-routing-oracle
description: Benchmark Everyline Maps journey search against Deutsche Bahn via `pipeline/oracle-db.ts`, improve both the oracle and `src/routing.ts`, and verify deltas across rounds. Use when comparing routing quality against bahn.de, diagnosing bad geocoding or missing connections, or running another oracle iteration.
---

Iterative loop for measuring and improving Everyline Maps' journey search (`src/routing.ts`) against Deutsche Bahn's live Vendo routing API (`pipeline/oracle-db.ts`).

## Loop

1. **Run a baseline round.**
   Execute `npm run oracle:db -- --suite all --time <weekday-09:00+01:00> --out .work/oracle-rN.json --md .work/oracle-rN.md` (and `--regional-only` when testing Deutschland-Ticket parity). Use a fixed weekday morning timestamp so rounds stay comparable.
   *Done when:* the report table and JSON artifact exist for every route in scope with zero transport errors.

2. **Triage every non-OK flag into two buckets.**
   Inspect the Markdown report and separate findings into:
   - **App routing gaps** (`src/routing.ts`, `src/planner.ts`): geocoding wrong city/country (`GEOCODE_*_MISMATCH`), missing fast or direct trains (`SLOWER_FASTEST`, `MISSING_DIRECT`, `EXTRA_TRANSFERS`), unrealistic transfers (`TIGHT_TRANSFER`), or coach/ZOB access detours (`ACCESS_EGRESS_WALK`).
   - **Oracle gaps** (`pipeline/oracle-db.ts`): false-positive flags, DB station/meta-station mismatches, uncollapsed tariff aliases, or missing stress routes that would expose a real user failure.
   *Done when:* every flagged route has a verified root cause from live JSON payloads (not guesswork).

3. **Upgrade the oracle before the next round.**
   Implement any oracle diagnostic, station-matching, or stress-suite improvements in `pipeline/oracle-db.ts` and cover them in `pipeline/oracle-db.test.ts`.
   *Done when:* oracle unit tests pass and the new diagnostic accurately reproduces the target signal.

4. **Fix app routing gaps with targeted tests.**
   Implement scoped fixes in `src/routing.ts` (preserving the `src/live.ts` single-seam rule and honest handling of omitted fields like `bikesAllowed` and `fare`). Add regression tests in `src/routing.test.ts`.
   *Done when:* `node --test --import tsx src/routing.test.ts pipeline/oracle-db.test.ts`, `npm run typecheck`, and scoped `npx eslint` all pass.

5. **Run the next round with `--compare`.**
   Re-run `npm run oracle:db` with the same `--time` and `--compare .work/oracle-rN.json` to emit the before/after delta table. Repeat from step 2 until remaining flags are verified upstream feed limits (e.g. DELFI `ZOB` parent-stop labels or intentional FlixBus 0-transfer options).
   *Done when:* the `--compare` table confirms every targeted fix improved or cleared its flag with zero regressions on other routes.

## Reference gotchas

- **Transitous User-Agent**: Transitous returns HTTP 403 to Node's default `User-Agent: node`. `pipeline/oracle-db.ts` attaches a polite UA in CLI runs; keep `src/live.ts` free of custom UA headers because browsers forbid setting `User-Agent`.
- **DB Vendo correlation IDs**: Every request to `app.services-bahn.de` requires a fresh `X-Correlation-ID: <uuid>_<uuid>` header and `User-Agent: DBNavigator/...`.
- **DB Vendo TLS fingerprint**: Node's default TLS `supported_groups` order gets HTTP 452 `OPS_BLOCKED` from `app.services-bahn.de`. `shared/db-vendo.ts` owns `createDbAgent()`, a scoped `https.Agent` advertising P-256 first (`P-256:P-384:X25519`), and `dbPost`; both `pipeline/oracle-db.ts` and `proxy/fare-quotes.ts` use it. `pipeline/oracle-db.test.ts` captures the emitted ClientHello so the workaround cannot silently regress. [Issue #46](https://github.com/public-transport/db-vendo-client/issues/46)
- **Browser access stays behind the proxy**: `app.services-bahn.de` rejects browser CORS preflights (`452 OPS_BLOCKED`), so the browser never calls DB directly. When `VITE_RAIL_FARE_QUOTES_URL` is set, the static web app posts a same-train quote request to `proxy/server.ts` (`POST /fare-quotes`). The adapter maps DB search rows to list or partial quotes with missing product/omission evidence, never `full`; the client drops any quote that does not match the requested calls. With no endpoint configured, the panel only shows MOTIS `fareTransfers` when present, `D-Ticket` for regional/local journeys, and `bahn.de` / FlixBus links. The proxy uses DB's consumer endpoint, not approved partner access; DB's terms still apply.
