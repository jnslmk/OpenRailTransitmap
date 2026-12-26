/**
 * How likely a train is to leave (or end its trip) at least five minutes late, from what
 * the station feeds say now and what usually happens on its line. `delay-estimate.ts` gets it
 * its inputs for the journey planner; docs/research/delay-propagation.md has the evidence.
 *
 * The model is a small neural network, trained by pipeline/delay-propagation/network.py and
 * brought up to date by .github/workflows/delay-model.yml. `inputs` and `shiftTerms` repeat the
 * arithmetic of network.py, column by column, and the tests hold the two to the same answers.
 */

/** Long-distance trains are left out: DB's own forecast is better for them. */
export type LateCategory = 'regional' | 'sbahn';

export type LateDay = 'weekday' | 'saturday' | 'sunday';

/** What a prediction leans on: the train's own trail, the train it is formed from, or neither. */
export type LateBasis = 'under way' | 'turnaround' | 'no lead';

export interface LateInput {
  category: LateCategory;
  /** See `lateLineKey`. */
  line: string;
  /** Station number of the stop asked about. */
  eva: number;
  /** Minutes from now until the planned time there. The model knows 5 to 60. */
  lead: number;
  /** The hour of that planned time on a German clock, 0 to 23, and the kind of day. */
  hour: number;
  day: LateDay;
  /** The delay DB forecasts there, in minutes; null where it has not said. */
  shown: number | null;
  /** Where the train was last seen: its delay then, and planned minutes from there to here. */
  seen?: { delay: number; run: number };
  /**
   * For a train that has not set off, the one it is probably formed from: the last of the
   * same operator to end at the platform it starts from, 3 to 75 minutes before, if no other
   * train started from there in between. Mostly it is of the same line, but in training one in
   * twelve was not. Leave it out once the train's planned first departure has passed: by then it
   * says little, and the model never saw it.
   */
  incoming?: {
    /** Its forecast delay on arriving at the terminus. */
    delay: number;
    /** Planned minutes between that arrival and this train's first departure. */
    gap: number;
    arrived: boolean;
    /** Its delay where it was last seen. */
    seen?: number;
  };
  /** Whether the train ends here, so that its arrival is what counts. */
  ends: boolean;
  /**
   * Planned minutes from the train's first stop to this one. Only counts for a train without
   * `seen`: the training tables leave it empty once a train is under way.
   */
  ride: number;
  /** Delays of this line's trains that left here in the same direction within 90 minutes. */
  here: readonly number[];
  /** Delays of all trains that were due here within the last 45 minutes and have left. A train still waiting is left out. */
  around: readonly number[];
}

/** Whole numbers from -127 to 127, as base64, with a factor for each input of the layer. */
interface Layer {
  factors: number[];
  /** All weights of the first output, then of the next. */
  weights: string;
  constants: number[];
}

interface Learned {
  /** What the network has learned about it, as whole numbers in base64. */
  vector: string;
  /** What the last weeks say against the network: one weight for each of `shiftTerms`. */
  shift?: number[];
}

interface LineKnown extends Learned {
  /** Percent of departures five or more minutes late, and where a stop differs from that. */
  late: number;
  stops?: Record<string, number>;
  cases: number;
}

export interface LateModel {
  /** The last day it has learned from. */
  version: string;
  /** First and last day of what it has learned from. */
  history: [string, string];
  attribution: string;
  /** Names of `inputs`, in order. */
  inputs: string[];
  layers: Layer[];
  /** A learned vector for each hour of a weekday, Saturday and Sunday, for each category. */
  hours: string;
  /** By operator code. One that is not listed has no vector. */
  operators: Record<string, Learned>;
  lines: Record<string, LineKnown>;
  /** Percent of departures five or more minutes late, for a line that is not listed. */
  unknown: number;
}

