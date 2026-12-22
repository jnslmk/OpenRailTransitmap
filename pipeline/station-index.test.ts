import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareStations,
  decodeStationSearch,
  encodeStations,
  joinStationDetails,
  type StationIndexEntry,
} from '../shared/station-index.ts';

const station = (
  id: string,
  name: string,
  at: [number, number],
  lines: string[],
  rank = 0,
): StationIndexEntry => ({ id, name, at, lines, uicRef: `uic-${id}`, stopId: `s:${id}`, rank });

const stations = [
  station('n1', 'Hannover Hbf', [9.74101, 52.37659], ['regional||re1', 'suburban||s1']),
  station('n2', 'Göttingen', [9.92624, 51.53619], ['regional||re1'], 1),
  station('coach/dcbc-2', 'Kiel ZOB', [10.13123, 54.31452], ['coach|flixbus|1'], 3),
  station('n3', 'Hannover Nordstadt', [9.72401, 52.38659], ['suburban||s1'], 2),
  station('n4', 'München\nHbf', [-0.00001, -12.34567], ['regional||re1', 'suburban||s1'], 1),
].sort(compareStations);

const files = () =>
  JSON.parse(JSON.stringify(encodeStations(stations))) as ReturnType<typeof encodeStations>;

test('the two files give back every station exactly, in the index order', () => {
  const { search, details } = files();
  const joined = joinStationDetails(search, decodeStationSearch(search), details)!;
  assert.deepEqual(
    joined.sort(compareStations),
    stations.map((s) => ({ ...s, name: s.name.replace('\n', ' ') })),
  );
});

test('the search file alone has everything a result row shows, and no ids', () => {
  const { search, details } = files();
  const rows = decodeStationSearch(search);
  const joined = joinStationDetails(search, rows, details)!;
  rows.forEach((row, i) => {
    assert.equal(row.id + row.stopId + row.uicRef, '');
    const { id: _id, stopId: _stopId, uicRef: _uicRef, ...shown } = joined[i];
    const { id: _a, stopId: _b, uicRef: _c, ...searched } = row;
    assert.deepEqual(searched, shown);
  });
  // Neighbours follow each other, so that their names and places compress together.
  assert.equal(
    Math.abs(
      rows.findIndex((r) => r.name === 'Hannover Hbf') -
        rows.findIndex((r) => r.name === 'Hannover Nordstadt'),
    ),
    1,
  );
});

test('files of different builds are not joined', () => {
  const { search } = files();
  const other = encodeStations([station('n9', 'Elsewhere', [8, 50], ['a'])]).details;
  assert.equal(joinStationDetails(search, decodeStationSearch(search), other), undefined);
});

test('an empty index stays empty', () => {
  const { search, details } = encodeStations([]);
  assert.deepEqual(decodeStationSearch(search), []);
  assert.deepEqual(joinStationDetails(search, [], details), []);
});
