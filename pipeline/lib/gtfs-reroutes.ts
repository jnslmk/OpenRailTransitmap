/** Read only fully specified, trip-specific GTFS-Realtime detours with a feed Shape.
 * Do not infer paths from stops, scheduled shapes, or construction proximity.
 */
type Field = { n: number; value: number | Buffer | null };
type Point = [number, number];
export interface RealtimeReroute {
  tripId: string;
  serviceDate: string;
  startTime: string;
  shapeId: string;
  alertId: string;
  geometrySource: 'TripModifications';
  coordinates: Point[];
}
function fields(buf: Buffer): Field[] {
  let i = 0;
  function number() {
    let n = 0,
      scale = 1;
    for (let j = 0; j < 10; j++) {
      if (i >= buf.length) throw new Error('Truncated protobuf');
      const byte = buf[i++];
      n += (byte & 127) * scale;
      if (!(byte & 128)) return n;
      scale *= 128;
    }
    throw new Error('Invalid protobuf varint');
  }
  const result: Field[] = [];
  while (i < buf.length) {
    const key = number(),
      n = Math.floor(key / 8),
      wire = key & 7;
    if (!n) throw new Error('Invalid protobuf field');
    if (wire === 0) result.push({ n, value: number() });
    else if (wire === 2) {
      const len = number();
      const end = i + len;
      if (end > buf.length) throw new Error('Truncated protobuf');
      result.push({ n, value: buf.subarray(i, end) });
      i = end;
    } else if (wire === 1 || wire === 5) {
      i += wire === 1 ? 8 : 4;
      if (i > buf.length) throw new Error('Truncated protobuf');
      result.push({ n, value: null });
    } else throw new Error('Unsupported protobuf wire');
  }
  return result;
}
const many = (f: Field[], n: number) =>
  f.filter((x) => x.n === n && Buffer.isBuffer(x.value)).map((x) => x.value as Buffer);
const text = (f: Field[], n: number) => many(f, n)[0]?.toString('utf8') ?? '';
const texts = (f: Field[], n: number) => many(f, n).map((x) => x.toString('utf8'));
const number = (f: Field[], n: number) =>
  f.find((x) => x.n === n && typeof x.value === 'number')?.value as number | undefined;
const singleton = (f: Field[], n: number, kind: 'number' | 'buffer', required = false) => {
  const entries = f.filter((x) => x.n === n);
  return (
    entries.length <= 1 &&
    (!required || entries.length === 1) &&
    entries.every((x) =>
      kind === 'number' ? typeof x.value === 'number' : Buffer.isBuffer(x.value),
    )
  );
};
const validDate = (d: string) => {
  if (!/^\d{8}$/.test(d)) return false;
  const year = Number(d.slice(0, 4)),
    month = Number(d.slice(4, 6)),
    day = Number(d.slice(6, 8));
  if (year < 100) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
};
const validTime = (t: string) => /^\d{2,3}:[0-5]\d:[0-5]\d$/.test(t);
const key = (id: string, day: string, time: string) => JSON.stringify([id, day, time]);

/** Google encoded polyline, precision 1e5. Reject incomplete or implausible paths. */
export function decodePolyline(encoded: string): Point[] | null {
  if (!encoded || encoded.length > 2_000_000) return null;
  let i = 0,
    lat = 0,
    lon = 0;
  const delta = (): number | null => {
    let result = 0,
      scale = 1;
    for (let j = 0; j < 7; j++) {
      if (i >= encoded.length) return null;
      const b = encoded.charCodeAt(i++) - 63;
      if (b < 0 || b > 63) return null;
      result += (b & 31) * scale;
      if (!(b & 32)) return result % 2 ? -(Math.floor(result / 2) + 1) : result / 2;
      scale *= 32;
    }
    return null;
  };
  const points: Point[] = [];
  while (i < encoded.length) {
    const dy = delta(),
      dx = delta();
    if (dy === null || dx === null) return null;
    lat += dy;
    lon += dx;
    const p: Point = [lon / 1e5, lat / 1e5];
    if (Math.abs(p[0]) > 180 || Math.abs(p[1]) > 85.051129) return null;
    points.push(p);
  }
  return points.length >= 2 && points.some((p) => p[0] !== points[0][0] || p[1] !== points[0][1])
    ? points
    : null;
}

