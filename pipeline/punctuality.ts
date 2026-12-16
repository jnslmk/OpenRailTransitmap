/**
 * Punctuality scores per line and per station, from Deutsche Bahn's published
 * delay record - the number the line detail panel shows when a rider selects
 * a line ("how often does this actually run on time, and where does it go
 * wrong").
 *
 * ## Source
 * `piebro/deutsche-bahn-data` on HuggingFace, the maintained successor to
 * Daniel Kriesel's 36C3 "BahnMining" dataset: it polls DB's Timetables and
 * StaDa APIs and publishes one Parquet file per month, CC BY 4.0 (attribute
 * Deutsche Bahn). Each row is one train at one station, with the planned and
 * the actually-announced arrival and departure time.
 *
 * ## Why this reads the files over the network, column by column
 * A rolling 12-month window is ~4.3 GB of Parquet, which is a silly thing to
 * download to compute six counters per station. But Parquet is columnar and
 * HuggingFace serves range requests, so `hyparquet` fetches only the byte
 * ranges of the columns actually named in `COLUMNS`, with no disk at all.
 * `PUNCTUALITY_CACHE=<dir>` reads downloaded `data-YYYY-MM.parquet` files
 * instead, for repeated runs while working on the join.
 *
 * ## Why it is not in the nightly pipeline
 * The upstream files are published monthly, so a nightly recompute would
 * re-read the same 1.5 GB for the same answer, off a free volunteer-adjacent
 * host. Instead this is a standalone `npm run build:punctuality` whose output
 * is committed at `data/punctuality.json`, the same shape as data/stop-ids.json:
 * CI never pushes (the workflow runs with `contents: read`), it just copies
 * the committed file into `public/`. A human re-runs it when a new month lands.
 *
 * ## The join, which is the actual hard part
 * DB's feed names a line ("S1") and a station ("Hannover Hbf"). The map has 22
 * different lines called S1. There is no network or operator field in the feed
 * to disambiguate with, so the station name *is* the disambiguator: a row for
 * S1 at Hannover Hbf belongs to the Hannover S1 and to no other. That is why
 * build.ts emits data/line-stations.json - see `buildIndex` below.
 *
 * ## Long-distance is a different join, not the same one widened
 * `line_number` is empty for every long-distance train_type except FLX, so
 * there is no ref to join on - `rowRef` returns '' for these rows. What they
 * do carry is the train number. data/train-lines.json (pipeline/train-lines.ts)
 * says which timetable line each number runs on, and some map lines are named
 * after a train number outright - see `buildLongDistanceIndex`.
 */

import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync } from 'node:fs';
import {
  asyncBufferFromFile,
  asyncBufferFromUrl,
  parquetMetadataAsync,
  parquetReadObjects,
  type AsyncBuffer,
} from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

import { namesEqual, namesMatch, normaliseName } from './stop-ids.ts';

// Alternative geographic descriptions for the same town.
const QUALIFIER_ALIASES = [{ base: 'muenster', qualifiers: ['b dieburg', 'hessen'] }];

// Platform and operator tags inside parentheses are not locations.
const NON_GEOGRAPHIC_QUALIFIER = /^(?:tief\w*|oben|s bahn|u|kvg|db|hzl|akn)$/;

// Real stops missing from the OSM line relation, keyed by line id. Keeping
// them explicit avoids suffix-matching a different town's station name.
const LINE_STATION_ALIASES: Record<string, string[]> = {
  'regional|kvv;tgo;vsb;vhb|re 2': ['Geisingen'],
  'regional||re 72': ['Aichstetten'],
};

// Preserve geographic qualifiers: stripping them makes distinct towns identical.
export function punctualityName(name: string): string {
  return normaliseName(name.replace(/\(([^)]+)\)/g, ' $1 '));
}

function punctualityNamesMatch(a: string, b: string): boolean {
  const na = punctualityName(a),
    nb = punctualityName(b);
  if (na === nb && na !== '') return true;
  // Unlike stop-ID resolution, this join has no distance check. Preserve
  // geographic qualifiers and compare them before using the looser matcher.
  const parts = (s: string) => {
    const rawQualifier = [...s.matchAll(/\(([^)]+)\)/g)].map((m) => normaliseName(m[1], true));
    const qualifier = rawQualifier.filter((q) => !NON_GEOGRAPHIC_QUALIFIER.test(q));
    return { qualifier, rawQualifier, base: normaliseName(s), full: normaliseName(s, true) };
  };
  const expand = (s: string) =>
    s
      .replace(/\bbrsg\b/g, 'breisgau')
      .replace(/\bweinstr\b/g, 'weinstrasse')
      .replace(/\boldb\b/g, 'oldenburg')
      .replace(/\b(?:westw|westerw|ww)\b/g, 'westerwald')
      .replace(/\b(?:kr|kreis)\b/g, '')
      .replace(/\b(?:b|bei)\b/g, '')
      .replace(/\b(?:an|am|der|den|im|in|a|d)\b/g, '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
  const compatible = (x: string, y: string) => {
    const left = expand(x),
      right = expand(y);
    return (
      left.length > 0 &&
      right.length > 0 &&
      left
        .slice(0, Math.min(left.length, right.length))
        .every((word, i) => word.startsWith(right[i]) || right[i].startsWith(word))
    );
  };
  const pa = parts(a),
    pb = parts(b);
  // The town's DB and OSM names use different, both valid, geographic
  // descriptions (near Dieburg versus the state of Hesse).
  const alias = QUALIFIER_ALIASES.some(
    ({ base, qualifiers }) =>
      pa.base === base &&
      pb.base === base &&
      qualifiers.some((q) => pa.qualifier.includes(q)) &&
      qualifiers.some((q) => pb.qualifier.includes(q)),
  );
  if (
    pa.qualifier.length &&
    pb.qualifier.length &&
    !alias &&
    !pa.qualifier.some((x) => pb.qualifier.some((y) => compatible(x, y)))
  )
    return false;
  const conflicts = (qualified: typeof pa, other: typeof pb) => {
    if (!qualified.qualifier.length || other.qualifier.length) return false;
    if (!other.base.startsWith(`${qualified.base} `)) return false;
    const tail = other.base.slice(qualified.base.length).trim();
    if (tail === 'hp') return false;
    return !qualified.qualifier.some((q) => compatible(q, tail));
  };
  if (conflicts(pa, pb) || conflicts(pb, pa)) return false;
  // A bare generic station word says nothing about which town it belongs to.
  if ((pa.full === 'bahnhof') !== (pb.full === 'bahnhof') && pa.full !== pb.full) {
    const generic = pa.full === 'bahnhof' ? pa : pb;
    const other = generic === pa ? pb : pa;
    if (generic.full === 'bahnhof' && other.full !== 'bahnhof') return false;
  }
  if (!!pa.qualifier.length !== !!pb.qualifier.length) {
    const qualified = pa.qualifier.length ? pa : pb;
    const other = pa.qualifier.length ? pb : pa;
    if (qualified.base !== other.base) {
      // A shorter qualified name cannot be stretched across a longer word that
      // merely ends in it ("Burg (Dithm)" / "Würzburg" in either orientation).
      // A "b"/"bei" qualifier marks the nearby-town disambiguation OSM uses for
      // a same-named smaller place, which existing matches rely on.
      if (
        other.base.endsWith(qualified.base) &&
        !other.base.endsWith(` ${qualified.base}`) &&
        !(qualified === pa && qualified.rawQualifier.some((q) => /^(?:b|bei)\s/.test(q)))
      )
        return false;
      // A filtered-out operator/platform qualifier does not make a different
      // base name safe ("Kahla (Thür)" -> "Kahl (KVG)").
      const operatorOnly = (p: typeof pa) => p.rawQualifier.length > 0 && p.qualifier.length === 0;
      if (operatorOnly(other)) {
        const mainStation = other.full === 'hauptbahnhof' || other.full.startsWith('hauptbahnhof ');
        const platformOnly = other.rawQualifier.every((q) => /^(?:tief\w*|oben|s bahn|u)$/.test(q));
        if (!mainStation || !platformOnly) return false;
      }
    }
  }
  return namesMatch(a.replace(/\bSt\b/gi, 'Sankt'), b.replace(/\bSt\b/gi, 'Sankt'));
}

