import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import type { CustomLayerInterface, Map as MapLibreMap } from 'maplibre-gl';
import { MODES } from '../shared/lnvg.ts';
import { allOperators } from './operators.ts';
import { installRailTapers } from './rail-tapers.ts';

test('a pan hands off to the settled layers after tiles load and after a pinch ends', async (t) => {
  // Exercise the handoff while the WebGL preview is available and the pan is active.
  class WebGLContext {
    createProgram() {
      return {};
    }
    createShader() {
      return {};
    }
    shaderSource() {}
    compileShader() {}
    attachShader() {}
    deleteShader() {}
    linkProgram() {}
    getProgramParameter() {
      return true;
    }
    getUniformLocation() {
      return null;
    }
  }
  Object.defineProperty(globalThis, 'WebGL2RenderingContext', {
    configurable: true,
    value: WebGLContext,
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'WebGL2RenderingContext');
  });

  const events = new EventEmitter();
  let now = 0;
  let clockStep = 0;
  t.mock.method(performance, 'now', () => (now += clockStep));
  let tiles: string[] = [];
  let pathCount = 1;
  let reads = 0;
  let writes = 0;
  let curves: GeoJSON.Feature[] = [];
  let smoothTilesLoaded = false;
  let taperWidth = 2;
  let zoom = 12;
  let zooming = false;
  const rail = {
    getRenderableIds: () => tiles,
    getTileByID: (key: string) => ({ tileID: { canonical: { key } } }),
  };
  const map = {
    on: events.on.bind(events),
    style: { tileManagers: { rail } },
    getLayer: (id: string) => id === 'route-count' || id === 'route-suburban',
    getLayersOrder: () => ['route-suburban', 'taper-suburban', 'route-count'],
    addLayer(layer: CustomLayerInterface) {
      layer.onAdd?.(
        map as unknown as MapLibreMap,
        new WebGLContext() as unknown as WebGL2RenderingContext,
      );
    },
    getPaintProperty: () => 2,
    moveLayer() {},
    setPaintProperty(_layer: string, _property: string, width: number) {
      taperWidth = width;
    },
    getZoom: () => zoom,
    getPitch: () => 0,
    getBearing: () => 0,
    getRoll: () => 0,
    isMoving: () => true,
    isZooming: () => zooming,
    isSourceLoaded: (id: string) => id !== 'smooth-tapers' || smoothTilesLoaded,
    getBounds: () => ({
      getWest: () => 13.26,
      getEast: () => 13.33,
      getSouth: () => 52.48,
      getNorth: () => 52.53,
    }),
    getSource: () => ({
      setData: (data: GeoJSON.FeatureCollection) => {
        writes++;
        curves = data.features;
        return Promise.resolve();
      },
    }),
    querySourceFeatures: (source: string, options: { sourceLayer: string }) => {
      assert.equal(source, 'rail');
      if (options.sourceLayer === 'routes') return [];
      assert.equal(options.sourceLayer, 'tapers');
      reads++;
      return Array.from({ length: pathCount }, (_, index) => ({
        geometry: {
          type: 'LineString',
          coordinates: [
            [13.29764, 52.50312],
            [13.28984, 52.50229],
          ],
        },
        properties: {
          taperId: `westkreuz-to-charlottenburg-${index}`,
          line: 'suburban|vbb|s3',
          mode: 'suburban',
          ax: 13.29764,
          ay: 52.50312,
          bx: 13.28984,
          by: 52.50229,
          offsetUp: 2,
          offsetDown: -1.5,
        },
        _vectorTileFeature: { extent: 4096 },
        _z: 12,
      }));
    },
    triggerRepaint() {},
  };
  installRailTapers(
    map as unknown as MapLibreMap,
    () => ({ modes: new Set(MODES), operators: allOperators(), quiet: 1, selected: null }),
    false,
  );

  events.emit('style.load');
  events.emit('movestart');
  events.emit('render');
  assert.equal(reads, 0);

  tiles = ['berlin'];
  events.emit('render');
  await setImmediate();
  assert.equal(curves.length, 1);
  assert.equal(curves[0].properties?.line, 'suburban|vbb|s3');

  events.emit('render');
  assert.equal(taperWidth, 0, 'keep the preview while native tiles load');
  smoothTilesLoaded = true;
  events.emit('render');
  assert.equal(taperWidth, 2, 'restore native layers before the pan ends');
  assert.equal(reads, 1, 'a render with the same coverage reuses the paths');

  now += 1000;
  zoom = 12.25;
  zooming = true;
  events.emit('zoom');
  assert.equal(taperWidth, 0, 'use the preview while pinching');
  assert.equal(writes, 1);

  // Lift one finger without changing the coverage or ending the drag.
  zooming = false;
  smoothTilesLoaded = false;
  events.emit('zoomend');
  await setImmediate();
  assert.equal(writes, 2, 'publish curves at the final zoom while the drag continues');
  events.emit('render');
  assert.equal(taperWidth, 0, 'keep showing the preview until the new tiles are ready');
  smoothTilesLoaded = true;
  events.emit('render');
  assert.equal(taperWidth, 2, 'restore native layers without waiting for moveend');
  assert.equal(reads, 1, 'the pinch stayed inside the decoded coverage');

  const callbacks: (() => void)[] = [];
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { setTimeout: (callback: () => void) => callbacks.push(callback) },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
  });

  now += 1000;
  clockStep = 9;
  pathCount = 40;
  tiles = ['berlin', 'charlottenburg'];
  events.emit('render');
  await setImmediate();
  assert.equal(reads, 2);
  assert.equal(writes, 2, 'the dense native pass yielded before publishing');
  assert.equal(callbacks.length, 1);
  events.emit('movestart');
  callbacks[0]();
  await setImmediate();
  assert.equal(writes, 3, 'a resumed pan can finish the same batch of paths');
  events.emit('render');
  assert.equal(taperWidth, 2, 'restore native layers during the resumed pan');
});
