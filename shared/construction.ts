/** A train notice is explicit evidence for one departure on the snapshot day.
 * Infrastructure effects alone never supply these fields. */
export type Position = [number, number];
export interface TrainNotice {
  line: string;
  departure: string;
  source: string;
  usual: Position[];
  change:
    | { kind: 'slower'; minutes: number }
    | { kind: 'cancelled' }
    | {
        kind: 'rerouted';
        path?: Position[];
        skipped?: { name: string; at: Position }[];
        via?: string;
      };
}

function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object';
}
function point(p: unknown): p is Position {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    p.every(Number.isFinite) &&
    typeof p[0] === 'number' &&
    typeof p[1] === 'number' &&
    Math.abs(p[0]) <= 180 &&
    Math.abs(p[1]) <= 85.051129
  );
}
function route(p: unknown) {
  return Array.isArray(p) && p.length >= 2 && p.every(point);
}
function nonempty(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function readNotices(raw: unknown): TrainNotice[] {
  if (typeof raw !== 'string') return [];
  try {
    const rows: unknown = JSON.parse(raw);
    if (!Array.isArray(rows)) return [];
    return rows.filter((n: unknown): n is TrainNotice => {
      if (!record(n) || typeof n.departure !== 'string' || !record(n.change)) return false;
      if (
        !nonempty(n?.line) ||
        !nonempty(n.source) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(n.departure) ||
        !route(n.usual)
      )
        return false;
      const c = n.change;
      if (c?.kind === 'cancelled') return true;
      if (c?.kind === 'slower')
        return typeof c.minutes === 'number' && Number.isInteger(c.minutes) && c.minutes > 0;
      return (
        c?.kind === 'rerouted' &&
        (c.path === undefined || route(c.path)) &&
        (c.via === undefined || nonempty(c.via)) &&
        (c.skipped === undefined ||
          (Array.isArray(c.skipped) &&
            c.skipped.every((s: unknown) => record(s) && nonempty(s.name) && point(s.at))))
      );
    });
  } catch {
    return [];
  }
}

// Only common OSM way ids count. Nearby lines, crossings and parallel tracks
// can otherwise acquire the same warning despite using different infrastructure.
export function sharedLines(ways: string[], index: ReadonlyMap<string, string[]>) {
  return [...new Set(ways.flatMap((id) => index.get(id) ?? []))].sort();
}
