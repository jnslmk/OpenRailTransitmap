import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePolyline, extractRealtimeReroutes } from './lib/gtfs-reroutes.ts';

const vi = (value: number) => {
  const out: number[] = [];
  do {
    const n = value % 128;
    value = Math.floor(value / 128);
    out.push(n | (value ? 128 : 0));
  } while (value);
  return out;
};
const n = (field: number, value: number) => [...vi(field * 8), ...vi(value)];
const b = (field: number, value: number[]) => [...vi(field * 8 + 2), ...vi(value.length), ...value];
const s = (field: number, value: string) => b(field, [...Buffer.from(value)]);
const polyline = '_p~iF~ps|U_ulLnnqC';
const trip = (id = 't1', time = '08:30:00', day = '20261218') => [
  ...s(1, id),
  ...s(2, time),
  ...s(3, day),
];
const entity = (id: string, field: number, body: number[]) =>
  b(2, [...s(1, id), ...b(field, body)]);
const shape = (id = 'sh1', encoded = polyline) =>
  entity('shape-entity', 6, [...s(1, id), ...s(2, encoded)]);
const alert = (time = '08:30:00', effect = 4, extra: number[] = []) =>
  entity('alert-1', 5, [...b(5, [...b(4, trip('t1', time)), ...extra]), ...n(7, effect)]);
const update = (time = '08:30:00', shapeId = 'sh1') =>
  entity('update-1', 3, [...b(1, trip('t1', time)), ...b(6, s(4, shapeId))]);
const modification = (
  ids = ['t1'],
  times = ['08:30:00'],
  days = ['20261218'],
  alertId = 'alert-1',
  shapeId = 'sh1',
  entityId = 'mod-1',
) =>
  entity(entityId, 8, [
    ...b(1, [...ids.flatMap((id) => s(1, id)), ...s(2, shapeId)]),
    ...times.flatMap((t) => s(2, t)),
    ...days.flatMap((d) => s(3, d)),
    ...b(4, [...b(1, s(2, 'origin')), ...s(5, alertId)]),
  ]);
const feed = (...entities: number[][]) =>
  Buffer.from([...b(1, [...s(1, '2.0'), ...n(3, 1797590354)]), ...entities.flat()]);

test('decodes only complete valid polylines', () => {
  assert.deepEqual(decodePolyline(polyline), [
    [-120.2, 38.5],
    [-120.95, 40.7],
  ]);
  assert.equal(decodePolyline(polyline.slice(0, -1)), null);
  assert.equal(decodePolyline(''), null);
  assert.equal(decodePolyline('????'), null);
});

test('ties a provider replacement shape to an exact timed trip and detour alert', () => {
  const result = extractRealtimeReroutes(feed(shape(), alert(), modification()));
  assert.equal(result.reroutes.length, 1);
  assert.deepEqual(result.reroutes[0], {
    tripId: 't1',
    serviceDate: '20261218',
    startTime: '08:30:00',
    shapeId: 'sh1',
    alertId: 'alert-1',
    geometrySource: 'TripModifications',
    coordinates: [
      [-120.2, 38.5],
      [-120.95, 40.7],
    ],
  });
});

test('rejects absent, ambiguous, differently scoped or unrelated evidence', () => {
  for (const input of [
    feed(shape(), alert('08:31:00'), modification()),
    feed(shape(), alert('', 4), modification()),
    feed(shape(), alert('08:30:00', 8), modification()),
    feed(shape(), alert('08:30:00', 4, s(5, 'station')), modification()),
    feed(alert(), modification()),
    feed(shape(), shape(), alert(), modification()),
    feed(shape('sh1', '??'), alert(), modification()),
  ])
    assert.equal(extractRealtimeReroutes(input).reroutes.length, 0);
});

