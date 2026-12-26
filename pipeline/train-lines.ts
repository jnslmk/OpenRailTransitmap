/**
 * Which long-distance line each DB train number runs on, written to
 * data/train-lines.json for pipeline/punctuality.ts.
 *
 * DB's delay record names a long-distance train by product and number
 * ("ICE 645") and never by line ("ICE 10"). The open long-distance timetable
 * (DELFI e.V. via gtfs.de, CC BY 4.0) names the line of every trip but not its
 * train number. The two meet at a station and a planned departure minute: a
 * trip is the train whose departures in the delay record agree with its stop
 * times. Train numbers are stable within a timetable year, so what a few weeks
 * of timetable establish holds for the whole year.
 *
 * The timetable snapshots are public, dated copies, so a rebuild reads the
 * same bytes: nothing here needs an account. A new timetable year (December)
 * needs a new SNAPSHOTS list and new TIMETABLE dates.
 *
 * Run with `npm run build:train-lines`; commit the file it writes.
 * `PUNCTUALITY_CACHE=<dir>` reads the monthly delay files from disk.
 */

import { splitCsvLine } from './lib/gtfs-csv.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { readZipMembers } from './coach.ts';
import { openMonth, politeFetch, punctualityName, type TrainLines } from './punctuality.ts';

/** The timetable year the snapshots describe, inclusive. */
const TIMETABLE = { from: '2025-12-14', to: '2026-12-12' };

/**
 * Long-distance timetable snapshots from that year. Each covers about four
 * weeks; two seasons catch the trains a single month misses.
 */
const SNAPSHOTS = [
  'https://web.archive.org/web/20260106063832id_/https://download.gtfs.de/germany/fv_free/latest.zip',
  ...[
    '202610210200',
    '202610250038',
    '202611010131',
    '202611080055',
    '202611150027',
    '202611220153',
    '202611290002',
  ].map((t) => `https://files.mobilitydatabase.org/mdb-768/mdb-768-${t}/mdb-768-${t}.zip`),
];

/** The newest delay month to match against; later months may not be published. */
const LAST_DELAY_MONTH = '2026-11';

const CACHE = `${process.env.WORK_DIR ?? '.work'}/train-lines`;
const OUT_PATH = 'data/train-lines.json';

/** Feed `train_type`s that can be a long-distance train. */
const TYPES = new Set(['ICE', 'IC', 'EC', 'ECE', 'EN', 'RJ', 'RJX', 'NJ', 'TGV', 'IR', 'D']);

/** A trip is a train only if at least this many departures agree, and this share. */
const MIN_STOPS = 2;
const MIN_STOP_SHARE = 0.5;
/** A train is on a line only if this share of its matched trips say so. */
const MIN_LINE_SHARE = 0.9;

export interface TimetableTrip {
  /** `route_short_name`, e.g. "ICE 10" - or a bare "ICE" for an unnumbered route. */
  line: string;
  /** Departures, as normalised station name and minutes after midnight. */
  stops: { station: string; minute: number }[];
  /** Service days, `YYYY-MM-DD`. */
  dates: string[];
}

export interface Timetable {
  trips: TimetableTrip[];
  /** Station names (as published) per numbered line. */
  lineStations: Map<string, Set<string>>;
}

