import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closureDayMarks } from './lib/closure-days.ts';

test('one dated point per z5 tile that holds a closure', () => {
  const marks = closureDayMarks(
    [
      [9.7, 52.4], // x 16, y 10
      [9.8, 52.5],
      [13.4, 52.5], // x 17
      [11.6, 48.1], // x 17, y 11
    ],
    '2026-12-22',
  ) as { geometry: { coordinates: number[] }; properties: object }[];
  assert.deepEqual(
    marks.map((m) => m.geometry.coordinates),
    [
      [9.7, 52.4],
      [13.4, 52.5],
      [11.6, 48.1],
    ],
  );
  assert.ok(marks.every((m) => JSON.stringify(m.properties) === '{"day":"2026-12-22"}'));
  assert.deepEqual(closureDayMarks([], '2026-12-22'), []);
});
