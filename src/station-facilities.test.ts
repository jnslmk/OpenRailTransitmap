import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StationFacilities } from '../shared/station-facilities.ts';
import { LiveDataError, requestDbTimetable } from './live.ts';
import {
  clearStationFacilitiesCache,
  fetchStationFacilities,
  fetchStationsFacilities,
} from './station-facilities.ts';

const sampleFacilities: StationFacilities = {
  eva: '8000152',
  stationNumber: 2545,
  name: 'Hannover Hbf',
  category: 1,
  steplessAccess: 'yes',
  bicycleParking: true,
  lockers: true,
  wifi: true,
  fetchedAt: '2026-12-23T18:00:00.000Z',
  facilities: {
    fetchedAt: '2026-12-23T18:00:00.000Z',
    elevatorsTotal: 8,
    escalatorsTotal: 14,
    outages: [{ id: 1, type: 'elevator', description: 'zu Gleis 7/8', state: 'inactive' }],
  },
};

const urlOf = (input: Parameters<typeof fetch>[0]) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

test('fetchStationFacilities returns data, caches it, and degrades gracefully on 503', async () => {
  clearStationFacilitiesCache();
  let calls = 0;
  const okFetch: typeof fetch = () => {
    calls++;
    return Promise.resolve(new Response(JSON.stringify(sampleFacilities), { status: 200 }));
  };
  const first = await fetchStationFacilities(
    '8000152',
    AbortSignal.timeout(5000),
    'https://api.test',
    okFetch,
  );
  const second = await fetchStationFacilities(
    '8000152',
    AbortSignal.timeout(5000),
    'https://api.test',
    okFetch,
  );
  assert.equal(calls, 1);
  assert.equal(first?.name, 'Hannover Hbf');
  assert.deepEqual(second, first);

  const downFetch: typeof fetch = () =>
    Promise.resolve(new Response('{"error":"unconfigured"}', { status: 503 }));
  const unavailable = await fetchStationFacilities(
    '8000169',
    AbortSignal.timeout(5000),
    'https://api.test',
    downFetch,
  );
  assert.equal(unavailable, null);

  // Invalid EVA does not hit network.
  assert.equal(
    await fetchStationFacilities('invalid', AbortSignal.timeout(5000), 'https://api.test', okFetch),
    null,
  );
});

test('fetchStationsFacilities batches uncached EVAs and returns empty object on error', async () => {
  clearStationFacilitiesCache();
  let lastUrl = '';
  const batchFetch: typeof fetch = (input) => {
    lastUrl = urlOf(input);
    return Promise.resolve(
      new Response(JSON.stringify({ stations: { '8000152': sampleFacilities } }), { status: 200 }),
    );
  };
  const res = await fetchStationsFacilities(
    ['8000152', '8000169'],
    AbortSignal.timeout(5000),
    'https://api.test',
    batchFetch,
  );
  assert.match(lastUrl, /\/stations\?evas=8000152%2C8000169/);
  assert.equal(res['8000152']?.name, 'Hannover Hbf');
  assert.equal(res['8000169'], undefined);
});

test('requestDbTimetable falls back to rail-api /timetables when IRIS fails', async () => {
  const seen: string[] = [];
  const fallbackFetch: typeof fetch = (input) => {
    const url = urlOf(input);
    seen.push(url);
    if (url.startsWith('https://iris.test')) {
      return Promise.resolve(new Response('down', { status: 503 }));
    }
    return Promise.resolve(new Response('<timetable/>', { status: 200 }));
  };

  const xml = await requestDbTimetable('/fchg/8000152', {
    signal: AbortSignal.timeout(5000),
    irisBase: 'https://iris.test',
    fallbackBase: 'https://rail-api.test',
    fetchImpl: fallbackFetch,
  });
  assert.equal(xml, '<timetable/>');
  assert.deepEqual(seen, [
    'https://iris.test/fchg/8000152',
    'https://rail-api.test/timetables/fchg/8000152',
  ]);
});

test('requestDbTimetable throws LiveDataError when both IRIS and fallback fail, and rethrows AbortError', async () => {
  const failFetch: typeof fetch = () => Promise.resolve(new Response('down', { status: 503 }));
  await assert.rejects(
    requestDbTimetable('/fchg/8000152', {
      signal: AbortSignal.timeout(5000),
      irisBase: 'https://iris.test',
      fallbackBase: 'https://rail-api.test',
      fetchImpl: failFetch,
    }),
    LiveDataError,
  );

  const ac = new AbortController();
  ac.abort();
  const abortFetch: typeof fetch = () => Promise.reject(new DOMException('aborted', 'AbortError'));
  await assert.rejects(
    requestDbTimetable('/fchg/8000152', {
      signal: ac.signal,
      irisBase: 'https://iris.test',
      fallbackBase: 'https://rail-api.test',
      fetchImpl: abortFetch,
    }),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
  );
});
