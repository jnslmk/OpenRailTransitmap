import assert from 'node:assert/strict';
import test from 'node:test';
import { rankNearbyTiles } from './rail-tile-prefetch.ts';

const singleTileView = (z = 10, x = 532, y = 340) => {
  const world = 2 ** z;
  return {
    visible: [{ z, x, y, wrap: 0 }],
    center: { x: (x + 0.5) / world, y: (y + 0.5) / world },
    northwest: { x: x / world, y: y / world },
    southeast: { x: (x + 1) / world, y: (y + 1) / world },
  };
};

test('stationary viewport ranks only the 1-tile ring around visible tiles', () => {
  const ranked = rankNearbyTiles({
    ...singleTileView(10, 532, 340),
    heading: { x: 0, y: 0 },
    limit: 20,
  });
  assert.equal(ranked.length, 8);
  for (const tile of ranked) {
    assert.ok(Math.abs(tile.x - 532) <= 1 && Math.abs(tile.y - 340) <= 1);
    assert.ok(!(tile.x === 532 && tile.y === 340));
  }
});

test('panning east prioritizes eastern tiles and includes 2-tile lookahead ahead of the pan', () => {
  const ranked = rankNearbyTiles({
    ...singleTileView(10, 532, 340),
    heading: { x: 1, y: 0 },
    limit: 20,
  });
  // Closest east neighbor must be #1.
  assert.deepEqual(
    { x: ranked[0].x, y: ranked[0].y },
    { x: 533, y: 340 },
    'immediate tile ahead of eastward pan ranks first',
  );
  // 2-tile lookahead to the east should be included, while 2-tile west should not.
  assert.ok(
    ranked.some((t) => t.x === 534 && t.y === 340),
    'includes 2-tile lookahead in the pan direction',
  );
  assert.ok(!ranked.some((t) => t.x === 530), 'does not look 2 tiles behind the pan');
  const eastIdx = ranked.findIndex((t) => t.x === 533 && t.y === 340);
  const southIdx = ranked.findIndex((t) => t.x === 532 && t.y === 341);
  const east2Idx = ranked.findIndex((t) => t.x === 534 && t.y === 340);
  const westIdx = ranked.findIndex((t) => t.x === 531 && t.y === 340);
  assert.ok(eastIdx < southIdx, '1-tile ahead ranks before 1-tile orthogonal');
  assert.ok(
    southIdx < east2Idx,
    'immediate orthogonal edge ranks before 2-tile lookahead so sudden 90-degree turns stay warm',
  );
  assert.ok(east2Idx < westIdx, '2-tile lookahead still ranks ahead of tiles behind the pan');
});

test('wraps x across the antimeridian and clamps y to valid tile rows', () => {
  const ranked = rankNearbyTiles({
    ...singleTileView(4, 0, 0),
    heading: { x: -1, y: 0 },
    limit: 20,
  });
  assert.ok(ranked.every((t) => t.y >= 0 && t.y < 16));
  assert.ok(
    ranked.some((t) => t.x === 15 && t.y === 0),
    'wraps west of x=0 to x=world-1',
  );
});
