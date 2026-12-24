/**
 * What has gone quietly wrong with the data the app relies on? None of it fails
 * a build or shows an error: a stop id that no longer exists, a feed whose live
 * data Transitous drops, a data file past its year.
 *
 * `npm run check:health` prints a report and exits 1 if it found something;
 * .github/workflows/data-health.yml turns that into an issue. Meant for the
 * daytime, when there are vehicles to compare.
 *
 * It asks Transitous one map question per sample town, reads each source's live
 * feed once, and the stop lists of the feeds (see stop-id-audit.ts).
 */

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readTripUpdates } from './lib/gtfs-rt.ts';
import { auditStopIds, type StopIdAudit } from './stop-id-audit.ts';
import { loadCache } from './stop-ids.ts';

const USER_AGENT = 'OpenRailTransitmap/0.1 (+https://github.com/jnslmk/OpenRailTransitmap)';
const MAP_TRIPS = 'https://api.transitous.org/api/v6/map/trips';

/** Live feeds Transitous takes, by its name for each. */
const SOURCES: Record<string, string> = {
  'de-DELFI': 'https://germany.motis-project.org/gtfsrt',
  'de-VBB': 'https://production.gtfsrt.vbb.de/data',
  'de-VBN': 'https://gtfsr.vbn.de/gtfsr_connect.bin',
};

/** Town centres, as [name, lat, lon]. */
const TOWNS: [string, number, number][] = [
  ['Berlin', 52.52, 13.4],
  ['Braunschweig', 52.264, 10.523],
  ['Bremen', 53.078, 8.81],
  ['Osnabrück', 52.275, 8.047],
  ['Hannover', 52.375, 9.735],
  ['Göttingen', 51.536, 9.932],
  ['Hamburg', 53.553, 10.0],
  ['Köln', 50.94, 6.955],
  ['Leipzig', 51.34, 12.375],
  ['Dresden', 51.05, 13.738],
  ['München', 48.14, 11.565],
];

/** Vehicles of one town and mode before their share of live times means anything. */
const MIN_VEHICLES = 8;
/** And of one feed, before its ids are judged. */
const MIN_FEED_VEHICLES = 20;
/** Cached ids that may be dead before it is worth a run of the resolver. */
const DEAD_SHARE = 0.02;

export interface Vehicle {
  town: string;
  mode: string;
  feed: string;
  trip: string;
  realTime: boolean;
}

/** `20261224_10:00_de-VBN_12345` is trip `12345` of feed `de-VBN`. */
export function splitTripId(id: string): { feed: string; trip: string } | null {
  const match = /^\d{8}_\d{2}:\d{2}_([^_]+)_(.+)$/.exec(id);
  return match ? { feed: match[1], trip: match[2] } : null;
}

/** `sources` holds the trip ids each source has live data for. */
export function liveProblems(vehicles: Vehicle[], sources: Map<string, Set<string>>): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const feeds = new Map<string, { n: number; known: number; live: number }>();
  const groups = new Map<string, { n: number; live: number }>();
  for (const v of vehicles) {
    const source = sources.get(v.feed);
    const key = `${v.town} ${v.feed} ${v.trip}`;
    if (!source || seen.has(key)) continue;
    seen.add(key);
    const feed = feeds.get(v.feed) ?? { n: 0, known: 0, live: 0 };
    feeds.set(v.feed, feed);
    feed.n++;
    feed.live += Number(v.realTime);
    if (!source.has(v.trip)) continue;
    feed.known++;
    const name = `${v.town}, ${v.mode} (${v.feed})`;
    const group = groups.get(name) ?? { n: 0, live: 0 };
    groups.set(name, group);
    group.n++;
    group.live += Number(v.realTime);
  }

  const mismatched = new Set<string>();
  for (const [name, { n, known, live }] of feeds) {
    if (n < MIN_FEED_VEHICLES || known >= n / 4 || live >= n / 4) continue;
    mismatched.add(name);
    problems.push(
      `${name}: only ${known} of ${n} trips are in the source's live feed and ${live} are live. ` +
        `Transitous probably holds another version of the timetable.`,
    );
  }
  for (const [name, { n, live }] of groups) {
    if (n < MIN_VEHICLES || live >= n / 2) continue;
    if ([...mismatched].some((feed) => name.endsWith(`(${feed})`))) continue;
    problems.push(`${name}: the source has ${n} of these trips, Transitous shows ${live} live.`);
  }
  return problems;
}

