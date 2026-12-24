/**
 * The few fields of a GTFS-Realtime feed the map needs, read straight from the
 * protobuf so that the proxy stays free of dependencies.
 *
 * https://gtfs.org/documentation/realtime/proto/
 */
import type { VbnStopUpdate, VbnTripUpdate } from '../shared/vbn.ts';

export const VBN_URL = 'http://gtfsr.vbn.de/gtfsr_connect.bin';
// The feed is around 1.5 MB, and plain HTTP.
const MAX_FEED_BYTES = 20_000_000;

export interface VbnFeed {
  timestamp: Date;
  trips: Map<string, VbnTripUpdate[]>;
}

type Field = bigint | Buffer;

/** A protobuf message as its field numbers and their raw values. */
function fields(data: Buffer): Map<number, Field[]> {
  const out = new Map<number, Field[]>();
  let at = 0;
  const varint = () => {
    let value = 0n;
    // Ten bytes hold 64 bits. Without the limit, rubbish costs quadratic time.
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (at >= data.length) throw new Error('truncated feed');
      const byte = data[at++];
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
    throw new Error('oversized number in feed');
  };
  const bytes = (length: number) => {
    if (at + length > data.length) throw new Error('truncated feed');
    return data.subarray(at, (at += length));
  };
  while (at < data.length) {
    const key = Number(varint());
    const wire = key & 7;
    let value: Field;
    if (wire === 0) value = varint();
    else if (wire === 2) value = bytes(Number(varint()));
    else if (wire === 5) value = bytes(4);
    else if (wire === 1) value = bytes(8);
    else throw new Error(`unknown wire type ${wire}`);
    const list = out.get(key >> 3);
    if (list) list.push(value);
    else out.set(key >> 3, [value]);
  }
  return out;
}

type Message = ReturnType<typeof fields>;
const message = (m: Message, n: number) => {
  const value = m.get(n)?.[0];
  return value instanceof Buffer ? fields(value) : undefined;
};
const text = (m: Message, n: number) => String(m.get(n)?.[0] ?? '');
const int = (m: Message | undefined, n: number) => {
  const value = m?.get(n)?.[0];
  return typeof value === 'bigint' ? Number(BigInt.asIntN(64, value)) : undefined;
};

// StopTimeUpdate.ScheduleRelationship and TripDescriptor.ScheduleRelationship.
const NO_DATA = 2;
const CANCELED = 3;

function stopUpdate(m: Message): VbnStopUpdate | null {
  const sequence = int(m, 1);
  if (sequence === undefined) return null;
  return {
    sequence,
    stopId: text(m, 4),
    arrivalDelay: int(message(m, 2), 1),
    departureDelay: int(message(m, 3), 1),
    ...(int(m, 5) === NO_DATA ? { noData: true } : {}),
  };
}

export function parseVbnFeed(data: Buffer): VbnFeed {
  const feed = fields(data);
  const header = message(feed, 1);
  const seconds = int(header, 3);
  if (!seconds) throw new Error('feed without a timestamp');
  const trips = new Map<string, VbnTripUpdate[]>();
  for (const raw of feed.get(2) ?? []) {
    const update = message(fields(raw as Buffer), 3);
    const trip = update && message(update, 1);
    if (!update || !trip) continue;
    const id = text(trip, 1);
    if (!id) continue;
    const entry: VbnTripUpdate = {
      startDate: text(trip, 3),
      startTime: text(trip, 2),
      cancelled: int(trip, 4) === CANCELED,
      stops: (update.get(2) ?? [])
        .flatMap((s) => stopUpdate(fields(s as Buffer)) ?? [])
        .sort((a, b) => a.sequence - b.sequence),
    };
    const listed = trips.get(id);
    if (listed) listed.push(entry);
    else trips.set(id, [entry]);
  }
  return { timestamp: new Date(seconds * 1000), trips };
}

export async function readVbnFeed(): Promise<VbnFeed> {
  const res = await fetch(VBN_URL, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`VBN responded ${res.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Node streams the body; the DOM types this project compiles with do not say so.
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    if ((size += chunk.length) > MAX_FEED_BYTES) throw new Error('VBN feed too large');
    chunks.push(chunk);
  }
  return parseVbnFeed(Buffer.concat(chunks));
}