test('requires a linked detour alert and an unambiguous modification selection', () => {
  const accepted = extractRealtimeReroutes(feed(shape(), alert(), modification()));
  assert.equal(accepted.reroutes[0]?.geometrySource, 'TripModifications');
  for (const input of [
    feed(shape(), alert(), modification(['t1', 't2'])),
    feed(shape(), alert(), modification(['t1'], [])),
    feed(shape(), alert(), modification(['t1'], ['08:30:00'], ['20261218'], 'unknown')),
    feed(shape(), alert('08:30:00', 8), modification()),
  ])
    assert.equal(extractRealtimeReroutes(input).reroutes.length, 0);
});

test('does not use a differential feed as a complete state', () => {
  const differential = Buffer.from([
    ...b(1, [...s(1, '2.0'), ...n(2, 1), ...n(3, 1797590354)]),
    ...shape(),
    ...alert(),
    ...update(),
  ]);
  assert.equal(extractRealtimeReroutes(differential).status, 'differential');
  assert.equal(extractRealtimeReroutes(differential).reroutes.length, 0);
});

test('does not treat a separate trip update shape as an explicitly linked detour', () => {
  assert.equal(extractRealtimeReroutes(feed(shape(), alert(), update())).reroutes.length, 0);
});

test('rejects a conflicting reference even when its shape is missing', () => {
  const result = extractRealtimeReroutes(
    feed(shape(), alert(), modification(), update('08:30:00', 'missing')),
  );
  assert.equal(result.reroutes.length, 0);
});

test('rejects unsupported trip descriptor constraints and expired alerts', () => {
  const constrained = entity('alert-1', 5, [
    ...b(5, b(4, [...trip(), ...s(5, 'other-route')])),
    ...n(7, 4),
  ]);
  const expired = entity('alert-1', 5, [
    ...b(5, b(4, trip())),
    ...n(7, 4),
    ...b(1, [...n(1, 1797590000), ...n(2, 1797590354)]),
  ]);
  assert.equal(
    extractRealtimeReroutes(feed(shape(), constrained, modification())).reroutes.length,
    0,
  );
  assert.equal(extractRealtimeReroutes(feed(shape(), expired, modification())).reroutes.length, 0);
});

test('considers broad, unlinked and missing shape references before drawing', () => {
  for (const conflicting of [
    modification(['t1', 't2'], ['08:30:00'], ['20261218'], 'missing-alert', 'sh2', 'mod-other'),
    modification(
      ['t1'],
      ['08:30:00'],
      ['20261218', '20261219'],
      'missing-alert',
      'sh2',
      'mod-other',
    ),
    modification(['t1'], [], ['20261218'], 'missing-alert', 'sh2', 'mod-other'),
    modification(['t1'], ['08:30:00'], [], 'missing-alert', 'sh2', 'mod-other'),
    modification(['t1'], ['08:30:00'], ['20261218'], 'missing-alert', '', 'mod-other'),
  ])
    assert.equal(
      extractRealtimeReroutes(feed(shape(), alert(), modification(), conflicting)).reroutes.length,
      0,
    );
});

test('rejects uncertain trip update instances and explicit cancellations', () => {
  const untimed = entity('update', 3, [
    ...b(1, [...s(1, 't1'), ...s(3, '20261218')]),
    ...b(6, s(4, 'sh2')),
  ]);
  const undated = entity('update', 3, [
    ...b(1, [...s(1, 't1'), ...s(2, '08:30:00')]),
    ...b(6, s(4, 'sh2')),
  ]);
  const cancelled = entity('update', 3, b(1, [...trip(), ...n(4, 3)]));
  for (const other of [untimed, undated, cancelled])
    assert.equal(
      extractRealtimeReroutes(feed(shape(), alert(), modification(), other)).reroutes.length,
      0,
    );
});

