import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, evening, leg, walk } from './journey-fixture.test-util.ts';
import { journeyNow } from './journey-now.ts';

const journey = evening([
  walk('Home', 'A', '17:55', 5),
  leg('A', '18:01', 'B', '18:10'),
  walk('B', 'B', '18:10', 4),
  leg('B', '18:20', 'C', '19:00'),
  walk('C', 'Goal', '19:00', 6),
]);

const step = (clock: string, it = journey) => {
  const { phase, legIndex, done } = journeyNow(it, at(clock));
  return [phase, legIndex, done];
};

test('the step follows the clock from leaving to arriving', () => {
  assert.deepEqual(step('17:40'), ['leave', 0, 0]);
  assert.deepEqual(step('17:55'), ['street', 0, 0]);
  assert.deepEqual(step('18:00'), ['board', 1, 1]);
  assert.deepEqual(step('18:01'), ['ride', 1, 1]);
  assert.deepEqual(step('18:09'), ['ride', 1, 1]);
  assert.deepEqual(step('18:10'), ['change', 3, 2], 'walking over');
  assert.deepEqual(step('18:16'), ['change', 3, 2], 'waiting on the platform');
  assert.deepEqual(step('18:20'), ['ride', 3, 3]);
  assert.deepEqual(step('19:00'), ['street', 4, 4]);
  assert.deepEqual(step('19:06'), ['over', null, 5]);
});

test('a change says which one it is, and runs until the onward service leaves', () => {
  const now = journeyNow(journey, at('18:12'));
  assert.equal(now.change?.number, 1);
  assert.equal(now.until?.getTime(), at('18:20').getTime());
});

test('a change without a walk still is one', () => {
  const it = evening([leg('A', '18:00', 'B', '18:10'), leg('B', '18:20', 'C', '19:00')]);
  assert.deepEqual(step('17:30', it), ['board', 0, 0]);
  assert.deepEqual(step('18:15', it), ['change', 1, 1]);
});

test('live times move the steps', () => {
  const late = evening([
    leg('A', ['18:00', '18:07'], 'B', ['18:10', '18:17'], { realTime: true }),
    leg('B', '18:20', 'C', '19:00'),
  ]);
  assert.deepEqual(step('18:05', late), ['board', 0, 0]);
  assert.deepEqual(step('18:15', late), ['ride', 0, 0]);
});

test('a rider is never put on a service that left before they arrived', () => {
  const broken = evening([
    leg('A', '18:00', 'B', ['18:10', '18:22'], { realTime: true }),
    walk('B', 'B', '18:22', 4),
    leg('B', '18:20', 'C', '19:00'),
  ]);
  assert.deepEqual(step('18:21', broken), ['ride', 0, 0], 'still on the way there');
  assert.deepEqual(step('18:22', broken), ['broken', 2, 1]);
  assert.deepEqual(step('18:40', broken), ['broken', 2, 1]);
  assert.deepEqual(step('20:00', broken), ['broken', 2, 1]);
});

test('seconds of overlap do not end a journey that its change card calls tight', () => {
  const it = evening([leg('A', '18:00', 'B', '18:05'), leg('B', '18:05', 'C', '19:00')]);
  it.legs[0].to.actual = new Date(at('18:05').getTime() + 20_000);
  assert.deepEqual(step('18:04', it), ['ride', 0, 0]);
  assert.deepEqual(step('18:06', it), ['ride', 1, 1]);
});

test('a cancelled service ends the plan before anyone sets off for it', () => {
  const first = evening([
    walk('Home', 'A', '17:55', 5),
    leg('A', '18:01', 'B', '18:10', { cancelled: true }),
  ]);
  assert.deepEqual(step('17:40', first), ['broken', 1, 0]);
  const second = evening([
    leg('A', '18:00', 'B', '18:10'),
    leg('B', '18:20', 'C', '19:00', { cancelled: true }),
  ]);
  assert.deepEqual(step('18:05', second), ['ride', 0, 0]);
  assert.deepEqual(step('18:12', second), ['broken', 1, 1]);
});
