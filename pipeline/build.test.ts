import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify } from './build.ts';

test('classifies long-distance services even with regional or night tags', () => {
  assert.equal(classify({ route: 'train', ref: 'ICE 9591', service: 'regional' }), 'longdistance');
  assert.equal(
    classify({ route: 'train', name: 'European Sleeper', service: 'night' }),
    'longdistance',
  );
});

test('requires a long-distance ref or service rather than a D-prefixed regional ref', () => {
  for (const ref of ['DWE', 'DBG-502', 'D25', 'D62']) {
    assert.equal(classify({ route: 'train', ref, service: 'regional' }), 'regional', ref);
  }
  assert.equal(classify({ route: 'train', ref: 'DWE' }), 'regional');
  assert.equal(classify({ route: 'train', ref: 'D 300' }), 'longdistance');
  assert.equal(classify({ route: 'train', ref: 'KDPN', service: 'long_distance' }), 'longdistance');
  assert.equal(classify({ route: 'train', ref: '8358', service: 'long_distance' }), 'longdistance');
});
