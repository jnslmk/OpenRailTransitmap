import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  journeyView,
  snappedLegPaths,
  legOverlapOffsets,
  pathMidpoint,
  distinctCorridorStretch,
  pathLength,
  resolvePlaceName,
  transferPlatforms,
  BIKE_LEG_COLOUR,
} from './itinerary.ts';
import type { Itinerary, Leg, LegPlace } from './routing.ts';

const place = (name: string, lon = 9.73): LegPlace => ({
  name,
  lon,
  lat: 52.37,
  stopId: name,
  scheduled: null,
  actual: null,
  track: null,
  tz: null,
});
const leg = (from: LegPlace, to: LegPlace, transit = true, seconds = 300): Leg => ({
  mode: transit ? 'REGIONAL_RAIL' : 'WALK',
  transit,
  from,
  to,
  seconds,
  line: transit ? 'RE1' : '',
  headsign: '',
  operator: '',
  colour: '#ff0000',
  metres: null,
  realTime: false,
  cancelled: false,
  bikesAllowed: null,
  wheelchairAccessible: null,
  reservation: null,
  intermediateStops: [],
  url: '',
  path: [],
});
const itinerary = (legs: Leg[]): Itinerary => ({
  id: 'test',
  start: new Date(0),
  end: new Date(3600000),
  seconds: 3600,
  transfers: 99,
  legs,
  bikeSeconds: 0,
  direct: false,
  fare: null,
});

test('journey changes group only transit connections and retain their leg colours without geometry', () => {
  const origin = place('Origin', 9.7);
  const a = place('Central', 9.73);
  const b = place('Central', 9.731); // Same station, distinct arrival/departure positions.
  const c = place('East', 9.75);
  const d = place('East tram', 9.752);
  const end = place('Destination', 9.78);
  const view = journeyView(
    itinerary([
      leg(origin, a, false), // Access is never a train change.
      leg(a, a),
      leg(a, b, false, 0), // Zero-distance/zero-duration transfer still counts.
      leg(b, c),
      leg(c, d, false, 180), // Connecting stations share one change.
      leg(d, end),
      leg(end, end), // Directly adjacent transit legs also change.
      leg(end, end, false), // Egress is never a train change.
    ]),
  );
  assert.deepEqual(
    view.interchanges.map((c) => [c.number, c.arrivalIndex, c.departureIndex]),
    [
      [1, 1, 3],
      [2, 3, 5],
      [3, 5, 6],
    ],
  );
  assert.deepEqual(
    view.interchanges.map((c) => [c.label, c.walkingSeconds, c.hasWalking]),
    [
      ['Central', 0, true],
      ['East → East tram', 180, true],
      ['Destination', 0, false],
    ],
  );
  assert.deepEqual(view.interchanges[0].at, [(a.lon + b.lon) / 2, a.lat]);
  assert.deepEqual(view.interchanges[1].path, [
    [c.lon, c.lat],
    [c.lon, c.lat],
    [d.lon, d.lat],
    [d.lon, d.lat],
  ]);
  assert.deepEqual(view.interchanges[2].connectionIndices, []);
  const transit = view.legs.filter(({ leg }) => leg.transit);
  assert.deepEqual(
    transit.map(({ number }) => number),
    [1, 2, 3, 4],
  );
  assert.equal(transit[0].colour, journeyView(itinerary([leg(a, end)])).legs[0].colour);
  for (let i = 1; i < transit.length; i++)
    assert.notEqual(transit[i].colour, transit[i - 1].colour);
  const longer = journeyView(itinerary(Array.from({ length: 7 }, () => leg(a, end)))).legs;
  for (let i = 1; i < longer.length; i++) assert.notEqual(longer[i].colour, longer[i - 1].colour);
  assert.deepEqual(journeyView(itinerary([leg(origin, end, false)])).interchanges, []);
  assert.deepEqual(journeyView(itinerary([leg(a, end)])).interchanges, []);
});

test('snappedLegPaths closes small MOTIS platform gaps between consecutive legs', () => {
  const a = place('A', 9.7);
  const b1 = place('B', 9.73);
  const b2 = place('B', 9.7305); // ~34m east of b1
  const c = place('C', 9.78);
  const leg1 = {
    ...leg(a, b1, true),
    path: [
      [9.7, 52.37],
      [9.73, 52.37],
    ] as [number, number][],
  };
  const leg2 = {
    ...leg(b2, c, true),
    path: [
      [9.7305, 52.37],
      [9.78, 52.37],
    ] as [number, number][],
  };
  const view = journeyView(itinerary([leg1, leg2]));
  const paths = snappedLegPaths(view);
  assert.deepEqual(paths[0][paths[0].length - 1], paths[1][0]);
  assert.deepEqual(paths[0][paths[0].length - 1], view.interchanges[0].at);
});

