import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type Mode, MODES, HIGHLIGHT_FACTOR } from '../shared/lnvg.ts';
import { allOperators, withOperator } from './operators.ts';
import { buildStyle } from './style.ts';
import { zoomStrokes } from './zoom-tapers.ts';

const view = { modes: new Set(MODES), selected: null, quiet: 1, operators: allOperators() };
function curve(mode: Mode, frame?: string): GeoJSON.Feature<GeoJSON.LineString> {
  return {
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [10, 52],
        [10.01, 52],
      ],
    },
    properties: {
      mode,
      frame,
      line: 'A',
      colour: '#123456',
      operator: 'DB Regio',
      emphasis: frame === 'emphasis',
    },
  };
}

test('live zoom respects hidden modes, operator filters and a quiet network', () => {
  const tram = curve('tram');
  assert.equal(zoomStrokes([tram], 13, { ...view, modes: new Set<Mode>(['regional']) }).size, 0);
  const operators = withOperator(view.operators, 'DB Regio AG', false);
  assert.equal(zoomStrokes([tram], 13, { ...view, operators }).size, 0);
  const stroke = zoomStrokes([tram], 13, { ...view, quiet: 0.14 }).get('tram')![0];
  assert.equal(stroke.opacity, 0.14);
  assert.equal(stroke.coords, tram.geometry.coordinates);
});

test('prewarmed curves only paint in the corresponding zoom frames', () => {
  for (const mode of ['longdistance', 'suburban'] as const) {
    const frames = ['compact', 'expanded'].map((f) => curve(mode, f));
    const coords = (z: number) =>
      zoomStrokes(frames, z, view)
        .get(mode)!
        .map((s) => s.coords);
    assert.deepEqual(coords(15), [frames[0].geometry.coordinates]);
    assert.deepEqual(coords(15.75), [frames[0].geometry.coordinates]);
    assert.deepEqual(coords(16), [frames[1].geometry.coordinates]);
    const selectedCompact = zoomStrokes(frames, 15.75, { ...view, selected: 'A' });
    assert.equal(selectedCompact.size, 1);
    const focusCompact = selectedCompact.get('focus')!;
    assert.equal(focusCompact.length, 1);
    assert.equal(focusCompact[0].coords, frames[0].geometry.coordinates);
    assert.equal(focusCompact[0].outer, focusCompact[0].width * HIGHLIGHT_FACTOR);
    const selectedExpanded = zoomStrokes(frames, 16, { ...view, selected: 'A' });
    assert.equal(selectedExpanded.get('focus')![0].coords, frames[1].geometry.coordinates);
  }
});

test('switching back restores every taper width from its route without fading', () => {
  const { layers } = buildStyle({ base: '/', hover: true });
  for (const layer of layers) {
    if (layer.type !== 'line' || layer.source !== 'smooth-tapers') continue;
    const route = layers.find((l) => l.id === layer.id.replace('taper-', 'route-'));
    assert.ok(route?.type === 'line', layer.id);
    assert.deepEqual(layer.paint?.['line-width'], route.paint?.['line-width'], layer.id);
    assert.deepEqual(layer.paint?.['line-width-transition'], { duration: 0 }, layer.id);
  }
});

test('overlapping long-distance connectors stay dimmed during zoom', () => {
  const compact = curve('longdistance', 'compact');
  compact.properties!.ldCount = 8;
  const dimmed = { ...view, selected: 'other' };
  const stroke = zoomStrokes([compact], 14, dimmed).get('longdistance')![0];
  const combined = (alpha: number) => 1 - (1 - alpha) ** 8;
  assert.ok(Math.abs(combined(stroke.opacity) - 0.1) < 1e-8);
  assert.ok(Math.abs(combined(stroke.casingOpacity) - 0.08) < 1e-8);
  const stroke155 = zoomStrokes([compact], 15.5, dimmed).get('longdistance')![0];
  assert.ok(Math.abs(combined(stroke155.opacity) - 0.1) < 1e-8);
  assert.ok(Math.abs(combined(stroke155.casingOpacity) - 0.08) < 1e-8);
  const operators = withOperator(view.operators, 'Other', false);
  const filtered = zoomStrokes([compact], 14, { ...dimmed, operators }).get('longdistance')![0];
  assert.equal(filtered.opacity, 0.1);
  assert.equal(filtered.casingOpacity, 0.08);
});
