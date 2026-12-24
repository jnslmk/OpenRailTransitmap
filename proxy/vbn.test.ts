import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { VbnTripUpdates } from '../shared/vbn.ts';
import { createApp, createVbn } from './server.ts';
import { parseVbnFeed } from './vbn.ts';

// Cut from VBN's feed of 2026-12-23: the header and line 2's trip 542966667.
const SAMPLE = Buffer.from(
  'Cg0KAzIuMBAAGLDmsNkGErEBChI1NDI5NjY2Njd8MjAyNjEyMjMamgEKLAoJNTQyOTY2NjY3EggyMTo0MTowMBoIMjAyNjEyMjMgACoHOTA5NjRfMDAAEhYIABoCCAAiDDAwMDAwMTIwMDQ1NSgAEhoIARICCB4aAggeIgwwMDAwMDEyMDAzNTkoABIaCAISAgg8GgIIPCIMMDAwMDAxMjAwMzUwKAASGggNEgIIPBoCCAAiDDAwMDAwMTIxMDM0MigA',
  'base64',
);

test("VBN's protobuf is read", () => {
  const feed = parseVbnFeed(SAMPLE);
  assert.equal(feed.timestamp.toISOString(), '2026-12-23T20:46:40.000Z');
  const [trip] = feed.trips.get('542966667')!;
  assert.deepEqual(
    { ...trip, stops: trip.stops.length },
    { startDate: '20261223', startTime: '21:41:00', cancelled: false, stops: 4 },
  );
  assert.deepEqual(trip.stops[1], {
    sequence: 1,
    stopId: '000001200359',
    arrivalDelay: 30,
    departureDelay: 30,
  });
});

/** A feed of one trip, for the values the sample does not hold. */
function encode(relationship: number, delay: number): Buffer {
  const varint = (value: number) => {
    let n = BigInt.asUintN(64, BigInt(value));
    const out: number[] = [];
    do {
      out.push(Number(n & 127n) | (n > 127n ? 128 : 0));
      n >>= 7n;
    } while (n);
    return out;
  };
  const num = (field: number, value: number) => [...varint(field << 3), ...varint(value)];
  const msg = (field: number, ...body: number[][]) => {
    const bytes = body.flat();
    return [...varint((field << 3) | 2), ...varint(bytes.length), ...bytes];
  };
  const str = (field: number, value: string) => msg(field, [...Buffer.from(value)]);
  return Buffer.from([
    ...msg(1, num(3, 1798058800)),
    ...msg(
      2,
      msg(3, msg(1, str(1, '7'), num(4, relationship)), msg(2, num(1, 3), msg(2, num(1, delay)))),
    ),
  ]);
}

test('early running and cancellations survive the encoding', () => {
  assert.equal(parseVbnFeed(encode(0, -90)).trips.get('7')![0].stops[0].arrivalDelay, -90);
  assert.equal(parseVbnFeed(encode(3, 0)).trips.get('7')![0].cancelled, true);
  assert.throws(() => parseVbnFeed(Buffer.from('<html>')));
  assert.throws(() => parseVbnFeed(Buffer.alloc(100_000, 0xff)), /oversized/);
});

test('the endpoint serves only the trips asked for, to the map', async (t) => {
  const origin = 'https://map.example';
  const app = createApp(
    () => Promise.resolve(null),
    [origin],
    createVbn(() => Promise.resolve(parseVbnFeed(SAMPLE))),
  );
  await new Promise<void>((resolve) => app.listen(0, resolve));
  t.after(() => app.close());
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/trip-updates`;

  const res = await fetch(`${base}?trips=542966667,unknown,__proto__`, { headers: { origin } });
  assert.equal(res.headers.get('access-control-allow-origin'), origin);
  assert.deepEqual(Object.keys(((await res.json()) as VbnTripUpdates).trips), ['542966667']);
  assert.equal((await fetch(base)).status, 400);
  assert.equal((await fetch(`${base}?trips=${'1,'.repeat(101)}`)).status, 400);
});