function table(members: Map<string, Buffer>, name: string): Record<string, string>[] {
  const rows = members
    .get(name)!
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter(Boolean);
  const head = splitCsvLine(rows[0]);
  return rows.slice(1).map((row) => {
    const cells = splitCsvLine(row);
    return Object.fromEntries(head.map((h, i) => [h, cells[i] ?? '']));
  });
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const parseDay = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function parseTimetable(zip: Buffer): Timetable {
  const members = readZipMembers(zip, [
    'routes.txt',
    'trips.txt',
    'stop_times.txt',
    'stops.txt',
    'calendar.txt',
    'calendar_dates.txt',
  ]);
  const stopName = new Map(table(members, 'stops.txt').map((s) => [s.stop_id, s.stop_name]));
  const routeName = new Map(
    table(members, 'routes.txt').map((r) => [r.route_id, r.route_short_name]),
  );

  const services = new Map<string, Set<string>>();
  const service = (id: string) => {
    let days = services.get(id);
    if (!days) services.set(id, (days = new Set()));
    return days;
  };
  for (const c of table(members, 'calendar.txt')) {
    const days = service(c.service_id);
    for (let d = parseDay(c.start_date); d <= parseDay(c.end_date); d += 864e5) {
      if (c[DAYS[new Date(d).getUTCDay()]] === '1') days.add(isoDay(d));
    }
  }
  for (const e of table(members, 'calendar_dates.txt')) {
    const day = isoDay(parseDay(e.date));
    if (e.exception_type === '1') service(e.service_id).add(day);
    else service(e.service_id).delete(day);
  }

  const times = new Map<string, { name: string; time: string; boards: boolean }[]>();
  for (const st of table(members, 'stop_times.txt')) {
    let list = times.get(st.trip_id);
    if (!list) times.set(st.trip_id, (list = []));
    list.push({
      name: stopName.get(st.stop_id) ?? '',
      time: st.departure_time,
      boards: st.pickup_type !== '1',
    });
  }

  const lineStations = new Map<string, Set<string>>();
  const trips: TimetableTrip[] = [];
  for (const t of table(members, 'trips.txt')) {
    const line = routeName.get(t.route_id) ?? '';
    const calls = times.get(t.trip_id) ?? [];
    if (/\d/.test(line)) {
      let set = lineStations.get(line);
      if (!set) lineStations.set(line, (set = new Set()));
      for (const c of calls) set.add(c.name);
    }
    trips.push({
      line,
      stops: calls
        .filter((c) => c.boards && c.time)
        .map((c) => {
          const [h, m] = c.time.split(':').map(Number);
          return { station: punctualityName(c.name), minute: h * 60 + m };
        }),
      dates: [...(services.get(t.service_id) ?? [])],
    });
  }
  return { trips, lineStations };
}

/** Departures of the delay record, keyed by station and planned minute. */
export interface Departures {
  /** `station|YYYY-MM-DDTHH:MM` -> the trains ("ICE 645") leaving then. */
  byMinute: Map<string, Set<string>>;
  /** Every station the record covers, so a foreign stop is not held against a trip. */
  stations: Set<string>;
}

export const departureKey = (station: string, when: string) => `${station}|${when}`;

/**
 * Tally, per train, which line its matching trips run on. Coupled portions
 * leave the same platform in the same minute, so a trip can match two train
 * numbers equally: both are credited, and if the portions are different lines
 * neither reaches MIN_LINE_SHARE.
 */
export function tallyTrips(
  trips: Iterable<TimetableTrip>,
  departures: Departures,
  tally: Map<string, Map<string, number>>,
  dates: ReadonlySet<string>,
) {
  for (const trip of trips) {
    const stops = trip.stops.filter((s) => departures.stations.has(s.station));
    if (stops.length < MIN_STOPS) continue;
    for (const date of trip.dates) {
      if (!dates.has(date)) continue;
      const hits = new Map<string, number>();
      for (const s of stops) {
        const when = new Date(Date.parse(`${date}T00:00:00Z`) + s.minute * 60000)
          .toISOString()
          .slice(0, 16);
        for (const train of departures.byMinute.get(departureKey(s.station, when)) ?? []) {
          hits.set(train, (hits.get(train) ?? 0) + 1);
        }
      }
      const best = Math.max(0, ...hits.values());
      if (best < MIN_STOPS || best < stops.length * MIN_STOP_SHARE) continue;
      for (const [train, n] of hits) {
        if (n !== best) continue;
        let lines = tally.get(train);
        if (!lines) tally.set(train, (lines = new Map<string, number>()));
        lines.set(trip.line, (lines.get(trip.line) ?? 0) + 1);
      }
    }
  }
}

/** The trains whose trips agree on one numbered line, grouped by that line. */
export function decideLines(tally: Map<string, Map<string, number>>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [train, lines] of tally) {
    const total = [...lines.values()].reduce((a, b) => a + b, 0);
    const [line, n] = [...lines].sort((a, b) => b[1] - a[1])[0];
    if (!/\d/.test(line) || n < total * MIN_LINE_SHARE) continue;
    const list = out.get(line);
    if (list) list.push(train);
    else out.set(line, [train]);
  }
  return out;
}