test('blocks deleted and replacement trips and modified-trip contradictions', () => {
  const ordinary = (relationship: number) =>
    entity('update', 3, b(1, [...trip(), ...n(4, relationship)]));
  const modified = (relationship: number, shapeId = '') =>
    entity('update', 3, [
      ...b(1, [
        ...n(4, relationship),
        ...b(7, [...s(1, 'mod-1'), ...s(2, 't1'), ...s(3, '08:30:00'), ...s(4, '20261218')]),
      ]),
      ...(shapeId ? b(6, s(4, shapeId)) : []),
    ]);
  for (const contradiction of [
    ordinary(5),
    ordinary(7),
    modified(3),
    modified(7),
    modified(0, 'sh2'),
  ])
    assert.equal(
      extractRealtimeReroutes(feed(shape(), alert(), modification(), contradiction)).reroutes
        .length,
      0,
    );
});

test('rejects absent or unsupported GTFS-Realtime version', () => {
  for (const header of [[...n(3, 1797590354)], [...s(1, '3.0'), ...n(3, 1797590354)]]) {
    const result = extractRealtimeReroutes(
      Buffer.from([...b(1, header), ...shape(), ...alert(), ...modification()]),
    );
    assert.equal(result.status, 'invalid-header');
    assert.equal(result.reroutes.length, 0);
  }
});

test('fails closed on duplicate singular protobuf fields', () => {
  const header = Buffer.from([
    ...b(1, [...s(1, '2.0'), ...n(2, 0), ...n(2, 1), ...n(3, 1797590354)]),
    ...shape(),
    ...alert(),
    ...modification(),
  ]);
  assert.equal(extractRealtimeReroutes(header).status, 'invalid-header');
  const ambiguousAlert = entity('alert-1', 5, [...b(5, b(4, trip())), ...n(7, 4), ...n(7, 8)]);
  const ambiguousUpdate = entity('update', 3, [
    ...b(1, [...s(1, 'other'), ...trip()]),
    ...b(6, s(4, 'sh2')),
  ]);
  const ambiguousMessages = entity('update', 3, [
    ...b(1, trip()),
    ...b(1, trip()),
    ...b(6, s(4, 'sh2')),
  ]);
  const ambiguousProperties = entity('update', 3, [
    ...b(1, trip()),
    ...b(6, s(4, 'sh1')),
    ...b(6, s(4, 'sh2')),
  ]);
  for (const payload of [
    feed(shape(), ambiguousAlert, modification()),
    feed(shape(), alert(), modification(), ambiguousUpdate),
    feed(shape(), alert(), modification(), ambiguousMessages),
    feed(shape(), alert(), modification(), ambiguousProperties),
  ]) {
    const result = extractRealtimeReroutes(payload);
    assert.equal(result.status, 'unsupported');
    assert.equal(result.reroutes.length, 0);
  }
});

test('rejects regular route and direction fields alongside modified_trip', () => {
  for (const forbidden of [s(5, 'route'), n(6, 1)]) {
    const d = [
      ...n(4, 3),
      ...forbidden,
      ...b(7, [...s(1, 'mod-1'), ...s(2, 't1'), ...s(3, '08:30:00'), ...s(4, '20261218')]),
    ];
    const result = extractRealtimeReroutes(
      feed(shape(), alert(), modification(), entity('update', 3, b(1, d))),
    );
    assert.equal(result.status, 'unsupported');
    assert.equal(result.reroutes.length, 0);
  }
});

test('rejects duplicate headers, wrong-wire structural fields and full-feed deletions', () => {
  const duplicateHeader = Buffer.from([
    ...b(1, [...s(1, '2.0'), ...n(3, 1797590354)]),
    ...b(1, n(2, 1)),
    ...shape(),
    ...alert(),
    ...modification(),
  ]);
  assert.equal(extractRealtimeReroutes(duplicateHeader).status, 'invalid-header');
  const wrongPeriod = entity('alert-1', 5, [...b(5, b(4, trip())), ...n(7, 4), ...n(1, 42)]);
  const wrongShape = entity('mod-1', 8, [
    ...b(1, [...s(1, 't1'), ...s(2, 'sh1'), ...n(2, 5)]),
    ...s(2, '08:30:00'),
    ...s(3, '20261218'),
    ...b(4, [...b(1, s(2, 'origin')), ...s(5, 'alert-1')]),
  ]);
  const deleted = b(2, [...s(1, 'alert-1'), ...n(2, 1)]);
  for (const bad of [
    feed(shape(), wrongPeriod, modification()),
    feed(shape(), alert(), wrongShape),
    feed(shape(), alert(), modification(), deleted),
  ]) {
    const result = extractRealtimeReroutes(bad);
    assert.equal(result.status, 'unsupported');
    assert.equal(result.reroutes.length, 0);
  }
});

