import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compassHeading } from './location-heading.ts';

test('projects the top of a tilted landscape display onto the ground', () => {
  const heading = compassHeading({ absolute: true, alpha: 0, beta: 45, gamma: 45 }, 90);
  assert.ok(heading !== null && Math.abs(heading - 54.74) < 0.01);
});

test('returns no compass bearing when the display points straight up', () => {
  assert.equal(compassHeading({ absolute: true, alpha: 0, beta: 90, gamma: 0 }, 0), null);
});

test('uses the WebKit compass bearing and rejects uncalibrated or relative readings', () => {
  const relative = { absolute: false, alpha: 0, beta: 0, gamma: 0 };
  assert.equal(compassHeading({ ...relative, webkitCompassHeading: 25 }, 90), 115);
  assert.equal(
    compassHeading({ ...relative, webkitCompassHeading: 25, webkitCompassAccuracy: -1 }, 0),
    null,
  );
  assert.equal(compassHeading(relative, 0), null);
});
