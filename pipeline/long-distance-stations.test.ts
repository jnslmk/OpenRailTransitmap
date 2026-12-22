import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { StationIndexEntry } from '../shared/station-index.ts';
import { locateStations } from './long-distance-stations.ts';

const station = (name: string, lon: number, rank: number): StationIndexEntry => ({
  id: name + lon,
  name,
  at: [lon, 50],
  lines: [],
  uicRef: '',
  stopId: '',
  rank,
});

test('places a name on its most important station and leaves look-alikes out', () => {
  const found = locateStations(
    ['Neustadt', 'Bergen', 'Freiburg (Breisgau) Hbf', 'Frankfurt (Main) Hbf'],
    [
      station('Neustadt', 8, 0),
      station('Neustadt', 12, 0),
      station('Bergen', 13.1, 1),
      station('Bergen', 13, 0),
      station('Freiburg (Breisgau) Hauptbahnhof', 7.8, 0),
      station('Frankfurt (Oder)', 14.5, 0),
    ],
  );
  assert.deepEqual(found, { Bergen: [13, 50], 'Freiburg (Breisgau) Hbf': [7.8, 50] });
});
