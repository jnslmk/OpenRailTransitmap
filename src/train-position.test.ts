import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setNearbyStations } from './iris.ts';
import { LiveDataError } from './live.ts';
import {
  askTrainPosition,
  positionKey,
  reportedAgeMs,
  reportedAgeText,
} from './train-position.ts';
import type { TrainPosition } from './train-positions.ts';

afterEach(() => setNearbyStations(() => Promise.resolve([])));

const train = (more: Partial<TrainPosition> = {}): TrainPosition => ({
  id: 't',
  kind: 'point',
  at: [9.5, 52],
  label: 'RB38 (14438)',
  mode: 'regional',
  realTime: true,
  fromStop: { at: [9.2, 52] },
  toStop: { at: [9.7, 52] },
  from: 'Astadt',
  to: 'Bdorf',
  nextTime: Date.parse('2026-12-23T17:20:00Z'),
  nextPlanned: Date.parse('2026-12-23T17:17:00Z'),
  beyond: 'Astadt',
  ...more,
});

test('reported age stays within the freshness window and reads plainly', () => {
  const now = Date.parse('2027-01-02T12:45:00Z');
  const at = (seconds: number) => ({ timestamp: new Date(now + seconds * 1000).toISOString() });
  assert.equal(reportedAgeMs(at(-30), now), 30_000);
  assert.equal(reportedAgeMs(at(10), now), 0);
  assert.equal(reportedAgeMs(at(-120), now), 120_000);
  assert.equal(reportedAgeMs(at(-121), now), null);
  assert.equal(reportedAgeMs(at(61), now), null);
  assert.equal(reportedAgeMs({ timestamp: 'not a time' }, now), null);

  assert.equal(reportedAgeText(0), '0 s');
  assert.equal(reportedAgeText(999), '0 s');
  assert.equal(reportedAgeText(1000), '1 s');
  assert.equal(reportedAgeText(59_999), '59 s');
  assert.equal(reportedAgeText(60_000), '1 min');
  assert.equal(reportedAgeText(63_000), '1 min 3 s');
  assert.equal(reportedAgeText(120_000), '2 min');
});

test('the position key names one train at one scheduled stop', () => {
  const base = train();
  const moved = { ...base, at: [1, 2] as [number, number] };
  assert.equal(positionKey(base), positionKey(moved));
  assert.notEqual(positionKey(base), positionKey({ ...base, kind: 'dwell' }));
  assert.notEqual(positionKey(base), positionKey({ ...base, to: 'Cdorf' }));
  assert.notEqual(positionKey(base), positionKey({ ...base, nextPlanned: 1 }));
});

test('the proxy is asked about the stop ahead or the stop a train waits at', async () => {
  setNearbyStations((lon) =>
    Promise.resolve([
      lon === 9.7
        ? { eva: '8000701', name: 'Bdorf' }
        : { eva: '8000702', name: 'Astadt' },
    ]),
  );
  const now = Date.now();
  const fresh = { lat: 52.3, lon: 9.7, timestamp: new Date(now - 5000).toISOString() };
  const seen: string[] = [];
  const fetchImpl = ((url: string | URL) => {
    seen.push(String(url));
    return Promise.resolve(new Response(JSON.stringify({ position: fresh })));
  }) as typeof fetch;

  assert.deepEqual(
    await askTrainPosition(train({ nextPlanned: now }), {
      fetchImpl,
      base: 'https://proxy.example/',
    }),
    fresh,
  );
  const point = new URL(seen[0]);
  assert.equal(point.origin + point.pathname, 'https://proxy.example/train-position');
  assert.equal(point.searchParams.get('eva'), '8000701');
  assert.equal(point.searchParams.get('stop'), 'Bdorf');
  assert.equal(point.searchParams.get('label'), 'RB38 (14438)');
  assert.equal(point.searchParams.get('mode'), 'regional');
  assert.equal(point.searchParams.get('at'), new Date(now).toISOString());
  assert.equal(point.searchParams.get('side'), 'ar');
  assert.equal(point.searchParams.get('beyond'), 'Astadt');

  const waiting = train({
    kind: 'dwell',
    nextPlanned: now,
    fromStop: { at: [9.2, 52] },
    to: 'Astadt',
    beyond: 'Bdorf',
  });
  assert.deepEqual(
    await askTrainPosition(waiting, { fetchImpl, base: 'https://proxy.example' }),
    fresh,
  );
  const dwell = new URL(seen[1]);
  assert.equal(dwell.searchParams.get('eva'), '8000702');
  assert.equal(dwell.searchParams.get('stop'), 'Astadt');
  assert.equal(dwell.searchParams.get('side'), 'dp');
  assert.equal(dwell.searchParams.get('beyond'), 'Bdorf');
});

test('trains without a station, trams and null answers ask nothing or return null', async () => {
  let asked = 0;
  const fetchImpl = (() => {
    asked++;
    return Promise.resolve(new Response(JSON.stringify({ position: null })));
  }) as typeof fetch;
  setNearbyStations(() => Promise.resolve([]));
  assert.equal(await askTrainPosition(train(), { fetchImpl, base: 'https://proxy.example' }), null);
  assert.equal(asked, 0);

  setNearbyStations(() => Promise.resolve([{ eva: '8000701', name: 'Bdorf' }]));
  assert.equal(
    await askTrainPosition(train({ mode: 'tram' }), { fetchImpl, base: 'https://proxy.example' }),
    null,
  );
  assert.equal(asked, 0);
  assert.equal(await askTrainPosition(train(), { fetchImpl, base: 'https://proxy.example' }), null);
  assert.equal(asked, 1);
});

test('stale responses are dropped and failures surface as LiveDataError', async () => {
  setNearbyStations(() => Promise.resolve([{ eva: '8000701', name: 'Bdorf' }]));
  const answer = (body: unknown, status = 200) =>
    (() => Promise.resolve(new Response(JSON.stringify(body), { status }))) as typeof fetch;

  const stale = new Date(Date.now() - 121_000).toISOString();
  assert.equal(
    await askTrainPosition(train(), {
      fetchImpl: answer({ position: { lat: 52, lon: 9, timestamp: stale } }),
    }),
    null,
  );
  await assert.rejects(
    () =>
      askTrainPosition(train(), {
        fetchImpl: answer({ position: { lat: '52', lon: 9, timestamp: new Date().toISOString() } }),
      }),
    LiveDataError,
  );
  await assert.rejects(
    () => askTrainPosition(train(), { fetchImpl: answer({}, 200) }),
    LiveDataError,
  );
  await assert.rejects(
    () => askTrainPosition(train(), { fetchImpl: answer({ position: null }, 502) }),
    /responded 502/,
  );
  await assert.rejects(
    () =>
      askTrainPosition(train(), {
        fetchImpl: () => Promise.reject(new TypeError('offline')),
      }),
    LiveDataError,
  );
  await assert.rejects(
    () =>
      askTrainPosition(train(), {
        fetchImpl: () => Promise.reject(new DOMException('aborted', 'AbortError')),
      }),
    (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
  );
});
