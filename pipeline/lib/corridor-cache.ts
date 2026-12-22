/**
 * `conflateCorridors`, remembered.
 *
 * Merging the tracks is most of a national data build and depends on nothing
 * but its three arguments, so a rebuild for a taper or a stop mark need not
 * repeat it. The key covers every coordinate that goes in and the source of the
 * algorithm itself; whatever cannot be read back is simply computed again.
 */
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { conflateCorridors, type CorridorClass, type Corridors } from './corridor.ts';
import type { Coord } from './track.ts';

/** Results kept: this build's and the last few, for going back and forth between branches. */
const KEEP = 3;

function cacheKey(
  lineWays: ReadonlyMap<string, readonly string[]>,
  geom: ReadonlyMap<string, Coord[]>,
  classOf: (wayId: string) => CorridorClass,
): string {
  const hash = createHash('sha256');
  // The modules whose code decides the result.
  for (const file of ['./corridor.ts', './track.ts']) {
    hash.update(readFileSync(new URL(file, import.meta.url)));
  }
  const ways = new Set<string>();
  for (const entry of lineWays) {
    hash.update(JSON.stringify(entry));
    for (const id of entry[1]) ways.add(id);
  }
  for (const id of ways) hash.update(JSON.stringify([id, classOf(id), geom.get(id) ?? null]));
  return hash.digest('hex').slice(0, 32);
}

export function cachedCorridors(
  dir: string,
  lineWays: ReadonlyMap<string, readonly string[]>,
  geom: ReadonlyMap<string, Coord[]>,
  classOf: (wayId: string) => CorridorClass,
  compute: typeof conflateCorridors = conflateCorridors,
): Corridors {
  const file = `${dir}/corridors-${cacheKey(lineWays, geom, classOf)}.json`;
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      geom: [string, Coord[]][];
      lineWays: [string, string[]][];
    };
    if (!Array.isArray(saved.geom) || !Array.isArray(saved.lineWays)) throw new Error('not whole');
    const corridors = { geom: new Map(saved.geom), lineWays: new Map(saved.lineWays) };
    const now = new Date();
    utimesSync(file, now, now);
    console.log('==> corridors reused from an earlier build of the same tracks');
    return corridors;
  } catch {
    // Not there, or not whole.
  }

  const corridors = compute(lineWays, geom, classOf);
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  writeFileSync(
    tmp,
    JSON.stringify({ geom: [...corridors.geom], lineWays: [...corridors.lineWays] }),
  );
  renameSync(tmp, file);
  readdirSync(dir)
    .filter((name) => /^corridors-\w+\.json$/.test(name))
    .map((name) => ({ path: `${dir}/${name}`, at: statSync(`${dir}/${name}`).mtimeMs }))
    .sort((a, b) => b.at - a.at)
    .slice(KEEP)
    .forEach(({ path }) => rmSync(path, { force: true }));
  return corridors;
}
