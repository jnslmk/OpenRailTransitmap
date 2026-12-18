import test from 'node:test';
import assert from 'node:assert/strict';
import { extract } from './gtfs-pilot.ts';

const varint = (n: number): number[] => {
  const out: number[] = [];
  do {
    const b = n % 128;
    n = Math.floor(n / 128);
    out.push(b | (n ? 128 : 0));
  } while (n);
  return out;
};
const num = (n: number, value: number) => [...varint(n * 8), ...varint(value)];
const bytes = (n: number, value: number[]) => [
  ...varint(n * 8 + 2),
  ...varint(value.length),
  ...value,
];
const str = (n: number, value: string) => bytes(n, [...Buffer.from(value)]);
const descriptor = (day = '20261218') => [...str(1, 'trip-a'), ...(day ? str(3, day) : [])];
const update = (day: string) =>
  bytes(2, [
    ...str(1, 'update'),
    ...bytes(3, [
      ...bytes(1, [...descriptor(day), ...num(4, 3)]),
      ...bytes(2, [...num(1, 2), ...bytes(3, num(1, 600)), ...str(4, 'stop-a'), ...num(5, 1)]),
    ]),
  ]);
const alert = (day: string) =>
  bytes(2, [
    ...str(1, 'alert'),
    ...bytes(5, [...bytes(5, bytes(4, descriptor(day))), ...num(6, 10), ...num(7, 8)]),
  ]);
const feed = (...entities: number[][]) =>
  Buffer.from([...bytes(1, num(3, 1797590354)), ...entities.flat()]);

test('joins only exact trip and service date; cancellation and skipped call stay distinct', () => {
  const out = extract(feed(update('20261218'), alert('20261218')));
  const trip = out.alerts[0].trips[0];
  assert.equal(trip.update?.cancelled, true);
  assert.equal(trip.update?.stops[0].skipped, true);
  assert.equal(trip.update?.stops[0].departureDelay, 600);
  assert.equal(out.alerts[0].effect, 8);
  assert.equal('path' in trip, false);
});

test('does not join missing dates, different dates or duplicate updates', () => {
  for (const input of [
    feed(update('20261218'), alert('')),
    feed(update('20261218'), alert('20261219')),
    feed(update('20261218'), update('20261218'), alert('20261218')),
  ])
    assert.equal(extract(input).alerts[0].trips[0].update, null);
});

test('rejects a feed without its timestamp', () => {
  assert.throws(() => extract(Buffer.from(alert('20261218'))), /timestamp/);
});

test('refuses frequency instances even when one update happens to match', () => {
  const timed = (day: string) =>
    bytes(2, [
      ...str(1, 'timed'),
      ...bytes(3, bytes(1, [...descriptor(day), ...str(2, '08:30:00')])),
    ]);
  const timedAlert = bytes(2, [
    ...str(1, 'timed-alert'),
    ...bytes(5, [
      ...bytes(5, bytes(4, [...descriptor('20261218'), ...str(2, '08:40:00')])),
      ...num(6, 10),
    ]),
  ]);
  assert.equal(extract(feed(timed('20261218'), alert('20261218'))).alerts[0].trips[0].update, null);
  assert.equal(extract(feed(update('20261218'), timedAlert)).alerts[0].trips[0].update, null);
});

test('retains text candidates without claiming a construction cause', () => {
  const title = bytes(10, bytes(1, str(1, 'Fahrplanänderung wegen Bauarbeiten')));
  const textAlert = bytes(2, [
    ...str(1, 'text-alert'),
    ...bytes(5, [...bytes(5, bytes(4, descriptor())), ...num(6, 1), ...num(7, 8), ...title]),
  ]);
  const item = extract(feed(update('20261218'), textAlert)).alerts[0];
  assert.equal(item.selection, 'construction or repair text candidate');
  assert.equal(item.cause, 1);
  assert.equal(item.effect, 8);
});

test('does not mistake a strike for coded construction', () => {
  const strike = bytes(2, [
    ...str(1, 'strike'),
    ...bytes(5, [...bytes(5, bytes(4, descriptor())), ...num(6, 4), ...num(7, 8)]),
  ]);
  const result = extract(feed(update('20261218'), strike));
  assert.equal(result.totals.construction, 0);
  assert.equal(result.alerts.length, 0);
});
