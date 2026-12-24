import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deadStops, fetchDepartures, LiveDataError, requestAround } from './live.ts';

const at = { lat: 51.5, lon: 9.9 };
const signal = new AbortController().signal;
const gone = () =>
  Response.json({ error: 'no radius: stop_found=false, center_parsed=false' }, { status: 404 });

test('a station whose stop id is gone is asked for by position, then only so', async (t) => {
  t.after(() => deadStops.clear());
  const asked: URLSearchParams[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | URL) => {
    const params = new URL(input).searchParams;
    asked.push(params);
    return Promise.resolve(
      params.has('stopId')
        ? gone()
        : Response.json({ stopTimes: [{ mode: 'TRAM', routeShortName: '1', place: {} }] }),
    );
  });

  for (let i = 0; i < 2; i++) {
    const [departure] = await fetchDepartures('de-DELFI_old', signal, 6, false, at);
    assert.equal(departure.line, '1');
  }
  assert.deepEqual(
    asked.map((p) => [p.get('stopId'), p.get('center'), p.get('radius')]),
    [
      ['de-DELFI_old', null, null],
      [null, '51.5,9.9', '200'],
      [null, '51.5,9.9', '200'],
    ],
  );
});

test('any other failure, or no position to use, stays a failure', async (t) => {
  t.after(() => deadStops.clear());
  let status = 500;
  const fetch = t.mock.method(globalThis, 'fetch', () =>
    Promise.resolve(status === 404 ? gone() : new Response('', { status })),
  );
  await assert.rejects(fetchDepartures('a', signal, 6, false, at), LiveDataError);
  status = 404;
  await assert.rejects(fetchDepartures('a', signal), LiveDataError);
  assert.equal(fetch.mock.callCount(), 2);
});

test('a position is asked about without an id MOTIS no longer knows', async (t) => {
  t.after(() => deadStops.clear());
  const asked: (string | null)[] = [];
  t.mock.method(globalThis, 'fetch', (input: string | URL) => {
    const id = new URL(input).searchParams.get('stopId');
    asked.push(id);
    return Promise.resolve(id ? gone() : Response.json({ stopTimes: [] }));
  });
  await requestAround({ center: '51,9', radius: '200' }, 'ch-old_1', signal, 'v6');
  await requestAround({ center: '51,9', radius: '200' }, 'ch-old_1', signal, 'v6');
  assert.deepEqual(asked, ['ch-old_1', null, null]);
});
