/** Extract trip-specific construction and detour alerts from one local GTFS-RT file.
 * Run with: node --import tsx pipeline/gtfs-pilot.ts input.pb output.json
 * It never fetches the feed and never joins selectors lacking a service date.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readTripUpdates, type TripUpdate } from './lib/gtfs-rt.ts';
import { extractRealtimeReroutes } from './lib/gtfs-reroutes.ts';

type Field = { n: number; wire: number; value: number | Buffer };
function fields(buf: Buffer): Field[] {
  let i = 0;
  function varint(): number {
    let n = 0,
      factor = 1;
    for (let count = 0; count < 10; count++) {
      if (i >= buf.length) throw new Error('Truncated protobuf varint');
      const b = buf[i++];
      n += (b & 127) * factor;
      if (!(b & 128)) return n;
      factor *= 128;
    }
    throw new Error('Invalid protobuf varint');
  }
  const result: Field[] = [];
  while (i < buf.length) {
    const tag = varint(),
      n = Math.floor(tag / 8),
      wire = tag & 7;
    if (!n) throw new Error('Invalid protobuf field');
    if (wire === 0) result.push({ n, wire, value: varint() });
    else if (wire === 2) {
      const len = varint(),
        end = i + len;
      if (end > buf.length) throw new Error('Truncated protobuf field');
      result.push({ n, wire, value: buf.subarray(i, end) });
      i = end;
    } else if (wire === 1 || wire === 5) {
      i += wire === 1 ? 8 : 4;
      if (i > buf.length) throw new Error('Truncated protobuf field');
    } else throw new Error(`Unsupported protobuf wire ${wire}`);
  }
  return result;
}
const many = (f: Field[], n: number): Buffer[] =>
  f.filter((x) => x.n === n && Buffer.isBuffer(x.value)).map((x) => x.value as Buffer);
const text = (f: Field[], n: number): string => many(f, n)[0]?.toString('utf8') ?? '';
const num = (f: Field[], n: number): number | null => {
  const x = f.find((x) => x.n === n && typeof x.value === 'number');
  return x ? (x.value as number) : null;
};
const translated = (f: Field[], n: number): string => {
  const t = many(f, n)[0];
  if (!t) return '';
  const entries = many(fields(t), 1).map(fields);
  const entry = entries.find((x) => text(x, 2) === 'de') ?? entries[0];
  return entry ? text(entry, 1) : '';
};
export function extract(buf: Buffer) {
  const feed = fields(buf);
  const header = many(feed, 1)[0];
  const timestamp = header ? num(fields(header), 3) : null;
  if (!timestamp || !Number.isFinite(timestamp)) throw new Error('Feed timestamp missing');
  const updates = new Map<string, TripUpdate[]>();
  let updateCount = 0;
  readTripUpdates(buf, (u) => {
    updateCount++;
    if (!u.tripId || !/^\d{8}$/.test(u.startDate)) return;
    const key = `${u.tripId}\0${u.startDate}`;
    const list = updates.get(key) ?? [];
    list.push(u);
    updates.set(key, list);
  });
  const timedTrips = new Set<string>();
  for (const entity of many(feed, 2)) {
    for (const raw of many(fields(entity), 3)) {
      for (const descriptor of many(fields(raw), 1)) {
        const d = fields(descriptor);
        if (text(d, 2)) timedTrips.add(`${text(d, 1)}\0${text(d, 3)}`);
      }
    }
  }
  const totals = {
    entities: 0,
    alerts: 0,
    construction: 0,
    detour: 0,
    textCandidates: 0,
    tripUpdates: 0,
  };
  const alerts: {
    id: string;
    cause: number | null;
    effect: number | null;
    title: string;
    description: string;
    selection: string;
    periods: { start: number | null; end: number | null }[];
    trips: {
      id: string;
      day: string;
      startTime: string;
      stopId: string;
      routeId: string;
      update: TripUpdate | null;
    }[];
  }[] = [];
  totals.tripUpdates = updateCount;
  for (const entity of many(feed, 2)) {
    totals.entities++;
    const e = fields(entity);
    for (const raw of many(e, 5)) {
      const a = fields(raw),
        cause = num(a, 6),
        effect = num(a, 7);
      totals.alerts++;
      if (cause === 10) totals.construction++;
      if (effect === 4) totals.detour++;
      const title = translated(a, 10),
        description = translated(a, 11);
      const mentioned = /bauarbeit|baumaßnahme|baustelle|reparatur|construction/i.test(
        title + ' ' + description,
      );
      if (mentioned) totals.textCandidates++;
      if (cause !== 10 && effect !== 4 && !mentioned) continue;
      const selection =
        cause === 10
          ? 'coded construction'
          : effect === 4
            ? 'coded detour'
            : 'construction or repair text candidate';
      const trips = many(a, 5)
        .flatMap((selector) => {
          const scope = fields(selector);
          return many(scope, 4).map((rawTrip) => {
            const d = fields(rawTrip),
              id = text(d, 1),
              day = text(d, 3),
              startTime = text(d, 2);
            const key = `${id}\0${day}`;
            const matches =
              /^\d{8}$/.test(day) && !startTime && !timedTrips.has(key)
                ? (updates.get(key) ?? [])
                : [];
            return {
              id,
              day,
              startTime,
              stopId: text(scope, 5),
              routeId: text(scope, 2),
              update: matches.length === 1 ? matches[0] : null,
            };
          });
        })
        .filter((t) => t.id);
      if (trips.length)
        alerts.push({
          id: text(e, 1),
          cause,
          effect,
          title,
          description,
          selection,
          periods: many(a, 1).map((p) => ({ start: num(fields(p), 1), end: num(fields(p), 2) })),
          trips,
        });
    }
  }
  return {
    observedAt: new Date(timestamp * 1000).toISOString(),
    sha256: createHash('sha256').update(buf).digest('hex'),
    source: 'https://realtime.gtfs.de/realtime-free.pb',
    totals,
    alerts,
    geometry: extractRealtimeReroutes(buf),
  };
}
if (process.argv[1]?.endsWith('gtfs-pilot.ts')) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw new Error('Usage: tsx scripts/gtfs-pilot.ts input.pb output.json');
  const result = extract(readFileSync(input));
  writeFileSync(output, JSON.stringify(result));
  console.log(
    JSON.stringify({
      observedAt: result.observedAt,
      totals: result.totals,
      geometry: { ...result.geometry, reroutes: result.geometry.reroutes.length },
      alerts: result.alerts.length,
      tripSelectors: result.alerts.reduce((n, a) => n + a.trips.length, 0),
      joined: result.alerts.flatMap((a) => a.trips).filter((t) => t.update).length,
    }),
  );
}