export function extractRealtimeReroutes(buf: Buffer): {
  status: 'complete' | 'differential' | 'invalid-header' | 'unsupported';
  reroutes: RealtimeReroute[];
  shapeEntities: number;
  tripModifications: number;
  tripShapeReferences: number;
  duplicateEntityIds: number;
} {
  const root = fields(buf),
    header = many(root, 1)[0];
  const empty: {
    status: 'complete' | 'differential' | 'invalid-header' | 'unsupported';
    reroutes: RealtimeReroute[];
    shapeEntities: number;
    tripModifications: number;
    tripShapeReferences: number;
    duplicateEntityIds: number;
  } = {
    status: 'invalid-header',
    reroutes: [],
    shapeEntities: 0,
    tripModifications: 0,
    tripShapeReferences: 0,
    duplicateEntityIds: 0,
  };
  if (
    !header ||
    !singleton(root, 1, 'buffer', true) ||
    root.some((f) => f.n === 2 && !Buffer.isBuffer(f.value))
  )
    return empty;
  const h = fields(header),
    timestamp = number(h, 3),
    incrementality = number(h, 2) ?? 0;
  if (
    !singleton(h, 1, 'buffer', true) ||
    !singleton(h, 2, 'number') ||
    !singleton(h, 3, 'number', true) ||
    text(h, 1) !== '2.0' ||
    !timestamp ||
    !Number.isSafeInteger(timestamp) ||
    (incrementality !== 0 && incrementality !== 1)
  )
    return empty;
  // A differential message cannot establish the complete state of its references.
  if (incrementality === 1) {
    empty.status = 'differential';
    return empty;
  }
  empty.status = 'complete';
  const shapes = new Map<string, Point[] | null>();
  const alerts = new Map<string, { detour: boolean; trips: Set<string> } | null>();
  const candidates: (Omit<RealtimeReroute, 'coordinates'> & { modificationId: string })[] = [];
  const shapeEntityIds = new Map<string, Set<string>>();
  const modificationReferences = new Map<string, Set<string>>();
  const ambiguousTripKeys = new Set<string>();
  const references = new Map<string, Set<string>>();
  const uncertainTrips = new Set<string>();
  const uncertainDays = new Set<string>();
  const cancelled = new Set<string>();
  const dayKey = (tripId: string, day: string) => JSON.stringify([tripId, day]);
  const remember = (tripId: string, day: string, time: string, shapeId: string) => {
    const k = key(tripId, day, time),
      seen = references.get(k) ?? new Set<string>();
    seen.add(shapeId);
    references.set(k, seen);
  };
  const entities = many(root, 2);
  const entityIds = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const raw of entities) {
    const e = fields(raw),
      id = text(e, 1);
    if (
      !singleton(e, 1, 'buffer', true) ||
      !singleton(e, 2, 'number') ||
      [3, 4, 5, 6, 7, 8].some((n) => !singleton(e, n, 'buffer')) ||
      e.filter((f) => [3, 4, 5, 6, 7, 8].includes(f.n)).length > 1
    ) {
      empty.status = 'unsupported';
      return empty;
    }
    if (!id) {
      empty.status = 'unsupported';
      return empty;
    }
    if (entityIds.has(id)) {
      duplicateIds.add(id);
      empty.duplicateEntityIds++;
    }
    entityIds.add(id);
    if (number(e, 2)) {
      empty.status = 'unsupported';
      return empty;
    }
    for (const rawShape of many(e, 6)) {
      empty.shapeEntities++;
      const s = fields(rawShape),
        shape = text(s, 1);
      if (!singleton(s, 1, 'buffer', true) || !singleton(s, 2, 'buffer', true)) {
        empty.status = 'unsupported';
        return empty;
      }
      if (!shape) continue;
      const geometry = decodePolyline(text(s, 2));
      const owners = shapeEntityIds.get(shape) ?? new Set<string>();
      owners.add(id);
      shapeEntityIds.set(shape, owners);
      shapes.set(shape, shapes.has(shape) ? null : geometry);
    }
    for (const rawAlert of many(e, 5)) {
      const a = fields(rawAlert),
        trips = new Set<string>();
      if (!singleton(a, 7, 'number')) {
        empty.status = 'unsupported';
        return empty;
      }
      if (!id) continue;
      if (a.some((f) => [1, 5].includes(f.n) && !Buffer.isBuffer(f.value))) {
        empty.status = 'unsupported';
        return empty;
      }
      const periods = many(a, 1).map(fields);
      if (
        periods.some((period) => !singleton(period, 1, 'number') || !singleton(period, 2, 'number'))
      ) {
        empty.status = 'unsupported';
        return empty;
      }
      const active =
        !periods.length ||
        periods.some((period) => {
          const start = number(period, 1),
            end = number(period, 2);
          return (
            (start === undefined || start <= timestamp) && (end === undefined || timestamp < end)
          );
        });
      for (const selector of many(a, 5)) {
        const scope = fields(selector);
        // Reject any unsupported scope or trip descriptor constraints.
        if (scope.some((f) => f.n !== 4) || !singleton(scope, 4, 'buffer', true)) continue;
        for (const rawTrip of many(scope, 4)) {
          const d = fields(rawTrip);
          if (
            d.some((f) => ![1, 2, 3].includes(f.n)) ||
            [1, 2, 3].some((n) => !singleton(d, n, 'buffer', true))
          )
            continue;
          const tripId = text(d, 1),
            startTime = text(d, 2),
            day = text(d, 3);
          if (tripId && validDate(day) && validTime(startTime))
            trips.add(key(tripId, day, startTime));
        }
      }
      alerts.set(id, alerts.has(id) ? null : { detour: active && number(a, 7) === 4, trips });
    }
  }
  for (const id of duplicateIds) if (alerts.has(id)) alerts.set(id, null);
  for (const [shape, owners] of shapeEntityIds)
    if ([...owners].some((id) => duplicateIds.has(id))) shapes.set(shape, null);
  for (const raw of entities) {
    const e = fields(raw),
      entityId = text(e, 1);
    if (number(e, 2)) continue;
    // A separate trip update shape is not explicitly linked to the alert, but
    // a conflicting reference prevents choosing a modification shape.
    for (const rawUpdate of many(e, 3)) {
      const u = fields(rawUpdate),
        descriptors = many(u, 1),
        property = many(u, 6)[0];
      if (
        descriptors.length !== 1 ||
        !singleton(u, 1, 'buffer', true) ||
        !singleton(u, 6, 'buffer')
      ) {
        empty.status = 'unsupported';
        empty.reroutes = [];
        return empty;
      }
      const d = fields(descriptors[0]),
        modified = many(d, 7);
      if (
        [1, 2, 3, 5, 7].some((n) => !singleton(d, n, 'buffer')) ||
        [4, 6].some((n) => !singleton(d, n, 'number'))
      ) {
        empty.status = 'unsupported';
        return empty;
      }
      if (property && !singleton(fields(property), 4, 'buffer')) {
        empty.status = 'unsupported';
        return empty;
      }
      if (modified.length && d.some((f) => [1, 2, 3, 5, 6].includes(f.n))) {
        empty.status = 'unsupported';
        return empty;
      }
      const shapeId = property ? text(fields(property), 4) : '';
      const blocksTrip = [3, 5, 7].includes(number(d, 4) ?? 0);
      if (!shapeId && !blocksTrip && !duplicateIds.has(entityId)) continue;
      if (shapeId) empty.tripShapeReferences++;
      if (modified.length > 1) {
        empty.status = 'unsupported';
        empty.reroutes = [];
        return empty;
      }
      const ref = modified.length ? fields(modified[0]) : d;
      if (modified.length && [1, 2, 3, 4].some((n) => !singleton(ref, n, 'buffer'))) {
        empty.status = 'unsupported';
        return empty;
      }
      const tripId = modified.length ? text(ref, 2) : text(ref, 1);
      const day = modified.length ? text(ref, 4) : text(ref, 3);
      const time = modified.length ? text(ref, 3) : text(ref, 2);
      if (!tripId || (modified.length && d.some((f) => [1, 2, 3, 5, 6].includes(f.n)))) {
        empty.status = 'unsupported';
        empty.reroutes = [];
        return empty;
      }
      if (!validDate(day)) uncertainTrips.add(tripId);
      else if (!validTime(time)) uncertainDays.add(dayKey(tripId, day));
      else {
        if (duplicateIds.has(entityId)) ambiguousTripKeys.add(key(tripId, day, time));
        if (shapeId) remember(tripId, day, time, shapeId);
        if (blocksTrip) cancelled.add(key(tripId, day, time));
      }
    }
    for (const rawMod of many(e, 8)) {
      empty.tripModifications++;
      const m = fields(rawMod),
        days = texts(m, 3),
        times = texts(m, 2),
        mods = many(m, 4);
      if (m.some((f) => [1, 2, 3, 4].includes(f.n) && !Buffer.isBuffer(f.value))) {
        empty.status = 'unsupported';
        return empty;
      }
      const selections = many(m, 1).map(fields);
      if (
        selections.some(
          (selection) =>
            selection.some((f) => f.n === 1 && !Buffer.isBuffer(f.value)) ||
            !singleton(selection, 2, 'buffer'),
        )
      ) {
        empty.status = 'unsupported';
        return empty;
      }
      const count =
        selections.reduce((n, selection) => n + Math.max(1, texts(selection, 1).length), 0) *
        Math.max(1, days.length) *
        Math.max(1, times.length);
      if (count > 10000) {
        empty.status = 'unsupported';
        empty.reroutes = [];
        return empty;
      }
      // Record every possible reference before filtering for display. A broad or
      // incomplete selector can still conflict with a narrower modification.
      for (const selection of selections) {
        const trips = texts(selection, 1),
          shapeIds = texts(selection, 2);
        for (const tripId of trips) {
          if (!tripId) continue;
          if (!days.length || days.some((day) => !validDate(day))) {
            uncertainTrips.add(tripId);
            continue;
          }
          if (!times.length || times.some((time) => !validTime(time))) {
            for (const day of days) uncertainDays.add(dayKey(tripId, day));
            continue;
          }
          for (const day of days)
            for (const time of times) {
              const tripKey = key(tripId, day, time),
                mods = modificationReferences.get(tripKey) ?? new Set<string>();
              mods.add(entityId);
              modificationReferences.set(tripKey, mods);
              if (shapeIds.length !== 1 || !shapeIds[0]) remember(tripId, day, time, '');
              else remember(tripId, day, time, shapeIds[0]);
            }
        }
      }
      if (days.length !== 1 || times.length !== 1 || !validDate(days[0]) || !validTime(times[0]))
        continue;
      // Every modified section must identify the same active detour alert.
      const alertIds: string[] = [];
      for (const raw of mods) {
        const mod = fields(raw),
          starts = many(mod, 1);
        if (
          !singleton(mod, 1, 'buffer', true) ||
          !singleton(mod, 2, 'buffer') ||
          !singleton(mod, 3, 'number') ||
          !singleton(mod, 5, 'buffer', true) ||
          !singleton(mod, 6, 'number') ||
          mod.some((f) => f.n === 4 && !Buffer.isBuffer(f.value)) ||
          starts.length !== 1
        ) {
          empty.status = 'unsupported';
          return empty;
        }
        const start = fields(starts[0]);
        if (
          !singleton(start, 1, 'number') ||
          !singleton(start, 2, 'buffer') ||
          (number(start, 1) === undefined && !text(start, 2))
        ) {
          empty.status = 'unsupported';
          return empty;
        }
        const ends = many(mod, 2);
        if (ends.length) {
          const end = fields(ends[0]);
          if (
            !singleton(end, 1, 'number') ||
            !singleton(end, 2, 'buffer') ||
            (number(end, 1) === undefined && !text(end, 2))
          ) {
            empty.status = 'unsupported';
            return empty;
          }
        }
        const alertId = text(mod, 5);
        if (!alerts.get(alertId)?.detour) {
          alertIds.length = 0;
          break;
        }
        alertIds.push(alertId);
      }
      if (!alertIds.length || new Set(alertIds).size !== 1) continue;
      const alertId = alertIds[0];
      for (const selection of many(m, 1)) {
        const selectionFields = fields(selection),
          trips = texts(selectionFields, 1),
          shapeIds = texts(selectionFields, 2);
        if (trips.length !== 1 || !trips[0] || shapeIds.length !== 1 || !shapeIds[0]) continue;
        const tripId = trips[0],
          shapeId = shapeIds[0];
        if (!alerts.get(alertId)?.trips.has(key(tripId, days[0], times[0]))) continue;
        candidates.push({
          tripId,
          serviceDate: days[0],
          startTime: times[0],
          shapeId,
          alertId,
          geometrySource: 'TripModifications',
          modificationId: entityId,
        });
      }
    }
  }
  for (const c of candidates) {
    const k = key(c.tripId, c.serviceDate, c.startTime),
      coordinates = shapes.get(c.shapeId);
    if (
      !coordinates ||
      duplicateIds.has(c.modificationId) ||
      ambiguousTripKeys.has(k) ||
      modificationReferences.get(k)?.size !== 1 ||
      cancelled.has(k) ||
      uncertainTrips.has(c.tripId) ||
      uncertainDays.has(dayKey(c.tripId, c.serviceDate)) ||
      references.get(k)?.size !== 1 ||
      empty.reroutes.some((r) => key(r.tripId, r.serviceDate, r.startTime) === k)
    )
      continue;
    const { modificationId: _modificationId, ...route } = c;
    empty.reroutes.push({ ...route, coordinates });
  }
  return empty;
}
