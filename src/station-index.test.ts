import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STATION_DETAILS_FILE,
  STATION_SEARCH_FILE,
  encodeStations,
  type StationIndexEntry,
} from '../shared/station-index.ts';
import {
  STATION_FETCH_TIMEOUT_MS,
  STATION_INDEX_TOTAL_TIMEOUT_MS,
  createStationIndexLoader,
} from './station-index.ts';

const stationA: StationIndexEntry = {
  id: 'n1',
  name: 'Alpha',
  at: [9.7, 52.3],
  lines: ['RE1'],
  uicRef: '8000001',
  stopId: 'de:03241:1',
  rank: 1,
};

const stationB: StationIndexEntry = {
  id: 'n2',
  name: 'Beta',
  at: [9.8, 52.4],
  lines: ['S1'],
  uicRef: '8000002',
  stopId: 'de:03241:2',
  rank: 2,
};

test('failed startup load is forgotten so a subsequent retry loads and delivers the index', async () => {
  const encoded = encodeStations([stationB, stationA]);
  const calls: { name: string; cache: RequestCache | undefined; timeoutMs: number }[] = [];
  const loaded: StationIndexEntry[][] = [];
  let searchSettled = 0;
  let shouldFailDetails = true;

  const loader = createStationIndexLoader({
    base: '/',
    fetchFile: <T>(name: string, cache: RequestCache | undefined, timeoutMs: number) => {
      calls.push({ name, cache, timeoutMs });
      if (name === STATION_SEARCH_FILE) return Promise.resolve(encoded.search as T);
      if (shouldFailDetails) return Promise.reject(new Error('network error'));
      return Promise.resolve(encoded.details as T);
    },
    onSearchSettled: () => {
      searchSettled++;
    },
    onIndexLoaded: (rows) => {
      loaded.push(rows);
    },
  });

  await loader.loadIndex();
  assert.equal(loaded.length, 0, 'failed load leaves index empty');
  assert.equal(searchSettled, 1, 'search settles even when details fail');

  shouldFailDetails = false;
  await loader.loadIndex();
  assert.equal(loaded.length, 1);
  assert.deepEqual(
    loaded[0].map((st) => st.id),
    ['n1', 'n2'],
    'retry delivers the joined index sorted by rank',
  );
  assert.equal(
    calls.filter((c) => c.name === STATION_SEARCH_FILE).length,
    1,
    'successful search file is reused on retry',
  );
  assert.equal(
    calls.filter((c) => c.name === STATION_DETAILS_FILE).length,
    2,
    'failed details file is requested again on retry',
  );
});

test('build-key mismatch retries both files with reload and caps total timeout budget', async () => {
  const oldBuild = encodeStations([stationA]);
  const newBuild = encodeStations([stationA, stationB]);
  const calls: { name: string; cache: RequestCache | undefined; timeoutMs: number }[] = [];
  let clock = 0;
  let loaded: StationIndexEntry[] = [];

  const loader = createStationIndexLoader({
    base: '/',
    now: () => clock,
    fetchFile: <T>(name: string, cache: RequestCache | undefined, timeoutMs: number) => {
      calls.push({ name, cache, timeoutMs });
      if (cache === undefined) {
        clock = 10_000;
        return Promise.resolve(
          (name === STATION_SEARCH_FILE ? oldBuild.search : newBuild.details) as T,
        );
      }
      return Promise.resolve(
        (name === STATION_SEARCH_FILE ? newBuild.search : newBuild.details) as T,
      );
    },
    onIndexLoaded: (rows) => {
      loaded = rows;
    },
  });

  await loader.loadIndex();
  assert.deepEqual(
    loaded.map((st) => st.id),
    ['n1', 'n2'],
  );
  assert.deepEqual(calls, [
    { name: STATION_SEARCH_FILE, cache: undefined, timeoutMs: STATION_FETCH_TIMEOUT_MS },
    { name: STATION_DETAILS_FILE, cache: undefined, timeoutMs: STATION_FETCH_TIMEOUT_MS },
    {
      name: STATION_SEARCH_FILE,
      cache: 'reload',
      timeoutMs: STATION_INDEX_TOTAL_TIMEOUT_MS - 10_000,
    },
    {
      name: STATION_DETAILS_FILE,
      cache: 'reload',
      timeoutMs: STATION_INDEX_TOTAL_TIMEOUT_MS - 10_000,
    },
  ]);
});

test('pass 2 gets the full request timeout when pass 1 completes quickly', async () => {
  const oldBuild = encodeStations([stationA]);
  const newBuild = encodeStations([stationA, stationB]);
  const reloadTimeouts: number[] = [];
  let clock = 0;

  const loader = createStationIndexLoader({
    base: '/',
    now: () => clock,
    fetchFile: <T>(name: string, cache: RequestCache | undefined, timeoutMs: number) => {
      if (cache === undefined) {
        clock = 100;
        return Promise.resolve(
          (name === STATION_SEARCH_FILE ? oldBuild.search : newBuild.details) as T,
        );
      }
      reloadTimeouts.push(timeoutMs);
      return Promise.resolve(
        (name === STATION_SEARCH_FILE ? newBuild.search : newBuild.details) as T,
      );
    },
  });

  await loader.loadIndex();
  assert.deepEqual(reloadTimeouts, [STATION_FETCH_TIMEOUT_MS, STATION_FETCH_TIMEOUT_MS]);
});