test('does not draw mixed detour and unlinked modification evidence', () => {
  const mixed = entity('mod-1', 8, [
    ...b(1, [...s(1, 't1'), ...s(2, 'sh1')]),
    ...s(2, '08:30:00'),
    ...s(3, '20261218'),
    ...b(4, [...b(1, s(2, 'origin')), ...s(5, 'alert-1')]),
    ...b(4, [...b(1, s(2, 'later')), ...s(5, 'other')]),
  ]);
  assert.equal(extractRealtimeReroutes(feed(shape(), alert(), mixed)).reroutes.length, 0);
});

test('rejects ambiguous entity IDs, malformed sibling periods and malformed end selectors', () => {
  const duplicateId = entity('alert-1', 6, [...s(1, 'sh2'), ...s(2, polyline)]);
  const mixedPeriods = entity('alert-1', 5, [
    ...b(5, b(4, trip())),
    ...n(7, 4),
    ...b(1, [...n(1, 1797590000), ...n(2, 1797600000)]),
    ...b(1, [...n(1, 1797590000), ...n(1, 1797590001)]),
  ]);
  const badEnd = entity('mod-1', 8, [
    ...b(1, [...s(1, 't1'), ...s(2, 'sh1')]),
    ...s(2, '08:30:00'),
    ...s(3, '20261218'),
    ...b(4, [
      ...b(1, s(2, 'origin')),
      ...b(2, [...s(2, 'dest'), ...s(2, 'another')]),
      ...s(5, 'alert-1'),
    ]),
  ]);
  const ambiguous = extractRealtimeReroutes(feed(shape(), alert(), modification(), duplicateId));
  assert.equal(ambiguous.status, 'complete');
  assert.equal(ambiguous.duplicateEntityIds, 1);
  assert.equal(ambiguous.reroutes.length, 0);
  for (const payload of [
    feed(shape(), mixedPeriods, modification()),
    feed(shape(), alert(), badEnd),
  ]) {
    const result = extractRealtimeReroutes(payload);
    assert.equal(result.status, 'unsupported');
    assert.equal(result.reroutes.length, 0);
  }
});

test('ignores unrelated duplicate entity IDs but rejects distinct modifications for the same trip', () => {
  const unrelated = entity('vehicle', 4, []);
  const accepted = extractRealtimeReroutes(
    feed(shape(), alert(), modification(), unrelated, unrelated),
  );
  assert.equal(accepted.status, 'complete');
  assert.equal(accepted.duplicateEntityIds, 1);
  assert.equal(accepted.reroutes.length, 1);
  const second = modification(['t1'], ['08:30:00'], ['20261218'], 'unknown', 'sh1', 'other-mod');
  const ambiguous = extractRealtimeReroutes(feed(shape(), alert(), modification(), second));
  assert.equal(ambiguous.status, 'complete');
  assert.equal(ambiguous.reroutes.length, 0);
});

test('rejects a duplicated shape, modification or affected trip-update entity ID', () => {
  const updateEntity = entity('update-id', 3, b(1, trip()));
  const cases = [
    feed(shape(), alert(), modification(), entity('shape-entity', 4, [])),
    feed(shape(), alert(), modification(), entity('mod-1', 4, [])),
    feed(shape(), alert(), modification(), updateEntity, updateEntity),
  ];
  for (const input of cases) {
    const result = extractRealtimeReroutes(input);
    assert.equal(result.duplicateEntityIds, 1);
    assert.equal(result.reroutes.length, 0);
  }
});