function safeAmbiguousFuzzy(feed: string, candidate: string): boolean {
  const words = (s: string) =>
    normaliseName(s.replace(/\bSt\b/gi, 'Sankt'))
      .split(' ')
      .filter(Boolean);
  const source = words(feed);
  const target = words(candidate);
  return (
    source.length > 0 &&
    target.length > 0 &&
    (source[0] === target[0] ||
      (source.length > 1 &&
        !(target.length === 1 && /^(?:nord|sued|ost|west)$/.test(target[0])) &&
        source.slice(1).join(' ') === target.join(' ')))
  );
}

function bareHyphenRemainder(feed: string, candidate: string): boolean {
  if (!feed.includes('-') || feed.includes('(')) return false;
  const source = normaliseName(feed.replace(/\bSt\b/gi, 'Sankt'))
    .split(' ')
    .filter(Boolean);
  const target = normaliseName(candidate.replace(/\bSt\b/gi, 'Sankt'))
    .split(' ')
    .filter(Boolean);
  return (
    source.length > 1 &&
    target.length === 1 &&
    source[0] !== target[0] &&
    source.slice(1).join(' ') === target.join(' ')
  );
}

// A directional stop is not a different town, a different directional stop,
// or a townless Hbf.
function conflictsDirectionalStop(feed: string, candidate: string): boolean {
  const parenthesised = /\)\s+(nord|süd|ost|west)$/i.exec(feed);
  if (parenthesised) {
    const town = normaliseName(feed.replace(/\)\s+(nord|süd|ost|west)$/i, ')'));
    const name = normaliseName(candidate);
    return !name.startsWith(`${town} `) || !name.endsWith(` ${normaliseName(parenthesised[1])}`);
  }
  const direction = /\s+(nord|süd|ost|west)$/i.exec(feed);
  if (!direction) return false;
  const wanted = normaliseName(direction[1]);
  const tokens = (s: string) => normaliseName(s, true).split(' ').filter(Boolean);
  const sides = new Set(['nord', 'sued', 'ost', 'west']);
  const feedTokens = tokens(feed);
  const sourceBase = feedTokens.slice(0, -1).filter((t) => !sides.has(t));
  const candidateTokens = tokens(candidate);
  const last = candidateTokens[candidateTokens.length - 1];
  const candidateSide =
    last === 'nord' || last === 'sued' || last === 'ost' || last === 'west' ? last : null;
  if (candidateSide && candidateSide !== wanted) return true;
  if (candidateSide === wanted) return false;
  const overlap = candidateTokens.some((t) => t.length >= 3 && sourceBase.includes(t));
  if (overlap) return false;
  // A candidate whose only shared word is the direction suffix is not the
  // same stop ("Biberach Süd" vs "Südkreuz", "Neustadt Süd" vs "Hauptbahnhof Süd").
  return !candidateTokens.includes(wanted) || !candidateTokens.some((t) => t.length >= 3);
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DATA = 'data';
const OUT_PATH = `${DATA}/punctuality.json`;
const LINE_STATIONS_PATH = `${DATA}/line-stations.json`;
const REGISTRY_PATH = `${DATA}/lines.json`;
const TRAIN_LINES_PATH = `${DATA}/train-lines.json`;

const REPO = 'piebro/deutsche-bahn-data';
const TREE_URL = `https://huggingface.co/api/datasets/${REPO}/tree/main/monthly_processed_data`;
const FILE_URL = (month: string) =>
  `https://huggingface.co/datasets/${REPO}/resolve/main/monthly_processed_data/data-${month}.parquet`;

/** Rolling window, in monthly files, most recent first. */
const DEFAULT_MONTHS = 12;

/**
 * DB's own "pünktlich" threshold: under six minutes late counts as on time.
 * Using DB's line means the number here can be compared against the ones DB
 * publishes, rather than being a private definition nobody can check.
 */
export const ON_TIME_THRESHOLD_MIN = 6;

/**
 * The columns the join and the counters need, out of the twenty-three in the
 * file. Every name added here costs bandwidth on every row group of every
 * month. `train_number` is what long-distance is joined on.
 */
const COLUMNS = [
  'station_name',
  'line_number',
  'train_type',
  'train_number',
  'departure_is_canceled',
  'departure_planned_time',
  'departure_change_time',
] as const;

/**
 * Modes whose refs this can join ref-first, the way `buildIndex` below does
 * it. Tram/subway refs are bare numbers against an operator-abbreviated
 * `train_type`, which collides far too readily to attribute safely - that one
 * stays deferred. Long-distance used to be deferred for the same kind of
 * reason (no usable ref at all, not just a colliding one) but is scored
 * separately below, by train rather than by ref - see `buildLongDistanceIndex`
 * and `LONGDISTANCE_TRAIN_TYPES`.
 */
const SCORED_MODES = new Set(['regional', 'suburban']);

/** The registry mode long-distance lines are filed under. */
const LONGDISTANCE_MODE = 'longdistance';

/**
 * Feed spellings of `train_type` that name a long-distance product, i.e. rows
 * to group by train instead of joining on ref and station - everything else
 * takes that path (or is dropped there, for the modes this doesn't score).
 *
 * ICE/IC/EC obviously; ECE, EN, NJ, RJ, RJX and TGV are their Austrian, night
 * and cross-border siblings; FLX and WB (WESTbahn) are open-access
 * competitors.
 */
const LONGDISTANCE_TRAIN_TYPES = new Set([
  'ICE',
  'IC',
  'EC',
  'ECE',
  'EN',
  'RJ',
  'RJX',
  'NJ',
  'FLX',
  'TGV',
  'IR',
  'D',
  'WB',
]);

/**
 * A delay this large is a feed artefact (a stale change-time left on a row, a
 * clock problem), not a train. Dropping it keeps one bad row from swamping a
 * station's mean, which is otherwise measured in single-digit minutes.
 */
const MAX_PLAUSIBLE_DELAY_MIN = 24 * 60;

// ---------------------------------------------------------------------------
// Ref matching
// ---------------------------------------------------------------------------

/**
 * Line refs to a comparable form. Deliberately the same reduction the app
 * applies in src/main.ts `lineKey` - drop a trailing parenthetical, drop
 * spaces, lowercase - because a ref's spacing is tagged inconsistently even
 * within one network ("RB44" and "RB 45" in the same registry) and the feed
 * has its own spelling again.
 */
