import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeTrainLabels, type LabelPlacement } from './train-capsule-layout.ts';

function separated([a, b]: LabelPlacement[]): boolean {
  return (
    Math.abs(a.center[0] - b.center[0]) >= (a.width + b.width) / 2 ||
    Math.abs(a.center[1] - b.center[1]) >= 26
  );
}

test('two trains sharing an anchor keep both labels and their original attachment points', () => {
  const placed = placeTrainLabels(
    [
      { id: 's4', at: [160, 150], width: 48, attached: true },
      { id: 's5', at: [160, 150], width: 48, attached: true },
    ],
    [320, 300],
    new Map(),
  );
  assert.equal(placed.length, 2);
  assert.ok(separated(placed));
  assert.deepEqual(
    placed.map(({ at }) => at),
    [
      [160, 150],
      [160, 150],
    ],
  );
});

test('a displaced label holds its offset while two trains pass each other', () => {
  const layout = (x: number, previous = new Map<string, [number, number]>()) =>
    placeTrainLabels(
      [
        { id: 's4', at: [160, 150], width: 48, attached: true },
        { id: 's5', at: [x, 150], width: 48, attached: true },
      ],
      [320, 300],
      previous,
    );
  const approach = layout(166);
  const previous = new Map(approach.map(({ id, offset }) => [id, offset]));
  const passed = layout(154, previous);
  assert.ok(separated(approach));
  assert.ok(separated(passed));
  assert.deepEqual(passed[1].offset, approach[1].offset);
  assert.deepEqual(layout(260, previous)[1].offset, [0, 0]);
});

test('colliding labels stay inside a small viewport near an edge', () => {
  const placed = placeTrainLabels(
    [
      { id: 's4', at: [12, 12], width: 48, attached: true },
      { id: 's5', at: [15, 12], width: 52, attached: true },
    ],
    [320, 230],
    new Map(),
  );
  assert.equal(placed.length, 2);
  assert.ok(separated(placed));
  for (const {
    center: [x, y],
    width,
  } of placed) {
    assert.ok(x - width / 2 >= 3 && x + width / 2 <= 317);
    assert.ok(y >= 16 && y <= 214);
  }
});

test('a displaced leader clears the other train’s attachment dot', () => {
  const [a, b] = placeTrainLabels(
    [
      { id: 'a', at: [302, 224], width: 50, attached: true },
      { id: 'b', at: [279, 216], width: 46, attached: true },
    ],
    [320, 300],
    new Map(),
  );
  assert.ok(a && b);
  const dx = a.center[0] - a.at[0];
  const dy = a.center[1] - a.at[1];
  const px = b.at[0] - a.at[0];
  const py = b.at[1] - a.at[1];
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy)));
  assert.ok(Math.hypot(px - dx * t, py - dy * t) >= 4);
});

test('nearby trains remain readable around the mobile legend', () => {
  const placed = placeTrainLabels(
    [
      { id: 's4', at: [215, 175], width: 48, attached: true },
      { id: 's5', at: [223, 180], width: 44, attached: true },
    ],
    [412, 402],
    new Map(),
    [[160, 59, 353, 185]],
  );
  assert.equal(placed.length, 2);
  assert.ok(separated(placed));
  for (const {
    center: [x, y],
    width,
  } of placed) {
    assert.ok(x + width / 2 <= 157 || x - width / 2 >= 356 || y - 13 >= 188 || y + 13 <= 56);
  }
});
