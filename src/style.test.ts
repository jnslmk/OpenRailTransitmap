/**
 * The style is expressions, and an expression fails at runtime or not at all -
 * MapLibre logs a warning and paints nothing. These are the invariants the
 * station marks rest on, checked without a browser.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createExpression, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { LD_COLLAPSE_END, LNVG, MODES, STOP_TIERS, stopRank } from '../shared/lnvg.ts';
import {
  buildStyle,
  servedByModes,
  selectionOpacity,
  collapsedOpacity,
  highlightOpacity,
  pillVisibleZoom,
  STATION_FILTERS,
  STOP_MARK_LAYERS,
  HOVER_OVERLAY_MINZOOM,
} from './style.ts';
import { PILL_PITCH, PILL_THICKNESS, pillLength } from './stopmarks.ts';

const style = buildStyle({ base: '/' });
const layer = (id: string) => {
  const found = style.layers.find((l) => l.id === id);
  assert.ok(found, `no layer ${id}`);
  return found as unknown as {
    layout?: Record<string, unknown>;
    paint?: Record<string, unknown>;
    filter?: unknown;
    minzoom?: number;
    maxzoom?: number;
  };
};

type Compiled = { evaluate: (globals: unknown, feature: unknown) => unknown };

const evaluate = (value: unknown) => {
  const compiled = createExpression(value);
  assert.equal(compiled.result, 'success', `expression did not compile: ${JSON.stringify(value)}`);
  const expr = (compiled as unknown as { value: Compiled }).value;
  return (zoom: number, properties: Record<string, unknown>) =>
    expr.evaluate({ zoom }, { properties });
};

test('the style validates', () => {
  assert.deepEqual(
    validateStyleMin(style as never).map((e) => e.message),
    [],
  );
});

test('default compact intercity casings composite like a single band', () => {
  for (const prefix of ['route', 'taper']) {
    const compact = evaluate(layer(`${prefix}-longdistance-casing`).paint?.['line-opacity']);
    const expanded = layer(`${prefix}-longdistance-x-casing`).paint?.['line-opacity'];
    assert.equal(compact(12, { ldCount: 1 }), 0.85);
    assert.ok(Math.abs(1 - (1 - Number(compact(12, { ldCount: 8 }))) ** 8 - 0.85) < 1e-12);
    assert.equal(expanded, 0.85);
  }
});

test('selectionOpacity and highlightOpacity lift the selected line', () => {
  const op = evaluate(selectionOpacity('regional|vbb|re1', 1, 0.1));
  assert.equal(op(10, { line: 'regional|vbb|re1' }), 1);
  assert.equal(op(10, { line: 'regional|vbb|re2' }), 0.1);
  assert.equal(selectionOpacity(null), 1);

  const hl = evaluate(highlightOpacity('regional|vbb|re1'));
  assert.equal(hl(10, { line: 'regional|vbb|re1' }), 1);
  assert.equal(hl(10, { line: 'regional|vbb|re2' }), 0);
  assert.equal(highlightOpacity(null), 0);
});

test('the legend counts off one invisible layer, not a copy of every mode', () => {
  const count = layer('route-count');
  assert.equal(
    (style.layers.find((l) => l.id === 'route-count') as { source?: string }).source,
    'rail',
  );
  assert.equal((count.paint as Record<string, unknown>)['line-opacity'], 0);
  assert.equal(
    style.layers.some((l) => /-highlight$/.test(l.id) && !/-(focus|hover)-highlight$/.test(l.id)),
    false,
  );
});

test('hover layers start above the zoom where tiles are expensive, and only if the pointer hovers', () => {
  for (const l of style.layers.filter((l) => /-hover(-highlight)?$/.test(l.id))) {
    assert.ok((l.minzoom ?? 0) >= HOVER_OVERLAY_MINZOOM, l.id);
  }
  const touch = buildStyle({ base: '/', hover: false });
  assert.equal(
    touch.layers.some((l) => /-hover(-highlight)?$/.test(l.id)),
    false,
  );
});

test('focus and hover each batch sources separately for highlights and strokes', () => {
  for (const kind of ['focus', 'hover']) {
    const passes: string[] = [];
    for (const layer of style.layers) {
      if (layer.type !== 'line' || !layer.id.includes(`-${kind}`)) continue;
      const pass = layer.source + (layer.id.endsWith('-highlight') ? '-highlight' : '');
      if (passes.at(-1) !== pass) passes.push(pass);
    }
    assert.deepEqual(passes, [
      'bus-highlight',
      'rail-highlight',
      'smooth-tapers-highlight',
      'bus',
      'rail',
      'smooth-tapers',
    ]);
  }
});

// A hover must not touch a filter or a layout property, either of which
// re-parses every rail tile; it works through feature-state on these layers.
test('hover layers are static, feature-state driven and undrawn until hovered', () => {
  const sources = style.sources as unknown as Record<string, { promoteId?: unknown }>;
  assert.deepEqual(sources.rail.promoteId, { routes: 'line' });
  assert.equal(sources['smooth-tapers'].promoteId, 'line');
  for (const mode of MODES) {
    for (const prefix of ['route', 'taper']) {
      // The dim around a hovered line must not fade in behind the pointer.
      for (const id of [`${prefix}-${mode}`, `${prefix}-${mode}-casing`]) {
        const paint = layer(id).paint as Record<string, unknown>;
        assert.deepEqual(paint['line-opacity-transition'], { duration: 0 });
      }
      for (const frameSuffix of ['', '-x']) {
        for (const suffix of ['', '-highlight']) {
          const hover = layer(`${prefix}-${mode}${frameSuffix}-hover${suffix}`);
          assert.equal(hover.layout!['visibility'], 'visible');
          assert.equal(hover.paint!['line-width'], 0);
          assert.deepEqual(hover.filter, layer(`${prefix}-${mode}${frameSuffix}`).filter);
          assert.deepEqual(hover.paint!['line-opacity'], [
            'case',
            ['boolean', ['feature-state', 'hover'], false],
            1,
            0,
          ]);
        }
      }
    }
  }
});

test('and still validates once the mode filter is folded into it', () => {
  // What applyFilters does at runtime, which is where a bad base filter would
  // otherwise first show up - on a click, in a user's browser.
  const filtered = structuredClone(style);
  const served = servedByModes(['regional', 'tram']);
  for (const l of filtered.layers) {
    const base = STATION_FILTERS[l.id];
    if (base) (l as { filter?: unknown }).filter = ['all', base, served];
  }
  assert.deepEqual(
    validateStyleMin(filtered as never).map((e) => e.message),
    [],
  );
});

test('route badges do not appear before their mode tracks', () => {
  const badges = style.layers.find((l) => l.id === 'route-badges') as
    { filter?: unknown; layout?: Record<string, unknown> } | undefined;
  assert.ok(badges?.filter, 'route-badges has no filter');
  const visible = evaluate(badges.filter);

  assert.equal(visible(9.5, { mode: 'tram', ref: '1' }), false);
  assert.equal(visible(9.5, { mode: 'subway', ref: 'U1' }), true);
  assert.equal(visible(10, { mode: 'tram', ref: '1' }), true);
  assert.equal(visible(14, { mode: 'regional', ref: 'RE 7', lenM: 50 }), false);
  assert.equal(visible(14, { mode: 'regional', ref: 'RE 7', lenM: 250 }), true);
  // Short segments unplaceable at low zoom are skipped before SymbolBucket runs.
  assert.equal(visible(10, { mode: 'regional', ref: 'RE 7', lenM: 400 }), false);
  assert.equal(visible(10, { mode: 'regional', ref: 'RE 7', lenM: 1000 }), true);
  assert.equal(visible(11, { mode: 'regional', ref: 'RE 7', lenM: 300 }), false);
  assert.equal(visible(11, { mode: 'regional', ref: 'RE 7', lenM: 600 }), true);
  assert.equal(visible(14, { mode: 'regional', ref: 'RE 7', taperFallback: 1 }), false);
  assert.equal(badges.layout?.['text-padding'], 8);
  assert.equal(badges.layout?.['symbol-placement'], 'line');
  const colour = evaluate(layer('route-badges').paint!['text-color']);
  assert.equal(colour(12, { textColour: '#000000' }), '#000000');
  assert.equal(colour(12, {}), LNVG.white);
});

test('station positions appear at the true-position zoom', () => {
  const position = style.layers.find((l) => l.id === 'station-positions');
  assert.equal(position?.minzoom, 16);
  const filter = evaluate(STATION_FILTERS['station-positions']);
  assert.equal(filter(16, { lineCount: 1, pill: 1, pillOffsetM: 5 }), false);
  assert.equal(filter(16, { lineCount: 1, pill: 1 }), true);
});

test('every layer the app reaches for by name is in the style', () => {
  for (const id of [...STOP_MARK_LAYERS, ...Object.keys(STATION_FILTERS)]) {
    assert.ok(
      style.layers.some((l) => l.id === id),
      `${id} is missing`,
    );
  }
});

test('every station bar references a registered pill image', () => {
  for (let rank = 0; rank <= 3; rank++) {
    for (const id of [`stop-marks-r${rank}`, `stop-labels-r${rank}`, `stop-labels-r${rank}-ew`]) {
      const image = evaluate(layer(id).layout!['icon-image'])(12, { span: 3 });
      const match = /^stop-pill-(muted-)?(\d+)$/.exec(String(image));
      assert.ok(match, `${id}: ${String(image)}`);
      assert.equal(Boolean(match[1]), rank === 3, id);
      assert.equal(match[2], '3');
    }
  }
});

test('rank 1 names clear dots before bars appear', () => {
  const offset = evaluate(layer('stop-labels-r1').layout!['text-radial-offset']);
  assert.equal(offset(10, { span: 8 }), 0.9);
  assert.ok((offset(11, { span: 8 }) as number) > 0.9);
});

test('a bar sits on exactly the bands its centre ordinal names', () => {
  // The whole mechanism in one assertion: `icon-offset` is multiplied by
  // `icon-size`, and the product has to come out at the pixel `line-offset`
  // puts the band at. If these two ever drift apart, the marks slide off the
  // lines they are supposed to be marking and nothing else catches it.
  const size = evaluate(layer('stop-marks-r2').layout!['icon-size']);
  const offset = evaluate(layer('stop-marks-r2').layout!['icon-offset']);
  const band = evaluate(layer('route-regional').paint!['line-offset']);

  for (const zoom of [11, 12, 13.4, 14, 16]) {
    for (const mid of [-7, -3, -0.5, 0, 2.5, 11.5]) {
      const centre = (size(zoom, { mid }) as number) * (offset(zoom, { mid }) as number[])[0];
      const drawn = band(zoom, { offset: mid }) as number;
      assert.ok(
        Math.abs(centre - drawn) < 1e-6,
        `z${zoom} ordinal ${mid}: mark at ${centre}, band at ${drawn}`,
      );
    }
  }
});

test('a bar is as long as the bands it covers', () => {
  assert.equal(pillLength(1), PILL_THICKNESS, 'one line is a round dot');
  for (const span of [2, 5, 12, 24]) {
    assert.ok(
      Math.abs(pillLength(span) - pillLength(span - 1) - PILL_PITCH) < 1e-9,
      `span ${span} did not grow by one band`,
    );
  }
});

test('a rank 0 bar is exact as soon as the spread is big enough to be exact', () => {
  // Once spread exceeds the size floor, the bar follows the same exact
  // mechanism as every other tier and its offset compensation is 1.
  const size = evaluate(layer('stop-marks-r0').layout!['icon-size']);
  const offset = evaluate(layer('stop-marks-r0').layout!['icon-offset']);
  const band = evaluate(layer('route-regional').paint!['line-offset']);

  for (const zoom of [9, 10, 11, 13]) {
    for (const mid of [-11.5, -3, -0.5, 0, 2.5, 7]) {
      const centre = (size(zoom, { mid }) as number) * (offset(zoom, { mid }) as number[])[0];
      const drawn = band(zoom, { offset: mid }) as number;
      assert.ok(
        Math.abs(centre - drawn) < 1e-6,
        `z${zoom} ordinal ${mid}: mark at ${centre}, band at ${drawn}`,
      );
    }
  }
});

test('rank 0 bars overlap served lines during the fade and cover them above z8', () => {
  // The one place the bar is not exact. Its offset is fixed for the width of a
  // zoom bucket while the bands it names keep spreading apart continuously, so
  // within a bucket the bar drifts towards the middle of the bundle. What must
  // survive that drift is the only thing the mark claims: that these lines, the
  // ones under the bar, are the ones that stop. So the drawn bar has to go on
  // covering the drawn bands, from the outermost to the outermost.
  const size = evaluate(layer('stop-marks-r0').layout!['icon-size']);
  const offset = evaluate(layer('stop-marks-r0').layout!['icon-offset']);
  const band = evaluate(layer('route-regional').paint!['line-offset']);

  // Outermost band ordinals a rank 0 stop might cover, worst cases first: a
  // stop at one edge of a 24-band trunk is where the drift is largest.
  for (const zoom of [7.4, 7.5, 7.7, 7.9, 8, 8.4, 9.6]) {
    for (const [lo, hi] of [
      [-23, 0],
      [-11.5, 11.5],
      [0, 3],
      [4.5, 11.5],
      [-2, -2],
    ]) {
      const mid = (lo + hi) / 2;
      const span = hi - lo + 1;
      const scale = size(zoom, { mid }) as number;
      const centre = scale * (offset(zoom, { mid }) as number[])[0];
      const reach = (pillLength(span) * scale) / 2;
      const bands = [band(zoom, { offset: lo }) as number, band(zoom, { offset: hi }) as number];
      // At z7 the fixed tile offset cannot cover both ends of every wide
      // bundle throughout the fade; it must still overlap the served bands.
      if (zoom < 8) {
        assert.ok(bands[0] <= centre + reach && bands[1] >= centre - reach);
        continue;
      }
      for (const b of bands) {
        assert.ok(
          b >= centre - reach - 1e-9 && b <= centre + reach + 1e-9,
          `z${zoom} bands ${lo}..${hi}: band at ${b} is outside the bar ${centre}+/-${reach}`,
        );
      }
    }
  }
});

test('nothing changes size as a rank 0 dot becomes a rank 0 bar', () => {
  // The changeover swaps the shape and must not swap the size with it: at z8
  // the dot is exactly as wide as the bar is thick, so the mark stays put and
  // only fills out. This is what pins the icon-size floor to its value.
  const radius = evaluate(layer('stop-dots-r0').paint!['circle-radius']);
  const size = evaluate(layer('stop-marks-r0').layout!['icon-size']);
  const dotWidth = 2 * (radius(8, {}) as number);
  const barThickness = (size(8, {}) as number) * PILL_THICKNESS;
  assert.ok(
    Math.abs(dotWidth - barThickness) < 1e-6,
    `dot is ${dotWidth} across, bar is ${barThickness} thick`,
  );
});

test('rank 0 changes over at z8 and the other tiers still change over at z11', () => {
  const changeover = (rank: number) => ({
    dotsEnd: (layer(`stop-dots-r${rank}`) as unknown as { maxzoom: number }).maxzoom,
    barAt: (z: number) => evaluate(layer(`stop-marks-r${rank}`).paint!['icon-opacity'])(z, {}),
    dotAt: (z: number) => evaluate(layer(`stop-dots-r${rank}`).paint!['circle-opacity'])(z, {}),
  });

  const main = changeover(0);
  assert.equal(main.dotsEnd, 8);
  assert.equal(main.barAt(6.4), 0);
  assert.equal(main.barAt(7.4), 0);
  assert.equal(main.barAt(7.6), 0);
  assert.equal(main.dotAt(7.6), 1);
  assert.equal(main.barAt(7.8), 1);
  assert.equal(main.dotAt(7.8), 0);
  assert.equal(main.barAt(8), 1);
  assert.equal(main.dotAt(8), 0);

  // Rank 1 is the only other tier drawn as a dot first: ranks 2 and 3 are not
  // on the map at all until z11 and z12, by which time the bar is the mark.
  const rest = changeover(1);
  assert.equal(rest.dotsEnd, 11);
  assert.equal(rest.barAt(10.2), 0);
  assert.equal(rest.barAt(11), 1);
  assert.equal(rest.dotAt(11), 0);

  for (const rank of [2, 3]) {
    assert.ok(
      !style.layers.some((l) => l.id === `stop-dots-r${rank}`),
      `rank ${rank} is drawn as a dot, which it has never been`,
    );
    const bars = evaluate(layer(`stop-marks-r${rank}`).paint!['icon-opacity']);
    assert.equal(bars(11, {}), 1, `rank ${rank} bars are not solid where the tier starts`);
  }
});

test('tram paints above suburban so wide S-Bahn bundles cannot hide tram loops', () => {
  const index = (id: string) => style.layers.findIndex((l) => l.id === id);
  for (const kind of ['route', 'taper']) {
    assert.ok(index(`${kind}-tram`) > index(`${kind}-suburban`));
    assert.ok(index(`${kind}-tram-casing`) > index(`${kind}-suburban-casing`));
    assert.ok(index(`${kind}-tram`) < index(`${kind}-regional`));
  }
});

test('every tier has compact and expanded mark layers with matching bounds', () => {
  for (const tier of STOP_TIERS) {
    const marks = style.layers.find((l) => l.id === `stop-marks-r${tier.rank}`) as
      { minzoom?: number; maxzoom?: number } | undefined;
    const labels = style.layers.find((l) => l.id === `stop-labels-r${tier.rank}`) as
      { minzoom?: number; maxzoom?: number } | undefined;
    const xMarks = style.layers.find((l) => l.id === `stop-marks-r${tier.rank}-x`) as
      { minzoom?: number; maxzoom?: number } | undefined;
    const xLabels = style.layers.find((l) => l.id === `stop-labels-r${tier.rank}-x`) as
      { minzoom?: number; maxzoom?: number } | undefined;
    assert.ok(marks && labels && xMarks && xLabels, `rank ${tier.rank} is not drawn`);
    assert.ok(tier.label > tier.mark, `rank ${tier.rank} labels before it marks`);
    // The compact frame hands over to the expanded frame at the collapse end.
    // Bar layers stay inactive below pillVisibleZoom so workers skip invisible
    // symbol buckets while dots represent the stop.
    const markMinzoom = Math.max(tier.mark, pillVisibleZoom(tier.rank));
    assert.equal(marks.minzoom, markMinzoom);
    assert.equal(marks.maxzoom, LD_COLLAPSE_END);
    assert.equal(labels.minzoom, tier.label);
    assert.equal(labels.maxzoom, LD_COLLAPSE_END);
    assert.equal(xMarks.minzoom, Math.max(markMinzoom, LD_COLLAPSE_END));
    assert.equal(xMarks.maxzoom, undefined);
    assert.equal(xLabels.minzoom, Math.max(tier.label, LD_COLLAPSE_END));
    assert.equal(xLabels.maxzoom, undefined);
  }
});

test('station mark filters keep compact and expanded frame features apart', () => {
  const compact = evaluate(STATION_FILTERS['stop-marks-r0']);
  const expanded = evaluate(STATION_FILTERS['stop-marks-r0-x']);
  assert.equal(compact(12, { rank: 0, frame: 0 }), true);
  assert.equal(compact(12, { rank: 0, frame: 1 }), false);
  assert.equal(expanded(16, { rank: 0, frame: 0 }), false);
  assert.equal(expanded(16, { rank: 0, frame: 1 }), true);
});

test('an important stop is placed before, and painted over, a lesser one', () => {
  // MapLibre places symbols from the top layer down, so the later a layer is
  // pushed the earlier it is placed and the higher it paints - which for once
  // wants the same order out of both.
  const at = (rank: number) => style.layers.findIndex((l) => l.id === `stop-labels-r${rank}`);
  for (const tier of STOP_TIERS.slice(1)) {
    assert.ok(
      at(tier.rank - 1) > at(tier.rank),
      `rank ${tier.rank - 1} loses collisions to rank ${tier.rank}`,
    );
  }
});

test('a name clears the bar it belongs to, however long that bar is', () => {
  // Its own icon is the one box a symbol's text is never tested against, so
  // the clearance has to be built into the offset or an eight-line bar gets a
  // name lying across it.
  const offset = evaluate(layer('stop-labels-r2').layout!['text-radial-offset']);
  const size = evaluate(layer('stop-labels-r2').layout!['icon-size']);
  for (const zoom of [11, 12, 13, 14, 17]) {
    for (const span of [1, 4, 12, 30]) {
      const clearance = (offset(zoom, { span }) as number) * 12;
      const halfBar = (pillLength(span) / 2) * (size(zoom, {}) as number);
      assert.ok(
        clearance > halfBar,
        `z${zoom} span ${span}: name at ${clearance}px, bar reaches ${halfBar}px`,
      );
    }
  }
});

test('the ranking sorts the stops it is meant to', () => {
  assert.equal(stopRank(['longdistance', 'regional'], 4, false), 0, 'an ICE stop');
  assert.equal(stopRank(['regional'], 2, true), 1, 'a two-line Hbf is an anchor');
  assert.equal(stopRank(['regional'], 4, false), 1, 'four lines is an interchange');
  assert.equal(stopRank(['regional', 'suburban'], 2, false), 1, 'so is a mode change');
  assert.equal(stopRank(['regional'], 1, false), 2, 'a one-line halt waits for z11');
  assert.equal(stopRank(['tram'], 6, false), 3, 'a busy tram stop is still a tram stop');
  assert.equal(stopRank(['tram', 'subway'], 2, false), 1, 'unless the U-Bahn calls too');
  assert.equal(stopRank(['subway'], 4, true), 1, 'a subway-only Hbf is not a national anchor');
  assert.equal(stopRank(['bustrunk'], 4, false), 4, 'a standalone trunk-bus stop is rank 4');
  assert.equal(stopRank(['bus'], 1, false), 4, 'a standalone local-bus stop is rank 4');
  assert.equal(
    stopRank(['tram', 'bustrunk'], 6, false),
    3,
    'bus lines snapped onto a tram stop do not promote it to an interchange',
  );
});

// ---------------------------------------------------------------------------
// Construction closures
// ---------------------------------------------------------------------------

test('line badges paint above construction hazards and below station names', () => {
  const index = (id: string) => style.layers.findIndex((l) => l.id === id);
  const lastClosure = Math.max(
    ...style.layers.filter((l) => l.id.startsWith('closures-')).map((l) => index(l.id)),
  );
  assert.ok(index('route-badges') > lastClosure);
  assert.ok(index('ld-count-badges') > lastClosure);
  assert.ok(index('route-badges') < index('stop-labels-r0'));
});

test('every closure family has its own set of layers', () => {
  for (const tier of ['closed', 'single', 'minor']) {
    for (const part of ['casing', 'hazard', 'point']) {
      assert.ok(
        style.layers.some((l) => l.id === `closures-${tier}-${part}`),
        `closures-${tier}-${part} is missing`,
      );
    }
  }
});

test('a longer possession is drawn heavier than a short one, at every zoom', () => {
  // The whole point of the band: a weekend closure and a four-month one used to
  // draw at one width, and a reader had to open both to tell them apart.
  const width = evaluate(layer('closures-closed-casing').paint!['line-width']);
  const radius = evaluate(layer('closures-closed-point').paint!['circle-radius']);
  for (const zoom of [5, 6, 8, 11, 14, 16]) {
    const days = width(zoom, { band: 'days' }) as number;
    const weeks = width(zoom, { band: 'weeks' }) as number;
    const months = width(zoom, { band: 'months' }) as number;
    assert.ok(
      days < weeks && weeks < months,
      `z${zoom}: ${days} / ${weeks} / ${months} do not increase with the band`,
    );
    assert.ok(
      (radius(zoom, { band: 'days' }) as number) < (radius(zoom, { band: 'months' }) as number),
      `z${zoom}: markers do not`,
    );
  }
});

test('a tile with no band drawn before the property existed still gets a width', () => {
  // `match` with a fallback rather than a lookup, so an old tile - or one built
  // by a checkout that predates the band - draws at the middle weight instead
  // of vanishing.
  const width = evaluate(layer('closures-closed-casing').paint!['line-width']);
  assert.equal(width(11, {}), width(11, { band: 'weeks' }));
  assert.equal(width(11, { band: 'nonsense' }), width(11, { band: 'weeks' }));
});

test('a single-track hazard covers one side of its corridor and stays inside it', () => {
  const casing = evaluate(layer('closures-single-casing').paint!['line-width']);
  const hazard = evaluate(layer('closures-single-hazard').paint!['line-width']);
  const offset = evaluate(layer('closures-single-hazard').paint!['line-offset']);
  for (const zoom of [6, 11, 14, 16]) {
    for (const band of ['days', 'weeks', 'months']) {
      const full = casing(zoom, { band }) as number;
      const strip = hazard(zoom, { band }) as number;
      const off = offset(zoom, { band }) as number;
      assert.ok(
        strip < full / 2,
        `z${zoom} ${band}: hazard ${strip} covers half or more of ${full}`,
      );
      assert.ok(
        off > 0 && off + strip / 2 < full / 2,
        `z${zoom} ${band}: hazard at ${off}±${strip / 2} leaves the ${full} casing`,
      );
    }
  }
});

test('a full closure fills its casing on the alignment', () => {
  const casing = evaluate(layer('closures-closed-casing').paint!['line-width']);
  const hazard = evaluate(layer('closures-closed-hazard').paint!['line-width']);
  assert.equal(hazard(11, { band: 'weeks' }), casing(11, { band: 'weeks' }));
  assert.equal(layer('closures-closed-hazard').paint!['line-offset'], undefined);
  assert.equal(layer('closures-closed-casing').paint!['line-offset'], undefined);
  assert.equal(layer('closures-minor-hazard').paint!['line-offset'], undefined);
  assert.equal(layer('closures-minor-casing').paint!['line-offset'], undefined);
});

test('the two axes stay apart: no minor restriction outweighs a closure', () => {
  // Width carries the length of the possession; which family it belongs to is
  // carried by the mark. That only works while the ranges do not overlap - a
  // four-month diversion drawn heavier than a weekend closure would make the
  // same thickness mean two different things.
  const closure = evaluate(layer('closures-closed-casing').paint!['line-width']);
  const minor = evaluate(layer('closures-minor-casing').paint!['line-width']);
  for (const zoom of [10, 11, 14, 16]) {
    assert.ok(
      (minor(zoom, { band: 'months' }) as number) < (closure(zoom, { band: 'days' }) as number),
      `z${zoom}: the widest minor restriction is not thinner than the thinnest closure`,
    );
  }
});

test('the vector basemap keeps streets and mainline tracks quiet below the route bands', () => {
  const basemapSource = style.sources.basemap as { type?: string; url?: string } | undefined;
  assert.equal(basemapSource?.type, 'vector');
  assert.equal(basemapSource?.url, 'https://tiles.openfreemap.org/planet');

  const basemapLayers = style.layers.filter((l) => 'source' in l && l.source === 'basemap');
  assert.deepEqual(
    basemapLayers.map((l) => l.id),
    [
      'basemap-water',
      'basemap-waterway',
      'basemap-roads-minor',
      'basemap-roads-major-casing',
      'basemap-roads-motorway',
      'basemap-boundaries',
      'basemap-rail-main-base',
      'basemap-street-names',
    ],
  );

  const firstRouteIndex = style.layers.findIndex((l) => l.id.startsWith('route-'));
  const railIndex = style.layers.findIndex((l) => l.id === 'basemap-rail-main-base');
  assert.ok(railIndex > 0 && railIndex < firstRouteIndex, 'rail tracks sit below route bands');

  const streetNames = layer('basemap-street-names');
  assert.equal(streetNames.minzoom, 14.8);
  assert.deepEqual(streetNames.layout?.['text-font'], ['IBM Plex Sans Regular']);
});

test('station labels partition bearings and stay in the runtime filter lists', () => {
  for (const tier of STOP_TIERS) {
    const normal = `stop-labels-r${tier.rank}`;
    const ew = `${normal}-ew`;
    const a = evaluate(STATION_FILTERS[normal]);
    const b = evaluate(STATION_FILTERS[ew]);
    assert.ok(STOP_MARK_LAYERS.includes(ew));
    assert.deepEqual(layer(normal).layout!['text-variable-anchor'], [
      'left',
      'right',
      'top',
      'bottom',
    ]);
    assert.deepEqual(layer(ew).layout!['text-variable-anchor'], ['top', 'bottom', 'left', 'right']);
    for (const bearing of [-270, -45, 0, 44, 45, 90, 135, 136, 180, 270, 450]) {
      const p = { rank: tier.rank, primary: 1, bearing };
      const horizontal = ((bearing % 180) + 180) % 180;
      assert.equal(b(12, p), horizontal >= 45 && horizontal <= 135);
      assert.equal(a(12, p), !b(12, p));
    }
  }
});

test('city labels get collision priority and station names grow with bars', () => {
  assert.equal(layer('city-labels').layout!['text-padding'], 12);
  assert.ok(
    style.layers.findIndex((l) => l.id === 'city-labels') >
      style.layers.findIndex((l) => l.id === 'stop-labels-r0'),
  );
  const offset = evaluate(layer('stop-labels-r0').layout!['text-radial-offset']);
  assert.ok((offset(10, { span: 8 }) as number) > (offset(9, { span: 8 }) as number));
});

test('tram marks and labels use the smaller muted sprite', () => {
  for (const id of ['stop-marks-r3', 'stop-labels-r3', 'stop-labels-r3-ew']) {
    assert.equal(evaluate(layer(id).layout!['icon-image'])(13, { span: 3 }), 'stop-pill-muted-3');
    assert.equal(layer(id).paint!['icon-halo-color'], '#5a5a5a');
    assert.ok(
      (evaluate(layer(id).layout!['icon-size'])(13, {}) as number) <
        (evaluate(layer('stop-marks-r2').layout!['icon-size'])(13, {}) as number),
    );
  }
});

test('station names hide only while a matching city is eligible', () => {
  const visible = evaluate(STATION_FILTERS['stop-labels-r0']);
  const base = { rank: 0, primary: 1, bearing: 0 };
  for (const z of [8, 9, 11]) {
    assert.equal(visible(z, { ...base, cityPop: 500000, cityIsCity: 1 }), false);
    assert.equal(visible(z, base), true);
  }
  assert.equal(visible(12, { ...base, cityPop: 500000, cityIsCity: 1 }), true);
  assert.equal(visible(8, { ...base, cityPop: 30000 }), true);
  assert.equal(visible(9, { ...base, cityPop: 30000 }), false);
  assert.equal(visible(8, { ...base, cityPop: 0, cityIsCity: 1 }), false);
  assert.equal(visible(8, { ...base, cityPop: 0, cityIsCity: 0 }), true);
});

test('route badge displacement follows the band slot and route seams use round caps at full opacity', () => {
  const badge = layer('route-badges').layout!;
  const offset = evaluate(badge['text-offset']);
  assert.equal(badge['text-rotation-alignment'], 'map');
  assert.deepEqual(offset(13, { offset: 0 }), [0, 0]);
  const positive = offset(13, { offset: 2 }) as number[];
  const negative = offset(13, { offset: -2 }) as number[];
  assert.ok(positive[1] > 0);
  assert.equal(positive[1], -negative[1]);
  for (const id of ['route-regional', 'route-regional-casing']) {
    assert.equal(layer(id).layout!['line-cap'], 'round');
  }
  // The focus copies redraw the selected line with round caps while
  // the main layers switch to butt caps; they stay hidden until the app sets them.
  for (const mode of MODES) {
    for (const frameSuffix of ['', '-x']) {
      for (const id of [
        `route-${mode}${frameSuffix}-focus`,
        `route-${mode}${frameSuffix}-focus-highlight`,
        `taper-${mode}${frameSuffix}-focus`,
        `taper-${mode}${frameSuffix}-focus-highlight`,
      ]) {
        const focus = layer(id);
        assert.equal(focus.layout!['line-cap'], 'round');
        assert.equal(focus.layout!['visibility'], 'none');
        assert.deepEqual(focus.filter, ['==', ['get', 'line'], '']);
        if (frameSuffix === '') assert.equal(focus.maxzoom, LD_COLLAPSE_END);
        else assert.equal(focus.minzoom, LD_COLLAPSE_END);
      }
    }
  }
});

test('collapsed corridor offsets and station bars use the compact frame', () => {
  const band = evaluate(layer('route-longdistance').paint!['line-offset']);
  const bandX = evaluate(layer('route-longdistance-x').paint!['line-offset']);
  const centre = evaluate(layer('stop-marks-r0').layout!['icon-offset']);
  const image = evaluate(layer('stop-marks-r0').layout!['icon-image']);
  const badge = evaluate(layer('route-badges').layout!['text-offset']);
  const countBadge = evaluate(layer('ld-count-badges').layout!['text-offset']);
  const label = evaluate(layer('stop-labels-r0').layout!['text-radial-offset']);
  const p = { offset: 8, offsetC: 1, mid: 8, midC: 1, span: 31, spanC: 3 };
  for (const zoom of [12, 13.5, 15]) {
    assert.equal(band(zoom, p), band(zoom, { offset: 1 }));
    assert.deepEqual(centre(zoom, p), centre(zoom, { mid: 1 }));
    assert.equal(image(zoom, p), 'stop-pill-3');
    assert.deepEqual(badge(13, p), badge(13, { offset: 1 }));
    assert.deepEqual(countBadge(zoom, p), countBadge(zoom, { offset: 1 }));
    assert.equal(label(13, { span: 31, spanC: 3 }), label(13, { span: 3, spanC: 3 }));
  }
  for (const zoom of [16, 17]) {
    assert.equal(bandX(zoom, p), bandX(zoom, { offset: 8 }));
    assert.deepEqual(centre(zoom, p), centre(zoom, { mid: 8 }));
    assert.equal(image(zoom, p), 'stop-pill-31');
    assert.equal(label(zoom, { span: 31, spanC: 3 }), label(zoom, { span: 31, spanC: 31 }));
  }
  // The two frames never slide or cross-fade across z15..16: every mode stays
  // in the compact frame up to LD_COLLAPSE_END (matching stop marks and badges)
  // and hands over cleanly to its expanded copy at LD_COLLAPSE_END.
  for (const mode of MODES) {
    const modeBand = evaluate(layer(`route-${mode}`).paint!['line-offset']);
    const modeBandX = evaluate(layer(`route-${mode}-x`).paint!['line-offset']);
    for (const zoom of [15, 15.25, 15.5, 15.75]) {
      assert.equal(modeBand(zoom, p), modeBand(zoom, { offset: 1 }), `${mode} compact z${zoom}`);
    }
    for (const zoom of [16, 16.5, 17]) {
      assert.equal(modeBandX(zoom, p), modeBandX(zoom, { offset: 8 }), `${mode} expanded z${zoom}`);
    }
    for (const prefix of ['route', 'taper']) {
      assert.equal(layer(`${prefix}-${mode}`).maxzoom, LD_COLLAPSE_END, `${prefix}-${mode}`);
      const expanded = layer(`${prefix}-${mode}-x`);
      assert.equal(expanded.minzoom, LD_COLLAPSE_END, `${prefix}-${mode}-x`);
      assert.equal(evaluate(expanded.paint!['line-opacity'])(LD_COLLAPSE_END, p), 1);
    }
  }
  assert.deepEqual(badge(16, p), badge(16, { offset: 8 }));
  const collapsedLayout = layer('ld-count-badges').layout!;
  assert.equal(collapsedLayout['text-allow-overlap'], true);
  assert.equal(collapsedLayout['text-ignore-placement'], true);
  assert.equal(layer('ld-count-badges').filter === undefined, false);
});

test('collapsedBadgeFilter deduplicates per corridor and stays zoom-free', () => {
  const raw = layer('ld-count-badges').filter!;
  assert.ok(!JSON.stringify(raw).includes('"zoom"'));
  const matches = evaluate(raw);
  const base = { mode: 'longdistance', ldCount: 4, lenM: 500 };
  assert.equal(matches(11, { ...base, ldRep: 1 }), true);
  assert.equal(matches(11, { ...base, ldRep: 0 }), false);
  // Older tiles without ldRep remain backward-compatible.
  assert.equal(matches(11, base), true);
  assert.equal(matches(11, { ...base, ldRep: 1, taperFallback: 1 }), false);
  assert.equal(matches(11, { ...base, ldRep: 1, taper: 1 }), false);
  assert.equal(matches(11, { ...base, ldRep: 1, ldCount: 2 }), false);
  assert.equal(matches(11, { ...base, ldRep: 1, mode: 'regional' }), false);
});

test('coincident dimmed corridor strokes composite to the target opacity', () => {
  const opacity = evaluate(collapsedOpacity(0.1));
  for (const zoom of [12, 15.5]) {
    const alpha = opacity(zoom, { ldCount: 31 }) as number;
    assert.ok(Math.abs(1 - (1 - alpha) ** 31 - 0.1) < 1e-10);
  }
  assert.equal(opacity(12, {}), 0.1);
});

test('wide-corridor badges and stop marks beyond +/-24 bands do not snap to centerline', () => {
  const badge = evaluate(layer('route-badges').layout!['text-offset']);
  const centre = evaluate(layer('stop-marks-r0-x').layout!['icon-offset']);
  const outerBadge = badge(16, { offset: 28.5 }) as [number, number];
  const outerBadgeNeg = badge(16, { offset: -28.5 }) as [number, number];
  const outerCentre = centre(16, { mid: 28.5 }) as [number, number];
  const outerCentreNeg = centre(16, { mid: -28.5 }) as [number, number];
  assert.ok(outerBadge[1] > 0, `expected outer badge y > 0, got ${outerBadge[1]}`);
  assert.ok(Math.abs(outerBadge[1] + outerBadgeNeg[1]) < 1e-9);
  assert.ok(outerCentre[0] > 0, `expected outer stopmark x > 0, got ${outerCentre[0]}`);
  assert.ok(Math.abs(outerCentre[0] + outerCentreNeg[0]) < 1e-9);
  // Below z14, badgeOffsetFor samples the midpoint (z + 0.5) of the spreading bucket.
  const z13 = (badge(13, { offset: 4 }) as [number, number])[1];
  const z14 = (badge(14, { offset: 4 }) as [number, number])[1];
  assert.ok(z13 > 0 && z13 < z14, `expected z13 midpoint offset between 0 and z14, got ${z13}`);
});

test('badge and station bar offsets stay proportional to the slot past 36 bands', () => {
  // Munich has bars 41 bands from the alignment, which a finite table of
  // half-bands once sent back to the centre line.
  const badge = evaluate(layer('route-badges').layout!['text-offset']);
  const centre = evaluate(layer('stop-marks-r0-x').layout!['icon-offset']);
  for (const zoom of [13, 16]) {
    const unit = [
      (badge(zoom, { offset: 1 }) as [number, number])[1],
      (centre(zoom, { mid: 1 }) as [number, number])[0],
    ];
    for (const slot of [-41, -0.5, 0, 0.5, 36.5, 41]) {
      const [, y] = badge(zoom, { offset: slot }) as [number, number];
      const [x] = centre(zoom, { mid: slot }) as [number, number];
      assert.ok(Math.abs(y - slot * unit[0]) < 1e-9, `badge ${slot} at z${zoom}: ${y}`);
      assert.ok(Math.abs(x - slot * unit[1]) < 1e-9, `bar ${slot} at z${zoom}: ${x}`);
    }
  }
});

test('the offsets are two stops each, not a table per slot', () => {
  assert.ok(JSON.stringify(style.layers).length < 250_000);
});

test('bus routes, badges, and standalone bus stops read from the separate bus source', () => {
  const busSource = style.sources.bus as {
    type?: string;
    url?: string;
    tiles?: string[];
    minzoom?: number;
    maxzoom?: number;
  };
  assert.equal(busSource.type, 'vector');
  assert.equal(busSource.url, undefined);
  assert.deepEqual(busSource.tiles, ['pmtiles:///tiles/bus.pmtiles/{z}/{x}/{y}']);
  assert.equal(busSource.minzoom, 10);
  assert.equal(busSource.maxzoom, 13);

  for (const id of ['route-bustrunk', 'route-bus', 'bus-route-count', 'bus-route-badges']) {
    const l = style.layers.find((entry) => entry.id === id) as {
      source?: string;
      minzoom?: number;
    };
    assert.equal(l?.source, 'bus', id);
    assert.ok((l?.minzoom ?? 0) >= 10, `${id} must stay at z10+`);
  }
  for (const id of ['stop-marks-r4', 'stop-labels-r4', 'stop-marks-r4-x', 'stop-labels-r4-x']) {
    const l = style.layers.find((entry) => entry.id === id) as { source?: string };
    assert.equal(l?.source, 'bus', id);
  }
});

test('offset route layers use miter joins to avoid round-join extrusion blobs', () => {
  for (const l of style.layers) {
    if (l.type !== 'line' || !l.paint?.['line-offset'] || !l.id.startsWith('route-')) continue;
    assert.equal(
      l.layout?.['line-join'],
      'miter',
      `${l.id} uses line-offset and must use miter joins`,
    );
    assert.equal(l.layout?.['line-miter-limit'], 2, `${l.id} sets line-miter-limit`);
  }
});
