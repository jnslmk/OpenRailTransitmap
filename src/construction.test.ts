import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDiversions, sharedLines, type TrainNotice } from '../shared/construction.ts';
import { parseClosure, workIntervals } from './closures.ts';
import { impactDetail, trace } from './construction.ts';

const base = {
  line: 'local|s1',
  departure: '08:12',
  source: 'Example',
  usual: [
    [9, 52],
    [10, 52],
  ],
} satisfies Omit<TrainNotice, 'change'>;

test('only shared ways yield candidate services, never train changes', () => {
  const services = sharedLines(
    ['a', 'b'],
    new Map([
      ['a', ['RE', 'S']],
      ['b', ['S']],
      ['parallel', ['ICE']],
    ]),
  );
  const record = parseClosure({ serviceIds: JSON.stringify(services), effect: 'diverted' }, false);
  assert.deepEqual(record.serviceIds, ['RE', 'S']);
  assert.deepEqual(record.notices, []);
});

test('unknown diversion path leaves only the usual route', () => {
  const train: TrainNotice = { ...base, change: { kind: 'rerouted' } };
  assert.deepEqual(
    trace(train, '#000').features.map((f) => String(f.properties?.kind)),
    ['usual'],
  );
  assert.match(impactDetail(train), /unknown/);
});

test('render only evidenced detours and skipped stops', () => {
  const train: TrainNotice = {
    ...base,
    change: {
      kind: 'rerouted',
      path: [
        [9, 52],
        [9.5, 53],
        [10, 52],
      ],
      skipped: [{ at: [9.5, 52], name: 'B' }],
    },
  };
  const record = parseClosure(
    {
      notices: JSON.stringify([
        train,
        null,
        { ...train, source: '' },
        { ...train, departure: '99:16' },
        { ...train, change: { kind: 'rerouted', path: [[90, 47]] } },
      ]),
    },
    false,
  );
  assert.deepEqual(record.notices, [train]);
  assert.deepEqual(
    trace(record.notices[0], '#000').features.map((f) => String(f.properties?.kind)),
    ['usual', 'running', 'skipped'],
  );
});
test('slower and cancelled departures have different paths', () => {
  const slower: TrainNotice = { ...base, change: { kind: 'slower', minutes: 8 } };
  const cancelled: TrainNotice = { ...base, change: { kind: 'cancelled' } };
  assert.equal(trace(slower, '#000').features[0].properties?.kind, 'running');
  assert.equal(trace(cancelled, '#000').features[0].properties?.kind, 'usual');
  assert.match(impactDetail(cancelled), /This departure/);
});

test('replacement bus requires explicit geometry to draw a bus route', () => {
  const train: TrainNotice = { ...base, change: { kind: 'bus' } };
  assert.deepEqual(
    trace(train, 'red').features.map((f) => String(f.properties?.kind)),
    ['usual'],
  );
  train.change = { kind: 'bus', path: base.usual };
  const notices = parseClosure(
    { notices: JSON.stringify([train, { ...train, change: { kind: 'bus', path: [] } }]) },
    false,
  ).notices;
  assert.equal(notices.length, 1);
  assert.deepEqual(
    trace(notices[0], 'red').features.map((f) => String(f.properties?.kind)),
    ['usual', 'bus'],
  );
});

test('missing live delay stays unknown and invalid call times are rejected', () => {
  const train = {
    ...base,
    change: { kind: 'slower', minutes: 4 },
    calls: [{ name: 'B', time: '09:15', extra: 4 }],
  };
  const notices = parseClosure(
    {
      notices: JSON.stringify([
        train,
        { ...train, calls: [{ name: 'B', time: '29:00', extra: 4 }] },
      ]),
    },
    false,
  ).notices;
  assert.deepEqual(notices, [train]);
});

test('work clock handles split shifts, overnight work and missing dates', () => {
  assert.deepEqual(workIntervals('08:00–09:00, 22:00–05:00'), [
    [480, 540],
    [1320, 1440],
    [0, 300],
  ]);
  assert.deepEqual(workIntervals(''), [[0, 1440]]);
  assert.deepEqual(workIntervals('no time'), []);
  const record = parseClosure({ futureHours: '[["2026-12-24",""],["2026-12-25",false]]' }, false);
  assert.equal(record.futureHours?.get('2026-12-24'), '');
  assert.equal(record.futureHours?.get('2026-12-25'), undefined);
});

test('alternative journey uses German local time year round', async () => {
  const { noticeInstant } = await import('./timetable.ts');
  assert.equal(noticeInstant('2026-07-14', '08:06').toISOString(), '2026-07-14T06:06:00.000Z');
  assert.equal(noticeInstant('2026-12-22', '08:06').toISOString(), '2026-12-22T07:06:00.000Z');
});

test('corridor changes require matching section, track, closure and notice dates', async () => {
  const { servicePlan } = await import('./service-plans.ts');
  const record = parseClosure(
    {
      id: '75DA1.5',
      routes: '6107',
      effect: 'closed',
      day: '2026-12-20',
      begin: '2026-12-17',
      end: '2027-02-05',
    },
    false,
  );
  const route = servicePlan(record)?.diversion;
  assert.ok(route);
  assert.equal(route.minutes, 80);
  assert.deepEqual(
    route.stops.map((s) => s.name),
    ['Hannover', 'Braunschweig', 'Magdeburg', 'Berlin'],
  );
  for (const stop of route.stops)
    assert.ok(route.diverted.some(([x, y]) => x === stop.at[0] && y === stop.at[1]));
  assert.deepEqual(record.notices, []);
  for (const change of [
    { id: 'unrelated' },
    { routes: '6108' },
    { day: '' },
    { day: '2027-02-06' },
    { day: '2026-12-12', begin: '2026-12-01' },
  ])
    assert.equal(servicePlan({ ...record, ...change }), undefined);
  assert.equal(servicePlan({ ...record, effect: 'single-track' }), undefined);
  const bus = servicePlan({ ...record, id: '3B559.2', routes: '2550' });
  assert.match(bus?.replacement ?? '', /RB97/);
  assert.equal(bus?.diversion, undefined);
});

test('automatic departures require matching tile day, line and full closure and defer to explicit notices', () => {
  const inferred = {
    ...base,
    inferred: true,
    endpoints: ['A', 'B'],
    change: { kind: 'rerouted', via: 'C', path: base.usual },
  };
  const day = '2026-12-20';
  const index = readDiversions({
    day,
    notices: { work: [inferred, { ...inferred, inferred: false }, null] },
  });
  const tile = { id: 'work', effect: 'closed', day, serviceIds: JSON.stringify([base.line]) };
  assert.deepEqual(parseClosure(tile, false, index).notices, [inferred]);
  for (const patch of [
    { day: '2026-12-21' },
    { effect: 'slower' },
    { serviceIds: '[]' },
    { id: 'other' },
  ])
    assert.deepEqual(parseClosure({ ...tile, ...patch }, false, index).notices, []);
  assert.deepEqual(parseClosure(tile, true, index).notices, []);
  const explicit = { ...base, change: { kind: 'cancelled' } };
  assert.deepEqual(
    parseClosure({ ...tile, notices: JSON.stringify([explicit]) }, false, index).notices,
    [explicit],
  );
  assert.equal(readDiversions(null).size, 0);
});
