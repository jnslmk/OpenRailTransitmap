/**
 * Do the cached stop ids still exist? Feeds rename their stops, and a resolved
 * id in data/stop-ids.json is never looked up again, so a departure board can
 * go dead without anything saying so.
 *
 * Checked against the `stops.txt` of the feeds as Transitous publishes them,
 * read with HTTP range requests so that the rest of the archive (400 MB for
 * DELFI) is never downloaded. The API is only asked, once, about a feed whose
 * file is missing.
 *
 * `npm run audit:stop-ids` reports; `-- --write` also repairs what can be
 * repaired offline: a platform id that is gone while its station is still there.
 * The rest is for `npm run resolve:stop-ids` to look up again.
 */

import { splitCsvLine } from './lib/gtfs-csv.ts';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const FEEDS = 'https://api.transitous.org/gtfs';
const STOP_TIMES = 'https://api.transitous.org/api/v1/stoptimes';
const USER_AGENT = 'OpenRailTransitmap/0.1 (+https://github.com/jnslmk/OpenRailTransitmap)';

/** A feed with more of its ids missing than this is more likely broken than renamed. */
const SUSPECT_SHARE = 0.2;
/** Too few ids for a share to mean anything. */
const SUSPECT_MIN_IDS = 50;

/** The ids of one feed's stops, `gone` if it is no longer published. */
export type FeedStops = Set<string> | 'gone';

export interface StopIdAudit {
  /** Ids looked at, in feeds that could be read. */
  checked: number;
  /** Cache key to the id that no longer exists and could not be repaired. */
  dead: Map<string, string>;
  /** Cache key to the station id that replaces a dead platform id. */
  repaired: Map<string, string>;
  /** Feeds that are no longer published; their ids are all in `dead`. */
  gone: string[];
  /** Feeds whose ids were left alone, and why. */
  unchecked: string[];
}

/** `de-DELFI_de:03152:33817` is stop `de:03152:33817` of feed `de-DELFI`. */
export function splitStopId(id: string): { feed: string; stop: string } | null {
  const at = id.indexOf('_');
  return at > 0 ? { feed: id.slice(0, at), stop: id.slice(at + 1) } : null;
}

/** The station a DHID platform belongs to, under either spelling feeds use. */
function stations(stop: string): string[] {
  const station = /^([a-z]{2}:[A-Za-z0-9]+:[A-Za-z0-9]+):/.exec(stop)?.[1];
  return station ? [station, `${station}_G`] : [];
}

/** `ids` maps a cache key to its stop id; empty and marker values are skipped. */
export async function auditStopIds(
  ids: Iterable<[string, string]>,
  load: (feed: string, sample: string) => Promise<FeedStops> = loadFeedStops,
): Promise<StopIdAudit> {
  const byFeed = new Map<string, [string, string][]>();
  for (const [key, id] of ids) {
    const parts = splitStopId(id);
    if (!parts || id.startsWith('#')) continue;
    const list = byFeed.get(parts.feed);
    if (list) list.push([key, parts.stop]);
    else byFeed.set(parts.feed, [[key, parts.stop]]);
  }

  const audit: StopIdAudit = {
    checked: 0,
    dead: new Map(),
    repaired: new Map(),
    gone: [],
    unchecked: [],
  };
  for (const [feed, entries] of byFeed) {
    let stops: FeedStops;
    try {
      stops = await load(feed, entries[0][1]);
    } catch (error) {
      audit.unchecked.push(`${feed}: ${(error as Error).message}`);
      continue;
    }
    const known = stops === 'gone' ? new Set<string>() : stops;
    const repaired: [string, string][] = [];
    const dead: [string, string][] = [];
    for (const [key, stop] of entries) {
      if (known.has(stop)) continue;
      const station = stations(stop).find((s) => known.has(s));
      if (station) repaired.push([key, `${feed}_${station}`]);
      else dead.push([key, `${feed}_${stop}`]);
    }
    if (
      stops !== 'gone' &&
      entries.length >= SUSPECT_MIN_IDS &&
      dead.length > entries.length * SUSPECT_SHARE
    ) {
      audit.unchecked.push(
        `${feed}: ${dead.length} of ${entries.length} ids missing, not believed`,
      );
      continue;
    }
    if (stops === 'gone') audit.gone.push(`${feed} (${entries.length} ids)`);
    audit.checked += entries.length;
    for (const [key, id] of repaired) audit.repaired.set(key, id);
    for (const [key, id] of dead) audit.dead.set(key, id);
  }
  return audit;
}

