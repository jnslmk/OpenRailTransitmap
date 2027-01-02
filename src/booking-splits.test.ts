import assert from 'node:assert/strict';
import test from 'node:test';
import { findBookingSplits } from './booking-splits.ts';
import { at, evening, leg, walk } from './journey-fixture.test-util.ts';
import { toStopOnTheWay } from './routing.ts';

const middle = toStopOnTheWay({
  stopId: 'Middle',
  name: 'Middle',
  scheduledArrival: at('18:40').toISOString(),
  scheduledDeparture: at('18:45').toISOString(),
});
const first = leg('Origin', '18:20', 'Change', '19:00', { intermediateStops: [middle] });
const second = leg('Change', '19:10', 'Destination', '19:55');

test('split tickets check both a transfer and a stop on the same train, with the original dwell', () => {
  const [transfer, sameTrain] = findBookingSplits(
    evening([first, walk('Change', 'Change', '19:00', 4), second]),
  );
  assert.equal(transfer.transfer, true);
  assert.deepEqual(
    transfer.halves.map((half) => half.legs[0].tripId),
    ['Origin-Change', 'Change-Destination'],
  );
  assert.equal(sameTrain.transfer, false);
  const [left, right] = sameTrain.halves;
  assert.equal(left.legs[0].tripId, first.tripId);
  assert.equal(right.legs[0].tripId, first.tripId);
  assert.deepEqual(left.legs[0].to.scheduled, at('18:40'));
  assert.deepEqual(right.legs[0].from.scheduled, at('18:45'));
  assert.deepEqual(
    right.legs.map((leg) => leg.tripId),
    [first.tripId, second.tripId],
  );
  const query = new URLSearchParams(new URL(right.url).hash.slice(1));
  assert.equal(query.get('so'), 'Middle');
  assert.equal(query.get('zo'), 'Destination');
  assert.equal(query.get('hd'), '2026-11-18T18:45:00');
});

test('a split needs usable, unambiguous calls and a continuous rail ride', () => {
  const forbidden = [
    { ...middle, boardingAllowed: false },
    { ...middle, alightingAllowed: false },
    { ...middle, cancelled: true },
    { ...middle, plannedArrival: null },
    { ...middle, stopId: null },
  ];
  for (const call of forbidden) {
    assert.deepEqual(findBookingSplits(evening([{ ...first, intermediateStops: [call] }])), []);
  }
  const later = {
    ...middle,
    scheduled: at('18:50'),
    plannedArrival: at('18:49'),
    plannedDeparture: at('18:50'),
  };
  assert.deepEqual(
    findBookingSplits(evening([{ ...first, intermediateStops: [middle, later] }])),
    [],
  );
  assert.deepEqual(
    findBookingSplits(evening([first, leg('Other station', '19:10', 'Destination', '19:55')])),
    [],
  );
  assert.deepEqual(
    findBookingSplits(evening([first, walk('Change', 'Change', '19:00', 12), second])),
    [],
  );
});
