/** A train notice is explicit evidence for one departure on the snapshot day.
 * Infrastructure effects alone never supply these fields. */
export type Position = [number, number];
export interface TrainNotice {
  line: string;
  departure: string;
  source: string;
  inferred?: boolean;
  usual: Position[];
  endpoints?: [string, string];
  calls?: { name: string; time: string; extra: number; live?: number }[];
  change:
    | { kind: 'bus'; path?: Position[] }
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
function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function readNotices(raw: unknown): TrainNotice[] {
  try {
    const rows: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(rows)) return [];
    return rows.filter((n: unknown): n is TrainNotice => {
      if (!record(n) || typeof n.departure !== 'string' || !record(n.change)) return false;
      if (
        !nonempty(n?.line) ||
        !nonempty(n.source) ||
        (n.inferred !== undefined && typeof n.inferred !== 'boolean') ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(n.departure) ||
        !route(n.usual)
      )
        return false;
      if (
        n.endpoints !== undefined &&
        (!Array.isArray(n.endpoints) || n.endpoints.length !== 2 || !n.endpoints.every(nonempty))
      )
        return false;
      if (
        n.calls !== undefined &&
        (!Array.isArray(n.calls) ||
          !n.calls.every(
            (v: unknown) =>
              record(v) &&
              nonempty(v.name) &&
              typeof v.time === 'string' &&
              /^([01]\d|2[0-3]):[0-5]\d$/.test(v.time) &&
              typeof v.extra === 'number' &&
              Number.isInteger(v.extra) &&
              v.extra >= 0 &&
              (v.live === undefined || Number.isInteger(v.live)),
          ))
      )
        return false;
      const c = n.change;
      if (c.kind === 'bus') return c.path === undefined || route(c.path);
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

// A stale sidecar must not turn yesterday's timetable into today's notice.
export function readDiversions(value: unknown) {
  const index = new Map<string, TrainNotice[]>();
  if (!record(value) || !nonempty(value.day) || !record(value.notices)) return index;
  for (const [id, rows] of Object.entries(value.notices)) {
    const notices = readNotices(rows).filter(
      (n) =>
        n.inferred === true &&
        n.endpoints &&
        n.change.kind === 'rerouted' &&
        n.change.via &&
        n.change.path,
    );
    if (notices.length) index.set(value.day + '/' + id, notices);
  }
  return index;
}