export function normaliseRef(raw: string): string {
  return raw
    .replace(/\s*\([^()]*\)\s*$/, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/**
 * Mode prefixes that may be recovered from `train_type` when `line_number` is
 * a bare number. `train_type` is *mostly* an operator abbreviation - the real
 * values include `CAN`, `BRB`, `TL`, `ag`, `NX`, `AVG`, `NBE`, `RSM`, `ENO`,
 * `ARV` - so it is only trusted when it happens to spell a mode and there is
 * nothing else to go on.
 */
const MODE_PREFIXES = new Set(['re', 'rb', 's', 'rs', 'mex', 'r']);

/**
 * The ref a feed row claims, or `''` when the row cannot name a line at all.
 *
 * `line_number` is usually already prefixed (`"S6"`, `"RB58"`), in which case
 * it is taken as-is. It is sometimes a bare number (`"6"`), which alone
 * matches nothing - `S6`, `RE6` and `RB6` all exist - so the mode prefix is
 * borrowed from `train_type` when `train_type` spells one. It is null for
 * long-distance, which is out of scope.
 */
export function rowRef(lineNumber: string | null, trainType: string | null): string {
  const line = normaliseRef(lineNumber ?? '');
  if (!line) return '';
  if (!/^\d+[a-z]?$/.test(line)) return line;
  const type = normaliseRef(trainType ?? '');
  return MODE_PREFIXES.has(type) ? type + line : '';
}

// ---------------------------------------------------------------------------
// The (ref, station) -> line index
// ---------------------------------------------------------------------------

export interface LineIndex {
  /**
   * The line a feed row belongs to, or `null` when no line claims that ref at
   * that station, or when more than one does and the row cannot be attributed
   * to either.
   */
  match(ref: string, stationName: string): string | null;
  /** Diagnostics for the run report; not part of the output file. */
  readonly stats: { hits: number; misses: number; ambiguous: number };
}

interface Candidate {
  id: string;
  /** Normalised station names, for the exact path. */
  exact: Set<string>;
  /** Raw station names, for the abbreviation-tolerant path. */
  raw: string[];
}

/**
 * Build the lookup a row goes through: ref -> the handful of map lines
 * carrying that ref -> the one whose station list contains the row's station.
 *
 * Both stages are needed. Ref alone is hopeless (132 of 285 regional refs are
 * shared, `RE7` alone by ten different lines); station alone is worse still.
 * Together they are near-unique, and where they are not - two lines with the
 * same ref genuinely calling at the same station - the row is dropped rather
 * than guessed at, because a wrong attribution silently corrupts a published
 * score in a way nothing downstream can detect.
 *
 * Results are memoised per `(ref, station name)` pair. The feed has a few
 * thousand distinct station names and the fuzzy fallback is a linear scan of a
 * line's stations, so without the memo the fallback would run tens of millions
 * of times over a 12-month window instead of once per distinct pair.
 */
export function buildIndex(
  lineStations: Record<string, string[]>,
  modeOf: (lineId: string) => string | undefined,
  refOf: (lineId: string) => string | undefined,
): LineIndex {
  const byRef = new Map<string, Candidate[]>();

  for (const [id, names] of Object.entries(lineStations)) {
    const mode = modeOf(id);
    if (!mode || !SCORED_MODES.has(mode)) continue;
    const ref = normaliseRef(refOf(id) ?? '');
    if (!ref) continue;
    const allNames = [...names, ...(LINE_STATION_ALIASES[id] ?? [])];
    const candidate: Candidate = {
      id,
      exact: new Set(allNames.map((n) => punctualityName(n)).filter(Boolean)),
      raw: allNames,
    };
    const bucket = byRef.get(ref);
    if (bucket) bucket.push(candidate);
    else byRef.set(ref, [candidate]);
  }

  // Bare names that appear with many different geographic qualifiers across
  // the network are standalone town names, not city-district suffixes: a
  // hyphenated "Halle-Neustadt" must not resolve to bare "Neustadt".
  const qualifiersByBase = new Map<string, Set<string>>();
  let stationNameCount = 0;
  for (const [id, names] of Object.entries(lineStations)) {
    const allNames = [...names, ...(LINE_STATION_ALIASES[id] ?? [])];
    stationNameCount += allNames.length;
    for (const name of allNames) {
      const match = /^([^(]+)\(([^)]+)\)/.exec(name);
      if (!match) continue;
      const base = normaliseName(match[1]);
      const qualifier = normaliseName(match[2], true);
      if (!base || !qualifier || NON_GEOGRAPHIC_QUALIFIER.test(qualifier)) continue;
      const set = qualifiersByBase.get(base) ?? new Set<string>();
      set.add(qualifier);
      qualifiersByBase.set(base, set);
    }
  }
  const ambiguousTownBases = new Set(
    [...qualifiersByBase].filter(([, set]) => set.size >= 3).map(([base]) => base),
  );
  // Synthetic unit-test indexes have no surrounding network to tell a city
  // district suffix from a standalone town, so fail closed there.
  const hasNetworkContext = stationNameCount >= 100;

  const memo = new Map<string, string | null>();
  const stats = { hits: 0, misses: 0, ambiguous: 0 };

  function resolve(ref: string, stationName: string): string | null {
    const candidates = byRef.get(ref);
    if (!candidates) return null;

    // Exact first, and if exactly one line claims the station exactly, that is
    // the answer even when a second line's fuzzy rule would also have fired -
    // an abbreviation match is a weaker claim than the name spelled out.
    const normalised = punctualityName(stationName);
    let matched: string | null = null;
    let count = 0;
    if (normalised) {
      for (const c of candidates) {
        if (c.exact.has(normalised)) {
          matched = c.id;
          count++;
        }
      }
      if (count === 1) return matched;
      if (count > 1) {
        stats.ambiguous++;
        return null;
      }
    }

    // Abbreviated qualifiers and platform suffixes can describe the same
    // station. Prefer these equal base names over broad substring matches.
    for (const c of candidates) {
      if (c.raw.some((n) => namesEqual(n, stationName) && punctualityNamesMatch(n, stationName))) {
        matched = c.id;
        count++;
      }
    }
    if (count === 1) return matched;
    if (count > 1) {
      stats.ambiguous++;
      return null;
    }

    for (const c of candidates) {
      if (
        c.raw.some(
          (n) => !conflictsDirectionalStop(stationName, n) && punctualityNamesMatch(n, stationName),
        )
      ) {
        matched = c.id;
        count++;
      }
    }
    if (count === 1) {
      const oldName = normaliseName(stationName);
      const oldExact = candidates.filter((c) => c.raw.some((n) => normaliseName(n) === oldName));
      const oldMatches = oldExact.length
        ? oldExact
        : candidates.filter((c) => c.raw.some((n) => namesMatch(n, stationName)));
      const winner = candidates.find((c) => c.id === matched)!;
      const matchingNames = winner.raw.filter(
        (n) => !conflictsDirectionalStop(stationName, n) && punctualityNamesMatch(n, stationName),
      );
      const risky = matchingNames.every((n) => {
        if (bareHyphenRemainder(stationName, n)) {
          const token = normaliseName(n).split(' ').filter(Boolean).join(' ');
          return !hasNetworkContext || ambiguousTownBases.has(token);
        }
        const direction = /\s+(nord|süd|ost|west)$/i.exec(stationName);
        if (!direction || /\)\s+(?:nord|süd|ost|west)$/i.test(stationName)) return false;
        const sides = new Set(['nord', 'sued', 'ost', 'west']);
        const bag = (s: string) =>
          normaliseName(s, true)
            .split(' ')
            .filter((t) => t && !sides.has(t));
        const sourceBase = bag(stationName);
        const candidateTokens = bag(n);
        return !candidateTokens.some((t) => t.length >= 3 && sourceBase.includes(t));
      });
      if (
        !risky &&
        ((oldMatches.length <= 1 && (!oldMatches.length || oldMatches[0].id === matched)) ||
          matchingNames.some((n) => safeAmbiguousFuzzy(stationName, n)))
      )
        return matched;
      stats.ambiguous++;
      return null;
    }
    if (count > 1) stats.ambiguous++;
    return null;
  }

  return {
    stats,
    match(ref, stationName) {
      const key = `${ref} ${stationName}`;
      let hit = memo.get(key);
      if (hit === undefined) {
        hit = resolve(ref, stationName);
        memo.set(key, hit);
      }
      if (hit) stats.hits++;
      else stats.misses++;
      return hit;
    },
  };
}

// ---------------------------------------------------------------------------
// Long-distance: join on the train
// ---------------------------------------------------------------------------

/** data/train-lines.json, written by pipeline/train-lines.ts. */
export interface TrainLines {
  source: string;
  attribution: string;
  /** The timetable year the train numbers belong to, inclusive. */
  validFrom: string;
  validTo: string;
  /** Per timetable line ("ICE 10"): its trains ("ICE 645") and stations. */
  lines: Record<string, { trains: string[]; stations: string[] }>;
}

/**
 * Share of a map line's stations the timetable line of the same name has to
 * serve. OSM route relations go stale: without this a renumbered line would
 * take over the record of whatever runs under its old number now.
 */
const MIN_LINE_OVERLAP = 0.5;
/** Stations a train has to share with a map line that names it by number. */
const MIN_TRAIN_OVERLAP = 2;

/**
 * Products whose refs can number a train ("EC 112", "NJ 40491") rather than a
 * line, and the feed `train_type`s that train can carry. Several EuroCity
 * trains run as Railjets in the feed.
 */
const TRAIN_NUMBER_TYPES: Record<string, string[]> = {
  EC: ['EC', 'ECE', 'RJ'],
  ECE: ['ECE'],
  EN: ['EN'],
  NJ: ['NJ'],
};
/** A line number is shared across these products: IC 77 and ICE 77 are one line. */
const LINE_NUMBER_PRODUCTS = ['ICE', 'IC', 'RJ', 'RJX'];
/** Map lines that are a whole operator, joined on its feed `train_type`. */
const OPERATOR_TYPES: Record<string, string> = { WESTbahn: 'WB' };

export interface LongDistanceTrain {
  type: string;
  number: string;
  /** The feed's `line_number`, which among long-distance only FlixTrain fills. */
  lineNumber: string | null;
  /** Whether these departures fall inside the train lines' timetable year. */
  inTimetable: boolean;
  /** Where the train called. */
  stations: Iterable<string>;
}

export interface LongDistanceIndex {
  /** Every map line these departures belong to; often none. */
  match(train: LongDistanceTrain): string[];
  /** How each map line that can be scored is joined, for the run report. */
  readonly joins: ReadonlyMap<string, string>;
}

/**
 * The feed names no line for a long-distance train, so the join goes through
 * the train itself. A map line is one of four things:
 *
 * - a timetable line ("ICE 10"), whose trains data/train-lines.json lists;
 * - a train number ("EC 112", "NJ 40491"), which the feed carries directly;
 * - a FlixTrain line ("FLX 10"), which the feed carries in `line_number`;
 * - an operator ("WESTbahn").
 *
 * A line that is none of these, or whose stations do not bear the join out,
 * gets no score. Stations alone never attribute a train: ICE lines share
 * corridors, and a stop set that fits one line usually fits several.
 */
export function buildLongDistanceIndex(
  lineStations: Record<string, string[]>,
  modeOf: (lineId: string) => string | undefined,
  refOf: (lineId: string) => string | undefined,
  trainLines: TrainLines,
): LongDistanceIndex {
  const stationSet = (names: Iterable<string>) =>
    new Set([...names].map(punctualityName).filter(Boolean));

  const byTrain = new Map<string, string[]>();
  const byNumber = new Map<string, { id: string; stations: Set<string> }[]>();
  const byFlix = new Map<string, string[]>();
  const byType = new Map<string, { id: string; stations: Set<string> }[]>();
  const joins = new Map<string, string>();
  const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };

  const longDistance = Object.entries(lineStations).filter(
    ([id]) => modeOf(id) === LONGDISTANCE_MODE,
  );
  const refs = new Set(longDistance.map(([id]) => refOf(id)));

  for (const [id, names] of longDistance) {
    const ref = refOf(id) ?? '';
    const stations = stationSet(names);
    const operator = OPERATOR_TYPES[ref];
    if (operator) {
      push(byType, operator, { id, stations });
      joins.set(id, `train type ${operator}`);
      continue;
    }
    const parts = /^(ICE|IC|EC|ECE|EN|NJ|RJ|RJX|FLX)\s*(\d+)$/.exec(ref);
    if (!parts) continue;
    const [, product, number] = parts;
    if (product === 'FLX') {
      push(byFlix, number, id);
      joins.set(id, `line number ${number}`);
      continue;
    }

    // Train numbers come in pairs, one per direction, and are mapped as such:
    // "EC 88" beside "EC 89" means two trains, even though a timetable line is
    // also called EC 89.
    const paired =
      product in TRAIN_NUMBER_TYPES &&
      [-1, 1].some((d) => refs.has(`${product} ${Number(number) + d}`));
    let named = paired ? [] : [`${product} ${number}`].filter((n) => trainLines.lines[n]);
    if (!named.length && !paired && LINE_NUMBER_PRODUCTS.includes(product)) {
      named = LINE_NUMBER_PRODUCTS.map((p) => `${p} ${number}`).filter((n) => trainLines.lines[n]);
    }
    if (named.length === 1) {
      const line = trainLines.lines[named[0]];
      const served = stationSet(line.stations);
      const shared = [...stations].filter((s) => served.has(s)).length;
      if (stations.size && shared >= stations.size * MIN_LINE_OVERLAP) {
        for (const train of line.trains) push(byTrain, train, id);
        joins.set(id, `timetable line ${named[0]}`);
        continue;
      }
    }
    for (const type of TRAIN_NUMBER_TYPES[product] ?? []) {
      push(byNumber, `${type} ${number}`, { id, stations });
      joins.set(id, `train number ${number}`);
    }
  }

  return {
    joins,
    match({ type, number, lineNumber, inTimetable, stations }) {
      const ids = new Set<string>();
      if (type === 'FLX') for (const id of byFlix.get(lineNumber ?? '') ?? []) ids.add(id);
      const called = stationSet(stations);
      const bornOut = (c: { stations: Set<string> }) =>
        [...called].filter((s) => c.stations.has(s)).length >= MIN_TRAIN_OVERLAP;
      for (const c of byType.get(type) ?? []) if (bornOut(c)) ids.add(c.id);
      if (inTimetable) {
        const train = `${type} ${number}`;
        for (const id of byTrain.get(train) ?? []) ids.add(id);
        for (const c of byNumber.get(train) ?? []) if (bornOut(c)) ids.add(c.id);
      }
      return [...ids];
    },
  };
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

/**
 * Delay buckets, as the lower bound of each. Per-minute to 20 because that is
 * where essentially all the mass is - measured over 1.1 M departures, 80% come
 * in under six minutes and 95% under sixteen - then coarsening through a tail
 * that runs to 291 minutes.
 *
 * A histogram rather than a running sum because departure delay is nothing
 * like a normal distribution and the moments of one describe it badly. The
 * measured shape is zero-inflated (30.4% at *exactly* zero) with a hard floor
 * at zero and a long right tail, so:
 *
 *   - the mean sits at the 70th percentile - it is worse than what 70% of
 *     departures actually experience, and reporting it as "typical" overstates
 *     the ordinary trip while understating the bad one;
 *   - the standard deviation describes symmetric spread that is not there. A
 *     normal curve fitted to the measured mean 3.91 and sd 7.76 would place
 *     31% of departures at a *negative* delay, which cannot happen.
 *
 * Percentiles do not have that problem, and a bucketed histogram yields them
 * (exactly, below 21 minutes) plus the shares the band bar draws, for a few
 * dozen integers per line. The full line-level histogram is published even
 * though the panel currently only draws four bands from it: it costs ~50 KB
 * across the whole file, and the alternative to already having it is another
 * 13-minute pass behind the rate limiter in `politeFetch`.
 */
export const BUCKET_EDGES = [
  ...Array.from({ length: 21 }, (_, i) => i), // 0..20, one bucket per minute
  21,
  31,
  46,
  61,
  91, // 21-30, 31-45, 46-60, 61-90, 91+
];

/** The bucket a whole-minute delay falls in. */
export function bucketOf(delayMin: number): number {
  const min = Math.max(0, Math.floor(delayMin));
  if (min <= 20) return min;
  if (min <= 30) return 21;
  if (min <= 45) return 22;
  if (min <= 60) return 23;
  if (min <= 90) return 24;
  return 25;
}

/**
 * The p-th percentile of a bucketed delay histogram, in whole minutes.
 *
 * Below 21 minutes every bucket is one minute wide, so the answer is exact -
 * which covers the median and, for all but the worst lines, the 90th
 * percentile too. Above that a bucket's departures are assumed spread evenly
 * across the minutes it spans, which is the standard reading of a histogram
 * and errs by at most half a bucket. The open-ended top bucket has no upper
 * edge to interpolate towards, so it reports its own lower bound and the UI
 * renders that as "91+".
 */
export function quantile(hist: readonly number[], p: number): number {
  const total = hist.reduce((a, b) => a + b, 0);
  if (!total) return 0;
  const target = p * total;
  let cum = 0;
  for (let i = 0; i < hist.length; i++) {
    const next = cum + hist[i];
    if (next >= target) {
      const lo = BUCKET_EDGES[i];
      const hi = i + 1 < BUCKET_EDGES.length ? BUCKET_EDGES[i + 1] - 1 : lo;
      if (hi <= lo) return lo;
      return Math.round(lo + ((target - cum) / hist[i]) * (hi - lo));
    }
    cum = next;
  }
  return BUCKET_EDGES[BUCKET_EDGES.length - 1];
}

interface Counters {
  /** Scheduled departures observed, cancellations included. */
  n: number;
  cancelled: number;
  /** Departures that ran, by delay bucket - see BUCKET_EDGES. */
  hist: number[];
}

const zero = (): Counters => ({
  n: 0,
  cancelled: 0,
  hist: new Array<number>(BUCKET_EDGES.length).fill(0),
});

export type TimeOfDayBand = 'night' | 'morning' | 'midday' | 'afternoon' | 'evening';

export const TIME_OF_DAY_BANDS: readonly TimeOfDayBand[] = [
  'night',
  'morning',
  'midday',
  'afternoon',
  'evening',
];

const BERLIN_TEMPORAL_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  weekday: 'short',
  hour: '2-digit',
  hourCycle: 'h23',
});

