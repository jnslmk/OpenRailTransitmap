import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sharedLines, type TrainNotice } from '../shared/construction.ts';
import { parseClosure } from './closures.ts';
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