export interface LatePrediction {
  /** Chance of being at least five minutes late, 0..1. */
  chance: number;
  /** The delay to expect, in minutes: as likely to be more as less. */
  expected: number;
  basis: LateBasis;
  /** Departures behind the line's history; 0 for a line it does not know. */
  cases: number;
}

export const LATE_MINUTES = 5;
/** The model knows this far ahead, in minutes. */
export const LEAD_RANGE = [5, 60] as const;

const DAYS: readonly LateDay[] = ['weekday', 'saturday', 'sunday'];

const clamp = (x: number, low: number, high: number) => Math.min(Math.max(x, low), high);
const delay = (x: number | null | undefined) => clamp(x ?? 0, -5, 60);
const log = (x: number) => Math.sign(x) * Math.log1p(Math.abs(x));
const flag = (x: boolean) => (x ? 1 : 0);

/**
 * The operator code and line, `800337|S1`: a line's name alone is shared by many networks.
 * `owner`, `product` and `line` are DB's `tl@o`, `tl@c` and `@l`. A line that is a bare
 * number gets its product in front, and a train without one goes by its product.
 */
export function lateLineKey(owner: string, product: string, line: string | null): string {
  const bare = line !== null && /^\d+$/.test(line) && ['S', 'RB', 'RE'].includes(product);
  return `${owner}|${bare ? product + line : (line ?? product)}`;
}

/** The average delay, pulled towards none by `weight` punctual trains. */
function average(delays: readonly number[], weight: number): number {
  const sum = delays.reduce((total, d) => total + clamp(d, 0, 30), 0);
  return sum / (delays.length + weight);
}

function basisOf(input: LateInput): LateBasis {
  if (input.seen) return 'under way';
  return input.incoming ? 'turnaround' : 'no lead';
}

/** Percent to log-odds. */
function odds(percent: number): number {
  const share = clamp(percent, 0.5, 99.5);
  return Math.log(share / (100 - share));
}

function inputs(input: LateInput, usual: number, usualLine: number): [string, number][] {
  const { seen, lead } = input;
  const incoming = seen ? undefined : input.incoming;
  const shown = delay(input.shown);
  const behind = seen ? delay(seen.delay) : 0;
  const run = seen ? Math.min(seen.run, 120) : 0;
  // Minutes the incoming train eats into the planned turnaround.
  const tight = incoming ? clamp(incoming.delay - incoming.gap, -30, 30) : -30;
  return [
    ['silent', flag(input.shown === null)],
    ['shown', shown / 10],
    ['shown log', log(shown)],
    ['shown to 5', clamp(shown - 4, 0, 1)],
    ['lead', lead / 60],
    ['seen', behind / 10],
    ['seen log', log(behind)],
    ['more', seen ? clamp(behind - shown, 0, 20) / 10 : 0],
    ['run', run / 60],
    ['since', seen ? clamp(run - lead - behind, 0, 30) / 30 : 0],
    ['tight', tight / 10],
    ['tight more', incoming ? clamp(tight + 4 - shown, 0, 20) / 10 : 0],
    ['incoming', incoming ? delay(incoming.delay) / 10 : 0],
    ['gap', incoming ? clamp(incoming.gap, -10, 60) / 30 : 0],
    ['arrived', flag(incoming?.arrived ?? false)],
    ['incoming seen', delay(incoming?.seen) / 10],
    ['ride', seen ? 0 : Math.min(input.ride, 60) / 60],
    ['arrival', flag(input.ends)],
    ['here', average(input.here, 1) / 10],
    ['around', average(input.around, 3) / 10],
    ['usual', odds(usual)],
    ['usual line', odds(usualLine)],
    ['turnaround', flag(!!incoming)],
    ['no lead', flag(!seen && !incoming)],
    ['sbahn', flag(input.category === 'sbahn')],
    ['weekend', flag(input.day !== 'weekday')],
  ];
}

/**
 * Where the last weeks can differ from the network: how late trains are where DB shows under and
 * over five minutes, and what becomes of a delay that DB does not pass on, of the train itself
 * or of its incoming one.
 */
