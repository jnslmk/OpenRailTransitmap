/**
 * The tile buffer is a number build.ts writes and a shell script reads, and
 * what it has to cover is a distance the style paints. Nothing at runtime
 * relates the two - a band clipped off at a tile edge is not an error
 * anywhere, it is simply a line that stops - so the relation is asserted here.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BUNDLE_SPREAD_STOPS,
  MODES,
  MODE_SPECS,
  TILE_BUFFER_PX_PER_UNIT,
  TILE_BUFFER_REFERENCE_ZOOM,
  bandReachPx,
  tileBufferUnits,
} from '../shared/lnvg.ts';
import { CLOSURE_MINZOOM, buildStyle } from '../src/style.ts';

const tilesSh = readFileSync('pipeline/tiles.sh', 'utf8');

/** The zooms tiles.sh builds, plus the ones extend-zooms-if-still-dropping can add. */
const TILE_ZOOMS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];

/** Bundle sizes from a single line to wider than anything Germany carries. */
const BUNDLES = [1, 2, 3, 6, 12, 23, 24, 40];

test('the buffer covers the band at every zoom a tile is drawn at', () => {
  // z14 is where both curves flatten, so tileBufferUnits sizes off it alone.
  // That is only sound if no other zoom asks for more.
  for (const bundle of BUNDLES) {
    const maxAbsOffset = (bundle - 1) / 2;
    const buffer = tileBufferUnits(maxAbsOffset) * TILE_BUFFER_PX_PER_UNIT;
    for (const zoom of TILE_ZOOMS) {
      const reach = bandReachPx(zoom, maxAbsOffset);
      assert.ok(
        reach <= buffer,
        `a bundle of ${bundle} reaches ${reach.toFixed(1)} px at z${zoom}, ` +
          `but its tiles carry only ${buffer.toFixed(1)} px of their neighbours`,
      );
    }
  }
});

test('and the curves it is sized off really are flat above the reference zoom', () => {
  // If a stop is ever added past z14 the reference zoom stops being the
  // widest, and sizing off it would quietly under-cover the zooms beyond.
  const last = BUNDLE_SPREAD_STOPS[BUNDLE_SPREAD_STOPS.length - 1][0];
  assert.ok(
    last <= TILE_BUFFER_REFERENCE_ZOOM,
    `the spread still grows past z${TILE_BUFFER_REFERENCE_ZOOM}`,
  );
});

test('and it is not wider than the widest band needs', () => {
  // The other half of the bound: a buffer far past any band is bytes in every
  // tile in the archive, for geometry nothing will ever draw.
  for (const bundle of BUNDLES) {
    const maxAbsOffset = (bundle - 1) / 2;
    const buffer = tileBufferUnits(maxAbsOffset) * TILE_BUFFER_PX_PER_UNIT;
    const reach = bandReachPx(TILE_BUFFER_REFERENCE_ZOOM, maxAbsOffset);
    assert.ok(
      buffer - reach < TILE_BUFFER_PX_PER_UNIT,
      `bundle of ${bundle}: ${buffer} vs ${reach}`,
    );
  }
});

test('tiles.sh reads the buffer build.ts writes, and falls back wide enough', () => {
  assert.match(
    tilesSh,
    /BUFFER="\$\(cat "\$BUILD\/tile-buffer"/,
    'tiles.sh no longer reads the buffer build.ts writes',
  );
  assert.match(
    tilesSh,
    /--buffer="\$BUFFER"/,
    'tiles.sh reads the buffer but does not pass it to tippecanoe',
  );
  assert.match(
    readFileSync('pipeline/build.ts', 'utf8'),
    /\$\{OUT\}\/tile-buffer/,
    'build.ts no longer writes the buffer tiles.sh reads',
  );

  const fallback = /\|\| echo (\d+)\)"/.exec(tilesSh);
  assert.ok(fallback, 'tiles.sh has no fallback buffer');
  // The fallback stands in for a hand-run against a .work from before this
  // existed, so it has to clear the busiest corridor on the national build.
  assert.ok(
    Number(fallback[1]) >= tileBufferUnits((23 - 1) / 2),
    `the fallback ${fallback[1]} does not cover Germany's widest bundle`,
  );
});

test('low-zoom compact buffers still cover band reach up to the next tile zoom', () => {
  for (const bundle of BUNDLES) {
    const maxAbsOffset = (bundle - 1) / 2;
    const buffer = tileBufferUnits(maxAbsOffset);
    const bufferLow = Math.floor((buffer * 10 + 99) / 100) + 6;
    const bufferMid = Math.floor((buffer * 46 + 99) / 100) + 6;
    // z4-z6 tiles serve map zooms up to z7; z7-z8 tiles serve up to z9.
    assert.ok(
      bandReachPx(7, maxAbsOffset) <= bufferLow * TILE_BUFFER_PX_PER_UNIT,
      `bundle ${bundle}: z7 reach ${bandReachPx(7, maxAbsOffset).toFixed(1)}px > BUFFER_LOW ${bufferLow * TILE_BUFFER_PX_PER_UNIT}px`,
    );
    assert.ok(
      bandReachPx(9, maxAbsOffset) <= bufferMid * TILE_BUFFER_PX_PER_UNIT,
      `bundle ${bundle}: z9 reach ${bandReachPx(9, maxAbsOffset).toFixed(1)}px > BUFFER_MID ${bufferMid * TILE_BUFFER_PX_PER_UNIT}px`,
    );
  }
});