async function download(url: string, path: string): Promise<Buffer> {
  if (!existsSync(path)) {
    const res = await politeFetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  return readFileSync(path);
}

/** Add one month's long-distance departures on the wanted days. */
async function readDepartures(month: string, dates: ReadonlySet<string>, into: Departures) {
  const file = await openMonth(month);
  const metadata = await parquetMetadataAsync(file);
  let start = 0;
  for (const group of metadata.row_groups) {
    const end = start + Number(group.num_rows);
    const rows = (await parquetReadObjects({
      file,
      metadata,
      compressors,
      rowStart: start,
      rowEnd: end,
      columns: ['station_name', 'train_type', 'train_number', 'departure_planned_time'],
    })) as {
      station_name: string | null;
      train_type: string | null;
      train_number: string | null;
      departure_planned_time: Date | null;
    }[];
    start = end;
    for (const r of rows) {
      if (!r.station_name || !r.train_type || !TYPES.has(r.train_type)) continue;
      if (!r.train_number || !r.departure_planned_time) continue;
      // The record's times are German wall-clock time stored without a zone,
      // which is what the timetable's are too.
      const when = r.departure_planned_time.toISOString().slice(0, 16);
      if (!dates.has(when.slice(0, 10))) continue;
      const station = punctualityName(r.station_name);
      into.stations.add(station);
      const key = departureKey(station, when);
      let set = into.byMinute.get(key);
      if (!set) into.byMinute.set(key, (set = new Set()));
      set.add(`${r.train_type} ${r.train_number}`);
    }
  }
}

async function main() {
  mkdirSync(CACHE, { recursive: true });
  const timetables: Timetable[] = [];
  for (const [i, url] of SNAPSHOTS.entries()) {
    const stamp = /(\d{12,14})/.exec(url)?.[1] ?? String(i);
    timetables.push(parseTimetable(await download(url, `${CACHE}/${stamp}.zip`)));
  }

  // Each service day is read from one snapshot only, the first that has it.
  const claimed = new Set<string>();
  const own = timetables.map((t) => {
    const days = new Set<string>();
    for (const trip of t.trips) {
      for (const d of trip.dates) {
        if (d < TIMETABLE.from || d > TIMETABLE.to || d.slice(0, 7) > LAST_DELAY_MONTH) continue;
        if (!claimed.has(d)) days.add(d);
      }
    }
    for (const d of days) claimed.add(d);
    return days;
  });

  const departures: Departures = { byMinute: new Map(), stations: new Set() };
  for (const month of [...new Set([...claimed].map((d) => d.slice(0, 7)))].sort()) {
    console.log(`==> delay record ${month}`);
    await readDepartures(month, claimed, departures);
  }

  const tally = new Map<string, Map<string, number>>();
  const stations = new Map<string, Set<string>>();
  for (const [i, t] of timetables.entries()) {
    tallyTrips(t.trips, departures, tally, own[i]);
    for (const [line, names] of t.lineStations) {
      const set = stations.get(line) ?? new Set<string>();
      for (const n of names) set.add(n);
      stations.set(line, set);
    }
  }

  const lines: TrainLines['lines'] = {};
  for (const [line, trains] of [...decideLines(tally)].sort(([a], [b]) =>
    a.localeCompare(b, 'en', { numeric: true }),
  )) {
    lines[line] = {
      trains: trains.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
      stations: [...(stations.get(line) ?? [])].sort((a, b) => a.localeCompare(b, 'de')),
    };
  }

  const out: TrainLines = {
    source: 'https://gtfs.de/ (long-distance rail), dated snapshots',
    attribution: 'Timetable: DELFI e.V. via gtfs.de (CC BY 4.0)',
    validFrom: TIMETABLE.from,
    validTo: TIMETABLE.to,
    lines,
  };
  writeFileSync(OUT_PATH, JSON.stringify(out, null, 1) + '\n');
  const trains = Object.values(lines).reduce((a, l) => a + l.trains.length, 0);
  console.log(`==> ${trains} trains on ${Object.keys(lines).length} lines -> ${OUT_PATH}`);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
