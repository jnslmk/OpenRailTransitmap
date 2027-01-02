import { importDiversions, type Work } from './diversions.ts';
import { sharedLines, type TrainNotice } from '../shared/construction.ts';
import { collapsedSlots } from './lib/collapsed-slots.ts';
/**
 * Stage 2: turn the osmium extract into renderable GeoJSON plus a line registry.
 *
 *   routes.opl            -> route relations (tags + member way ids)
 *   rail-ways.geojsonseq  -> way geometry, keyed by way id
 *   stations.geojsonseq   -> station points
 *   places.geojsonseq     -> city and town centres for geographic labels
 *
 * The interesting part is bundling. Routes sharing a corridor must be drawn as
 * parallel bands rather than stacked on one another, which is what makes a
 * transit map legible. Because routes are built from the *same OSM ways*, we can
 * bundle on way ids instead of doing expensive geometric matching: ways carrying
 * an identical set of lines form one segment, and each line in that segment gets
 * a perpendicular offset ordinal.
 */

import { cityLabelMatcher } from './lib/citylabels.ts';
import { lineBounds, type RouteFeature } from './lib/line-bounds.ts';
import { readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { createReadStream } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { writeFeatures } from './lib/write.ts';
import { auditStopIds } from './stop-id-audit.ts';
import { resolveStopIds } from './stop-ids.ts';
import {
  MODE_SPECS,
  fallbackColour,
  markTileFile,
  markTileZoom,
  normaliseColour,
  stopRank,
  tileBufferUnits,
  textOn,
  type Mode,
} from '../shared/lnvg.ts';
import { chainWays, type Coord } from './lib/track.ts';
import { cachedCorridors } from './lib/corridor-cache.ts';
import { writeLineFiles } from './lib/line-files.ts';
import { closureDayMarks } from './lib/closure-days.ts';
import {
  STATION_DETAILS_FILE,
  STATION_SEARCH_FILE,
  compareStations,
  encodeStations,
  type StationIndexEntry,
} from '../shared/station-index.ts';
import {
  chainLengthM,
  dampTransientBumps,
  dampedSegmentFlags,
  resolveTapers,
  slotOffset,
  trimEnd,
  type JunctionDecision,
} from './lib/taper.ts';
import { coorientChains } from './lib/orient.ts';
import { orderJunctionLanes } from './lib/junction-order.ts';
import { geometrySnapshot } from './geometry-snapshot.ts';
import {
  type MergeableLine as Line,
  mergeOverlappingLines,
  splitDistantRelations,
} from './lib/lines.ts';
import {
  buildStopMarks,
  dedupePrimaryLabels,
  trimTerminalOverruns,
  type MarkBundle,
  type StopMark,
} from './lib/stopmarks.ts';
import { buildRailGraph, nearestNode, routeBetween, metres, type RailWay } from './lib/railpath.ts';
import {
  readLog,
  replayLog,
  hoursOn,
  clockSpans,
  SNAPSHOT_PATH,
  EFFECT_RANK,
  type Closure,
  type LoggedClosure,
} from './closures.ts';
import { readSnapshot as readCoachSnapshot } from './coach.ts';
import { readBusMeta } from './bus.ts';
import { bandOf, packEndMoves, spanDays } from '../shared/closures.ts';

const WORK = process.env.WORK_DIR ?? '.work';
const EXTRACT = `${WORK}/extract`;
const OUT = `${WORK}/build`;
const DATA = 'data';

// ---------------------------------------------------------------------------
// OPL parsing
// ---------------------------------------------------------------------------

/** OPL escapes non-literal characters as %<hex>% - e.g. `%20%` is a space. */
function unescapeOpl(s: string): string {
  return s.replace(/%([0-9a-fA-F]+)%/g, (_: string, hex: string) =>
    String.fromCodePoint(parseInt(hex, 16)),
  );
}

interface Relation {
  id: string;
  tags: Record<string, string>;
  wayIds: string[];
  stopIds: string[];
}

function parseTags(field: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const pair of field.split(',')) {
    const eq = pair.indexOf('=');
    if (eq < 0) continue;
    tags[unescapeOpl(pair.slice(0, eq))] = unescapeOpl(pair.slice(eq + 1));
  }
  return tags;
}