const WEEKDAY_INDEX: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

function berlinTemporalParts(date: Date): { hour: number; dow: number } {
  const parts = BERLIN_TEMPORAL_FMT.formatToParts(date);
  let hour = 0;
  let dow = 0;
  for (const part of parts) {
    if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'weekday') dow = WEEKDAY_INDEX[part.value] ?? 0;
  }
  return { hour, dow };
}

/** Berlin-local time-of-day band for a departure timestamp. */
export function timeOfDayBand(date: Date): TimeOfDayBand {
  const { hour } = berlinTemporalParts(date);
  if (hour < 6) return 'night';
  if (hour < 10) return 'morning';
  if (hour < 15) return 'midday';
  if (hour < 20) return 'afternoon';
  return 'evening';
}

/** Berlin-local day of week where 0 = Mon, ..., 6 = Sun. */
export function berlinDayOfWeek(date: Date): number {
  return berlinTemporalParts(date).dow;
}

/** What a rider is actually asking: the ordinary trip, and the bad one. */
export interface StationScore {
  onTime: number;
  /** Median delay in whole minutes - the "typical" figure. */
  median: number;
  /** 90th percentile: one departure in ten is at least this late. */
  p90: number;
  /** Scheduled departures observed, cancellations included. */
  n: number;
}
export interface LineScore {
  aggregate: StationScore & { cancelRate: number };
  /** Counts per BUCKET_EDGES bucket, over the departures that ran. */
  hist: number[];
  stations: Record<string, StationScore>;
  byTimeOfDay?: Partial<Record<TimeOfDayBand, StationScore>>;
  byDayOfWeek?: Record<string, StationScore>;
}
export interface PunctualityFile {
  generated: string;
  source: string;
  attribution: string;
  window: { from: string; to: string; months: number };
  onTimeThresholdMin: number;
  bucketEdges: number[];
  lines: Record<string, LineScore>;
  byTimeOfDay?: Partial<Record<TimeOfDayBand, StationScore>>;
  byDayOfWeek?: Record<string, StationScore>;
}

