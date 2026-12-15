/**
 * Which operators are drawn, and how that survives a link.
 *
 * The mode legend can carry its filter as "the modes that are on", because
 * there are six of them and every one has a row. Operators are a different
 * shape: getting on for three hundred companies run something in the data and
 * a dozen or so are in view at a time, so a reader who switches one off cannot
 * be made to carry the other two hundred and ninety in the URL.
 *
 * The filter therefore has a polarity. `names` is either the only operators
 * drawn or the only ones left out, which keeps both "everything except this
 * one" and "just these two" down to a handful of characters, and lets the
 * panel start from all-on without ever having to enumerate all-on.
 */

import type { ExpressionSpecification } from 'maplibre-gl';

const normalized = new Map<string, string>();

/**
 * Canonical display/filter name, retaining regional subsidiaries.
 *
 * Memoised: the same few hundred spellings are normalised for every tile
 * feature in view and every station in the index each time a filter is read,
 * and the regular expressions below were most of what a filter toggle cost.
 */
export function normalizeOperatorName(raw: string): string {
  const known = normalized.get(raw);
  if (known !== undefined) return known;
  const name = normalizeUncached(raw);
  // Spellings are data, so the set is finite; the bound is only a backstop.
  if (normalized.size > 5000) normalized.clear();
  normalized.set(raw, name);
  return name;
}

function normalizeUncached(raw: string): string {
  let name = raw.trim().replace(/\s+/g, ' ');
  // Joint operators are not a single company; preserve their identity.
  if (/[;/]/.test(name)) return name;
  name = name
    .replace(/\s+\b(?:AG|GmbH|mbH|e\.V\.)(?=\s|$|[,.-])/gi, '')
    .replace(/[\s,.-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  name = name.replace(/^National Express(?: Rail)?$/i, 'National Express');
  return name;
}

// Expand canonical names to the common OSM spellings understood by MapLibre,
// whose expression language cannot apply the normalization function itself.
function operatorVariants(raw: string): string[] {
  const canonical = normalizeOperatorName(raw);
  const variants = new Set([raw, canonical]);
  if (!canonical || /[;/]/.test(canonical)) return [...variants];
  for (const suffix of ['AG', 'GmbH', 'mbH', 'e.V.']) variants.add(`${canonical} ${suffix}`);
  if (/^DB Regio /i.test(canonical)) variants.add(canonical.replace(/^DB Regio /i, 'DB Regio AG '));
  if (canonical === 'National Express') {
    variants.add('National Express Rail');
    variants.add('National Express Rail GmbH');
  }
  return [...variants];
}

export interface OperatorFilter {
  /** true: only `names` is drawn. false: everything but `names` is drawn. */
  only: boolean;
  names: Set<string>;
}

/** The default: no operator filter at all. */
export const allOperators = (): OperatorFilter => ({ only: false, names: new Set() });

/** The master switch turned off: an empty allow-list draws nothing. */
export const noOperators = (): OperatorFilter => ({ only: true, names: new Set() });

export const drawsEveryOperator = (f: OperatorFilter) => !f.only && f.names.size === 0;
export const drawsNoOperator = (f: OperatorFilter) => f.only && f.names.size === 0;

/** Whether this operator's lines are drawn. A line with no operator is `''`. */
export function operatorShown(f: OperatorFilter, operator: string): boolean {
  const key = normalizeOperatorName(operator);
  const named = [...f.names].some((name) => normalizeOperatorName(name) === key);
  return f.only ? named : !named;
}

/**
 * One operator switched on or off, whichever way round the filter is stated.
 * A new filter rather than a mutation, so a caller can compare before and
 * after - the sidebar does, to decide whether a selection has just been
 * filtered off the map.
 */
export function withOperator(f: OperatorFilter, operator: string, on: boolean): OperatorFilter {
  const key = normalizeOperatorName(operator);
  const names = new Set([...f.names].filter((name) => normalizeOperatorName(name) !== key));
  // In an allow-list, "on" means listed; in a deny-list it means not listed.
  if (on === f.only) names.add(key);
  return { only: f.only, names };
}

/**
 * `~` rather than the comma the mode list uses: one operator in the data is
 * registered as `Ilztalbahn GmbH, Färbergasse 1, 94065 Waldkirchen`, and a
 * separator that occurs inside a name is a link that comes back wrong. It is
 * the same character `encodePlace` picked for the same reason.
 */
const SEP = '~';

const split = (raw: string): Set<string> =>
  new Set(
    raw
      .split(SEP)
      .map((s) => s.trim())
      .filter(Boolean),
  );

/**
 * Read the filter off a query string.
 *
 * `op` is the allow-list and `opoff` the deny-list; neither present means every
 * operator. `op` present but empty is the honest encoding of "none of them" -
 * an allow-list with nothing on it - which is why presence is tested rather
 * than truthiness. A link from the old single-select filter (`?op=DB%20Regio`)
 * parses as an allow-list of one, which is what it always meant.
 */
export function readOperators(q: URLSearchParams): OperatorFilter {
  const only = q.get('op');
  if (only !== null) return { only: true, names: split(only) };
  const except = q.get('opoff');
  if (except !== null) return { only: false, names: split(except) };
  return allOperators();
}

/** The inverse, writing nothing at all when nothing is filtered. */
export function writeOperators(q: URLSearchParams, f: OperatorFilter): void {
  if (drawsEveryOperator(f)) return;
  q.set(f.only ? 'op' : 'opoff', [...f.names].join(SEP));
}

/**
 * A signature of the filter, for the "has anything changed" guards. Sorted, so
 * that two filters naming the same operators compare equal whatever order the
 * reader clicked them in.
 */
export const operatorKey = (f: OperatorFilter): string =>
  `${f.only ? '=' : '!'}${[...new Set([...f.names].map(normalizeOperatorName))].sort().join(SEP)}`;

/**
 * The operator half of the route filter, or null when there is nothing to
 * filter and the mode clause can stand alone.
 *
 * `to-string` rather than a bare `get`: a route without the property evaluates
 * to null, and `in` on a null needle is a runtime error, which in MapLibre
 * means a warning on the console and a layer that paints nothing at all.
 */
export function operatorExpression(
  f: OperatorFilter,
  rawOperators: Iterable<string> = [],
): ExpressionSpecification | null {
  if (drawsEveryOperator(f)) return null;
  const keys = new Set([...f.names].map(normalizeOperatorName));
  const spellings = [...rawOperators].filter((name) => keys.has(normalizeOperatorName(name)));
  const named: ExpressionSpecification = [
    'in',
    ['to-string', ['get', 'operator']],
    ['literal', [...new Set([...f.names].flatMap(operatorVariants).concat(spellings))]],
  ];
  return f.only ? named : ['!', named];
}