test('route and tiered station passes retain all features', () => {
  assert.doesNotMatch(tilesSh, /--drop-densest-as-needed/);
  assert.match(tilesSh, /--no-feature-limit/);
  assert.match(tilesSh, /stations-z\*\.geojsonl/);
  assert.match(tilesSh, /-L stations:"\$stations"/);
  assert.match(tilesSh, /tile-join -f -pk/);
});

test('the merged zooms drop nothing a layer drawn from them reads', () => {
  const coarse = /COARSE_MAXZOOM="\$\{TILE_COARSE_MAXZOOM:-(\d+)\}"/.exec(tilesSh);
  assert.ok(coarse, 'tiles.sh has no default coarse maxzoom');
  const dropped = /(--exclude=\S+ ?)+(?=\\\n\s+--coalesce)/.exec(tilesSh);
  assert.ok(dropped, 'tiles.sh no longer excludes attributes in the merged pass');
  const names = [...dropped[0].matchAll(/--exclude=(\w+)/g)].map((m) => m[1]);
  assert.ok(names.length > 0);
  // A tile at the last merged zoom serves every map zoom short of the next one.
  const served = Number(coarse[1]) + 1;
  for (const layer of buildStyle({ base: '/' }).layers) {
    if (!('source-layer' in layer) || layer['source-layer'] !== 'routes') continue;
    if ((layer.minzoom ?? 0) >= served) continue;
    const text = JSON.stringify(layer);
    for (const name of names) {
      assert.ok(!text.includes(`"${name}"`), `${layer.id} reads ${name}, gone below z${served}`);
    }
  }
});

test('the tapers are split out as build.ts writes them, into the layer the app reads', () => {
  const pattern = /grep -E '([^']+)' "\$BUILD\/routes\.geojsonl" > "\$TAPERS"/.exec(tilesSh);
  assert.ok(pattern, 'tiles.sh no longer splits the tapers out');
  const split = new RegExp(pattern[1]);
  assert.match(JSON.stringify({ taper: 1, taperId: 0 }), split);
  assert.match(JSON.stringify({ bundle: 2, taper: 1 }), split);
  assert.doesNotMatch(JSON.stringify({ taperFallback: 1, taper: 0 }), split);
  assert.match(tilesSh, /tapers:"\$TAPERS"/);
  assert.match(readFileSync('src/rail-tapers.ts', 'utf8'), /sourceLayer: 'tapers'/);
  for (const layer of buildStyle({ base: '/' }).layers) {
    assert.notEqual('source-layer' in layer && layer['source-layer'], 'tapers', layer.id);
  }
});

test('a mode is in the tiles of every zoom it is drawn at, and no other', () => {
  // The filter as build.ts writes it: a floor per mode, taken from MODE_SPECS.
  assert.match(readFileSync('pipeline/build.ts', 'utf8'), /Math\.floor\(spec\.minzoom\)/);
  for (const pass of ['line_pass routes-coarse', 'line_pass routes "', 'line_pass tapers']) {
    const at = tilesSh.indexOf(pass);
    assert.ok(at >= 0, `no ${pass}`);
    const command = /^(?:.*\\\n)*.*$/m.exec(tilesSh.slice(at))![0];
    assert.match(command, /--feature-filter-file="\$MODE_FILTER"/, pass);
  }
  for (const layer of buildStyle({ base: '/' }).layers) {
    if (!('source-layer' in layer) || layer['source-layer'] !== 'routes') continue;
    const text = JSON.stringify(layer.filter);
    for (const mode of MODES) {
      if (!text.includes(`["==",["get","mode"],"${mode}"]`)) continue;
      if (text.includes('["zoom"]')) continue; // gates each mode by itself
      assert.ok(
        (layer.minzoom ?? 0) >= Math.floor(MODE_SPECS[mode].minzoom),
        `${layer.id} draws ${mode} from z${layer.minzoom}, before it is in the tiles`,
      );
    }
  }
});

test('closures are tiled from the zoom they are drawn at, and their day below it', () => {
  assert.match(tilesSh, new RegExp(`line_pass closures ${CLOSURE_MINZOOM} 13 `));
  assert.match(tilesSh, new RegExp(`line_pass closuredays 4 ${CLOSURE_MINZOOM - 1} .* -r1`));
  for (const layer of buildStyle({ base: '/' }).layers) {
    if (!('source-layer' in layer)) continue;
    assert.notEqual(layer['source-layer'], 'closuredays', layer.id);
    if (layer['source-layer'] === 'closures') {
      assert.ok((layer.minzoom ?? 0) >= CLOSURE_MINZOOM, `${layer.id} draws below its tiles`);
    }
  }
  assert.match(readFileSync('src/main.ts', 'utf8'), /\['closures', 'closuredays'\]/);
});
