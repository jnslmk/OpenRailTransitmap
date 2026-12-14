import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BUNDLE_PITCH_PX, spreadAt } from '../shared/lnvg.ts';
import { buildSmoothTaperCurve, cosineEase, fromMercatorPx, toMercatorPx } from './tapers.ts';

test('Mercator pixel round-trip preserves coordinates', () => {
  const pt: [number, number] = [9.8013, 52.3109];
  const px = toMercatorPx(pt, 14);
  const back = fromMercatorPx(px, 14);
  assert.ok(Math.abs(back[0] - pt[0]) < 1e-9);
  assert.ok(Math.abs(back[1] - pt[1]) < 1e-9);
});

test('cosineEase is C1-smooth and bounded on [0, 1]', () => {
  assert.equal(cosineEase(0), 0);
  assert.ok(Math.abs(cosineEase(0.5) - 0.5) < 1e-12);
  assert.equal(cosineEase(1), 1);
  // Zero slope near ends: tiny change in first 1% vs middle 1%
  assert.ok(cosineEase(0.01) < 0.001);
  assert.ok(cosineEase(0.51) - cosineEase(0.5) > 0.015);
});

test('a reversed taper retains a consistent normal instead of flipping offsets', () => {
  const zoom = 14;
  const a: [number, number] = [9.8, 52.31];
  const b: [number, number] = [9.804, 52.31];
  const curve = buildSmoothTaperCurve([a, b, a], 1, 1, zoom);
  const originalY = toMercatorPx(a, zoom)[1];
  for (const point of curve) assert.ok(toMercatorPx(point, zoom)[1] > originalY);
});

test('buildSmoothTaperCurve matches exact right-hand bandOffset at both ends', () => {
  const a: [number, number] = [9.8, 52.31];
  const b: [number, number] = [9.804, 52.31]; // due east
  const zoom = 14;
  const curve = buildSmoothTaperCurve([a, b], -1, 2, zoom, a, b);
  assert.equal(curve.length, 15);

  const startPx = toMercatorPx(curve[0], zoom);
  const endPx = toMercatorPx(curve[curve.length - 1], zoom);
  const aPx = toMercatorPx(a, zoom);
  const bPx = toMercatorPx(b, zoom);
  const pitch = BUNDLE_PITCH_PX * spreadAt(zoom);

  // Travelling east: +offset shifts south (+y in Mercator pixel space).
  assert.ok(Math.abs(startPx[1] - aPx[1] - -1 * pitch) < 1e-6);
  assert.ok(Math.abs(endPx[1] - bPx[1] - 2 * pitch) < 1e-6);

  // Strictly monotonic along y from -1 pitch to +2 pitch.
  for (let i = 1; i < curve.length; i++) {
    const prevY = toMercatorPx(curve[i - 1], zoom)[1];
    const curY = toMercatorPx(curve[i], zoom)[1];
    assert.ok(curY > prevY, `step ${i} not monotonic`);
  }
});
