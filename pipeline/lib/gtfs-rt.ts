/**
 * The two formats a GTFS-Realtime archive arrives in, read without
 * dependencies: protobuf `FeedMessage`s (only the trip-update fields used
 * here) and the tar stream a day of them is packed into.
 */

export interface StopTimeUpdate {
  stopSequence: number;
  /** Seconds, or null when the update carries no departure delay. */
  departureDelay: number | null;
  /** Predicted departure as Unix seconds, when the feed states it. */
  departureTime: number | null;
  /** Empty when the update does not name its stop. */
  stopId: string;
  skipped: boolean;
}

export interface TripUpdate {
  tripId: string;
  /** YYYYMMDD, or empty when the feed omits it. */
  startDate: string;
  cancelled: boolean;
  stops: StopTimeUpdate[];
}

/** GTFS-RT enum values. */
const TRIP_CANCELED = 3;
const STOP_SKIPPED = 1;

/** Call `onTripUpdate` for every trip update in one `FeedMessage`. */
export function readTripUpdates(buf: Buffer, onTripUpdate: (u: TripUpdate) => void): void {
  let pos = 0;

  const varint = (): number => {
    let value = 0;
    let scale = 1;
    let byte: number;
    do {
      byte = buf[pos++];
      value += (byte & 0x7f) * scale;
      scale *= 128;
    } while (byte & 0x80);
    return value;
  };

  /** A negative int32 is sent as a ten-byte two's-complement 64-bit varint. */
  const int32 = (): number => {
    let value = 0n;
    let shift = 0n;
    let byte: number;
    do {
      byte = buf[pos++];
      value |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
    } while (byte & 0x80);
    return Number(BigInt.asIntN(32, value));
  };

  /**
   * Walk the fields of the message ending at `end`. `on` either consumes the
   * value and returns true, or leaves it to be skipped here.
   */
  const walk = (end: number, on: (field: number, wire: number, stop: number) => boolean) => {
    while (pos < end) {
      const key = varint();
      const field = Math.floor(key / 8);
      const wire = key & 7;
      if (wire === 2) {
        const stop = varint() + pos;
        on(field, wire, stop);
        pos = stop;
      } else if (on(field, wire, end)) {
        continue;
      } else if (wire === 0) {
        varint();
      } else if (wire === 5) {
        pos += 4;
      } else if (wire === 1) {
        pos += 8;
      } else {
        throw new Error(`unsupported protobuf wire type ${wire}`);
      }
    }
  };

  const tripDescriptor = (end: number, u: TripUpdate) =>
    walk(end, (field, wire, stop) => {
      if (field === 1 && wire === 2) u.tripId = buf.toString('utf8', pos, stop);
      else if (field === 3 && wire === 2) u.startDate = buf.toString('utf8', pos, stop);
      else if (field === 4 && wire === 0) u.cancelled = varint() === TRIP_CANCELED;
      else return false;
      return true;
    });

  const stopTimeUpdate = (end: number, u: TripUpdate) => {
    const s: StopTimeUpdate = {
      stopSequence: 0,
      departureDelay: null,
      departureTime: null,
      stopId: '',
      skipped: false,
    };
    walk(end, (field, wire, stop) => {
      if (field === 1 && wire === 0) s.stopSequence = varint();
      else if (field === 3 && wire === 2) {
        walk(stop, (f, w) => {
          if (w !== 0) return false;
          if (f === 1) s.departureDelay = int32();
          else if (f === 2) s.departureTime = varint();
          else return false;
          return true;
        });
      } else if (field === 4 && wire === 2) s.stopId = buf.toString('utf8', pos, stop);
      else if (field === 5 && wire === 0) s.skipped = varint() === STOP_SKIPPED;
      else return false;
      return true;
    });
    u.stops.push(s);
  };

  // FeedMessage.entity (2) -> FeedEntity.trip_update (3)
  walk(buf.length, (field, wire, entityEnd) => {
    if (field !== 2 || wire !== 2) return false;
    walk(entityEnd, (f, w, updateEnd) => {
      if (f !== 3 || w !== 2) return false;
      const u: TripUpdate = { tripId: '', startDate: '', cancelled: false, stops: [] };
      walk(updateEnd, (inner, innerWire, stop) => {
        if (inner === 1 && innerWire === 2) tripDescriptor(stop, u);
        else if (inner === 2 && innerWire === 2) stopTimeUpdate(stop, u);
        else return false;
        return true;
      });
      onTripUpdate(u);
      return true;
    });
    return true;
  });
}

const BLOCK = 512;

/**
 * The regular files of a tar stream, one at a time. `wanted` sees the name
 * before the body is collected, so skipped entries cost no memory.
 */
export async function* tarEntries(
  stream: AsyncIterable<Buffer>,
  wanted: (name: string) => boolean,
): AsyncGenerator<{ name: string; body: Buffer }> {
  let pending: Buffer[] = [];
  let length = 0;
  const take = (n: number): Buffer => {
    const all = pending.length === 1 ? pending[0] : Buffer.concat(pending);
    pending = [all.subarray(n)];
    length = all.length - n;
    return all.subarray(0, n);
  };

  let entry: { name: string; size: number; keep: boolean } | null = null;
  let skip = 0;
  for await (const chunk of stream) {
    pending.push(chunk);
    length += chunk.length;
    for (;;) {
      if (skip > 0) {
        const n = Math.min(skip, length);
        take(n);
        skip -= n;
        if (skip > 0) break;
      }
      if (!entry) {
        if (length < BLOCK) break;
        const header = take(BLOCK);
        if (header[0] === 0) continue; // end-of-archive padding
        const field = (from: number, to: number) =>
          header.toString('utf8', from, to).replace(/\0.*$/s, '');
        const size = parseInt(field(124, 136).trim() || '0', 8);
        const type = field(156, 157);
        const name = field(0, 100);
        if ((type === '0' || type === '') && wanted(name)) {
          entry = { name, size, keep: true };
        } else {
          skip = Math.ceil(size / BLOCK) * BLOCK;
          continue;
        }
      }
      if (length < entry.size) break;
      const body = Buffer.from(take(entry.size));
      skip = Math.ceil(entry.size / BLOCK) * BLOCK - entry.size;
      const { name } = entry;
      entry = null;
      yield { name, body };
    }
  }
}