test('legOverlapOffsets separates transit legs sharing a corridor and leaves distinct legs at 0', () => {
  const a = place('A', 9.7);
  const b = place('B', 9.74);
  const c = place('C', 9.8);
  const sharedA = {
    ...leg(a, b, true),
    path: [
      [9.7, 52.37],
      [9.72, 52.37],
      [9.74, 52.37],
    ] as [number, number][],
  };
  const sharedB = {
    ...leg(b, a, true),
    path: [
      [9.74, 52.37],
      [9.72, 52.37],
      [9.7, 52.37],
    ] as [number, number][],
  };
  const separate = {
    ...leg(b, c, true),
    path: [
      [9.74, 52.37],
      [9.77, 52.37],
      [9.8, 52.37],
    ] as [number, number][],
  };
  const view = journeyView(itinerary([sharedA, sharedB, separate]));
  const paths = snappedLegPaths(view);
  const offsets = legOverlapOffsets(view.legs, paths);
  assert.equal(offsets.get(0), -0.5);
  // Reversed geometry reverses MapLibre's physical offset direction too.
  assert.equal(offsets.get(1), -0.5);
  const sameDirection = journeyView(itinerary([sharedA, { ...sharedA }, separate]));
  const sameOffsets = legOverlapOffsets(
    sameDirection.legs,
    sameDirection.legs.map(({ leg }) => leg.path),
  );
  assert.equal(sameOffsets.get(0), -0.5);
  assert.equal(sameOffsets.get(1), 0.5);
  assert.equal(offsets.get(2), 0);
});

test('pathMidpoint returns the distance midpoint along a polyline', () => {
  const mid = pathMidpoint([
    [9.7, 52.37],
    [9.72, 52.37],
    [9.8, 52.37],
  ]);
  assert.ok(mid);
  assert.ok(Math.abs(mid[0] - 9.75) < 1e-4, `expected ~9.75, got ${mid[0]}`);
});

test('labels, bike colour, contrast and curved transfer geometry share journey semantics', () => {
  const a = place('Braunschweig Hauptbahnhof');
  const b = place('Braunschweig, Hbf', 9.74);
  const walk = {
    ...leg(a, b, false),
    path: [
      [a.lon, a.lat],
      [9.735, 52.38],
      [b.lon, b.lat],
    ] as [number, number][],
  };
  const bike = { ...leg(a, b, false), mode: 'BICYCLE' };
  const view = journeyView(itinerary([leg(a, a), walk, leg(b, b), bike]));
  assert.equal(view.interchanges[0].label, a.name);
  assert.deepEqual(view.interchanges[0].at, pathMidpoint(walk.path));
  assert.equal(view.legs[3].colour, BIKE_LEG_COLOUR);
  for (const mode of ['BIKE', 'RENTAL', 'BIKE_RENTAL']) {
    assert.equal(journeyView(itinerary([{ ...bike, mode }])).legs[0].colour, BIKE_LEG_COLOUR);
  }
  assert.equal(view.legs[3].textColour, '#ffffff');
  assert.equal(resolvePlaceName(' start ', 'Home'), 'Home');
  assert.equal(resolvePlaceName('END'), 'Destination');
  assert.equal(resolvePlaceName('Central'), 'Central');
});

function alternativeAnchor(path: [number, number][], others: [number, number][][]) {
  const stretch = distinctCorridorStretch(path, others);
  return stretch && pathMidpoint(stretch);
}

test('alternative anchor follows the diverging route, and skips shared routes', () => {
  const main: [number, number][] = [
    [9.7, 52.37],
    [9.8, 52.37],
  ];
  const alt: [number, number][] = [
    [9.7, 52.37],
    [9.73, 52.38],
    [9.77, 52.38],
    [9.8, 52.37],
  ];
  const anchor = alternativeAnchor(alt, [main]);
  assert.ok(anchor && anchor[1] > 52.379);
  assert.equal(alternativeAnchor(main, [main]), null);
  assert.equal(alternativeAnchor([], [main]), null);
});

