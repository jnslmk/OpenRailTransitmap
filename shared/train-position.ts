/**
 * Shared vocabulary for Deutsche Bahn's reported train positions.
 *
 * The proxy asks DB's Vendo mobile API for one matched run and returns
 * coordinates with the observation time. The map shows those coordinates only
 * while the report is fresh, and keeps its own estimate otherwise.
 */

export type ReportedPositionMode = 'longdistance' | 'regional' | 'suburban';

export interface ReportedPosition {
  lat: number;
  lon: number;
  /** The observation time, as DB's UTC ISO string. */
  timestamp: string;
}

/** Reports older than this are left out, falling back to the estimate. */
export const REPORTED_POSITION_MAX_AGE_MS = 120_000;

/** A report a little in the future is still usable if clocks differ. */
const FUTURE_TOLERANCE_MS = 60_000;

/**
 * The number behind a label: `ICE 570`, `RB38 (14438)`. The one in `RE60` is the
 * line's, and a train without a number of its own is found by line, minute and way.
 */
export function labelNumber({ label, mode }: { label: string; mode: string }): string | null {
  const digits =
    /\((\d+)\)\s*$/.exec(label) ?? (mode === 'longdistance' ? /^[A-Z]+ (\d+)$/.exec(label) : null);
  return digits?.[1].replace(/^0+/, '') || null;
}

/** The line part of a label: `RE 2` for `RE2 (82819)`, `S1` for `S1`. */
export function labelLine(label: string): string | null {
  const base = label.replace(/\s*\(\d+\)\s*$/, '').trim();
  const line = base.replace(/[\s-]+/g, '').toUpperCase();
  return line || null;
}

export function isFreshReportedPosition(
  position: Pick<ReportedPosition, 'timestamp'>,
  now: number,
): boolean {
  const at = Date.parse(position.timestamp);
  if (!Number.isFinite(at)) return false;
  const age = now - at;
  return age >= -FUTURE_TOLERANCE_MS && age <= REPORTED_POSITION_MAX_AGE_MS;
}

const DATE_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function berlinClock(ms: number): {
  date: string;
  time: string;
  wallMs: number;
} {
  const parts = DATE_TIME.formatToParts(ms);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  const [year, month, day, hour, minute, second] = [
    'year',
    'month',
    'day',
    'hour',
    'minute',
    'second',
  ].map((type) => Number(part(type)));
  return {
    date: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`,
    wallMs: Date.UTC(year, month - 1, day, hour, minute, second),
  };
}