/**
 * Running counters per line and per `(line, station)`.
 *
 * Cancellations are counted in `n` but excluded from the delay histogram: a
 * train that never ran has no departure delay, and folding it in as either
 * "late" or "on time" would misreport it either way. So `cancelRate` is over
 * all scheduled departures and everything else is over the ones that actually
 * ran, which is also how DB reports its own.
 */
export class Aggregator {
  private readonly lines = new Map<string, Counters>();
  private readonly stations = new Map<string, Map<string, Counters>>();
  private readonly lineByTod = new Map<string, Map<TimeOfDayBand, Counters>>();
  private readonly lineByDow = new Map<string, Map<number, Counters>>();
  private readonly networkByTod = new Map<TimeOfDayBand, Counters>();
  private readonly networkByDow = new Map<number, Counters>();

  private static bump(c: Counters, bucket: number, cancelled: boolean) {
    c.n++;
    if (cancelled) c.cancelled++;
    else c.hist[bucket]++;
  }

  add(lineId: string, station: string, delayMin: number, cancelled: boolean, plannedTime?: Date) {
    let line = this.lines.get(lineId);
    if (!line) {
      line = zero();
      this.lines.set(lineId, line);
    }

    let perStation = this.stations.get(lineId);
    if (!perStation) {
      perStation = new Map();
      this.stations.set(lineId, perStation);
    }
    let atStation = perStation.get(station);
    if (!atStation) {
      atStation = zero();
      perStation.set(station, atStation);
    }

    const bucket = cancelled ? -1 : bucketOf(delayMin);
    Aggregator.bump(line, bucket, cancelled);
    Aggregator.bump(atStation, bucket, cancelled);

    if (plannedTime && !Number.isNaN(plannedTime.getTime())) {
      const { hour, dow } = berlinTemporalParts(plannedTime);
      const tod: TimeOfDayBand =
        hour < 6
          ? 'night'
          : hour < 10
            ? 'morning'
            : hour < 15
              ? 'midday'
              : hour < 20
                ? 'afternoon'
                : 'evening';

      let lTod = this.lineByTod.get(lineId);
      if (!lTod) {
        lTod = new Map();
        this.lineByTod.set(lineId, lTod);
      }
      let lt = lTod.get(tod);
      if (!lt) {
        lt = zero();
        lTod.set(tod, lt);
      }
      Aggregator.bump(lt, bucket, cancelled);

      let lDow = this.lineByDow.get(lineId);
      if (!lDow) {
        lDow = new Map();
        this.lineByDow.set(lineId, lDow);
      }
      let ld = lDow.get(dow);
      if (!ld) {
        ld = zero();
        lDow.set(dow, ld);
      }
      Aggregator.bump(ld, bucket, cancelled);

      let nt = this.networkByTod.get(tod);
      if (!nt) {
        nt = zero();
        this.networkByTod.set(tod, nt);
      }
      Aggregator.bump(nt, bucket, cancelled);

      let nd = this.networkByDow.get(dow);
      if (!nd) {
        nd = zero();
        this.networkByDow.set(dow, nd);
      }
      Aggregator.bump(nd, bucket, cancelled);
    }
  }