async function parseRelations(path: string): Promise<Relation[]> {
  const out: Relation[] = [];
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });

  for await (const line of rl) {
    if (!line.startsWith('r')) continue;

    let tags: Record<string, string> = {};
    const wayIds: string[] = [];
    const stopIds: string[] = [];
    let id = '';

    // Fields are space-separated; tag/member values have spaces escaped, so a
    // plain split is safe.
    for (const field of line.split(' ')) {
      if (!field) continue;
      const kind = field[0];
      if (!id) {
        id = field.slice(1);
        continue;
      }
      if (kind === 'T') tags = parseTags(field.slice(1));
      else if (kind === 'M') {
        for (const member of field.slice(1).split(',')) {
          if (!member) continue;
          const at = member.lastIndexOf('@');
          const ref = at < 0 ? member : member.slice(0, at);
          const role = at < 0 ? '' : unescapeOpl(member.slice(at + 1));
          if (ref[0] === 'w' && (role === '' || role === 'forward' || role === 'backward')) {
            wayIds.push(ref.slice(1));
          } else if (ref[0] === 'n' && role.startsWith('stop')) {
            stopIds.push(ref.slice(1));
          }
        }
      }
    }
    if (id && tags.type) out.push({ id, tags, wayIds, stopIds });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Mode classification
// ---------------------------------------------------------------------------

const LONG_DISTANCE_REFS = /^(?:ICE|IC|EC|ECE|NJ|EN|RJ|RJX|TGV|THA|FLX|CNL)(?:\s*\d|$)/i;

export function classify(tags: Record<string, string>): Mode | null {
  const route = tags.route;
  if (route === 'subway') return 'subway';
  if (route === 'tram') return 'tram';
  if (route === 'light_rail') {
    const network = tags['network:short'] ?? tags.network;
    // Hannover's street-running Stadtbahn uses both OSM route tags. Keep its
    // tram IDs stable for the registry, stop lookups and punctuality data.
    return network === 'GVH' && tags.operator === 'ÜSTRA' ? 'tram' : 'suburban';
  }
  if (route !== 'train' && route !== 'monorail' && route !== 'funicular') return null;

  const service = tags.service ?? '';
  if (service === 'high_speed' || service === 'long_distance') return 'longdistance';
  if (service === 'car' || service === 'car_shuttle' || service === 'motorail') return null;

  const ref = (tags.ref ?? '').trim();
  // S-Bahn: tagged network:metro, or an S-prefixed ref.
  if (tags['network:metro'] === 's-bahn' || /^S\s?\d+/i.test(ref)) return 'suburban';
  if (service === 'commuter') return 'suburban';
  if (
    LONG_DISTANCE_REFS.test(ref) ||
    // D-numbered trains can be long-distance, but regional networks use them too.
    (service !== 'regional' && /^D\s*\d/i.test(ref)) ||
    /\b(?:ICE\s*\d+|European Sleeper)\b/i.test([ref, tags.name, tags.operator].join(' '))
  )
    return 'longdistance';
  if (service === 'regional' || service === 'night') return 'regional';
  return ref ? 'regional' : null;
}

/**
 * A regional extract can retain small pieces of a cross-border route. Require
 * sparse way coverage, a short total length and no known stop in the region
 * before discarding it. A long through service can have no stops here.
 */
function isLongDistanceStub(
  relation: Pick<Relation, 'wayIds' | 'stopIds'>,
  geometry: ReadonlyMap<string, Coord[]>,
  hasStop: (id: string) => boolean,
): boolean {
  if (
    relation.stopIds.length === 0 ||
    relation.wayIds.length < 10 ||
    relation.stopIds.some(hasStop)
  ) {
    return false;
  }
  const ways = new Set(relation.wayIds);
  let present = 0;
  let lengthM = 0;
  for (const id of ways) {
    const coords = geometry.get(id);
    if (!coords) continue;
    present++;
    if (present * 10 > ways.size) return false;
    lengthM += chainLengthM(coords);
    if (lengthM > 10_000) return false;
  }
  return present > 0;
}

// ---------------------------------------------------------------------------
// Lines: collapse directional variants into a single logical line
// ---------------------------------------------------------------------------

function routeProperties(line: Line) {
  return {
    line: line.id,
    ref: line.ref,
    name: line.name,
    mode: line.mode,
    colour: line.colour,
    textColour: textOn(line.colour),
    operator: line.operator,
    network: line.network,
  };
}

function lineKey(tags: Record<string, string>, mode: Mode): string {
  // Long-distance refs (ICE/IC/EC/FLX/NJ) are nationally unique; ignoring OSM
  // `network` prevents DB Intercity / DB IntercityExpress / empty-network
  // splits on the same service.
  const network = mode === 'longdistance' ? '' : (tags['network:short'] ?? tags.network ?? '');
  const ref = pickRef(tags.ref ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  const ident = ref || (tags.name ?? '').split(':')[0].trim();
  return `${mode}|${network}|${ident}`.toLowerCase();
}

/**
 * Some routes carry several refs at once, e.g. `661A;ICE 83` for a train that
 * runs under a French and a German number, or `P11;RB 28` across a tariff
 * border. Prefer the token that looks like a German passenger line number,
 * since that is what a rider recognises; otherwise keep the first.
 */
const PASSENGER_REF = /^(ICE|IC|EC|ECE|RE|RB|S|U|STR|FLX|NJ|EN|RJ|TGV)\s?\d/i;

function pickRef(raw: string): string {
  const tokens = raw
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length <= 1) return raw.trim();
  return tokens.find((t) => PASSENGER_REF.test(t)) ?? tokens[0];
}

/** A route's name is usually "S5: A => B"; keep only the descriptive half. */
function cleanName(tags: Record<string, string>): string {
  const name = tags.name ?? '';
  const colon = name.indexOf(':');
  const base = colon > 0 && colon <= 6 ? name.slice(colon + 1) : name;
  return base
    .replace(/\s*=>\s*/g, ' – ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Closures
// ---------------------------------------------------------------------------

/**
 * Two operating points closer together than this are the same place, and the
 * restriction is a point on the map rather than a section of it. 43% of a day's
 * feed is of this kind - work inside one station - and DB states both ends as
 * the same coordinate for them.
 */
const POINT_CLOSURE_M = 100;

/** How far a stated operating point may sit from the network and still match. */
const CLOSURE_SNAP_M = 2000;

interface ClosureSnapshot {
  day: string;
  closures: Closure[];
  notices?: Record<string, TrainNotice[]>;
}

interface RegionsConfig {
  active: string;
  regions: Record<
    string,
    {
      name: string;
      url: string;
      bbox: number[];
      center: Coord;
      zoom: number;
      externalStopIds?: string[];
    }
  >;
}

/** One record of osmium's geojsonseq output - a RS-delimited GeoJSON Feature. */
interface OsmFeature {
  id?: string;
  geometry?: { type: string; coordinates: unknown } | null;
  properties?: Record<string, string> | null;
}

/**
 * Closure features for the tiles.
 *
 * Geometry comes from pipeline/lib/railpath.ts, which puts each restriction on
 * the track it names rather than on the straight line between its ends. A
 * restriction whose ends cannot be matched to the network is dropped rather
 * than drawn as a chord: on a map whose whole claim is that the geometry is
 * true to OSM, a red line lying across open country would be read as track.
 *
 * The history the panel shows is folded in here too, from the committed log -
 * `since` is the day the restriction entered DB's plan as far as we ever saw,
 * and `extended` counts the times its dates have moved since. Both are empty
 * on a checkout with no log yet, which is the honest answer: we have no record,
 * not "it has never been revised".
 */
async function writeClosures(railWays: RailWay[], lines: Map<string, Line>): Promise<void> {
  if (!existsSync(SNAPSHOT_PATH)) {
    writeFileSync('public/diversions.json', '{}');
    console.log('==> no closure snapshot in .work - skipping the closure layer');
    await writeFeatures(`${OUT}/closures.geojsonl`, []);
    await writeFeatures(`${OUT}/closuredays.geojsonl`, []);
    return;
  }

  const snapshot = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')) as ClosureSnapshot;
  let history = new Map<string, LoggedClosure>();
  try {
    history = replayLog(readLog());
  } catch (err) {
    // A malformed log is a data problem to fix, not a reason to lose the layer.
    console.log(
      `==> closure log unreadable, continuing without history: ${(err as Error).message}`,
    );
  }

  const graph = buildRailGraph(railWays);
  const services = new Map<string, string[]>();
  for (const line of lines.values()) {
    if (!['regional', 'longdistance', 'suburban'].includes(line.mode)) continue;
    for (const way of line.wayIds) {
      const ids = services.get(way);
      if (ids) ids.push(line.id);
      else services.set(way, [line.id]);
    }
  }
  const out: unknown[] = [];
  const places: [number, number][] = [];
  const works: Work[] = [];
  let points = 0,
    routed = 0,
    unmatched = 0;

  // Worst first, so that where several restrictions share a section the one a
  // rider cares about is the feature drawn on top.
  const ordered = [...snapshot.closures].sort(
    (a, b) => EFFECT_RANK[a.effect] - EFFECT_RANK[b.effect],
  );

  for (const c of ordered) {
    const from: Coord = [c.from.lon, c.from.lat];
    const to: Coord = [c.to.lon, c.to.lat];
    const isPoint = metres(from, to) < POINT_CLOSURE_M;

    let geometry:
      { type: 'Point'; coordinates: Coord } | { type: 'LineString'; coordinates: Coord[] };
    let overlaps: string[] = [];
    if (isPoint) {
      // A point still has to be *on* the network we drew. Without that check a
      // regional build - which reads the whole country's feed against one
      // state's extract - scatters markers across track it has never loaded.
      if (nearestNode(graph, from, CLOSURE_SNAP_M) === null) {
        unmatched++;
        continue;
      }
      geometry = { type: 'Point', coordinates: from };
      points++;
    } else {
      const path = routeBetween(graph, from, to, {
        routes: c.routes,
        snapM: CLOSURE_SNAP_M,
      });
      if (!path) {
        unmatched++;
        continue;
      }
      geometry = { type: 'LineString', coordinates: path.coords };
      overlaps = sharedLines(path.wayIds, services);
      if (c.effect === 'closed' && overlaps.length && !snapshot.notices?.[c.id]?.length)
        works.push({ closure: c, path, lines: overlaps });
      routed++;
    }

    places.push(geometry.type === 'Point' ? geometry.coordinates : geometry.coordinates[0]);
    const logged = history.get(c.id);
    const begin = c.begin.slice(0, 10);
    const end = c.end.slice(0, 10);
    out.push({
      type: 'Feature',
      geometry,
      properties: {
        id: c.id,
        ...(overlaps.length
          ? { serviceIds: JSON.stringify(overlaps), serviceCount: overlaps.length }
          : {}),
        ...(snapshot.notices?.[c.id]?.length
          ? { notices: JSON.stringify(snapshot.notices[c.id]) }
          : {}),
        // The day this reading of the plan describes. Carried on every feature
        // rather than in a side file so the app can state the overlay's date
        // without a second fetch that could disagree with the tiles.
        day: snapshot.day,
        effect: c.effect,
        direction: c.direction,
        works: c.works,
        routes: c.routes.join(', '),
        fromName: c.from.name,
        toName: c.to.name,
        section: isPoint ? c.from.name : `${c.from.name} \u2013 ${c.to.name}`,
        // Dates only: the panel reads them, and the feed's midnight-to-four
        // timestamps say less about the possession than its hours do.
        begin,
        end,
        // The band is computed here rather than in the app because the *style*
        // needs it: a MapLibre filter can compare strings and numbers but
        // cannot subtract two dates, so a possession's length has to arrive as
        // something a layer can match on. The day count rides along for the
        // panel, which would otherwise redo the same arithmetic.
        days: spanDays(begin, end),
        band: bandOf(spanDays(begin, end)),
        hours: hoursOn(c, snapshot.day),
        // Only publish positive windows for this restriction. Missing dates are unknown.
        ...(end > snapshot.day
          ? {
              futureHours: JSON.stringify(
                Array.from({ length: 13 }, (_, i) =>
                  new Date(Date.parse(snapshot.day) + (i + 1) * 86400000)
                    .toISOString()
                    .slice(0, 10),
                )
                  .filter((day) => day <= end && clockSpans(c, day).length)
                  .map((day) => [day, hoursOn(c, day)]),
              ),
            }
          : {}),
        since: logged?.since ?? '',
        firstEnd: logged ? logged.firstEnd.slice(0, 10) : '',
        extended: logged?.revisions ?? 0,
        moves: packEndMoves(logged?.endMoves ?? []),
      },
    });
  }

  const inferred = importDiversions(snapshot.day, lines, works, railWays);
  // The paths may span hundreds of kilometres. Avoid repeating them in every tile.
  writeFileSync(
    'public/diversions.json',
    JSON.stringify({ day: snapshot.day, notices: Object.fromEntries(inferred) }),
  );
  await writeFeatures(`${OUT}/closures.geojsonl`, out);
  await writeFeatures(`${OUT}/closuredays.geojsonl`, closureDayMarks(places, snapshot.day));
  console.log(
    `==> ${out.length} closure features for ${snapshot.day}: ` +
      `${routed} on the network, ${points} at a single operating point, ` +
      `${unmatched} dropped as unmatchable`,
  );
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

/**
 * How far apart two relations of one tram line entry must be before they count
 * as separate towns' tram networks rather than branches or short workings of
 * one network. Same-town branches and alternate routings sit under ~6 km apart
 * (and usually share stops or ways); the closest unrelated tram networks
 * sharing a transport-association key are ~17 km apart. Ten kilometres splits
 * the towns without cutting a single network's branches.
 */
const TRAM_SPLIT_M = 10_000;

async function main() {
  mkdirSync(OUT, { recursive: true });
  mkdirSync(DATA, { recursive: true });
  mkdirSync('public', { recursive: true });

  const cfg = parseYaml(readFileSync('config/regions.yaml', 'utf8')) as RegionsConfig;
  // REGION overrides the committed default, so a one-off national run needs no
  // config change. CI sets it only via the workflow_dispatch input.
  const active: string = process.env.REGION || cfg.active;
  const region = cfg.regions[active];
  if (!region) throw new Error(`unknown region '${active}'`);
  console.log(`==> region: ${active} (${region.name})`);

  // --- city and town centres -> geographic labels ---------------------------
  const places: {
    type: 'Feature';
    geometry: { type: 'Point'; coordinates: Coord };
    properties: { name: string; place: 'city' | 'town'; population: number };
  }[] = [];
  for await (const raw of createInterface({
    input: createReadStream(`${EXTRACT}/places.geojsonseq`),
    crlfDelay: Infinity,
  })) {
    const text = (raw.startsWith('\x1e') ? raw.slice(1) : raw).trim();
    if (!text) continue;
    const f = JSON.parse(text) as OsmFeature & { type?: string };
    const props = f?.properties;
    const coords = f?.geometry?.coordinates;
    if (
      f?.type !== 'Feature' ||
      f.geometry?.type !== 'Point' ||
      typeof props?.name !== 'string' ||
      !props.name.trim() ||
      (props.place !== 'city' && props.place !== 'town') ||
      !Array.isArray(coords) ||
      coords.length !== 2 ||
      typeof coords[0] !== 'number' ||
      !Number.isFinite(coords[0]) ||
      Math.abs(coords[0]) > 180 ||
      typeof coords[1] !== 'number' ||
      !Number.isFinite(coords[1]) ||
      Math.abs(coords[1]) > 90
    ) {
      continue;
    }
    const populationTag = typeof props.population === 'string' ? props.population.trim() : '';
    const population = /^\d+$/.test(populationTag) ? Number(populationTag) : 0;
    places.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: coords as Coord },
      properties: {
        name: props.name,
        place: props.place,
        population: Number.isFinite(population) ? population : 0,
      },
    });
  }
  writeFileSync(
    'public/places.geojson',
    JSON.stringify({ type: 'FeatureCollection', features: places }),
  );
  console.log(`==> geographic labels: ${places.length} city and town centres`);

  const overridesFile = existsSync(`${DATA}/overrides.yaml`)
    ? (parseYaml(readFileSync(`${DATA}/overrides.yaml`, 'utf8')) as {
        lines?: Record<string, { colour?: string; name?: string }>;
      })
    : undefined;
  const overrides: Record<string, { colour?: string; name?: string }> = overridesFile?.lines ?? {};

  // --- way geometry ---------------------------------------------------------
  // Heavy-rail ways are collected as they go past, with the two tags the
  // closure router reads: `ref`, which on a German railway way is its VzG line
  // number, and `service`, which marks a siding or yard. They share the
  // coordinate arrays with `geom`, so the second list costs a pointer each.
  const geom = new Map<string, Coord[]>();
  const railWays: RailWay[] = [];
  const lightRailWays = new Set<string>();
  {
    const rl = createInterface({
      input: createReadStream(`${EXTRACT}/rail-ways.geojsonseq`),
      crlfDelay: Infinity,
    });
    for await (const raw of rl) {
      // geojsonseq record separator
      const text = (raw.startsWith('\x1e') ? raw.slice(1) : raw).trim();
      if (!text) continue;
      const f = JSON.parse(text) as OsmFeature;
      if (f.geometry?.type === 'LineString' && typeof f.id === 'string' && f.id[0] === 'w') {
        const id = f.id.slice(1);
        const coords = f.geometry.coordinates as Coord[];
        geom.set(id, coords);
        if (f.properties?.railway === 'light_rail') lightRailWays.add(id);
        // Only `railway=rail`: closures are DB InfraGO's, and a tram or metro
        // way is not track its restrictions can be on.
        if (f.properties?.railway === 'rail') {
          railWays.push({ id, coords, ref: f.properties.ref, service: f.properties.service });
        }
      }
    }
  }
  console.log(`==> ${geom.size} way geometries (${railWays.length} heavy rail)`);

  // --- stations -------------------------------------------------------------
  // Read the station points first; each one becomes a bucket that nearby stop
  // positions are snapped into.
  interface Station {
    id: string;
    geometry: { type: 'Point'; coordinates: Coord };
    props: Record<string, string>;
    served: Set<string>;
  }

  const stations: Station[] = [];
  const stationByNode = new Map<string, Station>();

  for await (const raw of createInterface({
    input: createReadStream(`${EXTRACT}/stations.geojsonseq`),
    crlfDelay: Infinity,
  })) {
    const text = (raw.startsWith('\x1e') ? raw.slice(1) : raw).trim();
    if (!text) continue;
    const f = JSON.parse(text) as OsmFeature;
    if (f.geometry?.type !== 'Point' || !f.properties?.name) continue;
    const st: Station = {
      id: String(f.id),
      geometry: { type: 'Point', coordinates: f.geometry.coordinates as Coord },
      props: f.properties,
      served: new Set<string>(),
    };
    stations.push(st);
    if (st.id[0] === 'n') stationByNode.set(st.id.slice(1), st);
  }

  // Stop-position coordinates, so relation stop members can be located.
  const stopCoords = new Map<string, Coord>();
  for await (const raw of createInterface({
    input: createReadStream(`${EXTRACT}/stops.geojsonseq`),
    crlfDelay: Infinity,
  })) {
    const text = (raw.startsWith('\x1e') ? raw.slice(1) : raw).trim();
    if (!text) continue;
    const f = JSON.parse(text) as OsmFeature;
    if (f.geometry?.type === 'Point' && typeof f.id === 'string' && f.id[0] === 'n') {
      stopCoords.set(f.id.slice(1), f.geometry.coordinates as Coord);
    }
  }

  // --- relations -> lines ---------------------------------------------------
  const relations = await parseRelations(`${EXTRACT}/routes.opl`);
  console.log(`==> parsed ${relations.length} relations`);

  const lines = new Map<string, Line>();
  let skipped = 0;
  let clippedStubs = 0;
  const externalStopIds = new Set(region.externalStopIds);
  const hasStopInRegion = (id: string) =>
    !externalStopIds.has(id) && (stationByNode.has(id) || stopCoords.has(id));
  for (const rel of relations) {
    if (rel.tags.type !== 'route') {
      skipped++;
      continue;
    }
    const mode = classify(rel.tags);
    if (!mode || rel.wayIds.length === 0) {
      skipped++;
      continue;
    }

    if (mode === 'longdistance' && isLongDistanceStub(rel, geom, hasStopInRegion)) {
      clippedStubs++;
      continue;
    }

    const key = lineKey(rel.tags, mode);
    let line = lines.get(key);
    if (!line) {
      const network = rel.tags['network:short'] ?? rel.tags.network ?? '';
      const ref = pickRef(rel.tags.ref ?? '');
      line = {
        id: key,
        ref: ref || cleanName(rel.tags).slice(0, 24),
        name: cleanName(rel.tags),
        mode,
        colour: '',
        colourSource: 'fallback',
        operator: rel.tags.operator ?? '',
        network,
        wayIds: [],
        stopIds: new Set(),
        relations: [],
      };
      lines.set(key, line);
    }
    line.relations.push(rel.id);
    line.wayIds.push(...rel.wayIds);
    for (const s of rel.stopIds) line.stopIds.add(s);

    // First usable colour wins; OSM colour is used verbatim per project decision,
    // except long-distance lines which keep the LNVG red-spine palette unless
    // explicitly overridden in data/overrides.yaml.
    if (line.mode !== 'longdistance' && line.colourSource !== 'osm') {
      const c = normaliseColour(rel.tags.colour ?? rel.tags.color);
      if (c) {
        line.colour = c;
        line.colourSource = 'osm';
      }
    }
  }

  if (clippedStubs > 0)
    console.log(`==> omitted ${clippedStubs} long-distance relations clipped to short fragments`);

  // --- long-distance coach --------------------------------------------------
  // Read from the snapshot pipeline/coach.ts writes, exactly as closures are.
  // Null when that stage has not run or its feed was unavailable, in which case
  // the map is simply built without a coach layer: it is an addition to the rail
  // network, and an operator changing a URL must not fail the nightly build.
  //
  // Coach lines join `lines` here, before the pass below, so that overrides and
  // the colour fallback apply to them on exactly the same terms as everything
  // else - `data/overrides.yaml` can repaint a coach line without this module
  // growing a second code path to let it.
  const coach = readCoachSnapshot();
  if (coach) {
    for (const cl of coach.lines) {
      lines.set(cl.id, {
        id: cl.id,
        ref: cl.ref,
        name: cl.name,
        mode: 'coach',
        colour: cl.colour,
        colourSource: cl.colour ? 'feed' : 'fallback',
        operator: cl.operator,
        network: cl.network,
        wayIds: [],
        stopIds: new Set(cl.stops.map((st) => st.id)),
        relations: [],
      });
    }
    console.log(
      `==> ${coach.lines.length} coach lines from ${coach.publishers.join(', ') || 'no feed'}`,
    );
  }

  console.log(`==> ${lines.size} logical line entries (${skipped} non-rail relations skipped)`);

  const relationById = new Map(relations.map((rel) => [rel.id, rel]));
  let splitEntries = 0;
  for (const line of [...lines.values()]) {
    // Empty-network entries can merge distant services of any mode. Trams are
    // additionally grouped by transport associations that span several towns
    // (VMT, MDV, VBB), so same-number trams from separate networks share one
    // key and must be split even when they carry a network tag.
    const isTram = line.mode === 'tram';
    const splitEmpty =
      !line.network.trim() && line.mode !== 'longdistance' && line.mode !== 'coach';
    if (!isTram && !splitEmpty) continue;
    const relationOrder = new Map(line.relations.map((id, i) => [id, i]));
    const members = line.relations
      .map((id) => relationById.get(id))
      .filter((r) => r !== undefined)
      // Numeric ordering is stable across locales; IDs still change if the
      // lowest relation in a disconnected component is removed from OSM.
      .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0));
    const groups = splitDistantRelations(members, geom, isTram ? TRAM_SPLIT_M : undefined).sort(
      (a, b) =>
        BigInt(a[0].id) < BigInt(b[0].id) ? -1 : BigInt(a[0].id) > BigInt(b[0].id) ? 1 : 0,
    );
    if (groups.length < 2) continue;
    splitEntries++;
    groups.forEach((group, i) => {
      const id = i === 0 ? line.id : `${line.id}|relation-${group[0].id}`;
      const ordered = [...group].sort(
        (a, b) =>
          (relationOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
          (relationOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER),
      );
      const first = ordered[0];
      const network = first.tags['network:short'] ?? first.tags.network ?? '';
      const ref = pickRef(first.tags.ref ?? '');
      let colour = '';
      let colourSource: Line['colourSource'] = 'fallback';
      // First usable colour within this component only: another town's line
      // must not paint it.
      if (line.mode !== 'longdistance') {
        for (const rel of ordered) {
          const c = normaliseColour(rel.tags.colour ?? rel.tags.color);
          if (c) {
            colour = c;
            colourSource = 'osm';
            break;
          }
        }
      }
      const component: Line = {
        ...line,
        id,
        ref: ref || cleanName(first.tags).slice(0, 24),
        name: cleanName(first.tags),
        colour,
        colourSource,
        operator: first.tags.operator ?? '',
        network,
        relations: group.map((r) => r.id),
        wayIds: [...new Set(group.flatMap((r) => r.wayIds))],
        stopIds: new Set(group.flatMap((r) => r.stopIds)),
      };
      lines.set(id, component);
    });
  }
  if (splitEntries > 0) console.log(`==> ${splitEntries} line entries split by town`);

  for (const line of lines.values()) {
    const ov = overrides[line.id];
    if (ov?.colour) {
      line.colour = ov.colour;
      line.colourSource = 'override';
    }
    if (ov?.name) line.name = ov.name;
    if (!line.colour) line.colour = fallbackColour(`${line.network}|${line.ref}`, line.mode);
    // De-duplicate ways contributed by opposite-direction variants.
    line.wayIds = [...new Set(line.wayIds)];
  }
  console.log(`==> ${lines.size} lines (${skipped} non-rail relations skipped)`);

  // Before the ways are swapped for corridor pieces: which of two duplicates
  // survives is decided by how many OSM ways each has, and a line's id is in
  // shared URLs and the punctuality data.
  const scored = existsSync(`${DATA}/punctuality.json`)
    ? Object.keys(
        (JSON.parse(readFileSync(`${DATA}/punctuality.json`, 'utf8')) as { lines: object }).lines,
      )
    : [];
  const mergedLines = mergeOverlappingLines(lines, new Set(scored));
  if (mergedLines > 0) {
    console.log(`==> ${mergedLines} duplicate network-split lines merged`);
  }

  // Match restrictions before corridor conflation replaces original OSM way IDs.
  await writeClosures(railWays, lines);

  // Merge the tracks of each corridor into one shared alignment and map every
  // line onto it, so that lines travelling together bundle whichever track each
  // was mapped on. Must run after geometry is loaded and before bundling, which
  // keys on the corridor pieces from here on. See lib/corridor.ts.
  // The S-Bahn is heavy rail to ride and to draw, but Berlin's and Hamburg's is
  // tagged `light_rail`, like the Stadtbahn track that does run in streets.
  const heavyWays = new Set(railWays.map((way) => way.id));
  for (const line of lines.values()) {
    if (line.mode !== 'suburban' || !/^S\s?\d/i.test(line.ref)) continue;
    for (const id of line.wayIds) if (lightRailWays.has(id)) heavyWays.add(id);
  }
  const corridors = cachedCorridors(
    `${WORK}/cache`,
    new Map([...lines.values()].map((line) => [line.id, line.wayIds])),
    geom,
    (id) => (heavyWays.has(id) ? 'rail' : 'street'),
  );
  for (const line of lines.values()) line.wayIds = corridors.lineWays.get(line.id) ?? [];
  for (const [id, coords] of corridors.geom) geom.set(id, coords);
  console.log(`==> ${corridors.geom.size} corridor pieces`);

  // --- bundling -------------------------------------------------------------
  // Ways carrying an identical set of lines become one segment; each line in
  // the segment gets a perpendicular offset ordinal.
  const wayLines = new Map<string, string[]>();
  for (const line of lines.values()) {
    for (const w of line.wayIds) {
      if (!geom.has(w)) continue;
      const list = wayLines.get(w);
      if (list) list.push(line.id);
      else wayLines.set(w, [line.id]);
    }
  }

  // Put the long-distance block between regional and urban rail in both
  // slot frames. The style's paint order is independent of slot order.
  const slotOrder = (mode: Mode) => (mode === 'longdistance' ? 35 : MODE_SPECS[mode].order);
  function lineCompare(a: string, b: string): number {
    const la = lines.get(a)!;
    const lb = lines.get(b)!;
    const d = slotOrder(lb.mode) - slotOrder(la.mode);
    return d !== 0
      ? d
      : la.ref.localeCompare(lb.ref, 'de', { numeric: true }) || a.localeCompare(b);
  }

  const segments = new Map<string, { lineIds: string[]; wayIds: string[] }>();
  for (const [wayId, ids] of wayLines) {
    const sorted = [...new Set(ids)].sort(lineCompare);
    // NUL separator: network names contain spaces, so a space could in principle
    // merge two distinct route sets into one bundle key.
    const key = sorted.join('\u0000');
    const seg = segments.get(key);
    if (seg) seg.wayIds.push(wayId);
    else segments.set(key, { lineIds: sorted, wayIds: [wayId] });
  }
  console.log(`==> ${segments.size} bundle segments`);

  // --- bundle chains, ready for tapering -------------------------------------
  // The stitched corridors are kept rather than dropped, for two reasons now:
  // the tapers below need both sides of every junction before any feature can
  // be emitted, and the station marks are laid across these exact bands, so
  // they have to be measured on this exact geometry (see lib/stopmarks.ts).
  // Note these chains stay untrimmed - taper trimming is applied per line when
  // the feature is built, so what the marks measure is the full band.
  interface SegInfo {
    lineIds: string[];
    chains: Coord[][];
  }
  const segInfos: SegInfo[] = [];
  let maxBundle = 0;
  for (const { lineIds, wayIds } of segments.values()) {
    const chains = chainWays(wayIds, geom);
    if (chains.length === 0) continue;
    maxBundle = Math.max(maxBundle, lineIds.length);
    segInfos.push({ lineIds, chains });
  }

  // --- one slot, one side -----------------------------------------------------
  // A slot is only a physical band once the chain carrying it has an agreed
  // direction: `line-offset` is signed against a feature's own direction of
  // travel, and `chainWays` seeds each chain from whichever way came first.
  // Two stretches of one corridor stitched opposite ways therefore draw the
  // same slot on opposite sides, and the whole bundle mirrors at the seam.
  // Turn round the chains that disagree with their neighbours first, so
  // everything below - the slot jumps the taper looks for, the bands the stop
  // marks are laid across - is measured on geometry that means one thing.
  // See pipeline/lib/orient.ts.
  {
    const flat = segInfos.flatMap((seg, segIdx) =>
      seg.chains.map((chain, chainIdx) => ({ segIdx, chainIdx, chain })),
    );
    const flips = coorientChains(
      flat.map((f) => f.chain),
      { lineIds: flat.map((f) => segInfos[f.segIdx].lineIds) },
    );
    let reversed = 0;
    flips.forEach((flip, i) => {
      if (!flip) return;
      const { segIdx, chainIdx } = flat[i];
      segInfos[segIdx].chains[chainIdx] = [...segInfos[segIdx].chains[chainIdx]].reverse();
      reversed++;
    });
    console.log(
      `==> ${reversed} of ${flat.length} chains turned round to keep one slot on one side`,
    );
  }

  // --- per-segment slots ------------------------------------------------------
  // A line's slot is its rank among the lines actually sharing this stretch,
  // centred on the alignment - so a bundle is exactly as wide as the number of
  // lines it draws, with no band left empty.
  //
  // The alternative, held briefly, was to rank a line once per corridor and
  // let it keep that slot for the corridor's whole length. That bought
  // stability - a line joining or leaving stopped renumbering everyone
  // outboard of it - at the price of reserving a band for every line in the
  // corridor's union, including the ones absent from the stretch being drawn.
  // Between Oschersleben and Osterweddingen that left RB 43 floating clear of
  // RE 11/21/31, holding open the slots of lines that only run the Magdeburg
  // end of the same corridor, and left the bundle no longer straddling its own
  // alignment. A reserved band is invisible, so nothing on screen explained
  // either.
  //
  // Compacting brings the slot changes back - a membership change now moves
  // every line outboard of it by a band, and a change of bundle parity slides
  // the whole bundle half a pitch, since a centred lattice is tied to the
  // count it centres. That is what the taper below is for, and it now fits
  // itself to the chains it has rather than giving up on the short ones: the
  // change a rider sees is a line easing across into its new band, which is
  // legible, rather than a gap that is not.
  const lineModes = new Map<string, Mode>();
  for (const [lineId, line] of lines) lineModes.set(lineId, line.mode);

  const initialSlots: Map<string, number>[] = segInfos.map(
    (seg) => new Map(seg.lineIds.map((id, idx) => [id, slotOffset(idx, seg.lineIds.length)])),
  );
  const undampedSegments = segInfos.map((segment, segIdx) => ({
    ...segment,
    slots: initialSlots[segIdx],
  }));
  const { segments: dampedSegments, damped: dampedBumps } = dampTransientBumps(
    undampedSegments,
    lineModes,
  );
  if (dampedBumps > 0) {
    console.log(`==> ${dampedBumps} short transient bundle bumps damped`);
  }
  const preliminary: JunctionDecision[] = [];
  resolveTapers(dampedSegments, lineModes, preliminary);
  const orderedSegments = orderJunctionLanes(dampedSegments, lineModes, preliminary);
  segInfos.length = 0;
  const segSlots: ReadonlyMap<string, number>[] = [];
  for (const seg of orderedSegments) {
    segInfos.push({ lineIds: [...seg.lineIds], chains: [...seg.chains] });
    segSlots.push(seg.slots);
  }
  const slotFor = (segIdx: number, lineId: string) => segSlots[segIdx].get(lineId)!;
  const ldCounts = segInfos.map(
    (seg) => seg.lineIds.filter((id) => lineModes.get(id) === 'longdistance').length,
  );
  const dampedSegment = dampedSegmentFlags(undampedSegments, orderedSegments);
  const segCollapsedSlots = segInfos.map((seg, segIdx) =>
    ldCounts[segIdx] === 0 || (dampedSegment[segIdx] && ldCounts[segIdx] < 3)
      ? segSlots[segIdx]
      : collapsedSlots(
          [...seg.lineIds]
            .sort((a, b) => slotFor(segIdx, a) - slotFor(segIdx, b))
            .map((id) => ({ id, mode: lineModes.get(id)! })),
        ),
  );
  const collapsedFor = (segIdx: number, lineId: string) => segCollapsedSlots[segIdx].get(lineId)!;
  console.log(
    `==> ${ldCounts.filter((n) => n >= 3).length} segments collapse long-distance lines (maximum ${ldCounts.reduce((max, n) => Math.max(max, n), 0)})`,
  );

  {
    // Slots spanned vs lines actually present, per segment: 0 for compacted
    // segments, and >0 only on short damped dips (A -> A \ X -> A) where the
    // continuing lines hold their flanking slots across a brief passing track.
    let gapMax = 0;
    segInfos.forEach((seg, segIdx) => {
      if (seg.lineIds.length === 0) return;
      const offsets = seg.lineIds.map((id) => slotFor(segIdx, id));
      const spanned = Math.max(...offsets) - Math.min(...offsets) + 1;
      gapMax = Math.max(gapMax, spanned - seg.lineIds.length);
    });

    // What compaction costs, in the terms the corridor scheme was measured in:
    // how many lines sit on more than one slot over their length, and how many
    // slots each averages. Every change between two of them is a taper below,
    // or - where the chains cannot afford one - a step the rider can see.
    const slotsPerLine = new Map<string, Set<number>>();
    segInfos.forEach((seg, segIdx) => {
      for (const id of seg.lineIds) {
        let set = slotsPerLine.get(id);
        if (!set) {
          set = new Set<number>();
          slotsPerLine.set(id, set);
        }
        set.add(slotFor(segIdx, id));
      }
    });
    const moving = [...slotsPerLine.values()].filter((set) => set.size > 1).length;
    const avgSlots =
      [...slotsPerLine.values()].reduce((a, set) => a + set.size, 0) /
      Math.max(slotsPerLine.size, 1);
    console.log(
      `==> widest slot span vs membership: ${gapMax} ` +
        '(0 = every bundle draws exactly as wide as the lines on it)',
    );
    console.log(
      `==> ${moving} of ${slotsPerLine.size} lines change slot somewhere, ` +
        `${avgSlots.toFixed(2)} distinct slots each on average`,
    );
  }

  // --- slot tapers ------------------------------------------------------------
  // Gathering stays in this pipeline because it owns the stitched corridor
  // geometry. Pairing, orientation and trim-collision decisions live behind
  // taper.ts's resolveTapers seam, where direct consumers can exercise them.
  const taperSegments = segInfos.map((segment, segIdx) => ({
    ...segment,
    slots: segSlots[segIdx],
    slotsC: segCollapsedSlots[segIdx],
  }));
  const junctionDecisions: JunctionDecision[] | undefined = process.env.GEOMETRY_SNAPSHOT
    ? []
    : undefined;
  const taperResolution = resolveTapers(taperSegments, lineModes, junctionDecisions);
  const { curves, trims, diagnostics: taperDiagnostics } = taperResolution;
  if (process.env.GEOMETRY_SNAPSHOT) {
    writeFileSync(
      process.env.GEOMETRY_SNAPSHOT,
      JSON.stringify(geometrySnapshot(taperSegments, taperResolution, junctionDecisions)),
    );
  }
  const {
    tapered,
    skippedAmbiguous,
    skippedShort,
    skippedSharp,
    skippedCollision,
    shortened,
    occupiedLanding,
  } = taperDiagnostics;
  console.log(
    `==> ${tapered} slot tapers (${skippedAmbiguous} skipped: ambiguous junction, ` +
      `${skippedShort} skipped: chain too short, ${skippedSharp} skipped: sharp turn, ${skippedCollision} skipped: trims collided)`,
  );
  // A shortened ramp is still preferable to the hard step it replaces.
  console.log(`==> ${shortened} tapers ramped shorter than asked, to fit the chain they had`);
  console.log(`==> ${occupiedLanding} zero-trim taper midpoints land on an occupied slot`);

  // --- emit route features --------------------------------------------------
  const features: RouteFeature[] = [];
  /** The widest slot emitted, which is what the tile buffer is cut for below. */
  let maxAbsOffset = 0;
  segInfos.forEach((seg, segIdx) => {
    const n = seg.lineIds.length;
    const ldRepLineId =
      ldCounts[segIdx] >= 3
        ? seg.lineIds.filter((id) => lines.get(id)!.mode === 'longdistance').sort()[0]
        : undefined;
    seg.lineIds.forEach((lineId) => {
      const line = lines.get(lineId)!;
      maxAbsOffset = Math.max(maxAbsOffset, Math.abs(slotFor(segIdx, lineId)));
      const parts = seg.chains.map((chain, chainIdx) => {
        const trim = trims.get(segIdx)?.get(chainIdx)?.get(lineId);
        const sM = trim?.startM ?? 0;
        const eM = trim?.endM ?? 0;
        if (sM === 0 && eM === 0) return chain;
        let c = chain;
        for (const [distance, fromStart, minzoom] of [
          [sM, true, trim?.startMinzoom],
          [eM, false, trim?.endMinzoom],
        ] as const) {
          if (distance <= 0) continue;
          const cut = trimEnd(c, distance, fromStart);
          if (!cut) continue;
          c = cut.kept;
          const modeMinzoom = MODE_SPECS[line.mode].minzoom;
          if (minzoom !== undefined && minzoom > modeMinzoom) {
            const fallback = {
              type: 'Feature' as const,
              geometry: { type: 'LineString' as const, coordinates: cut.cut },
              tippecanoe: { minzoom: modeMinzoom, maxzoom: minzoom - 1 },
              properties: {
                ...routeProperties(line),
                offset: slotFor(segIdx, lineId),
                offsetC: collapsedFor(segIdx, lineId),
                ...(line.mode === 'longdistance' && ldCounts[segIdx] >= 3
                  ? { ldCount: ldCounts[segIdx] }
                  : {}),
                bundle: n,
                taperFallback: 1,
                lenM: 0,
              },
            };
            features.push(fallback);
          }
        }
        return c;
      });
      const totalLenM = parts.reduce((sum, c) => sum + chainLengthM(c), 0);
      features.push({
        type: 'Feature',
        geometry:
          parts.length === 1
            ? { type: 'LineString', coordinates: parts[0] }
            : { type: 'MultiLineString', coordinates: parts },
        properties: {
          ...routeProperties(line),
          offset: slotFor(segIdx, lineId),
          offsetC: collapsedFor(segIdx, lineId),
          ...(line.mode === 'longdistance' && ldCounts[segIdx] >= 3
            ? { ldCount: ldCounts[segIdx], ldRep: lineId === ldRepLineId ? 1 : 0 }
            : {}),
          bundle: n,
          lenM: Math.round(totalLenM),
        },
      });
    });
  });

  // Emit one continuous centerline feature per taper (`taper: 1`) carrying its
  // upstream/downstream slot ordinals and original endpoints (ax, ay, bx, by).
  // The client renders each visible taper as a smooth C1 cosine S-curve at the
  // live zoom (src/tapers.ts), eliminating stair-step artifacts completely while
  // cutting vector-tile feature count by ~5x.
  curves.forEach(({ lineId, bundle, minzoom, path, up, down, upC, downC, ldCount }, taperId) => {
    const line = lines.get(lineId)!;
    maxAbsOffset = Math.max(maxAbsOffset, Math.abs(up), Math.abs(down));
    const first = path[0];
    const last = path[path.length - 1];
    features.push({
      type: 'Feature',
      tippecanoe: { minzoom: Math.max(minzoom, MODE_SPECS[line.mode].minzoom) },
      geometry: { type: 'LineString', coordinates: path },
      properties: {
        ...routeProperties(line),
        offset: (up + down) / 2,
        offsetC: (upC + downC) / 2,
        offsetUpC: upC,
        offsetDownC: downC,
        taper: 1,
        taperId,
        offsetUp: up,
        offsetDown: down,
        ax: first[0],
        ay: first[1],
        bx: last[0],
        by: last[1],
        ...(ldCount ? { ldCount } : {}),
        bundle,
      },
    });
  });
  console.log(`==> ${features.length} route features (largest bundle: ${maxBundle} lines)`);

  // How wide to cut the tiles.
  //
  // A band is drawn where its slot puts it, not where its geometry lies, and
  // MapLibre applies that offset only after clipping the tile's lines to the
  // tile's own square - so a tile that does not carry the geometry a band was
  // offset from cannot draw that band, and the line goes missing from the tile
  // edge until its own geometry is clear of it. See `bandReachPx` in
  // shared/lnvg.ts. Sized off the widest slot this build actually emitted
  // rather than off a constant, because that is what varies: a regional
  // extract fans four bands where the national one fans twenty-three, and
  // there is no reason for the small build to pay the big build's margin.
  // tippecanoe refuses more than 127, and a band clipped at a tile edge in the
  // one widest throat is a far better night than a build that fails.
  const buffer = Math.min(127, tileBufferUnits(maxAbsOffset));
  writeFileSync(`${OUT}/tile-buffer`, `${buffer}\n`);
  // Which modes belong in a tile, for tiles.sh to hand to tippecanoe: nothing
  // draws a tram at z5. A tile serves every map zoom short of the next one.
  // Sent as a filter because the per-feature `tippecanoe.minzoom` loses features
  // in the version Ubuntu ships (see the stop marks in tiles.sh).
  const drawnModes = [
    'any',
    ...Object.entries(MODE_SPECS).map(([mode, spec]) => [
      'all',
      ['==', 'mode', mode],
      ['>=', '$zoom', Math.floor(spec.minzoom)],
    ]),
  ];
  writeFileSync(
    `${OUT}/mode-filter.json`,
    JSON.stringify({ routes: drawnModes, tapers: drawnModes }),
  );
  console.log(
    `==> widest band sits ${maxAbsOffset} pitches off its alignment ` + `-> tile buffer ${buffer}`,
  );

  // Coach rides in the same tile layer as the rail network, which is what gets
  // it selection, search, the legend, the mode filter and the line panel for
  // nothing. What it does not get is bundling: a GTFS shape is an independent
  // polyline with no way ids to share, so `offset` is 0 and `bundle` 1 on every
  // one of them and lines down the same autobahn stack rather than fanning out.
  // The feed gives every route one brand colour, so a stack reads as one green
  // trunk - which is what it is. See docs/buses-and-routing.md §5.2.
  if (coach) {
    for (const cl of coach.lines) {
      const line = lines.get(cl.id)!;
      features.push({
        type: 'Feature',
        geometry:
          cl.parts.length === 1
            ? { type: 'LineString', coordinates: cl.parts[0] }
            : { type: 'MultiLineString', coordinates: cl.parts },
        properties: {
          ...routeProperties(line),
          offset: 0,
          bundle: 1,
        },
      });
    }
    console.log(`==> ${coach.lines.length} coach route features`);
  }

  // --- station matching ------------------------------------------------------
  // Grid index over station points. Cell ~0.01deg, so a 3x3 neighbourhood
  // always covers the snap radius.
  const CELL = 0.01;
  const SNAP_M = 300;
  /** See the coach-stop block below for why this is wider than SNAP_M. */
  const COACH_SNAP_M = 400;
  const cellKey = (lon: number, lat: number) =>
    `${Math.floor(lon / CELL)}:${Math.floor(lat / CELL)}`;

  const grid = new Map<string, Station[]>();
  for (const st of stations) {
    const [lon, lat] = st.geometry.coordinates;
    const k = cellKey(lon, lat);
    const cell = grid.get(k);
    if (cell) cell.push(st);
    else grid.set(k, [st]);
  }

  /** Equirectangular approximation - accurate enough at a 300 m radius. */
  function metres(a: Coord, b: Coord): number {
    const mPerDegLat = 111320;
    const dx = (a[0] - b[0]) * mPerDegLat * Math.cos((a[1] * Math.PI) / 180);
    const dy = (a[1] - b[1]) * mPerDegLat;
    return Math.hypot(dx, dy);
  }

  function nearestStation(c: Coord, radiusM = SNAP_M): Station | null {
    const [lon, lat] = c;
    const ci = Math.floor(lon / CELL),
      cj = Math.floor(lat / CELL);
    let best: Station | null = null;
    let bestD = radiusM;
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (const st of grid.get(`${i}:${j}`) ?? []) {
          const d = metres(c, st.geometry.coordinates);
          if (d < bestD) {
            bestD = d;
            best = st;
          }
        }
      }
    }
    return best;
  }

  let direct = 0,
    snapped = 0,
    unmatched = 0;
  for (const line of lines.values()) {
    // Coach stop ids are the feed's, not OSM node ids; they are matched below,
    // after stop-id resolution, and would only ever count as unmatched here.
    if (line.mode === 'coach') continue;
    for (const stopId of line.stopIds) {
      // Some relations reference the station node itself - use it directly.
      const exact = stationByNode.get(stopId);
      if (exact) {
        exact.served.add(line.id);
        direct++;
        continue;
      }

      const c = stopCoords.get(stopId);
      if (!c) {
        unmatched++;
        continue;
      }
      const st = nearestStation(c);
      if (st) {
        st.served.add(line.id);
        snapped++;
      } else unmatched++;
    }
  }
  console.log(`==> stop members: ${direct} direct, ${snapped} snapped, ${unmatched} unmatched`);

  // Resolve OSM stations to Transitous/MOTIS stop ids for the live departure
  // board. Run against the full station list (not just served ones) so an
  // unserved station that later gains a line doesn't need a fresh resolve
  // pass; see pipeline/stop-ids.ts for the cache/budget/validation design.
  // Belt-and-braces: stop-ids.ts already degrades internally (tolerant cache
  // load, atomic save, per-station try/catch), but a station lookup board is
  // a nice-to-have next to the whole map build - nothing in this module may
  // ever be allowed to fail the build, so an unforeseen bug here still can't.
  let stopIds = new Map<string, string>();
  try {
    ({ stopIds } = await resolveStopIds(
      stations.map((st) => ({
        id: st.id,
        name: st.props.name,
        lon: st.geometry.coordinates[0],
        lat: st.geometry.coordinates[1],
        mode: st.props.railway === 'tram_stop' ? 'tram' : 'rail',
        ifopt: st.props['ref:IFOPT'],
      })),
    ));
  } catch (err) {
    console.log(`==> stop id resolution failed, continuing without it: ${(err as Error).message}`);
  }
  // The cache outlives the ids in it. This build cannot commit, so a platform
  // id that is gone is swapped for its station's every night.
  try {
    const audit = await auditStopIds(stopIds);
    for (const [id, stopId] of audit.repaired) stopIds.set(id, stopId);
    console.log(`==> stop ids: ${audit.repaired.size} repaired, ${audit.dead.size} dead`);
    for (const why of audit.unchecked) console.log(`    not checked: ${why}`);
  } catch (err) {
    console.log(`==> stop id audit failed, continuing without it: ${(err as Error).message}`);
  }

  // --- coach stops ----------------------------------------------------------
  // These need none of the resolution above: the feed's own stop id, prefixed
  // with its MOTIS feed name, *is* the id the departure board asks for (checked
  // against /stoptimes - `eu-flixbus_<uuid>` returns the board for Munich ZOB).
  // That is why this runs after `resolveStopIds` rather than feeding into it.
  if (coach) {
    const callers = new Map<string, Set<string>>();
    for (const cl of coach.lines) {
      for (const st of cl.stops) {
        const set = callers.get(st.id);
        if (set) set.add(cl.id);
        else callers.set(st.id, new Set([cl.id]));
      }
    }

    let attached = 0;
    let own = 0;
    for (const cs of coach.stops) {
      const serving = callers.get(cs.id);
      if (!serving) continue;

      // A coach stop at a Hauptbahnhof *is* the station, under the operator's
      // own name and a couple of hundred metres away across the forecourt.
      // Attaching it keeps one dot where a rider sees one place, rather than
      // "Dresden Hbf" and "Dresden central station (Bayrische Straße)" sitting
      // next to each other claiming to be different stations. 400 m rather than
      // the 300 m used for OSM stop positions, because a coach bay is parked at
      // the far side of the forecourt more often than a platform is.
      const st = nearestStation([cs.lon, cs.lat], COACH_SNAP_M);
      if (st) {
        for (const id of serving) st.served.add(id);
        attached++;
        continue;
      }

      const stop: Station = {
        id: `coach/${cs.id}`,
        geometry: { type: 'Point', coordinates: [cs.lon, cs.lat] },
        props: { name: cs.name },
        served: new Set(serving),
      };
      stations.push(stop);
      stopIds.set(stop.id, cs.motisId);
      own++;
    }
    console.log(`==> coach stops: ${attached} at a rail station, ${own} of their own`);
  }

  // --- station marks --------------------------------------------------------
  // The mark a rider actually sees is not drawn at the station node but across
  // the bands, covering the lines that call and no others. Computing that is
  // the one thing here that needs both halves of the build at once - the
  // stitched corridors and the resolved stop members - so it happens now, with
  // both in hand. See pipeline/lib/stopmarks.ts for what it is doing and why.
  // The marks are laid across the slots each line actually landed on. Slots
  // are compacted per segment, so those are consecutive and ascending in
  // lineIds order, and a run of adjacent lineIds is a run of adjacent bands -
  // which is what the bars are built on. They are still passed explicitly
  // rather than re-derived from the index here: the mark has to sit on the
  // same lattice the route features were emitted on, whatever that lattice
  // turns out to be, and half-pitch centring means the index alone is not it.
  const markBundles: MarkBundle[] = segInfos.map((seg, segIdx) => {
    const ordered = [...seg.lineIds].sort((a, b) => slotFor(segIdx, a) - slotFor(segIdx, b));
    return {
      lineIds: ordered,
      chains: seg.chains,
      slots: ordered.map((id) => slotFor(segIdx, id)),
      slotsC: ordered.map((id) => collapsedFor(segIdx, id)),
    };
  });

  const consolidatedPills = new Map<string, Coord[]>();
  const markStations = stations.map((st) => {
    const modes = [...new Set([...st.served].map((id) => lines.get(id)!.mode))];
    return {
      id: st.id,
      coord: st.geometry.coordinates,
      served: st.served,
      name: st.props.name,
      rank: st.served.size
        ? stopRank(modes, st.served.size, /Hbf|Hauptbahnhof/.test(st.props.name))
        : 3,
    };
  });
  const markFrames = [
    { frame: 0 as const, frameName: 'compact' as const },
    { frame: 1 as const, frameName: 'expanded' as const },
  ].map(({ frame, frameName }) => ({
    frame,
    marks: buildStopMarks(markBundles, markStations, {
      tapers: curves,
      frame: frameName,
      onConsolidated: (id, coord) => {
        const list = consolidatedPills.get(id) ?? [];
        list.push(coord);
        consolidatedPills.set(id, list);
      },
    }),
  }));
  const marks = new Map<string, StopMark[]>();
  for (const { marks: frameMarks } of markFrames) {
    for (const [id, list] of frameMarks) {
      const existing = marks.get(id);
      if (existing) existing.push(...list);
      else marks.set(id, [...list]);
    }
  }

  const stationFeatures = stations.map((st) => {
    const served = [...st.served];
    const modes = [...new Set(served.map((id) => lines.get(id)!.mode))];
    const major = /Hbf|Hauptbahnhof/.test(st.props.name);
    return {
      type: 'Feature',
      geometry: st.geometry,
      properties: {
        id: st.id,
        name: st.props.name,
        // Retained for MOTIS stop matching in the journey planner.
        uic_ref: st.props.uic_ref ?? '',
        ifopt: st.props['ref:IFOPT'] ?? '',
        wikidata: st.props.wikidata ?? '',
        // Resolved against Transitous at build time; '' when unmatched, in
        // which case the departure board simply doesn't render - see
        // pipeline/stop-ids.ts.
        stopId: stopIds.get(st.id) ?? '',
        lines: served.join(','),
        lineCount: served.length,
        modes: modes.join(','),
        major: major ? 1 : 0,
        // A coach stop that is not also a station is a bus bay - a ZOB, an
        // airport forecourt, a motorway services. Worth drawing, but not at the
        // zoom where the map is showing the shape of the rail network, and not
        // labelled as loudly as a Hauptbahnhof.
        coachOnly: modes.length > 0 && modes.every((m) => m === 'coach') ? 1 : 0,
        // Which zoom this stop earns its mark at - see STOP_TIERS. It replaces
        // the `interchange` and `tramOnly` flags this used to carry, both of
        // which it subsumes. An unserved station is drawn at no zoom at all,
        // so the rank it gets is only somewhere for it to go.
        rank: served.length ? stopRank(modes, served.length, major) : 3,
        // Whether the mark is drawn across the bands or, failing that, on the
        // node. A station whose corridors are all further off than the snap
        // radius keeps the old dot there rather than vanishing - and so does
        // every coach stop, because a GTFS shape is not one of the bundles the
        // marks are measured on.
        pill: marks.has(st.id) ? 1 : 0,
        pillOffsetM:
          marks.get(st.id)?.length || consolidatedPills.has(st.id)
            ? Math.round(
                Math.min(
                  ...[
                    ...(marks.get(st.id) ?? []).map((mark) => mark.coord),
                    ...(consolidatedPills.get(st.id) ?? []),
                  ].map((coord) => metres(st.geometry.coordinates, coord)),
                ),
              )
            : -1,
      },
    };
  });

  const servedCount = stationFeatures.filter((f) => f.properties.lineCount > 0).length;
  console.log(`==> ${stationFeatures.length} stations (${servedCount} with at least one line)`);

  const byRank = new Map<number, number>();
  for (const f of stationFeatures) {
    if (!f.properties.lineCount) continue;
    byRank.set(f.properties.rank, (byRank.get(f.properties.rank) ?? 0) + 1);
  }
  const matchCityLabel = cityLabelMatcher(places);
  const markFeatures: {
    type: 'Feature';
    geometry: { type: 'Point'; coordinates: Coord };
    properties: {
      station: string;
      name: string;
      cityPop: number;
      cityIsCity: number;
      lines: string;
      span: number;
      mid: number;
      midC: number;
      spanC: number;
      frame: 0 | 1;
      bearing: number;
      rank: number;
      lineCount: number;
      major: number;
      coachOnly: number;
      primary: number;
    };
  }[] = [];
  for (const { frame, marks: frameMarks } of markFrames) {
    const frameFeatures = stationFeatures.flatMap((f) => {
      const city = matchCityLabel(f.properties.name, f.geometry.coordinates);
      if (!f.properties.lineCount) return [];
      const rank = f.properties.rank;

      // A station whose corridors are all further off than the snap radius - OSM
      // has the stop member and the track too far apart to be the same place -
      // still gets a mark, a one-band one on its own node. That is the dot every
      // stop used to be, so a data problem costs the mark's precision and never
      // the mark. `pill` on the station says which of the two happened.
      const list = frameMarks.get(String(f.properties.id)) ?? [
        {
          station: String(f.properties.id),
          coord: (f.geometry as { coordinates: Coord }).coordinates,
          bearing: 0,
          mid: 0,
          span: 1,
          midC: 0,
          spanC: 1,
          frame,
          lines: String(f.properties.lines).split(',').filter(Boolean),
        },
      ];
      if (!list.length) return [];

      // One name per station, on the widest of its bars - a junction has a mark
      // per corridor and would otherwise be labelled once per corridor too.
      const widest = list.reduce((a, b) => (b.span > a.span ? b : a));
      return list.map((m) => ({
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: m.coord },
        properties: {
          station: f.properties.id,
          name: f.properties.name,
          cityPop: city?.properties.population ?? -1,
          cityIsCity: city?.properties.place === 'city' ? 1 : 0,
          // The lines *this bar* covers, not the station's - so switching a mode
          // off takes away the bars that were only ever about that mode.
          lines: m.lines.join(','),
          span: m.span,
          mid: Number(m.mid.toFixed(3)),
          midC: Number(m.midC.toFixed(3)),
          spanC: m.spanC,
          frame,
          bearing: Number(m.bearing.toFixed(1)),
          rank,
          lineCount: f.properties.lineCount,
          major: f.properties.major,
          coachOnly: f.properties.coachOnly,
          primary: m === widest ? 1 : 0,
        },
      }));
    });
    const suppressedLabels = dedupePrimaryLabels(
      frameFeatures.map((f) => ({
        coord: f.geometry.coordinates,
        name: f.properties.name,
        rank: f.properties.rank,
        lineCount: f.properties.lineCount,
        span: f.properties.span,
        station: f.properties.station,
        get primary() {
          return f.properties.primary;
        },
        set primary(v: number) {
          f.properties.primary = v;
        },
      })),
    );
    if (suppressedLabels > 0) {
      console.log(`==> ${suppressedLabels} duplicate same-name station labels suppressed`);
    }
    markFeatures.push(...frameFeatures);
  }

  const orphans = servedCount - stationFeatures.filter((f) => f.properties.pill).length;
  const ranks = [...byRank]
    .sort((a, b) => a[0] - b[0])
    .map(([r, n]) => `rank ${r}: ${n}`)
    .join(', ');
  const expandedMarkCount = markFeatures.filter((f) => f.properties.frame === 1).length;
  console.log(
    `==> ${expandedMarkCount} station marks (${ranks}` +
      `${orphans ? `; ${orphans} off their corridor, marked on the node` : ''})`,
  );

  // The station list of every line, keyed by line id: the join key the
  // punctuality pipeline needs, since DB's delay feed names a station but has
  // no notion of which of the 22 lines called "S1" it belongs to (see
  // pipeline/punctuality.ts). Committed rather than left in .work/ so that
  // pipeline is a standalone run - it would otherwise need a 4 GB OSM extract
  // and a full rebuild just to learn which stations a line calls at.
  const lineStations = new Map<string, Set<string>>();
  for (const st of stations) {
    for (const id of st.served) {
      const names = lineStations.get(id);
      if (names) names.add(st.props.name);
      else lineStations.set(id, new Set([st.props.name]));
    }
  }

  // --- write ----------------------------------------------------------------
  const clippedTerminals = trimTerminalOverruns(features, markFrames[0].marks);
  console.log(`==> clipped ${clippedTerminals} route ends at their terminal stop marks`);
  await writeFeatures(`${OUT}/routes.geojsonl`, features);
  writeFileSync('public/line-bounds.json', JSON.stringify(lineBounds(features)));
  const servedStations = stationFeatures.filter((f) => f.properties.lineCount > 0);
  const stationIndex: StationIndexEntry[] = servedStations
    .map((f) => ({
      id: f.properties.id,
      name: f.properties.name,
      at: f.geometry.coordinates.map((value) => Math.round(value * 100000) / 100000) as [
        number,
        number,
      ],
      lines: f.properties.lines.split(','),
      uicRef: f.properties.uic_ref,
      stopId: f.properties.stopId,
      rank: f.properties.rank,
    }))
    .sort(compareStations);
  const stationFiles = encodeStations(stationIndex);
  writeFileSync(`public/${STATION_SEARCH_FILE}`, JSON.stringify(stationFiles.search));
  writeFileSync(`public/${STATION_DETAILS_FILE}`, JSON.stringify(stationFiles.details));
  // The same stations by line: an open line needs a few dozen of the 17,000.
  // Every line gets a file, so that a missing one is always a failed request.
  const stopsByLine = new Map<string, object[]>([...lines.keys()].map((id) => [id, []]));
  for (const { id, name, at, stopId, lines: calling } of stationIndex) {
    for (const line of calling) {
      stopsByLine.get(line)?.push({ id, name, at, stopId, lineCount: calling.length });
    }
  }

  // --- local & regional buses (separate bus.pmtiles + lazy bus-lines.json) --
  // Kept out of data/lines.json, stations-search.json and rail.pmtiles so
  // initial page load and rail tile budgets stay unchanged.
  const bus = readBusMeta();
  if (bus && bus.lines.length > 0) {
    const BUS_SNAP_M = 250;
    const callers = new Map<string, { ids: string[]; modes: Set<'bustrunk' | 'bus'> }>();
    for (const bl of bus.lines) {
      for (const sid of bl.stopIds) {
        let entry = callers.get(sid);
        if (!entry) {
          entry = { ids: [], modes: new Set() };
          callers.set(sid, entry);
        }
        entry.ids.push(bl.id);
        entry.modes.add(bl.mode);
      }
    }

    const resolvedBusStop = new Map<
      string,
      { id: string; name: string; at: [number, number]; stopId: string; lineCount: number }
    >();
    const busStopFeatures: object[] = [];
    let snapped = 0;
    let standalone = 0;

    for (const bs of bus.stops) {
      const calling = callers.get(bs.id);
      if (!calling) continue;
      const near = nearestStation([bs.lon, bs.lat], BUS_SNAP_M);
      if (near) {
        resolvedBusStop.set(bs.id, {
          id: near.id,
          name: near.props.name,
          at: near.geometry.coordinates.map((v) => Math.round(v * 100000) / 100000) as [
            number,
            number,
          ],
          stopId: stopIds.get(near.id) ?? '',
          lineCount: near.served.size + calling.ids.length,
        });
        snapped++;
        continue;
      }

      const id = `bus/${bs.id}`;
      const modes = [...calling.modes];
      busStopFeatures.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [bs.lon, bs.lat] },
        properties: {
          id,
          name: bs.name,
          lines: calling.ids.join(','),
          lineCount: calling.ids.length,
          modes: modes.join(','),
          rank: 4,
          primary: 1,
          frame: 0,
          span: 1,
          mid: 0,
          bearing: 0,
          major: 0,
          coachOnly: 0,
          stopId: '',
        },
      });
      resolvedBusStop.set(bs.id, {
        id,
        name: bs.name,
        at: [bs.lon, bs.lat],
        stopId: '',
        lineCount: calling.ids.length,
      });
      standalone++;
    }

    for (const bl of bus.lines) {
      const seen = new Set<string>();
      const list: object[] = [];
      for (const sid of bl.stopIds) {
        const st = resolvedBusStop.get(sid);
        if (!st || seen.has(st.id)) continue;
        seen.add(st.id);
        list.push(st);
      }
      stopsByLine.set(bl.id, list);
    }

    await writeFeatures(`${OUT}/bus-stops.geojsonl`, busStopFeatures);
    const busRegistry = bus.lines.map((l) => ({
      id: l.id,
      ref: l.ref,
      name: l.name,
      mode: l.mode,
      colour: l.colour,
      colourSource: l.colourSource,
      operator: l.operator,
      network: l.network,
      stops: l.stops,
      ways: l.ways,
      bbox: l.bbox,
    }));
    const busByMode = {
      bustrunk: busRegistry.filter((l) => l.mode === 'bustrunk').length,
      bus: busRegistry.filter((l) => l.mode === 'bus').length,
    };
    writeFileSync(
      'public/bus-lines.json',
      JSON.stringify({
        weekday: bus.weekday,
        counts: { lines: busRegistry.length, byMode: busByMode },
        lines: busRegistry,
      }),
    );
    console.log(
      `==> bus stops: ${snapped} snapped to rail stations, ${standalone} standalone -> ${OUT}/bus-stops.geojsonl`,
    );
  }

  writeLineFiles(
    'public/line-stations',
    [...stopsByLine].map(([id, stations]) => [id, { stations }]),
  );
  const stationsByZoom = new Map<number, typeof stationFeatures>();
  for (const station of servedStations) {
    const z = markTileZoom(station.properties.rank);
    const bucket = stationsByZoom.get(z) ?? [];
    bucket.push(station);
    stationsByZoom.set(z, bucket);
  }
  for (const [z, bucket] of stationsByZoom) {
    await writeFeatures(`${OUT}/stations-z${z}.geojsonl`, bucket);
  }

  // The marks go out one file per tier, keyed by the zoom that tier appears at,
  // because that zoom is the only thing tippecanoe will let us say per *pass*
  // and not per feature. A tram stop is then not merely hidden at z8, it is not
  // carried at z8 at all - which is what the per-feature `tippecanoe.minzoom`
  // stamp used to do, until it turned out to take the rest of the tile's marks
  // with it. See pipeline/tiles.sh for what happens to these files.
  const marksByZoom = new Map<number, typeof markFeatures>();
  for (const f of markFeatures) {
    const z = markTileZoom(f.properties.rank);
    const bucket = marksByZoom.get(z);
    if (bucket) bucket.push(f);
    else marksByZoom.set(z, [f]);
  }
  for (const [z, marks] of [...marksByZoom].sort((a, b) => a[0] - b[0])) {
    await writeFeatures(`${OUT}/${markTileFile(z)}`, marks);
    console.log(`==> ${marks.length} station marks from z${z}`);
  }

  // The committed registry: small, diffable, and the thing a human reviews when
  // a nightly rebuild changes something.
  const registry = [...lines.values()]
    .map((l) => ({
      id: l.id,
      ref: l.ref,
      name: l.name,
      mode: l.mode,
      colour: l.colour,
      colourSource: l.colourSource,
      operator: l.operator,
      network: l.network,
      stops: l.stopIds.size,
      ways: l.wayIds.length,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const byMode = Object.fromEntries(
    Object.keys(MODE_SPECS).map((m) => [m, registry.filter((l) => l.mode === m).length]),
  );
  // Coach is excluded from both halves: its colour comes from the operator's
  // feed, so counting it would move a statistic that is about how much of OSM
  // carries a `colour` tag.
  const fromOsm = registry.filter((l) => l.mode !== 'coach');
  const tagged = fromOsm.filter((l) => l.colourSource === 'osm').length;

  writeFileSync(
    `${DATA}/lines.json`,
    JSON.stringify(
      {
        region: active,
        regionName: region.name,
        counts: { lines: registry.length, stations: stationFeatures.length, byMode },
        colourCoverage: { osmTagged: tagged, total: fromOsm.length },
        lines: registry,
      },
      null,
      2,
    ) + '\n',
  );

  // One line per line id: the file is ~1 MB, and a rebuild that moves a single
  // route should show up in review as a single changed row, not a reflow.
  const stationLists = [...lineStations.keys()]
    .sort()
    .map((id) => `  ${JSON.stringify(id)}: ${JSON.stringify([...lineStations.get(id)!].sort())}`)
    .join(',\n');
  writeFileSync(`${DATA}/line-stations.json`, `{\n${stationLists}\n}\n`);

  console.log('==> by mode:', byMode);
  const pct = fromOsm.length ? Math.round((100 * tagged) / fromOsm.length) : 0;
  console.log(`==> OSM colour coverage: ${tagged}/${fromOsm.length} (${pct}%)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
