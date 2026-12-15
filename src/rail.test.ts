import assert from 'node:assert/strict';
import test from 'node:test';

import { railMax, railWidthAt } from './rail.ts';

test('a drag sets the width between the rail’s floor and its ceiling', () => {
  assert.equal(railWidthAt(400.4, 560), 400);
  assert.equal(railWidthAt(200, 560), 260);
  assert.equal(railWidthAt(900, 560), 560);
});

test('a drag most of the way shut collapses', () => {
  assert.equal(railWidthAt(130, 560), 260);
  assert.equal(railWidthAt(129, 560), null);
  assert.equal(railWidthAt(-20, 560), null);
});

test('the ceiling leaves the map room, and never drops below the floor', () => {
  assert.equal(railMax(1280), 560);
  assert.equal(railMax(821), 461);
  assert.equal(railMax(1200, 340), 500);
  assert.equal(railMax(500), 260);
});