  /**
   * A station seen only a handful of times over a year is a mis-join or a
   * rail-replacement oddity, not a service pattern, and a "0% on time (n=2)"
   * row would be read as a finding. Below this it is dropped from the
   * breakdown; it stays in the line aggregate, where it is one row in
   * thousands and cannot mislead.
   */
  static readonly MIN_STATION_SAMPLES = 100;

  /**
   * And a station must be somewhere the line actually *calls*, not somewhere
   * it has occasionally been sent. The breakdown is read as a ranking, so its
   * top row is the strongest claim the panel makes - and the thinnest samples
   * land there by construction, because a handful of diverted runs are late
   * almost by definition.
   *
   * Measured on the 12-month window, 78 of 730 lines had their worst-ranked
   * station drawn from under a tenth of that line's typical sample: RE 1 (RRX)
   * was "worst at Köln Süd, 23% on time" on **39** departures against 11,014
   * per station elsewhere. That is a true statement about 39 diversions and a
   * false one about the line.
   *
   * A flat floor cannot separate the two, because what counts as thin depends
   * on the line: 300 departures is noise on an S-Bahn and a full year of
   * service on a rural branch. So the floor is relative to the line's *median*
   * station - median, not mean, so a cluster of diversion stops cannot drag
   * the bar down to admit itself. At a tenth, a station served by even one
   * train in ten survives; the measured effect is to drop 4.6% of station
   * rows, empty exactly one line's breakdown, and remove all 78 bad top rows.
   * Raising the flat floor alone to 200 fixes only 33 of them.
   */
  static readonly MIN_STATION_SHARE = 0.1;
  /** Same argument one level up: a line this thinly seen is not reportable. */
  static readonly MIN_LINE_SAMPLES = 200;
  /** Minimum departures in a time-of-day or day-of-week bucket before publishing it. */
  static readonly MIN_TEMPORAL_SAMPLES = 30;

  /**
   * A station where *every* departure came in at exactly zero delay is not a
   * perfectly punctual station - it is a station DB publishes no realtime for,
   * so the change time is only ever the planned time echoed back. Observed at
   * Waldshut on the border, where the Swiss S27 and S36 scored 1.00 on-time
   * across 569 departures with no departure ever moving by a minute, while
   * still reporting cancellations.
   *
   * Publishing it would put a fabricated 100% at the top of a breakdown that
   * riders read as a ranking, so it is dropped instead - silence is the honest
   * answer for a station nobody measures. A genuinely punctual line still
   * records the odd late minute (rural RB 60 at Rottenbach) and is kept.
   */
  private static hasRealtime(c: Counters): boolean {
    return c.hist[0] < c.n - c.cancelled;
  }

  private static score(c: Counters): StationScore {
    const ran = c.n - c.cancelled;
    // Every bucket below the six-minute threshold, i.e. buckets 0..5, which
    // are one minute wide each - so this stays exact rather than interpolated.
    let onTime = 0;
    for (let i = 0; i < ON_TIME_THRESHOLD_MIN; i++) onTime += c.hist[i];
    return {
      onTime: round(onTime / ran, 3),
      median: quantile(c.hist, 0.5),
      p90: quantile(c.hist, 0.9),
      n: c.n,
    };
  }

  private static scoreTimeOfDay(
    map: Map<TimeOfDayBand, Counters> | undefined,
  ): Partial<Record<TimeOfDayBand, StationScore>> | undefined {
    if (!map) return undefined;
    const out: Partial<Record<TimeOfDayBand, StationScore>> = {};
    let count = 0;
    for (const band of TIME_OF_DAY_BANDS) {
      const c = map.get(band);
      if (!c || c.n < Aggregator.MIN_TEMPORAL_SAMPLES) continue;
      if (c.n - c.cancelled <= 0 || !Aggregator.hasRealtime(c)) continue;
      out[band] = Aggregator.score(c);
      count++;
    }
    return count > 0 ? out : undefined;
  }

  private static scoreDayOfWeek(
    map: Map<number, Counters> | undefined,
  ): Record<string, StationScore> | undefined {
    if (!map) return undefined;
    const out: Record<string, StationScore> = {};
    let count = 0;
    for (let dow = 0; dow < 7; dow++) {
      const c = map.get(dow);
      if (!c || c.n < Aggregator.MIN_TEMPORAL_SAMPLES) continue;
      if (c.n - c.cancelled <= 0 || !Aggregator.hasRealtime(c)) continue;
      out[String(dow)] = Aggregator.score(c);
      count++;
    }
    return count > 0 ? out : undefined;
  }

  networkTemporal(): {
    byTimeOfDay?: Partial<Record<TimeOfDayBand, StationScore>>;
    byDayOfWeek?: Record<string, StationScore>;
  } {
    const byTimeOfDay = Aggregator.scoreTimeOfDay(this.networkByTod);
    const byDayOfWeek = Aggregator.scoreDayOfWeek(this.networkByDow);
    return {
      ...(byTimeOfDay ? { byTimeOfDay } : {}),
      ...(byDayOfWeek ? { byDayOfWeek } : {}),
    };
  }

  result(): Record<string, LineScore> {
    const out: Record<string, LineScore> = {};
    for (const [id, line] of [...this.lines].sort(([a], [b]) => a.localeCompare(b))) {
      if (line.n < Aggregator.MIN_LINE_SAMPLES) continue;
      const ran = line.n - line.cancelled;
      if (!ran || !Aggregator.hasRealtime(line)) continue;

      const stations: Record<string, StationScore> = {};
      const perStation = this.stations.get(id)!;
      const reportable = [...perStation.entries()].filter(
        ([, c]) => c.n - c.cancelled > 0 && Aggregator.hasRealtime(c),
      );
      const floor = Math.max(
        Aggregator.MIN_STATION_SAMPLES,
        medianOf(reportable.map(([, c]) => c.n)) * Aggregator.MIN_STATION_SHARE,
      );
      for (const [name, c] of reportable.sort(([a], [b]) => a.localeCompare(b))) {
        if (c.n < floor) continue;
        stations[name] = Aggregator.score(c);
      }

      const byTimeOfDay = Aggregator.scoreTimeOfDay(this.lineByTod.get(id));
      const byDayOfWeek = Aggregator.scoreDayOfWeek(this.lineByDow.get(id));

      out[id] = {
        aggregate: { ...Aggregator.score(line), cancelRate: round(line.cancelled / line.n, 4) },
        hist: line.hist,
        stations,
        ...(byTimeOfDay ? { byTimeOfDay } : {}),
        ...(byDayOfWeek ? { byDayOfWeek } : {}),
      };
    }
    return out;
  }
}

