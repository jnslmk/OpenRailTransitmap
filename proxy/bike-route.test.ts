import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { createBikeRouteService, createBikeRouteServiceFromEnv } from './bike-route.ts';
import { createBikeApp } from './bike-server.ts';
import { createApp } from './server.ts';

function sampleBRouterGeoJson() {
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          'track-length': '6420',
          'filtered ascend': '42',
          'plain-ascend': '12',
          'total-time': '1260',
          messages: [
            [
              'Longitude',
              'Latitude',
              'Elevation',
              'Distance',
              'CostPerKm',
              'ElevCost',
              'TurnCost',
              'NodeCost',
              'InitialCost',
              'WayTags',
              'NodeTags',
              'Time',
              'Energy',
            ],
            [
              '9741000',
              '52376700',
              '55',
              '4800',
              '1000',
              '0',
              '0',
              '0',
              '0',
              'highway=cycleway surface=asphalt',
              'highway=traffic_signals',
              '900',
              '0',
            ],
            [
              '9710000',
              '52388000',
              '67',
              '1620',
              '1100',
              '0',
              '0',
              '0',
              '0',
              'highway=track surface=compacted route_bicycle_lcn=yes',
              '',
              '360',
              '0',
            ],
          ],
        },
        geometry: {
          type: 'LineString',
          coordinates: [
            [9.741001, 52.376704, 55],
            [9.721004, 52.382008, 90],
            [9.698209, 52.391202, 67],
          ],
        },
      },
    ],
  };
}

