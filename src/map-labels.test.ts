import assert from 'node:assert/strict';
import test from 'node:test';
import { placeLabels, spacedJourneyStops, suppressedCityNames } from './map-labels.ts';

const view = { width: 400, height: 300 };
const at = (x: number, y: number) => ({ points: [{ x, y }], width: 100, height: 40 });

test('journey stops yield to anchors and earlier stops until there is room on screen', () => {
  const anchor = { x: 0, y: 0 };
  const besideAnchor = { x: 20, y: 0 };
  const first = { x: 35, y: 0 };
  const besideFirst = { x: 45, y: 4 };
  const clear = { x: 70, y: 0 };
  const stops = [besideAnchor, first, besideFirst, clear];
  assert.deepEqual([...spacedJourneyStops(stops, [anchor])], [first, clear]);

  const zoomedIn = stops.map(({ x, y }) => ({ x: x * 3, y: y * 3 }));
  assert.deepEqual([...spacedJourneyStops(zoomedIn, [anchor])], zoomedIn);
});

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

test('suppressedCityNames hides colliding city labels without hiding distant homonyms', () => {
  const stops = [
    { name: 'Oldenburg(Oldb)Hbf', at: [8.2225, 53.1435] as [number, number] },
    { name: 'Bremen Hbf', at: [8.8137, 53.0834] as [number, number] },
    { name: 'Nienburg(Weser)', at: [9.2177, 52.6455] as [number, number] },
    { name: 'Hannover Airport', at: [9.685, 52.461] as [number, number] },
  ];
  const places = [
    { name: 'Oldenburg', at: [8.2146, 53.139] as [number, number] },
    { name: 'Oldenburg in Holstein', at: [10.881, 54.2923] as [number, number] },
    { name: 'Bremen', at: [8.8072, 53.0758] as [number, number] },
    { name: 'Nienburg/Weser', at: [9.2056, 52.6386] as [number, number] },
    { name: 'Nienburg (Saale)', at: [11.7676, 51.8372] as [number, number] },
    { name: 'Rastede', at: [8.2019, 53.2467] as [number, number] },
    { name: 'Ganderkesee', at: [8.5451, 53.0345] as [number, number] },
    // ~9.6 km from Hannover Airport, too far to be hidden by either rule
    { name: 'Hannover', at: [9.7386, 52.3745] as [number, number] },
  ];
  assert.deepEqual(suppressedCityNames(stops, places), ['Bremen', 'Nienburg/Weser', 'Oldenburg']);
  // A city matching the stop base name up to 6 km away is still suppressed
  assert.deepEqual(
    suppressedCityNames(
      [{ name: 'Oldenburg West', at: [8.2146, 53.175] }],
      [{ name: 'Oldenburg', at: [8.2146, 53.139] }],
    ),
    ['Oldenburg'],
  );
});