test('alternative proximity index includes crossing and distant long segments', () => {
  const alt: [number, number][] = [
    [0, 0],
    [0.1, 0],
  ];
  // The crossing segment has both endpoints far outside the queried cells.
  const crossing: [number, number][] = [
    [0.05, -2],
    [0.05, 2],
  ];
  const baseline = alternativeAnchor(alt, [crossing]);
  assert.ok(baseline && Math.abs(baseline[0] - 0.05) > 0.02);
  const remote: [number, number][] = [
    [10, 10],
    [20, 20],
  ];
  assert.deepEqual(alternativeAnchor(alt, [remote, crossing]), baseline);
  assert.deepEqual(
    alternativeAnchor(alt, [
      [
        [0, 0],
        [0.1, 0],
      ],
    ]),
    null,
  );
});

test('path length reflects distance rather than vertex count', () => {
  assert.ok(
    pathLength([
      [0, 0],
      [1, 0],
    ]) >
      pathLength([
        [0, 0],
        [0.001, 0],
        [0.002, 0],
      ]),
  );
});

test('transferPlatforms resolves arrival/departure tracks, same-platform, missing tracks, and live changes', () => {
  const start = place('Göttingen', 9.92);
  const end = place('Freiburg', 7.84);
  const ffmArr: LegPlace = {
    ...place('Frankfurt(Main)Hbf', 8.66),
    track: '9',
    scheduledTrack: '9',
  };
  const ffmDep: LegPlace = {
    ...place('Frankfurt(Main)Hbf', 8.66),
    track: '15',
    scheduledTrack: '12',
  };
  const maArr: LegPlace = { ...place('Mannheim Hbf', 8.47), track: ' 4 ', scheduledTrack: '4' };
  const maDep: LegPlace = { ...place('Mannheim Hbf', 8.47), track: '4', scheduledTrack: '4' };
  const kaArr: LegPlace = { ...place('Karlsruhe Hbf', 8.4), track: '2' };
  const kaDep: LegPlace = { ...place('Karlsruhe Hbf', 8.4), track: '   ' };
  const otherA: LegPlace = { ...place('Lehrte', 9.97), stopId: 'a', track: '2' };
  const otherB: LegPlace = { ...place('Lehrte tram', 9.98), stopId: 'b', track: '2' };

  const cross = journeyView(itinerary([leg(start, ffmArr), leg(ffmDep, end)])).interchanges[0];
  assert.deepEqual(transferPlatforms(cross), {
    arrivalTrack: '9',
    arrivalScheduledTrack: '9',
    arrivalChanged: false,
    departureTrack: '15',
    departureScheduledTrack: '12',
    departureChanged: true,
    sameStation: true,
    samePlatform: false,
  });

  const same = journeyView(itinerary([leg(start, maArr), leg(maDep, end)])).interchanges[0];
  assert.equal(transferPlatforms(same).samePlatform, true);
  assert.equal(transferPlatforms(same).arrivalTrack, '4');

  const partial = journeyView(itinerary([leg(start, kaArr), leg(kaDep, end)])).interchanges[0];
  assert.equal(transferPlatforms(partial).arrivalTrack, '2');
  assert.equal(transferPlatforms(partial).departureTrack, null);
  assert.equal(transferPlatforms(partial).samePlatform, false);

  const differentStations = journeyView(itinerary([leg(start, otherA), leg(otherB, end)]))
    .interchanges[0];
  assert.equal(transferPlatforms(differentStations).sameStation, false);
  assert.equal(transferPlatforms(differentStations).samePlatform, false);
});

test('distinctCorridorStretch skips same-corridor departures and finds diverging routes', () => {
  // Oldenburg -> Bremen -> Hannover corridor
  const main: [number, number][] = [
    [8.2225, 53.1435],
    [8.6301, 53.0528],
    [8.8137, 53.0834],
    [9.2362, 52.9211],
    [9.2177, 52.6455],
    [9.7413, 52.3767],
  ];
  // Same corridor, shifted slightly north (~150 m)
  const parallelSameCorridor: [number, number][] = main.map(([lon, lat]) => [lon, lat + 0.0013]);
  assert.equal(distinctCorridorStretch(parallelSameCorridor, [main]), null);
  assert.equal(distinctCorridorStretch(main, [main]), null);

  // Distinct corridor via Osnabrück
  const viaOsna: [number, number][] = [
    [8.2225, 53.1435],
    [8.0573, 52.8453],
    [8.0616, 52.2729],
    [8.9347, 52.2903],
    [9.7413, 52.3767],
  ];
  const stretch = distinctCorridorStretch(viaOsna, [main]);
  assert.ok(stretch && stretch.length > 2);

  // Second departure on the same Osnabrück corridor is deduplicated once it is in referencePaths
  const viaOsnaLater: [number, number][] = viaOsna.map(([lon, lat]) => [lon + 0.001, lat]);
  assert.equal(distinctCorridorStretch(viaOsnaLater, [main, viaOsna]), null);
});
