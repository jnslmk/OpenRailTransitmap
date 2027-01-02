import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boardingDetails, isBikeRestrictionNote, isGermanStop } from './boarding.ts';

const train = (extra: Partial<Parameters<typeof boardingDetails>[0]> = {}) => ({
  mode: 'REGIONAL_RAIL',
  bikesAllowed: null as true | null,
  wheelchairAccessible: null as true | null,
  reservation: null as 'not_required' | 'may_be_required' | null,
  notes: [] as string[],
  ...extra,
});

test('only rail modes carry boarding details', () => {
  for (const mode of [
    'HIGHSPEED_RAIL',
    'LONG_DISTANCE',
    'NIGHT_RAIL',
    'REGIONAL_FAST_RAIL',
    'REGIONAL_RAIL',
    'SUBURBAN',
    'METRO',
    'SUBWAY',
    'RAIL',
  ])
    assert.ok(boardingDetails(train({ mode })), mode);
  for (const mode of ['BUS', 'TRAM', 'COACH', 'FERRY', 'WALK', 'BIKE', 'AIRPLANE'])
    assert.equal(boardingDetails(train({ mode })), null, mode);
});

test('missing MOTIS fields stay unknown instead of becoming refusals', () => {
  assert.deepEqual(boardingDetails(train()), {
    bikes: { status: 'unknown', conflict: false },
    wheelchair: { status: 'unknown' },
    reservation: 'unknown',
    conditions: [],
    equipment: [],
    otherNotes: [],
  });
  const positive = boardingDetails(
    train({
      bikesAllowed: true,
      wheelchairAccessible: true,
      reservation: 'not_required',
    }),
  );
  assert.equal(positive?.bikes.status, 'yes');
  assert.equal(positive?.wheelchair.status, 'yes');
  assert.equal(positive?.reservation, 'not_required');
  assert.equal(
    boardingDetails(train({ reservation: 'may_be_required' }))?.reservation,
    'may_be_required',
  );
});

test('a positive bike flag plus an IRIS restriction is flagged as a conflict', () => {
  for (const restriction of ['91', '92']) {
    const conflict = boardingDetails(train({ bikesAllowed: true, notes: [restriction, '96'] }));
    assert.deepEqual(conflict?.bikes, { status: 'unknown', conflict: true }, restriction);
    assert.deepEqual(conflict?.conditions, [restriction, '96']);
  }
  for (const restriction of ['91', '92']) {
    const refused = boardingDetails(train({ notes: [restriction] }));
    assert.deepEqual(refused?.bikes, { status: 'no', conflict: false }, restriction);
    assert.deepEqual(refused?.conditions, [restriction]);
  }
});

test('boarding notes are split from equipment and general notes', () => {
  const details = boardingDetails(
    train({
      bikesAllowed: true,
      wheelchairAccessible: true,
      reservation: 'may_be_required',
      notes: ['91', '96', '79', '83', '93', '95', '70', '31', '91'],
    }),
  );
  assert.deepEqual(details, {
    bikes: { status: 'unknown', conflict: true },
    wheelchair: { status: 'yes' },
    reservation: 'may_be_required',
    conditions: ['91', '96'],
    equipment: ['79', '83', '93', '95'],
    otherNotes: ['70', '31'],
  });
});

test('bike restriction notes are identified for conflict qualifiers', () => {
  for (const note of ['91', '92']) assert.equal(isBikeRestrictionNote(note), true, note);
  for (const note of ['79', '96', '70', '']) assert.equal(isBikeRestrictionNote(note), false, note);
});

test('bahn.de handoff only applies to German stops', () => {
  assert.equal(isGermanStop({ stopId: 'de-DELFI_de:03241:31', tz: 'Europe/Berlin' }), true);
  assert.equal(isGermanStop({ stopId: 'de_DELFI_de:03241:31', tz: null }), true);
  assert.equal(isGermanStop({ stopId: 'bs', tz: 'Europe/Berlin' }), true);
  assert.equal(isGermanStop({ stopId: 'at-VVO_123', tz: 'Europe/Vienna' }), false);
  assert.equal(isGermanStop({ stopId: null, tz: null }), false);
});