export function stopIdProblems(audit: StopIdAudit): string[] {
  const problems: string[] = [];
  const dead = audit.dead.size;
  if (dead > audit.checked * DEAD_SHARE) {
    problems.push(
      `${dead} of ${audit.checked} cached stop ids no longer exist. ` +
        'Run `npm run resolve:stop-ids` and commit data/stop-ids.json.',
    );
  }
  // A whole feed can be too small to count among the share above.
  for (const feed of audit.gone) problems.push(`A feed with cached stop ids is gone: ${feed}.`);
  for (const why of audit.unchecked) problems.push(`Stop ids not checked: ${why}`);
  return problems;
}

export function expiryProblems(files: Record<string, string>, today: string): string[] {
  return Object.entries(files)
    .filter(([, validTo]) => validTo < today)
    .map(([file, validTo]) => `${file} expired on ${validTo}.`);
}

async function get(url: string): Promise<Response> {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function vehiclesAround([town, lat, lon]: [string, number, number]): Promise<Vehicle[]> {
  const now = Date.now();
  const params = new URLSearchParams({
    min: `${lat - 0.03},${lon - 0.05}`,
    max: `${lat + 0.03},${lon + 0.05}`,
    zoom: '14',
    startTime: new Date(now).toISOString(),
    endTime: new Date(now + 60_000).toISOString(),
  });
  const segments = (await (await get(`${MAP_TRIPS}?${params}`)).json()) as {
    mode: string;
    realTime?: boolean;
    trips?: { tripId?: string }[];
  }[];
  return segments.flatMap((segment) =>
    (segment.trips ?? []).flatMap((t) => {
      const id = splitTripId(t.tripId ?? '');
      return id ? [{ town, mode: segment.mode, realTime: !!segment.realTime, ...id }] : [];
    }),
  );
}

async function main(): Promise<string[]> {
  const problems: string[] = [];
  const reason = (error: unknown) => (error as Error).message;

  // Ids the audit can repair are left out: the build does that itself.
  problems.push(...stopIdProblems(await auditStopIds(Object.entries(loadCache().stops))));

  const sources = new Map<string, Set<string>>();
  for (const [feed, url] of Object.entries(SOURCES)) {
    try {
      const trips = new Set<string>();
      readTripUpdates(Buffer.from(await (await get(url)).arrayBuffer()), (u) =>
        trips.add(u.tripId),
      );
      sources.set(feed, trips);
    } catch (error) {
      problems.push(`${feed}: the source's live feed could not be read (${reason(error)}).`);
    }
  }

  const vehicles: Vehicle[] = [];
  for (const town of TOWNS) {
    try {
      vehicles.push(...(await vehiclesAround(town)));
    } catch (error) {
      problems.push(`${town[0]}: Transitous did not answer (${reason(error)}).`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  problems.push(...liveProblems(vehicles, sources));
  console.log(`==> compared ${vehicles.length} vehicle segments`);

  const trainLines = JSON.parse(readFileSync('data/train-lines.json', 'utf8')) as {
    validTo: string;
  };
  problems.push(
    ...expiryProblems(
      { 'data/train-lines.json': trainLines.validTo },
      new Date().toISOString().slice(0, 10),
    ),
  );
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = await main();
  console.log(problems.length ? problems.map((p) => `- ${p}`).join('\n') : '==> nothing found');
  process.exitCode = problems.length ? 1 : 0;
}
