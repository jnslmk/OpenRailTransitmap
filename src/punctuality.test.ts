import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bands, stationScoreName, type LineScore } from './punctuality.ts';

const sample = { onTime: 0.8, median: 2, p90: 8, n: 30000 };
const line: LineScore = {
  aggregate: { ...sample, cancelRate: 0.6667 },
  hist: [3000, 5000, 1000, 1000],
  stations: { 'Hannover Hbf': sample },
};

test('bands use all scheduled departures, including the exact number cancelled', () => {
  const shares = bands(line, [0, 1, 6, 16], 6);
  assert.equal(shares.at(-1)?.share, 20000 / 30000);
  assert.equal(
    shares.reduce((sum, band) => sum + band.share, 0),
    1,
  );
  assert.equal(shares[0].share + shares[1].share, 8000 / 30000);
});

test('match a station by its exact name or an unambiguous Hbf variant', () => {
  assert.equal(stationScoreName(line, 'Hannover Hauptbahnhof'), 'Hannover Hbf');
  assert.equal(stationScoreName(line, 'Hannover'), undefined);
  const ambiguous = { ...line, stations: { ...line.stations, 'Hannover Hauptbahnhof': sample } };
  assert.equal(stationScoreName(ambiguous, 'HANNOVER HBF'), undefined);
  assert.equal(stationScoreName(ambiguous, 'Hannover Hbf'), 'Hannover Hbf');
});
