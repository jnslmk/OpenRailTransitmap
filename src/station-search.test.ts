import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stationSearchKey } from './station-search.ts';

test('matches Hbf and Hauptbahnhof in both directions and keeps qualifiers', () => {
  assert.equal(stationSearchKey('  Berlin  HBF. '), stationSearchKey('Berlin Hauptbahnhof'));
  assert.equal(stationSearchKey('Berlin Hbf (tief)'), 'berlin hauptbahnhof (tief)');
  assert.equal(stationSearchKey('Althbf'), 'althbf');
});
