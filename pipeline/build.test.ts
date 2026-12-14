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