/** The middle value, or 0 for an empty list. */
function medianOf(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/**
 * Departure delay in minutes, or `null` when the row is not a departure at
 * all - the last stop of a run has an arrival and no planned departure.
 *
 * Computed from the two explicit timestamps rather than from the feed's own
 * `delay_in_min`, whose documentation never says whether it means arrival or
 * departure. (Sampled against 2026-07 it does turn out to be the departure
 * delay, differing from the arrival delay on the same row - but "it matched
 * on the day someone checked" is a weaker guarantee than reading the columns
 * that say what they are.) A row with no change time was never re-announced,
 * which is the feed's way of saying it left as planned.
 *
 * Early departures clamp to zero: they are a rounding artefact of a
 * minute-resolution feed, and letting them net off real lateness would pull a
 * line's mean delay towards a punctuality it does not have.
 */
export function departureDelayMin(
  planned: Date | null | undefined,
  changed: Date | null | undefined,
): number | null {
  if (!planned) return null;
  if (!changed) return 0;
  const minutes = (changed.getTime() - planned.getTime()) / 60000;
  if (!Number.isFinite(minutes) || Math.abs(minutes) > MAX_PLAUSIBLE_DELAY_MIN) return null;
  return Math.max(0, minutes);
}

// ---------------------------------------------------------------------------
// Reading the monthly files
// ---------------------------------------------------------------------------

/**
 * A 12-month window is ~8,300 range requests (six column chunks per row group,
 * 115 groups per monthly file), and HuggingFace meters exactly that: an
 * unthrottled first attempt got six months in before every request came back
 * 429 and the whole pass died, twenty minutes of work discarded.
 *
 * It is metered openly, which is what makes this tractable - every response
 * carries the budget and the clock:
 *
 *     ratelimit-policy: "fixed window";"resolvers";q=3000;w=300
 *     ratelimit: "resolvers";r=0;t=52
 *
 * 3,000 requests per 300 seconds, `r` left in this window, `t` seconds until
 * it resets. So rather than discovering the limit by being refused, this reads
 * `r` off every response and parks *all* workers until the window turns over
 * once the allowance runs low - a 12-month pass needs about three windows and
 * spends most of its wall clock waiting for them, which is the honest price of
 * the data and far better than being cut off mid-run.
 *
 * A 429 is still handled (another process on the same IP, a policy change),
 * and there `t` is the only thing worth waiting for: blind exponential backoff
 * capped out at 31 s against a window that had 52 s left to run, which is
 * precisely how the second attempt died.
 *
 * `HF_TOKEN` raises the ceiling - HuggingFace's own advice in the 429 body -
 * and is used when set. Nothing here needs it; it just makes the run shorter.
 */
const MAX_ATTEMPTS = 8;
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

/**
 * Requests still in flight when the allowance is read, plus a margin. Stopping
 * with a few left unspent costs nothing; overshooting costs the 429 this
 * exists to avoid.
 */
const RATE_LIMIT_RESERVE = 50;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Shared across workers: the wall-clock time before which nobody may fetch. */
let rateGateUntil = 0;

/** Seconds until the current window resets, from a `ratelimit` header. */
function resetIn(res: Response): number | null {
  const header = res.headers.get('ratelimit');
  if (!header) return null;
  const remaining = Number(/[;\s]r=(\d+)/.exec(header)?.[1]);
  const reset = Number(/[;\s]t=(\d+)/.exec(header)?.[1]);
  if (!Number.isFinite(remaining) || !Number.isFinite(reset)) return null;
  return remaining <= RATE_LIMIT_RESERVE ? reset : null;
}

export async function politeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  // Only Hugging Face gets the token: this helper also fetches from third parties.
  const url = new URL(input instanceof Request ? input.url : input);
  const token = url.hostname === 'huggingface.co' ? process.env.HF_TOKEN : undefined;
  const authed: RequestInit | undefined = token
    ? {
        ...init,
        headers: new Headers({
          ...headersToObject(init?.headers),
          authorization: `Bearer ${token}`,
        }),
      }
    : init;

  let blindWait = 1000;
  for (let attempt = 1; ; attempt++) {
    const hold = rateGateUntil - Date.now();
    if (hold > 0) await sleep(hold);

    let res: Response;
    try {
      res = await fetch(input, authed);
    } catch (err) {
      // A dropped connection is the same situation as a 503 from here.
      if (attempt >= MAX_ATTEMPTS) throw err;
      await sleep(blindWait);
      blindWait *= 2;
      continue;
    }

    const reset = resetIn(res);
    if (reset !== null) {
      // +1 s so the next request lands after the window has actually turned
      // over rather than on the boundary the server rounds the other way.
      rateGateUntil = Math.max(rateGateUntil, Date.now() + (reset + 1) * 1000);
    }
    if (!RETRY_STATUS.has(res.status) || attempt >= MAX_ATTEMPTS) return res;
    if (reset === null) {
      await sleep(blindWait);
      blindWait *= 2;
    }
  }
}

function headersToObject(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) return {};
  return Object.fromEntries(new Headers(headers).entries());
}

/** Months present upstream, oldest first, as `YYYY-MM`. */
export async function listMonths(fetchImpl: typeof fetch = politeFetch): Promise<string[]> {
  const res = await fetchImpl(TREE_URL);
  if (!res.ok) throw new Error(`HuggingFace listing failed: HTTP ${res.status}`);
  const tree = (await res.json()) as { type: string; path: string }[];
  return tree
    .filter((e) => e.type === 'file')
    .map((e) => /data-(\d{4}-\d{2})\.parquet$/.exec(e.path)?.[1])
    .filter((m): m is string => !!m)
    .sort();
}

interface Row {
  station_name: string | null;
  line_number: string | null;
  train_type: string | null;
  train_number: string | null;
  departure_is_canceled: boolean | null;
  departure_planned_time: Date | null;
  departure_change_time: Date | null;
}

/** One buffered long-distance row, held until its train's stops are known. */
interface TrainRow {
  station: string;
  delay: number | null;
  cancelled: boolean;
  plannedTime: Date | null;
}

/**
 * One monthly file, from `PUNCTUALITY_CACHE` if it holds a copy, else over
 * the network a range at a time.
 */
export async function openMonth(month: string): Promise<AsyncBuffer> {
  const dir = process.env.PUNCTUALITY_CACHE;
  const path = dir ? `${dir}/data-${month}.parquet` : '';
  if (path && existsSync(path)) return asyncBufferFromFile(path);
  return asyncBufferFromUrl({ url: FILE_URL(month), fetch: politeFetch });
}