async function withServer(
  server: import('node:http').Server,
  fn: (baseUrl: string) => Promise<void>,
) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('proxy/bike-route hardened endpoint', () => {
  it('reports unconfigured state in /healthz and returns 503 when BROUTER_URL is unset', async () => {
    const app = createApp(() => Promise.resolve(null), ['https://jnslmk.github.io']);
    await withServer(app, async (base) => {
      const health = await fetch(`${base}/healthz`);
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), {
        ok: true,
        dbApiConfigured: false,
        bikeRoutingConfigured: false,
      });

      const res = await fetch(`${base}/bike-route?from=52.3767,9.7410&to=52.3912,9.6982`);
      assert.equal(res.status, 503);
      const body = (await res.json()) as { configured?: boolean };
      assert.equal(body.configured, false);
    });
  });

  it('rejects disallowed origins, invalid coords, enum injection, out-of-coverage, and >150 km routes', async () => {
    let upstreamCalls = 0;
    const service = createBikeRouteService({
      brouterUrl: 'http://brouter.internal:17777',
      fetchImpl: () => {
        upstreamCalls++;
        return Promise.resolve(
          new Response(JSON.stringify(sampleBRouterGeoJson()), { status: 200 }),
        );
      },
    });
    const app = createApp(
      () => Promise.resolve(null),
      ['https://jnslmk.github.io'],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      service,
    );

    await withServer(app, async (base) => {
      // Disallowed CORS origin
      const badOrigin = await fetch(`${base}/bike-route?from=52.3767,9.7410&to=52.3912,9.6982`, {
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(badOrigin.status, 403);

      // Missing/invalid coordinates
      const badCoords = await fetch(`${base}/bike-route?from=abc,9.74&to=52.39,9.69`);
      assert.equal(badCoords.status, 400);

      // Too-close points (< 25 m)
      const samePoint = await fetch(`${base}/bike-route?from=52.3767,9.7410&to=52.3767,9.7410`);
      assert.equal(samePoint.status, 400);

      // Enum injection / custom .brf attempt
      const badEnum = await fetch(
        `${base}/bike-route?from=52.3767,9.7410&to=52.3912,9.6982&preset=../custom.brf`,
      );
      assert.equal(badEnum.status, 400);

      const badSurface = await fetch(
        `${base}/bike-route?from=52.3767,9.7410&to=52.3912,9.6982&surface=lava`,
      );
      assert.equal(badSurface.status, 400);

      // Out of Germany coverage bounds (Madrid)
      const outOfBounds = await fetch(`${base}/bike-route?from=40.4168,-3.7038&to=40.45,-3.69`);
      assert.equal(outOfBounds.status, 422);
      assert.equal(((await outOfBounds.json()) as { reason: string }).reason, 'out-of-coverage');

      // Straight-line distance > 150 km (Hamburg -> Munich)
      const tooFar = await fetch(`${base}/bike-route?from=53.5511,9.9937&to=48.1351,11.5820`);
      assert.equal(tooFar.status, 422);
      assert.equal(((await tooFar.json()) as { reason: string }).reason, 'too-far');

      // None of these invalid requests should ever touch BRouter
      assert.equal(upstreamCalls, 0);
    });
  });

  it('forwards curated profile + keyValues, shapes compact summary, and serves 5-decimal LRU cache hits', async () => {
    const requestedUrls: string[] = [];
    const mockBRouter = createServer((req, res) => {
      requestedUrls.push(req.url ?? '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(sampleBRouterGeoJson()));
    });

    await withServer(mockBRouter, async (brouterUrl) => {
      const service = createBikeRouteService({ brouterUrl });
      const app = createBikeApp(service, ['https://jnslmk.github.io']);

      await withServer(app, async (base) => {
        const res1 = await fetch(
          `${base}/bike-route?from=52.376701,9.741002&to=52.391204,9.698201&preset=gravel&signals=avoid&hills=avoid`,
          { headers: { Origin: 'https://jnslmk.github.io' } },
        );
        assert.equal(res1.status, 200);
        assert.equal(res1.headers.get('access-control-allow-origin'), 'https://jnslmk.github.io');
        assert.equal(res1.headers.get('cache-control'), 'public, max-age=3600');
        assert.equal(res1.headers.get('x-bike-cache'), 'MISS');

        const body1 = (await res1.json()) as {
          summary: {
            engine: string;
            distanceM: number;
            durationS: number;
            ascentM: number;
            descentM: number;
            bikeRoutePct: number;
            signalCount: number;
            surface: { pavedPct: number; compactedPct: number };
          };
          geometry: [number, number][];
        };
        assert.equal(body1.summary.engine, 'brouter');
        assert.equal(body1.summary.distanceM, 6420);
        assert.equal(body1.summary.durationS, 1260);
        assert.equal(body1.summary.ascentM, 42);
        assert.equal(body1.summary.descentM, 23);
        assert.equal(body1.summary.bikeRoutePct, 100);
        assert.equal(body1.summary.signalCount, 1);
        assert.equal(body1.summary.surface.pavedPct, 75);
        assert.equal(body1.summary.surface.compactedPct, 25);
        assert.equal(body1.geometry.length, 3);

        // Verify upstream URL carries exact profile and profile:* overrides
        assert.equal(requestedUrls.length, 1);
        const upstream = new URL(requestedUrls[0], 'http://localhost');
        assert.equal(upstream.pathname, '/brouter');
        assert.equal(upstream.searchParams.get('profile'), 'everyline-gravel');
        assert.equal(upstream.searchParams.get('format'), 'geojson');
        assert.equal(upstream.searchParams.get('profile:surface_mode'), '2');
        assert.equal(upstream.searchParams.get('profile:bike_route_pref'), '1');
        assert.equal(upstream.searchParams.get('profile:avoid_signals'), '1');
        assert.equal(upstream.searchParams.get('profile:avoid_hills'), '1');

        // Slightly different 6th decimal quantizes to identical 5-decimal cache key -> HIT
        const res2 = await fetch(
          `${base}/bike-route?from=52.376702,9.741004&to=52.391203,9.698204&preset=gravel&signals=avoid&hills=avoid`,
        );
        assert.equal(res2.status, 200);
        assert.equal(res2.headers.get('x-bike-cache'), 'HIT');
        assert.equal(requestedUrls.length, 1);
      });
    });
  });

  it('enforces per-IP rate limits, concurrency limits, and request timeouts', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callCount = 0;

    const service = createBikeRouteService({
      brouterUrl: 'http://brouter.internal:17777',
      rateLimitBurst: 2,
      rateLimitPerMinute: 6,
      maxConcurrent: 1,
      timeoutMs: 80,
      cacheMaxEntries: 0,
      fetchImpl: async (_url, init) => {
        callCount++;
        if (callCount === 1) {
          await firstGate;
          return new Response(JSON.stringify(sampleBRouterGeoJson()), { status: 200 });
        }
        // Stall until aborted by timeout
        await new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          });
        });
        return new Response('', { status: 500 });
      },
    });

    const app = createBikeApp(service, ['https://jnslmk.github.io']);
    await withServer(app, async (base) => {
      // Concurrency cap: 1st request holds slot; 2nd from another IP gets 503
      const p1 = fetch(`${base}/bike-route?from=52.3767,9.7410&to=52.3912,9.6982`, {
        headers: { 'X-Real-IP': '10.0.0.1' },
      });
      await new Promise((r) => setTimeout(r, 15));
      const busy = await fetch(`${base}/bike-route?from=52.3767,9.7410&to=52.3912,9.6982`, {
        headers: { 'X-Real-IP': '10.0.0.2' },
      });
      assert.equal(busy.status, 503);
      assert.equal(busy.headers.get('retry-after'), '2');

      releaseFirst();
      assert.equal((await p1).status, 200);

      // Timeout on 2nd upstream call -> 504
      const timedOut = await fetch(`${base}/bike-route?from=52.3767,9.7410&to=52.3912,9.6982`, {
        headers: { 'X-Real-IP': '10.0.0.1' },
      });
      assert.equal(timedOut.status, 504);
      assert.equal(((await timedOut.json()) as { reason: string }).reason, 'timeout');

      // 3rd request from 10.0.0.1 exhausts burst=2 -> 429
      const limited = await fetch(`${base}/bike-route?from=52.3767,9.7410&to=52.3912,9.6982`, {
        headers: { 'X-Real-IP': '10.0.0.1' },
      });
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get('retry-after'), '5');
    });
  });

  it('ignores non-numeric env var overrides so safety caps remain enforced', async () => {
    const service = createBikeRouteServiceFromEnv({
      BROUTER_URL: 'http://brouter.internal:17777',
      BIKE_MAX_DISTANCE_KM: 'not-a-number',
      BIKE_ROUTE_TIMEOUT_MS: '-5',
      BIKE_MAX_CONCURRENT: 'abc',
    });
    assert.equal(service.configured, true);
    // Hamburg -> Munich (>150 km) must still be rejected despite bogus env var
    const res = await service.route(
      new URLSearchParams({ from: '53.5511,9.9937', to: '48.1351,11.5820' }),
      '10.0.0.9',
      new AbortController().signal,
    );
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 422);
      assert.equal(res.reason, 'too-far');
    }
  });
});
