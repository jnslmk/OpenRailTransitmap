import assert from 'node:assert/strict';
import test from 'node:test';
import { placeLabels } from './map-labels.ts';

const view = { width: 400, height: 300 };
const at = (x: number, y: number) => ({ points: [{ x, y }], width: 100, height: 40 });

test('a label sits beside its point, and the next at the same point takes the other side', () => {
  assert.deepEqual(placeLabels([at(200, 150), at(200, 150)], view, []), [
    { point: 0, offset: [58, 0] },
    { point: 0, offset: [-58, 0] },
  ]);
});

test('labels stay inside the map and off the controls', () => {
  assert.deepEqual(placeLabels([at(200, 10)], view, []), [{ point: 0, offset: [0, 28] }]);
  const controls = { left: 0, top: 0, right: 400, bottom: 300 };
  assert.deepEqual(placeLabels([at(200, 150)], view, [controls]), [null]);
});

test('a later point is used when the first has no room', () => {
  const request = {
    points: [
      { x: -500, y: 0 },
      { x: 200, y: 150 },
    ],
    width: 100,
    height: 40,
  };
  assert.deepEqual(placeLabels([request], view, []), [{ point: 1, offset: [58, 0] }]);
});

test('the route is avoided while there is room, and covered before a label is lost', () => {
  const right = { left: 200, top: 0, right: 400, bottom: 300 };
  assert.deepEqual(placeLabels([at(200, 150)], view, [], [right]), [
    { point: 0, offset: [-58, 0] },
  ]);
  const everywhere = { left: 0, top: 0, right: 400, bottom: 300 };
  assert.deepEqual(placeLabels([at(200, 150)], view, [], [everywhere]), [
    { point: 0, offset: [58, 0] },
  ]);
});