/**
 * Read one monthly file into the aggregator, one row group at a time.
 *
 * Row-group at a time is what keeps this in a normal heap: a monthly file is
 * 14 M rows and the whole window is ~170 M, but a group is ~123 k rows and is
 * discarded before the next is fetched. `CONCURRENCY` groups are in flight at
 * once so the next fetch overlaps the current decode - the aggregator itself
 * needs no locking, since `await` only yields between whole groups.
 *
 * Long-distance rows are the exception to "discarded before the next group": a
 * train's stops are scattered across the whole file, and a train number is only
 * borne out by the stations it called at. Those rows - under 2% of the file -
 * are buffered by train and matched once, after the loop below.
 */
async function readMonth(
  month: string,
  index: LineIndex,
  ldIndex: LongDistanceIndex,
  timetable: { validFrom: string; validTo: string },
  agg: Aggregator,
): Promise<number> {
  // Deliberately modest. The rate limit is on request *count*, not on how many
  // are in flight, so parallelism cannot buy more throughput than the window
  // allows - all it can do is spend the allowance in a burst and arrive at the
  // wall sooner. Two is enough to keep a fetch overlapping the decode.
  const CONCURRENCY = 2;
  const file = await openMonth(month);
  const metadata = await parquetMetadataAsync(file);

  const groups: { start: number; end: number }[] = [];
  let offset = 0;
  for (const rg of metadata.row_groups) {
    const rows = Number(rg.num_rows);
    groups.push({ start: offset, end: offset + rows });
    offset += rows;
  }

  let used = 0;
  const trains = new Map<string, { train: LongDistanceTrain; rows: TrainRow[] }>();
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < groups.length; i = next++) {
      const rows = (await parquetReadObjects({
        file,
        metadata,
        compressors,
        columns: COLUMNS as unknown as string[],
        rowStart: groups[i].start,
        rowEnd: groups[i].end,
      })) as unknown as Row[];

      for (const row of rows) {
        const station = row.station_name;
        if (!station) continue;

        if (row.train_type && LONGDISTANCE_TRAIN_TYPES.has(row.train_type)) {
          const planned = row.departure_planned_time;
          if (!planned || !row.train_number) continue;
          // Planned times are German wall-clock time stored without a zone.
          const day = planned.toISOString().slice(0, 10);
          const inTimetable = day >= timetable.validFrom && day <= timetable.validTo;
          const key = `${row.train_type}|${row.train_number}|${row.line_number}|${inTimetable}`;
          let train = trains.get(key);
          if (!train) {
            train = {
              train: {
                type: row.train_type,
                number: row.train_number,
                lineNumber: row.line_number,
                inTimetable,
                stations: new Set<string>(),
              },
              rows: [],
            };
            trains.set(key, train);
          }
          (train.train.stations as Set<string>).add(station);
          train.rows.push({
            station,
            delay: departureDelayMin(planned, row.departure_change_time),
            cancelled: row.departure_is_canceled === true,
            plannedTime: planned,
          });
          continue;
        }

        const ref = rowRef(row.line_number, row.train_type);
        if (!ref) continue;
        const delay = departureDelayMin(row.departure_planned_time, row.departure_change_time);
        if (delay === null) continue;
        const lineId = index.match(ref, station);
        if (!lineId) continue;
        agg.add(
          lineId,
          station,
          delay,
          row.departure_is_canceled === true,
          row.departure_planned_time ?? undefined,
        );
        used++;
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // Every group is in by now, so every train's stops are all accounted for.
  // Departures go to each line that claims the train: a map line can name a
  // whole line ("EC 62") or one train on it ("EC 115").
  for (const { train, rows } of trains.values()) {
    for (const lineId of ldIndex.match(train)) {
      for (const r of rows) {
        if (r.delay === null) continue;
        agg.add(lineId, r.station, r.delay, r.cancelled, r.plannedTime ?? undefined);
        used++;
      }
    }
  }

  return used;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * `PUNCTUALITY_MONTHS` shortens the window for a development run - one month
 * is ~128 MB and a couple of minutes, against ~1.5 GB for the real twelve.
 */
function envMonths(): number {
  const raw = process.env.PUNCTUALITY_MONTHS;
  if (!raw) return DEFAULT_MONTHS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`PUNCTUALITY_MONTHS must be a positive integer, got "${raw}"`);
  }
  return n;
}

function save(file: PunctualityFile) {
  // Write-then-rename, as in stop-ids.ts: an interrupted run must not leave a
  // half-written file where the committed one was.
  const tmp = `${OUT_PATH}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n');
    renameSync(tmp, OUT_PATH);
  } catch (err) {
    if (existsSync(tmp)) unlinkSync(tmp);
    throw err;
  }
}

async function main() {
  if (!existsSync(LINE_STATIONS_PATH)) {
    throw new Error(`${LINE_STATIONS_PATH} is missing - run \`npm run build:data\` first`);
  }
  const lineStations = JSON.parse(readFileSync(LINE_STATIONS_PATH, 'utf8')) as Record<
    string,
    string[]
  >;
  const registry = JSON.parse(readFileSync(REGISTRY_PATH, 'utf8')) as {
    lines: { id: string; ref: string; mode: string }[];
  };
  const byId = new Map(registry.lines.map((l) => [l.id, l]));
  const index = buildIndex(
    lineStations,
    (id) => byId.get(id)?.mode,
    (id) => byId.get(id)?.ref,
  );
  const trainLines = JSON.parse(readFileSync(TRAIN_LINES_PATH, 'utf8')) as TrainLines;
  const ldIndex = buildLongDistanceIndex(
    lineStations,
    (id) => byId.get(id)?.mode,
    (id) => byId.get(id)?.ref,
    trainLines,
  );

  const months = (await listMonths()).slice(-envMonths());
  if (!months.length) throw new Error('no monthly files found upstream');
  console.log(`==> window: ${months[0]} .. ${months[months.length - 1]} (${months.length} months)`);

  const agg = new Aggregator();
  for (const month of months) {
    const started = Date.now();
    const used = await readMonth(month, index, ldIndex, trainLines, agg);
    console.log(
      `==> ${month}: ${used} departures matched in ${((Date.now() - started) / 1000).toFixed(0)}s`,
    );
  }

  const s = index.stats;
  const total = s.hits + s.misses;
  console.log(
    `==> join: ${s.hits}/${total} rows attributed (${Math.round((100 * s.hits) / (total || 1))}%), ` +
      `${s.ambiguous} distinct (ref, station) pairs left ambiguous`,
  );

  console.log(`==> long-distance: ${ldIndex.joins.size} lines have a train to join on`);

  const lines = agg.result();
  save({
    generated: new Date().toISOString().slice(0, 10),
    source: `https://huggingface.co/datasets/${REPO}`,
    attribution: `Delay data: Deutsche Bahn, via piebro/deutsche-bahn-data (CC BY 4.0). ${trainLines.attribution}`,
    window: { from: months[0], to: months[months.length - 1], months: months.length },
    onTimeThresholdMin: ON_TIME_THRESHOLD_MIN,
    bucketEdges: BUCKET_EDGES,
    lines,
    ...agg.networkTemporal(),
  });

  const scored = Object.keys(lines).length;
  const scoreable = registry.lines.filter(
    (l) => SCORED_MODES.has(l.mode) || l.mode === LONGDISTANCE_MODE,
  ).length;
  console.log(
    `==> ${scored}/${scoreable} regional, suburban and long-distance lines scored -> ${OUT_PATH}`,
  );
}

// Only when run directly; importing this from a test must not start a 1.5 GB
// download.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
