import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type Mode, MODES, HIGHLIGHT_FACTOR, paintedSpreadAt } from '../shared/lnvg.ts';
import { allOperators, withOperator } from './operators.ts';
import { buildStyle } from './style.ts';
import type { Map as RailMap } from 'maplibre-gl';
import { buildSmoothTaperCurve, toMercatorPx, type LngLat } from './tapers.ts';
import { zoomStrokes, zoomGeometry, zoomTapers } from './zoom-tapers.ts';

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

test('buffered curves reproduce every settled point and stay attached through fractional zoom', () => {
  const track: LngLat[] = [
    [7, 51.45],
    [7.0007, 51.4502],
    [7.002, 51.4501],
  ];
  const start = 12;
  const curve = buildSmoothTaperCurve(track, -2, 1, start);
  const points = zoomGeometry(track, curve, start);
  for (const zoom of [10.5, start, 13.75]) {
    const exact = buildSmoothTaperCurve(track, -2, 1, zoom);
    for (let i = 0; i < curve.length; i++) {
      if (zoom !== start && i !== 0 && i !== curve.length - 1) continue;
      const expected = toMercatorPx(i === curve.length - 1 ? exact.at(-1)! : exact[i], zoom);
      for (const axis of [0, 1]) {
        const j = 4 * i + axis;
        const actual = points[j] * 2 ** (zoom - start) + points[j + 2] * paintedSpreadAt(zoom);
        assert.ok(Math.abs(actual - expected[axis]) < 1e-6);
      }
    }
  }
});

test('the preview groups hidden layers once and restores the original paint order', () => {
  const order = buildStyle({ base: '/' }).layers.map((l) => l.id);
  const original = [...order];
  let moves = 0;
  const map = {
    on() {},
    getLayersOrder: () => order,
    getLayer: (id: string) => (order.includes(id) ? { id } : undefined),
    getZoom: () => 12,
    getPaintProperty: (id: string) => {
      assert.ok(order.includes(id), id);
      return 2;
    },
    setPaintProperty() {},
    moveLayer(id: string, before?: string) {
      moves++;
      order.splice(order.indexOf(id), 1);
      order.splice(before ? order.indexOf(before) : order.length, 0, id);
    },
  };
  const preview = zoomTapers(map as unknown as RailMap, () => view);
  const curves = [curve('regional')];
  preview.show(curves);
  const count = original.filter((id) => id.startsWith('taper-')).length;
  assert.ok(order.slice(-count).every((id) => id.startsWith('taper-')));
  preview.show(curves);
  assert.equal(moves, count);
  preview.show(null);
  assert.deepEqual(order, original);

  // The offline map can omit the vector source for a mode.
  order.splice(order.indexOf('route-bustrunk'), 1);
  const withoutBusRoute = [...order];
  preview.show(curves);
  preview.show(null);
  assert.deepEqual(order, withoutBusRoute);
});
