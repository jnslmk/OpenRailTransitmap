import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BIKE_ROUTE_OPTIONS,
  normalizeBikeRouteOptions,
  type BikeRouteResponse,
} from '../shared/bike-routing.ts';
import {
  bikeApiBaseUrl,
  bikeResponseToItinerary,
  clearBikeRouteCache,
  fetchBikeRoute,
  isBikeRoutingEnabled,
  setBikeApiUrlForTest,
} from './bike-routing.ts';
import { LiveDataError } from './live.ts';
import { placeFromLonLat } from './routing.ts';

const from = placeFromLonLat(9.741, 52.3767, 'Hannover Hbf');
const to = placeFromLonLat(9.6982, 52.3912, 'Herrenhäuser Gärten');

function sampleResponse(preset: 'commute' | 'gravel' = 'commute'): BikeRouteResponse {
  return {
    summary: {
      engine: 'brouter',
      profileVersion: '2026-01-v1',
      options: normalizeBikeRouteOptions({ preset }),
      distanceM: 5400,
      durationS: 1080,
      ascentM: 35,
      descentM: 28,
      surface: { pavedPct: 80, compactedPct: 15, unpavedPct: 5, unknownPct: 0 },
      bikeRoutePct: 68,
      signalCount: 4,
    },
    geometry: [
      [9.741, 52.3767],
      [9.72, 52.384],
      [9.6982, 52.3912],
    ],
  };
}

afterEach(() => {
  setBikeApiUrlForTest(undefined);
  clearBikeRouteCache();
});

describe('src/bike-routing client seam', () => {
  it('defaults to disabled when VITE_BIKE_API_URL is unset and normalizes explicit URLs', () => {
    setBikeApiUrlForTest(undefined);
    assert.equal(bikeApiBaseUrl(), null);
    assert.equal(isBikeRoutingEnabled(), false);

    setBikeApiUrlForTest('off');
    assert.equal(bikeApiBaseUrl(), null);
    assert.equal(isBikeRoutingEnabled(), false);

    setBikeApiUrlForTest('');
    assert.equal(isBikeRoutingEnabled(), false);

    setBikeApiUrlForTest('https://bike-api.lemke.dev/');
    assert.equal(bikeApiBaseUrl(), 'https://bike-api.lemke.dev');
    assert.equal(isBikeRoutingEnabled(), true);
  });

  it('fetches bike routes, caches time-independently, and builds depart-at and arrive-by itineraries', async (t) => {
    setBikeApiUrlForTest('https://bike-api.example');
    const mockFetch = t.mock.method(globalThis, 'fetch', () =>
      Promise.resolve(Response.json(sampleResponse('gravel'))),
    );
    const opts = normalizeBikeRouteOptions({ preset: 'gravel', avoidHills: 'avoid' });

    const first = await fetchBikeRoute(from, to, opts, new AbortController().signal);
    const second = await fetchBikeRoute(from, to, opts, new AbortController().signal);
    assert.equal(mockFetch.mock.callCount(), 1);
    assert.equal(second.response.summary.distanceM, first.response.summary.distanceM);

    const arg0 = mockFetch.mock.calls[0].arguments[0];
    assert.ok(arg0 !== undefined);
    const calledUrl = typeof arg0 === 'string' ? arg0 : arg0 instanceof URL ? arg0.href : arg0.url;
    const parsed = new URL(calledUrl);
    assert.equal(parsed.pathname, '/bike-route');
    assert.equal(parsed.searchParams.get('preset'), 'gravel');
    assert.equal(parsed.searchParams.get('hills'), 'avoid');

    const when = new Date('2026-11-18T10:00:00Z');
    const departItin = bikeResponseToItinerary(first.response, from, to, when, false);
    assert.equal(departItin.direct, true);
    assert.equal(departItin.seconds, 1080);
    assert.equal(departItin.start.toISOString(), '2026-11-18T10:00:00.000Z');
    assert.equal(departItin.end.toISOString(), '2026-11-18T10:18:00.000Z');
    assert.equal(departItin.legs[0].bikeSummary?.ascentM, 35);

    const arriveItin = bikeResponseToItinerary(first.response, from, to, when, true);
    assert.equal(arriveItin.start.toISOString(), '2026-11-18T09:42:00.000Z');
    assert.equal(arriveItin.end.toISOString(), '2026-11-18T10:00:00.000Z');
  });

  it('maps proxy error payloads to typed LiveDataError reasons', async (t) => {
    setBikeApiUrlForTest('https://bike-api.example');
    const cases: { status: number; body: Record<string, unknown>; expected: string }[] = [
      {
        status: 422,
        body: { reason: 'too-far', maxDistanceKm: 150, error: 'too far' },
        expected: 'too-far',
      },
      {
        status: 422,
        body: { reason: 'out-of-coverage', missingTiles: ['E10_N45'], error: 'outside area' },
        expected: 'out-of-coverage',
      },
      { status: 504, body: { reason: 'timeout', error: 'timed out' }, expected: 'timeout' },
      { status: 429, body: { reason: 'rate-limit', error: 'slow down' }, expected: 'rate-limit' },
      { status: 503, body: { error: 'busy' }, expected: 'server' },
    ];
    for (const tc of cases) {
      t.mock.method(globalThis, 'fetch', () =>
        Promise.resolve(new Response(JSON.stringify(tc.body), { status: tc.status })),
      );
      await assert.rejects(
        () =>
          fetchBikeRoute(from, to, DEFAULT_BIKE_ROUTE_OPTIONS, new AbortController().signal, true),
        (err: unknown) => err instanceof LiveDataError && err.reason === tc.expected,
      );
    }
  });

  it('notifies the Android local cancel endpoint when an in-flight bridge query aborts', async (t) => {
    setBikeApiUrlForTest('https://appassets.androidplatform.net/api');
    const urls: string[] = [];
    t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      urls.push(url);
      if (url.includes('/bike-route/cancel')) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });

    const ac = new AbortController();
    const pending = fetchBikeRoute(from, to, DEFAULT_BIKE_ROUTE_OPTIONS, ac.signal, true);
    ac.abort();
    await assert.rejects(
      () => pending,
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
    );
    assert.ok(
      urls.some((u) => u.includes('/bike-route/cancel?reqId=')),
      `expected cancel call, got ${urls.join(', ')}`,
    );
  });
});
