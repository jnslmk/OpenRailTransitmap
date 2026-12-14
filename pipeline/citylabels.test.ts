import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cityLabelMatcher, type CityLabelPlace } from './lib/citylabels.ts';

const place = (name: string, coordinates: [number, number]): CityLabelPlace => ({
  geometry: { coordinates },
  properties: { name, place: 'city', population: 100000 },
});

test('matches nearby city names while preserving distinct station names', () => {
  const match = cityLabelMatcher([
    place('Hannover', [9.74, 52.37]),
    place('Frankfurt am Main', [8.68, 50.11]),
    place('Münster', [7.63, 51.96]),
  ]);
  assert.equal(match('Hannover Hbf', [9.74, 52.38])?.properties.name, 'Hannover');
  assert.equal(match('Hannover-Linden/Fischerhof', [9.74, 52.38]), undefined);
  assert.equal(match('Frankfurt (Main) Hbf', [8.67, 50.11])?.properties.name, 'Frankfurt am Main');
  assert.equal(match('Münster (Westf) Hbf', [7.63, 51.96])?.properties.name, 'Münster');
  assert.equal(match('Hannover Hbf', [10.74, 52.38]), undefined);
});