export function parseStopIds(csv: Buffer): Set<string> {
  const lines = csv
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  const column = splitCsvLine(lines[0]).indexOf('stop_id');
  if (column < 0) throw new Error('stops.txt has no stop_id column');
  const ids = new Set<string>();
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]) ids.add(splitCsvLine(lines[i])[column]);
  }
  return ids;
}

/** One member of a zip on a server, by range requests; null if there is no such zip. */
export async function readRemoteZipMember(
  url: string,
  member: string,
  get: typeof fetch = fetch,
): Promise<Buffer | null> {
  async function range(bytes: string): Promise<Buffer | null> {
    const res = await get(url, {
      headers: { 'User-Agent': USER_AGENT, Range: `bytes=${bytes}` },
      signal: AbortSignal.timeout(300_000),
    });
    if (res.status === 404) return null;
    // A 200 would be the whole archive.
    if (res.status !== 206) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status} for a range of ${url}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  const tail = await range('-65557');
  if (!tail) return null;
  const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error(`${url} is not a zip`);
  const size = tail.readUInt32LE(eocd + 12);
  const offset = tail.readUInt32LE(eocd + 16);
  if (offset === 0xffffffff) throw new Error(`${url} is a zip64 archive`);
  const directory = await range(`${offset}-${offset + size - 1}`);

  for (let p = 0; directory && p + 46 <= directory.length;) {
    const nameLength = directory.readUInt16LE(p + 28);
    const name = directory.toString('utf8', p + 46, p + 46 + nameLength);
    if (name === member) {
      const method = directory.readUInt16LE(p + 10);
      const compressed = directory.readUInt32LE(p + 20);
      const local = directory.readUInt32LE(p + 42);
      // The local header's own name and extra field decide where the body starts.
      const header = await range(`${local}-${local + 29}`);
      if (!header) break;
      const start = local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      const body = await range(`${start}-${start + compressed - 1}`);
      if (!body) break;
      return method === 0 ? body : inflateRawSync(body);
    }
    p += 46 + nameLength + directory.readUInt16LE(p + 30) + directory.readUInt16LE(p + 32);
  }
  throw new Error(`${url} has no readable ${member}`);
}

export async function loadFeedStops(
  feed: string,
  sample: string,
  get: typeof fetch = fetch,
): Promise<FeedStops> {
  // Stop ids name the feed `de-DELFI`, its file is `de_DELFI`.
  const csv = await readRemoteZipMember(
    `${FEEDS}/${feed.replace('-', '_')}.gtfs.zip`,
    'stops.txt',
    get,
  );
  if (csv) return parseStopIds(csv);
  // A file can be missing for other reasons than the feed being gone, and
  // that would condemn every id in it. The router has the last word.
  const res = await get(`${STOP_TIMES}?stopId=${encodeURIComponent(`${feed}_${sample}`)}&n=1`, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 404 && (await res.text()).includes('unknown feed id')) return 'gone';
  throw new Error('its file is missing, but Transitous has not dropped the feed');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadCache, saveCache } = await import('./stop-ids.ts');
  const { stops, version } = loadCache();
  const audit = await auditStopIds(Object.entries(stops));
  console.log(
    `==> stop ids: ${audit.checked} checked, ${audit.repaired.size} repairable, ` +
      `${audit.dead.size} dead`,
  );
  for (const why of audit.unchecked) console.warn(`    not checked: ${why}`);
  // Nothing to repair also covers a cache that could not be read.
  if (process.argv.includes('--write') && audit.repaired.size) {
    for (const [key, id] of audit.repaired) stops[key] = id;
    saveCache(stops, undefined, version);
  }
}