function shiftTerms(input: LateInput): number[] {
  const shown = Math.max(input.shown ?? 0, 0);
  const missing = (delay: number) => clamp(delay - shown, 0, 10) / 5;
  const { seen, incoming } = input;
  return [
    shown < LATE_MINUTES ? 1 : 0,
    shown < LATE_MINUTES ? 0 : 1,
    seen ? missing(seen.delay) : 0,
    !seen && incoming ? missing(incoming.delay - incoming.gap + 4) : 0,
  ];
}

const own = <T>(table: Record<string, T> | undefined, key: string): T | undefined =>
  table && Object.hasOwn(table, key) ? table[key] : undefined;

const unpack = (text: string) => Int8Array.from(atob(text), (c) => c.charCodeAt(0));

interface Network {
  layers: { weights: Float32Array; constants: number[] }[];
  hours: Int8Array;
  /** How many numbers describe an operator, a line and an hour. */
  widths: { operator: number; line: number; hour: number };
}

const networks = new WeakMap<LateModel, Network>();

/** The model's numbers, unpacked the first time it is used. */
function networkOf(model: LateModel): Network {
  const known = networks.get(model);
  if (known) return known;
  const hours = unpack(model.hours);
  const width = (entries: Record<string, Learned>) => {
    const [first] = Object.values(entries);
    return first ? unpack(first.vector).length : 0;
  };
  const network = {
    hours,
    layers: model.layers.map(({ factors, weights, constants }) => ({
      weights: Float32Array.from(unpack(weights), (w, i) => w * factors[i % factors.length]),
      constants,
    })),
    widths: {
      operator: width(model.operators),
      line: width(model.lines),
      hour: hours.length / (2 * DAYS.length * 24),
    },
  };
  networks.set(model, network);
  return network;
}

function run(layers: Network['layers'], values: number[]): number[] {
  return layers.reduce((from, { weights, constants }, depth) => {
    return constants.map((constant, row) => {
      const start = row * from.length;
      const sum = from.reduce((total, value, i) => total + value * weights[start + i], constant);
      return depth < layers.length - 1 ? Math.max(sum, 0) : sum;
    });
  }, values);
}

/** Null when the train is too near or too far for the model. */
export function predictLate(model: LateModel, input: LateInput): LatePrediction | null {
  if (!(input.lead >= LEAD_RANGE[0] && input.lead <= LEAD_RANGE[1])) return null;
  const { layers, hours, widths } = networkOf(model);
  const line = own(model.lines, input.line);
  const operator = own(model.operators, input.line.split('|')[0]);

  const usualLine = line?.late ?? model.unknown;
  const named = inputs(input, own(line?.stops, String(input.eva)) ?? usualLine, usualLine);
  if (named.length !== model.inputs.length || named.some(([k], i) => k !== model.inputs[i]))
    throw new Error('The late model was trained on other inputs than this code computes');

  const vector = (of: Learned | undefined, width: number) =>
    of ? [...unpack(of.vector)] : Array<number>(width).fill(0);
  const hour =
    (flag(input.category === 'sbahn') * DAYS.length + DAYS.indexOf(input.day)) * 24 + input.hour;
  const [logOdds, expected] = run(layers, [
    ...named.map(([, value]) => value),
    ...vector(operator, widths.operator),
    ...vector(line, widths.line),
    ...hours.subarray(hour * widths.hour, (hour + 1) * widths.hour),
  ]);
  const terms = shiftTerms(input);
  const shift = [operator?.shift, line?.shift]
    .flatMap((weights) => terms.map((value, i) => value * (weights?.[i] ?? 0)))
    .reduce((sum, value) => sum + value, 0);
  return {
    chance: 1 / (1 + Math.exp(-logOdds - shift)),
    expected,
    basis: basisOf(input),
    cases: line?.cases ?? 0,
  };
}
